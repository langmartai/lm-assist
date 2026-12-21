/**
 * Shared in-page draggable + collapsible floating overlay helper for
 * lm-assist-managed Chrome windows (Gemini Web, Claude.ai, login banners,
 * and via-Chrome status overlays).
 *
 * Returns a self-contained ES5 browser JS snippet defining
 * `makeLmOverlayMovable(el, opts)` so users can drag any overlay out of the
 * way of underlying buttons/menus, collapse it to a compact pill, and keep
 * its position persisted in `localStorage` across SPA re-renders and reloads.
 */

export function buildDraggableOverlayHelperJs(): string {
  return `
  function makeLmOverlayMovable(el, opts) {
    if (!el) return;
    opts = opts || {};
    var storageKey = opts.storageKey || '__lm_assist_overlay_pos';
    var collapseKey = storageKey + ':collapsed';
    var margin = 8;

    function clampPos(left, top) {
      var rect = el.getBoundingClientRect();
      var w = rect.width || el.offsetWidth || 320;
      var h = rect.height || el.offsetHeight || 48;
      var maxL = Math.max(margin, window.innerWidth - w - margin);
      var maxT = Math.max(margin, window.innerHeight - h - margin);
      return {
        left: Math.min(Math.max(margin, Math.round(left)), maxL),
        top: Math.min(Math.max(margin, Math.round(top)), maxT),
      };
    }

    function applyPos(left, top) {
      var p = clampPos(left, top);
      el.style.left = p.left + 'px';
      el.style.top = p.top + 'px';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      return p;
    }

    function savePos(p) {
      try { localStorage.setItem(storageKey, JSON.stringify(p)); } catch (_e) {}
    }

    function loadPos() {
      try {
        var raw = localStorage.getItem(storageKey);
        if (!raw) return null;
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed.left === 'number' && typeof parsed.top === 'number') {
          return parsed;
        }
      } catch (_e) {}
      return null;
    }

    // Apply saved position, or center horizontally near the top so top-left
    // menus and top-right account buttons remain clickable by default.
    function initPosition() {
      var saved = loadPos();
      if (saved) {
        applyPos(saved.left, saved.top);
      } else {
        var rect = el.getBoundingClientRect();
        var w = rect.width || el.offsetWidth || 420;
        var defaultLeft = Math.max(margin, Math.round((window.innerWidth - w) / 2));
        applyPos(defaultLeft, 12);
      }
    }

    // Optional collapse/expand support
    if (opts.collapseBtn && opts.bodyEl) {
      var collapsed = false;
      try { collapsed = localStorage.getItem(collapseKey) === '1'; } catch (_e) {}
      function renderCollapsed() {
        opts.bodyEl.style.display = collapsed ? 'none' : '';
        opts.collapseBtn.textContent = collapsed ? '+' : '\\u2212';
        opts.collapseBtn.title = collapsed ? 'Expand banner' : 'Minimize banner';
        el.setAttribute('data-lm-collapsed', collapsed ? '1' : '0');
        var r = el.getBoundingClientRect();
        applyPos(r.left, r.top);
      }
      opts.collapseBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        collapsed = !collapsed;
        try { localStorage.setItem(collapseKey, collapsed ? '1' : '0'); } catch (_e) {}
        renderCollapsed();
      });
      renderCollapsed();
    }

    // Defer initial positioning by a frame if element hasn't laid out yet.
    initPosition();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function() {
        var saved = loadPos();
        if (saved) applyPos(saved.left, saved.top);
        else initPosition();
      });
    }

    var dragging = false;
    var pointerId = null;
    var startX = 0;
    var startY = 0;
    var origLeft = 0;
    var origTop = 0;

    function isInteractiveTarget(t) {
      if (!t || !t.closest) return false;
      return !!t.closest('button, a, input, select, textarea');
    }

    function onStart(clientX, clientY, pid) {
      var rect = el.getBoundingClientRect();
      dragging = true;
      pointerId = pid;
      startX = clientX;
      startY = clientY;
      origLeft = rect.left;
      origTop = rect.top;
      el.style.cursor = 'grabbing';
      el.style.userSelect = 'none';
      el.setAttribute('data-lm-dragging', '1');
    }

    function onMove(clientX, clientY) {
      if (!dragging) return;
      var nextL = origLeft + (clientX - startX);
      var nextT = origTop + (clientY - startY);
      applyPos(nextL, nextT);
    }

    function onEnd() {
      if (!dragging) return;
      dragging = false;
      pointerId = null;
      el.style.cursor = 'grab';
      el.style.userSelect = '';
      el.removeAttribute('data-lm-dragging');
      var rect = el.getBoundingClientRect();
      savePos(applyPos(rect.left, rect.top));
    }

    el.style.cursor = 'grab';
    el.style.touchAction = 'none';

    if (typeof window.PointerEvent === 'function') {
      el.addEventListener('pointerdown', function(e) {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        if (isInteractiveTarget(e.target)) return;
        onStart(e.clientX, e.clientY, e.pointerId);
        try { if (el.setPointerCapture) el.setPointerCapture(e.pointerId); } catch (_e) {}
      });
      el.addEventListener('pointermove', function(e) {
        if (!dragging || (pointerId !== null && e.pointerId !== pointerId)) return;
        onMove(e.clientX, e.clientY);
      });
      el.addEventListener('pointerup', function(e) {
        if (!dragging || (pointerId !== null && e.pointerId !== pointerId)) return;
        try { if (el.releasePointerCapture) el.releasePointerCapture(e.pointerId); } catch (_e) {}
        onEnd();
      });
      el.addEventListener('pointercancel', onEnd);
    } else {
      el.addEventListener('mousedown', function(e) {
        if (e.button !== 0) return;
        if (isInteractiveTarget(e.target)) return;
        e.preventDefault();
        onStart(e.clientX, e.clientY, null);
      });
      window.addEventListener('mousemove', function(e) {
        if (!dragging) return;
        onMove(e.clientX, e.clientY);
      });
      window.addEventListener('mouseup', onEnd);
    }

    window.addEventListener('resize', function() {
      if (!document.contains(el)) return;
      var rect = el.getBoundingClientRect();
      applyPos(rect.left, rect.top);
    });
  }`;
}
