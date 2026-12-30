/*
 * lmui-kit.js — Shared zero-build browser primitives for lm-assist AI-interactive panes.
 *
 * Plain ES5-compatible IIFE exposing `window.lmuiKit`.
 * Strictly DOM-based (zero innerHTML) for zero-leak / XSS safety.
 * Canonical source: ui-apps/_shared/lmui-kit.js
 * Synced verbatim into ui-apps/<pane>/assets/lmui-kit.js alongside assets/lmui.js.
 */
(function (global) {
  'use strict';

  var WARN_THRESHOLD_SEC = 300; // 5 minutes

  var SURFACE_META = {
    'gemini-web': { id: 'gemini-web', label: 'Gemini Web', shortLabel: 'Gemini', color: '#4c8dff' },
    'antigravity': { id: 'antigravity', label: 'Antigravity', shortLabel: 'Antigravity', color: '#a78bfa' },
    'claude-code': { id: 'claude-code', label: 'Claude Code', shortLabel: 'Claude Code', color: '#f59e0b' },
    'claude-ai': { id: 'claude-ai', label: 'Claude.ai', shortLabel: 'Claude', color: '#fb923c' },
    'cowork': { id: 'cowork', label: 'Cowork', shortLabel: 'Cowork', color: '#38bdf8' },
    'mcp': { id: 'mcp', label: 'MCP Session', shortLabel: 'MCP', color: '#94a3b8' },
  };

  var LIFECYCLE_META = {
    'loading': { id: 'loading', label: 'Loading', tone: 'neutral' },
    'waiting_for_user': { id: 'waiting_for_user', label: 'Waiting for you', tone: 'active' },
    'draft_saved': { id: 'draft_saved', label: 'Draft saved', tone: 'ok' },
    'handoff_ready': { id: 'handoff_ready', label: 'Handoff ready', tone: 'ready' },
    'consumed_by_ai': { id: 'consumed_by_ai', label: 'Consumed by AI', tone: 'done' },
    'expired': { id: 'expired', label: 'Expired', tone: 'danger' },
  };

  function getSurfaceMeta(surface) {
    var key = typeof surface === 'string' ? surface.trim().toLowerCase() : 'mcp';
    return SURFACE_META[key] || SURFACE_META.mcp;
  }

  function getLifecycleMeta(status) {
    var key = typeof status === 'string' ? status.trim().toLowerCase() : 'waiting_for_user';
    return LIFECYCLE_META[key] || LIFECYCLE_META.waiting_for_user;
  }

  function safeReturnUrl(raw) {
    if (typeof raw !== 'string') return '';
    var trimmed = raw.trim();
    if (!trimmed || trimmed.length > 512) return '';
    try {
      var u = new URL(trimmed);
      if (u.username || u.password) return '';
      var proto = u.protocol.toLowerCase();
      var host = u.hostname.toLowerCase();
      if (proto === 'https:' && host && host.indexOf('.') !== -1) return u.toString();
      if (proto === 'http:' && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]')) {
        return u.toString();
      }
      return '';
    } catch (_e) {
      return '';
    }
  }

  function formatRelativeTime(epochMs, nowMs) {
    var ts = typeof epochMs === 'number' ? epochMs : Date.parse(epochMs);
    if (!ts || !isFinite(ts)) return '';
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var diffSec = Math.max(0, Math.floor((now - ts) / 1000));
    if (diffSec < 45) return 'just now';
    var mins = Math.floor(diffSec / 60);
    if (mins < 60) return mins + 'm ago';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    var days = Math.floor(hrs / 24);
    return days + 'd ago';
  }

  function computeTtlState(expiresAt, nowMs) {
    var expMs = typeof expiresAt === 'number' ? expiresAt : Date.parse(expiresAt);
    if (!expMs || !isFinite(expMs)) {
      return { remainingMs: 0, remainingSec: 0, expired: false, warning: false, label: '' };
    }
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var remMs = expMs - now;
    if (remMs <= 0) {
      return { remainingMs: 0, remainingSec: 0, expired: true, warning: false, label: 'Expired' };
    }
    var remSec = Math.ceil(remMs / 1000);
    var warning = remSec <= WARN_THRESHOLD_SEC;
    var label;
    if (remSec < 60) {
      label = remSec + 's left';
    } else if (remSec < 3600) {
      var m = Math.floor(remSec / 60);
      var s = remSec % 60;
      label = warning ? (m + 'm ' + (s < 10 ? '0' : '') + s + 's left') : (m + 'm left');
    } else {
      var h = Math.floor(remSec / 3600);
      var rm = Math.floor((remSec % 3600) / 60);
      label = rm > 0 ? (h + 'h ' + rm + 'm left') : (h + 'h left');
    }
    return {
      remainingMs: remMs,
      remainingSec: remSec,
      expired: false,
      warning: warning,
      label: label,
    };
  }

  function formatHandoffTarget(origin) {
    if (!origin || typeof origin !== 'object') return 'AI';
    var meta = getSurfaceMeta(origin.surface);
    var title = typeof origin.conversationTitle === 'string' ? origin.conversationTitle.trim() : '';
    if (!title || title === 'AI Session') {
      return meta.label;
    }
    return meta.label + ' \u2014 ' + title;
  }

  function formatHandoffHeading(origin) {
    if (!origin || typeof origin !== 'object') return 'Ready to hand off to AI';
    return 'Ready for ' + formatHandoffTarget(origin);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  /**
   * Render a compact 1-line ConversationHeader provenance bar + optional
   * collapsible aiIntent brief strip.
   *
   * Returns a controller `{ updateStatus(status), updateTtl(expiresAt), destroy() }`.
   */
  function renderConversationHeader(container, origin, opts) {
    if (!container) return null;
    clearNode(container);
    if (!origin || typeof origin !== 'object') {
      container.hidden = true;
      return null;
    }
    opts = opts || {};
    container.hidden = false;

    var wrap = el('div', 'lmui-origin-wrap');
    var bar = el('div', 'lmui-origin-bar');
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Originating AI conversation');

    var left = el('div', 'lmui-origin-left');
    var surfaceMeta = getSurfaceMeta(origin.surface);
    var badge = el('span', 'lmui-surface-badge lmui-surface-' + surfaceMeta.id, surfaceMeta.label);
    left.appendChild(badge);

    var titleText = typeof origin.conversationTitle === 'string' && origin.conversationTitle.trim()
      ? origin.conversationTitle.trim()
      : 'AI Session';
    var titleEl = el('span', 'lmui-origin-title', titleText);
    titleEl.title = titleText;
    left.appendChild(titleEl);

    if (origin.taskTitle) {
      var sep = el('span', 'lmui-origin-sep', '\u00b7');
      sep.setAttribute('aria-hidden', 'true');
      var taskEl = el('span', 'lmui-origin-task', origin.taskTitle);
      taskEl.title = origin.taskTitle;
      left.appendChild(sep);
      left.appendChild(taskEl);
    }

    if (origin.turnLabel) {
      left.appendChild(el('span', 'lmui-origin-turn', origin.turnLabel));
    }

    var rel = formatRelativeTime(origin.createdAt);
    var timeEl = el('span', 'lmui-origin-time', rel);
    if (rel) left.appendChild(timeEl);

    var right = el('div', 'lmui-origin-right');

    var ttlEl = el('span', 'lmui-ttl-pill');
    ttlEl.hidden = true;
    right.appendChild(ttlEl);

    var statusMeta = getLifecycleMeta(opts.status || origin.handoffStatus);
    var statusPill = el('span', 'lmui-lifecycle-pill lmui-tone-' + statusMeta.tone, statusMeta.label);
    statusPill.setAttribute('role', 'status');
    statusPill.setAttribute('aria-live', 'polite');
    right.appendChild(statusPill);

    var returnUrl = safeReturnUrl(origin.returnUrl);
    if (returnUrl) {
      var backLink = el('a', 'lmui-back-link', 'Back to Chat \u2197');
      backLink.href = returnUrl;
      backLink.target = '_blank';
      backLink.rel = 'noopener noreferrer';
      backLink.title = 'Return to ' + formatHandoffTarget(origin);
      right.appendChild(backLink);
    }

    bar.appendChild(left);
    bar.appendChild(right);
    wrap.appendChild(bar);

    // Optional collapsible aiIntent brief strip
    if (typeof origin.aiIntent === 'string' && origin.aiIntent.trim()) {
      var intentText = origin.aiIntent.trim();
      var expanded = opts.intentExpanded !== undefined ? !!opts.intentExpanded : true;

      var strip = el('div', 'lmui-intent-strip' + (expanded ? '' : ' collapsed'));
      var toggleBtn = el('button', 'lmui-intent-toggle');
      toggleBtn.type = 'button';
      toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');

      var tagSpan = el('span', 'lmui-intent-tag', 'AI Brief');
      var previewSpan = el('span', 'lmui-intent-text', intentText);
      var caretSpan = el('span', 'lmui-intent-caret', expanded ? '\u25be' : '\u25b8');
      caretSpan.setAttribute('aria-hidden', 'true');

      toggleBtn.appendChild(tagSpan);
      toggleBtn.appendChild(previewSpan);
      toggleBtn.appendChild(caretSpan);

      toggleBtn.addEventListener('click', function () {
        expanded = !expanded;
        strip.classList.toggle('collapsed', !expanded);
        toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        caretSpan.textContent = expanded ? '\u25be' : '\u25b8';
      });

      strip.appendChild(toggleBtn);
      wrap.appendChild(strip);
    }

    container.appendChild(wrap);

    function updateStatus(nextStatus) {
      var meta = getLifecycleMeta(nextStatus);
      statusPill.className = 'lmui-lifecycle-pill lmui-tone-' + meta.tone;
      statusPill.textContent = meta.label;
    }

    function updateTtl(expiresAt) {
      var ttl = computeTtlState(expiresAt);
      if (ttl.expired) {
        ttlEl.hidden = false;
        ttlEl.className = 'lmui-ttl-pill lmui-ttl-expired';
        ttlEl.textContent = 'Expired';
        updateStatus('expired');
      } else if (ttl.warning) {
        ttlEl.hidden = false;
        ttlEl.className = 'lmui-ttl-pill lmui-ttl-warn';
        ttlEl.textContent = '\u23f3 ' + ttl.label;
      } else {
        ttlEl.hidden = true;
      }
      if (origin.createdAt) {
        var nextRel = formatRelativeTime(origin.createdAt);
        if (nextRel) timeEl.textContent = nextRel;
      }
      return ttl;
    }

    if (opts.expiresAt) {
      updateTtl(opts.expiresAt);
    }

    return {
      updateStatus: updateStatus,
      updateTtl: updateTtl,
      destroy: function () {
        clearNode(container);
        container.hidden = true;
      },
    };
  }

  /**
   * Render a clear lifecycle receipt banner (Consumed by AI, Expired, or Handoff Ready).
   */
  function renderReceiptBanner(container, status, origin, opts) {
    if (!container) return;
    clearNode(container);
    opts = opts || {};
    var key = typeof status === 'string' ? status.trim().toLowerCase() : '';
    if (key !== 'consumed_by_ai' && key !== 'expired' && key !== 'handoff_ready') {
      container.hidden = true;
      return;
    }
    container.hidden = false;

    var tone = key === 'consumed_by_ai' ? 'done' : key === 'expired' ? 'danger' : 'ready';
    var banner = el('div', 'lmui-receipt-banner lmui-tone-' + tone);
    banner.setAttribute('role', 'status');

    var target = formatHandoffTarget(origin);
    var headingText = '';
    var detailText = '';
    if (key === 'consumed_by_ai') {
      headingText = 'Consumed by ' + target;
      detailText = opts.detail || 'Your selection and annotations have been received by the AI session. This one-time handoff code is now retired.';
    } else if (key === 'expired') {
      headingText = 'Preview session expired';
      detailText = opts.detail || 'This scoped preview link has expired. Ask the AI to generate a fresh preview link to continue.';
    } else {
      headingText = formatHandoffHeading(origin);
      detailText = opts.detail || 'Paste the handoff block back into your chat to deliver your feedback.';
    }

    var textCol = el('div', 'lmui-receipt-text');
    textCol.appendChild(el('strong', 'lmui-receipt-title', headingText));
    textCol.appendChild(el('span', 'lmui-receipt-detail', detailText));
    banner.appendChild(textCol);

    var returnUrl = origin ? safeReturnUrl(origin.returnUrl) : '';
    if (returnUrl) {
      var cta = el('a', 'lmui-back-link lmui-receipt-cta', 'Back to Chat \u2197');
      cta.href = returnUrl;
      cta.target = '_blank';
      cta.rel = 'noopener noreferrer';
      banner.appendChild(cta);
    }

    container.appendChild(banner);
  }

  /**
   * Disable submit controls when a session expires and highlight warning state (<5m).
   */
  function applyExpiryGuard(elements, ttlState) {
    if (!elements || !ttlState) return;
    var list = Array.isArray(elements) ? elements : [elements];
    for (var i = 0; i < list.length; i++) {
      var btn = list[i];
      if (!btn) continue;
      if (ttlState.expired) {
        btn.disabled = true;
        btn.setAttribute('aria-disabled', 'true');
        btn.classList.add('lmui-disabled-expired');
      } else {
        btn.classList.remove('lmui-disabled-expired');
      }
      btn.classList.toggle('lmui-ttl-warn-btn', !!ttlState.warning && !ttlState.expired);
    }
  }

  global.lmuiKit = {
    WARN_THRESHOLD_SEC: WARN_THRESHOLD_SEC,
    SURFACE_META: SURFACE_META,
    LIFECYCLE_META: LIFECYCLE_META,
    getSurfaceMeta: getSurfaceMeta,
    getLifecycleMeta: getLifecycleMeta,
    safeReturnUrl: safeReturnUrl,
    formatRelativeTime: formatRelativeTime,
    computeTtlState: computeTtlState,
    formatHandoffTarget: formatHandoffTarget,
    formatHandoffHeading: formatHandoffHeading,
    renderConversationHeader: renderConversationHeader,
    renderReceiptBanner: renderReceiptBanner,
    applyExpiryGuard: applyExpiryGuard,
  };
})(typeof window !== 'undefined' ? window : globalThis);
