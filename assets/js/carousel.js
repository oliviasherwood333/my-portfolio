/* ==========================================================================
   Continuous, seamless image carousels — swipeable and draggable everywhere.

   Each project's image row (a `.carousel`) drifts slowly and loops forever
   with no visible seam. It is ALSO a real native horizontal scroller, so:
     - touch devices swipe it, trackpads two-finger scroll it (native),
     - a mouse click-and-drags it (grab / grabbing),
   and the auto-scroll steps aside while the user is interacting, resuming a
   couple of seconds after they stop — from wherever they left it, no jump.

   How the seamless loop works (both directions):
   - We clone the slides into identical "sets" and place a set BEFORE the
     originals and enough sets AFTER, then park the scroll one set in.
   - Auto-scroll nudges scrollLeft forward a little each frame; the user can
     scroll or drag it either way.
   - Whenever the position leaves the middle set's band we shift it by exactly
     one set width. The neighbouring set is pixel-identical, so the jump is
     invisible — an uninterrupted lap forwards OR backwards.

   Reduced motion: no auto-scroll and no cloning (it stays a finite row), but
   it's still a native scroller and still mouse-draggable — so with the
   scrollbar hidden, every input can still move it.
   ========================================================================== */

(function () {
  "use strict";

  var SPEED = 40;          // px/sec auto-scroll — slow and ambient
  var RESUME_DELAY = 2000; // ms of stillness before auto-scroll resumes
  var DRAG_THRESHOLD = 5;  // px of movement that turns a click into a drag
  var USER_EPSILON = 1.5;  // scroll delta (px) above our own writes = the user

  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  document.querySelectorAll(".carousel").forEach(function (carousel) {
    var originals = Array.prototype.slice.call(carousel.children);
    var setCount = originals.length;
    if (setCount < 2) return; // nothing meaningful to loop

    // The browser must never ghost-drag an image or link while the mouse drags.
    carousel.querySelectorAll("img, a").forEach(function (el) {
      el.setAttribute("draggable", "false");
    });

    // ---- Clones -------------------------------------------------------------
    // One identical "set" of decorative duplicates: hidden from assistive tech,
    // kept out of the tab order, loaded lazily (they share the originals' URLs).
    function makeSet() {
      return originals.map(function (slide) {
        var clone = slide.cloneNode(true);
        clone.setAttribute("aria-hidden", "true");
        clone.querySelectorAll("img").forEach(function (img) {
          img.loading = "lazy";
          img.removeAttribute("fetchpriority");
          img.setAttribute("draggable", "false");
        });
        clone.querySelectorAll("a").forEach(function (a) { a.tabIndex = -1; });
        return clone;
      });
    }
    function appendSet() { makeSet().forEach(function (n) { carousel.appendChild(n); }); }
    function prependSet() {
      var first = carousel.firstChild;
      makeSet().forEach(function (n) { carousel.insertBefore(n, first); });
    }

    // ---- Position bookkeeping ----------------------------------------------
    // programmaticLeft = the scroll position WE last set. The scroll handler
    // compares against it to tell our own movement (auto-scroll, wrap, drag)
    // from a user's swipe / trackpad / momentum.
    var programmaticLeft = carousel.scrollLeft;
    function setLeft(v) {
      carousel.scrollLeft = v;
      programmaticLeft = carousel.scrollLeft;
    }

    var looping = false; // becomes true once the clone sets + band exist
    var setWidth = 0, BAND_LO = 0, BAND_HI = 0;

    // Keep the position inside the middle set's band by shifting whole sets —
    // invisible because neighbouring sets are identical. Runs for every scroll,
    // whatever caused it (auto-scroll, drag, swipe, iOS momentum).
    function wrap() {
      if (!looping) return;
      var sl = carousel.scrollLeft;
      if (sl >= BAND_HI) setLeft(sl - setWidth);
      else if (sl < BAND_LO) setLeft(sl + setWidth);
    }

    // Build the loop (skipped under reduced motion). Measure one set's width
    // from the first two sets, fill forward past the viewport, add one set in
    // front to scroll back into, then park one set in.
    function buildLoop() {
      appendSet();
      setWidth = carousel.children[setCount].offsetLeft - carousel.children[0].offsetLeft;
      while (carousel.scrollWidth < setWidth * 2 + carousel.clientWidth + 8) appendSet();
      prependSet();
      BAND_LO = setWidth;
      BAND_HI = setWidth * 2;
      looping = true;
      setLeft(BAND_LO);
    }
    if (!reduce) buildLoop();

    // ---- Auto-scroll --------------------------------------------------------
    var paused = reduce; // under reduced motion it simply never advances
    var resumeTimer = null;
    var lastTime = null;
    var rafId = null;

    function pause() {
      paused = true;
      if (resumeTimer) { window.clearTimeout(resumeTimer); resumeTimer = null; }
    }
    function scheduleResume() {
      if (reduce) return;
      if (resumeTimer) window.clearTimeout(resumeTimer);
      resumeTimer = window.setTimeout(function () {
        resumeTimer = null;
        lastTime = null; // don't count the idle seconds as elapsed → no jump
        paused = false;
      }, RESUME_DELAY);
    }

    function tick(now) {
      if (lastTime === null) lastTime = now;
      var dt = (now - lastTime) / 1000;
      lastTime = now;
      if (!paused) {
        setLeft(carousel.scrollLeft + SPEED * dt);
        wrap();
      }
      rafId = window.requestAnimationFrame(tick);
    }
    if (!reduce) rafId = window.requestAnimationFrame(tick);

    // ---- Native scroll: seamless wrap + spot user-driven movement -----------
    carousel.addEventListener("scroll", function () {
      // Moved further than our own last write ⇒ the user did it (touch swipe,
      // trackpad, momentum). Pause and arm the resume timer.
      if (Math.abs(carousel.scrollLeft - programmaticLeft) > USER_EPSILON) {
        pause();
        scheduleResume();
      }
      wrap();
    }, { passive: true });

    // ---- Mouse click-and-drag ----------------------------------------------
    // Touch and pen use native scrolling; only the mouse needs manual dragging.
    var dragging = false;
    var captured = false;
    var pointerId = null;
    var lastX = 0;
    var movedPx = 0;
    var suppressClick = false;

    carousel.addEventListener("pointerdown", function (e) {
      pause();                 // any press pauses — mouse or touch
      suppressClick = false;   // fresh gesture, clear any stale state
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      dragging = true;
      captured = false;
      pointerId = e.pointerId;
      movedPx = 0;
      lastX = e.clientX;
      carousel.setAttribute("data-grabbing", "true");
      // No preventDefault and no pointer capture yet: capturing on a plain
      // press would retarget the follow-up click away from the link, and
      // preventDefault would swallow it. Text selection and native image/link
      // dragging are blocked by CSS (user-select / -webkit-user-drag) and
      // draggable="false" instead.
    });

    carousel.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      var dx = e.clientX - lastX;
      lastX = e.clientX;
      movedPx += Math.abs(dx);
      setLeft(carousel.scrollLeft - dx); // relative, so a wrap mid-drag is fine
      wrap();
      // Capture only once this is genuinely a drag, so a plain click is never
      // captured (and so keeps reaching the link). Once captured, tracking
      // continues even if the pointer leaves the row.
      if (!captured && movedPx > DRAG_THRESHOLD) {
        captured = true;
        carousel.setPointerCapture(pointerId);
      }
    });

    function endDrag() {
      if (dragging) {
        dragging = false;
        carousel.removeAttribute("data-grabbing");
        if (captured && carousel.hasPointerCapture && carousel.hasPointerCapture(pointerId)) {
          carousel.releasePointerCapture(pointerId);
        }
        captured = false;
        // A real drag must not also open the link it happened to end on.
        if (movedPx > DRAG_THRESHOLD) suppressClick = true;
      }
      scheduleResume();
    }
    carousel.addEventListener("pointerup", endDrag);
    carousel.addEventListener("pointercancel", endDrag);

    // Swallow the click that follows a drag (capture phase, so we beat the
    // link). A plain tap/click never sets the flag, so it opens the case study.
    carousel.addEventListener("click", function (e) {
      if (suppressClick) {
        e.preventDefault();
        e.stopPropagation();
        suppressClick = false;
      }
    }, true);

    // ---- Keep the loop correct across layout changes ------------------------
    // Crossing the mobile breakpoint changes the tile width, so the set width
    // and band move. Re-measure, top up the clones, and fold the position back
    // into the band (a tiny jump on resize is fine).
    if (!reduce) {
      var resizeTimer;
      window.addEventListener("resize", function () {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(function () {
          setWidth = carousel.children[setCount].offsetLeft - carousel.children[0].offsetLeft;
          BAND_LO = setWidth;
          BAND_HI = setWidth * 2;
          while (carousel.scrollWidth < setWidth * 2 + carousel.clientWidth + 8) appendSet();
          var sl = carousel.scrollLeft;
          setLeft(BAND_LO + (((sl - BAND_LO) % setWidth) + setWidth) % setWidth);
        }, 150);
      });
    }

    window.addEventListener("pagehide", function () {
      if (rafId) window.cancelAnimationFrame(rafId);
    });
  });
})();
