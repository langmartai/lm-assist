/* assist-file-preview — Interactive selected-file preview, multi-select,
 * normalized region annotation, and one-time AI handoff pane.
 *
 * Security model:
 *   - Uses ONLY window.lmui.call('node', ...) with the pane's scoped view token.
 *   - Granted exact leaf routes:
 *       GET  /file-preview/sets/:setId
 *       GET  /file-preview/sets/:setId/items/:itemId
 *       POST /file-preview/sets/:setId/handoff
 *       POST /file-preview/sets/:setId/comments
 *   - Zero filename/path exposure: renders ONLY sanitized `label` (or `#index`),
 *     `kind`, resolution, and file size. Downloads always use `item-NN.<ext>`.
 *   - No innerHTML on untrusted content.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search);
  if (params.get('embed') === '1' || window.parent !== window) {
    document.body.classList.add('embed');
  }

  var setId = params.get('set') || '';

  var ANN_COLORS = ['#ff3b30', '#0a84ff', '#30d158', '#ff9f0a', '#bf5af2', '#64d2ff'];

  // DOM refs
  var elOriginBar = document.getElementById('origin-bar');
  var elReceiptBanner = document.getElementById('receipt-banner');
  var elTitle = document.getElementById('set-title');
  var elMeta = document.getElementById('set-meta');
  var elExpiry = document.getElementById('set-expiry');
  var elFilters = document.getElementById('filter-bar');
  var elSelectModeBtn = document.getElementById('btn-select-mode');
  var elRefresh = document.getElementById('btn-refresh');
  var elState = document.getElementById('state-box');
  var elStateSpin = document.getElementById('state-spinner');
  var elStateTitle = document.getElementById('state-title');
  var elStateMsg = document.getElementById('state-msg');
  var elGallery = document.getElementById('gallery');

  // Multi-select tray & compare modal
  var elTray = document.getElementById('select-tray');
  var elTrayThumbs = document.getElementById('tray-thumbs');
  var elTrayCount = document.getElementById('tray-count');
  var elTrayCompare = document.getElementById('tray-compare');
  var elTrayClear = document.getElementById('tray-clear');
  var elTraySend = document.getElementById('tray-send');
  var elCompare = document.getElementById('compare-modal');
  var elCmpCount = document.getElementById('cmp-count');
  var elCmpGrid = document.getElementById('cmp-grid');
  var elCmpSend = document.getElementById('cmp-send');
  var elCmpClose = document.getElementById('cmp-close');

  // Viewer refs
  var elViewer = document.getElementById('viewer');
  var elVIndex = document.getElementById('v-index');
  var elVName = document.getElementById('v-name');
  var elVMeta = document.getElementById('v-meta');
  var elVZoomOut = document.getElementById('v-zoom-out');
  var elVZoomIn = document.getElementById('v-zoom-in');
  var elVZoomPct = document.getElementById('v-zoom-pct');
  var elVFit = document.getElementById('v-fit');
  var elVRotate = document.getElementById('v-rotate');
  var elVDownload = document.getElementById('v-download');
  var elVClose = document.getElementById('v-close');
  var elVStage = document.getElementById('v-stage');
  var elVContent = document.getElementById('v-content');
  var elVPrev = document.getElementById('v-prev');
  var elVNext = document.getElementById('v-next');
  var elVStrip = document.getElementById('v-strip');

  // Annotation & comment refs
  var elAnnBar = document.getElementById('ann-toolbar');
  var elAnnUndo = document.getElementById('ann-undo');
  var elAnnRedo = document.getElementById('ann-redo');
  var elAnnTogglePanel = document.getElementById('ann-toggle-panel');
  var elAnnCountBadge = document.getElementById('ann-count-badge');
  var elAnnPanel = document.getElementById('ann-panel');
  var elAnnSaveStatus = document.getElementById('ann-save-status');
  var elCmtCount = document.getElementById('cmt-count');
  var elCmtClear = document.getElementById('cmt-clear');
  var elCmtForm = document.getElementById('cmt-form');
  var elCmtInput = document.getElementById('cmt-input');
  var elCmtList = document.getElementById('cmt-list');
  var elAnnList = document.getElementById('ann-list');
  var elAnnClear = document.getElementById('ann-clear');

  // Chat bar & Handoff refs
  var elVChatTarget = document.getElementById('v-chat-target');
  var elVChatForm = document.getElementById('v-chat-form');
  var elVChatInput = document.getElementById('v-chat-input');
  var elVChatSubmit = document.getElementById('v-chat-submit');

  var elHandoffModal = document.getElementById('handoff-modal');
  var elHoTitle = document.getElementById('ho-title');
  var elHoNote = document.getElementById('ho-note');
  var elHoReceipt = document.getElementById('ho-receipt');
  var elHoBackChat = document.getElementById('ho-back-chat');
  var elHoClose = document.getElementById('ho-close');
  var elHoTtl = document.getElementById('ho-ttl');
  var elHoItems = document.getElementById('ho-items');
  var elHoText = document.getElementById('ho-text');
  var elHoCopy = document.getElementById('ho-copy');
  var elHoCopied = document.getElementById('ho-copied');

  var elBatchModal = document.getElementById('batch-chat-modal');
  var elBcTitle = document.getElementById('bc-title');
  var elBcClose = document.getElementById('bc-close');
  var elBcCount = document.getElementById('bc-count');
  var elBcThumbs = document.getElementById('bc-thumbs');
  var elBcForm = document.getElementById('bc-form');
  var elBcInput = document.getElementById('bc-input');
  var elBcSubmit = document.getElementById('bc-submit');

  // State
  var currentSet = null;
  var originHeaderCtrl = null;
  var setExpired = false;
  var activeKind = 'all';
  var visibleItems = [];
  var activeIdx = -1;
  var blobUrls = new Map();
  var blobPromises = new Map();
  var expiryTimer = null;
  var handoffTtlTimer = null;

  // Multi-select state
  var selectMode = false;
  var selectedIds = new Set();
  var lastSelectedVisibleIdx = -1;

  // Per-item annotation & comment state (normalized [0, 1])
  // annotationsByItem: Map<itemId, Array<{ index, kind, bbox?, points?, note? }>>
  // commentsByItem: Map<itemId, Array<{ id, text, createdAt, updatedAt? }>>
  var annotationsByItem = new Map();
  var commentsByItem = new Map();
  var saveTimers = new Map(); // itemId -> timeout id
  var undoStacks = new Map(); // itemId -> Array<snapshot>
  var redoStacks = new Map(); // itemId -> Array<snapshot>
  var activeTool = 'pan'; // 'pan' | 'rect' | 'point' | 'lasso'
  var annPanelOpen = false;

  // Image transform state
  var imgScale = 1;
  var imgRot = 0;
  var imgTx = 0;
  var imgTy = 0;
  var activeWrapEl = null;
  var activeImgEl = null;
  var activeSvgEl = null;

  // ── Formatting helpers (zero-leak: never reads filename/path) ──────────

  function itemDisplayLabel(item, fallbackIdx) {
    if (item && typeof item.label === 'string' && item.label.trim()) {
      return item.label.trim();
    }
    var n = (item && typeof item.index === 'number' && item.index > 0)
      ? item.index
      : (typeof fallbackIdx === 'number' ? fallbackIdx + 1 : 1);
    return (item && item.kind === 'image' ? 'Image ' : 'Item ') + n;
  }

  function sanitizedDownloadFilename(item, fallbackIdx) {
    var n = (item && typeof item.index === 'number' && item.index > 0)
      ? Math.floor(item.index)
      : (typeof fallbackIdx === 'number' ? fallbackIdx + 1 : 1);
    var num = (n < 10 ? '0' : '') + n;
    var ext = (item && typeof item.ext === 'string' && /^\.[a-z0-9]+$/i.test(item.ext))
      ? item.ext.toLowerCase()
      : '.bin';
    return 'item-' + num + ext;
  }

  function fmtBytes(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function fmtItemMeta(item) {
    var parts = [];
    if (item.kind) parts.push(item.kind);
    if (item.width && item.height) parts.push(item.width + '×' + item.height);
    if (item.size !== undefined) parts.push(fmtBytes(item.size));
    return parts.join(' · ');
  }

  function fmtNorm(v) {
    return (Math.round(v * 1000) / 1000).toString();
  }

  function clamp01(v) {
    if (!isFinite(v)) return 0;
    return Math.max(0, Math.min(1, v));
  }

  function itemApiPath(itemId, download) {
    var base = '/file-preview/sets/' + encodeURIComponent(setId) + '/items/' + encodeURIComponent(itemId);
    return download ? base + '?download=1' : base;
  }

  function findItemById(itemId) {
    if (!currentSet) return null;
    for (var i = 0; i < currentSet.items.length; i++) {
      if (currentSet.items[i].itemId === itemId) return currentSet.items[i];
    }
    return null;
  }

  function kindGlyph(kind) {
    switch (kind) {
      case 'markdown': return 'MD';
      case 'text': return 'TXT';
      case 'pdf': return 'PDF';
      case 'video': return '▶';
      case 'audio': return '♪';
      default: return 'FILE';
    }
  }

  function cloneAnns(list) {
    return (list || []).map(function (a) {
      var copy = { index: a.index, kind: a.kind };
      if (a.bbox) copy.bbox = a.bbox.slice();
      if (a.points) copy.points = a.points.map(function (p) { return [p[0], p[1]]; });
      if (a.note) copy.note = a.note;
      return copy;
    });
  }

  function getAnns(itemId) {
    if (!annotationsByItem.has(itemId)) annotationsByItem.set(itemId, []);
    return annotationsByItem.get(itemId);
  }

  function getComments(itemId) {
    if (!commentsByItem.has(itemId)) commentsByItem.set(itemId, []);
    return commentsByItem.get(itemId);
  }

  function fmtShortTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (!isFinite(d.getTime())) return '';
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function setSaveStatus(state, text) {
    if (!elAnnSaveStatus) return;
    elAnnSaveStatus.hidden = !text;
    elAnnSaveStatus.textContent = text || '';
    elAnnSaveStatus.classList.toggle('saving', state === 'saving');
    elAnnSaveStatus.classList.toggle('error', state === 'error');
  }

  function saveItemComments(itemId) {
    if (!setId || !itemId) return Promise.resolve();
    var existingTimer = saveTimers.get(itemId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      saveTimers.delete(itemId);
    }
    setSaveStatus('saving', 'Saving…');
    var payloadAnns = getAnns(itemId).map(function (a) {
      var out = { index: a.index, kind: a.kind };
      if (a.bbox) out.bbox = a.bbox;
      if (a.points) out.points = a.points;
      if (a.note && a.note.trim()) out.note = a.note.trim();
      return out;
    });
    var payloadComments = getComments(itemId).map(function (c) {
      var out = { text: c.text };
      if (c.id) out.id = c.id;
      if (c.createdAt) out.createdAt = c.createdAt;
      if (c.updatedAt) out.updatedAt = c.updatedAt;
      return out;
    });
    return window.lmui.call('node', '/file-preview/sets/' + encodeURIComponent(setId) + '/comments', {
      method: 'POST',
      body: { itemId: itemId, comments: payloadComments, annotations: payloadAnns },
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok || body.success === false) {
          throw new Error((body.error && body.error.message) || ('HTTP ' + r.status));
        }
        return body.data || body;
      });
    }).then(function (data) {
      if (Array.isArray(data.comments)) commentsByItem.set(itemId, data.comments);
      if (Array.isArray(data.annotations)) annotationsByItem.set(itemId, data.annotations);
      setSaveStatus('saved', 'Saved');
      if (originHeaderCtrl && currentSet && currentSet.origin && currentSet.origin.handoffStatus === 'waiting_for_user') {
        originHeaderCtrl.updateStatus('draft_saved');
      }
      if (activeIdx >= 0 && visibleItems[activeIdx] && visibleItems[activeIdx].itemId === itemId) {
        refreshCommentsUI(itemId);
        renderGalleryBadges();
      }
    }).catch(function () {
      setSaveStatus('error', 'Save failed');
    });
  }

  function scheduleSaveItemComments(itemId) {
    var existingTimer = saveTimers.get(itemId);
    if (existingTimer) clearTimeout(existingTimer);
    setSaveStatus('saving', 'Saving…');
    var t = setTimeout(function () {
      saveTimers.delete(itemId);
      saveItemComments(itemId);
    }, 400);
    saveTimers.set(itemId, t);
  }

  function pushUndo(itemId) {
    if (!undoStacks.has(itemId)) undoStacks.set(itemId, []);
    undoStacks.get(itemId).push(cloneAnns(getAnns(itemId)));
    if (undoStacks.get(itemId).length > 50) undoStacks.get(itemId).shift();
    redoStacks.set(itemId, []);
  }

  function renumberAnns(list) {
    for (var i = 0; i < list.length; i++) list[i].index = i + 1;
  }

  // ── State box ──────────────────────────────────────────────────────────

  function showState(title, msg, opts) {
    opts = opts || {};
    elState.hidden = false;
    elGallery.hidden = true;
    elState.classList.toggle('error', !!opts.error);
    elStateSpin.hidden = !opts.loading;
    elStateTitle.textContent = title;
    elStateMsg.textContent = msg;
  }

  function showGallery() {
    elState.hidden = true;
    elGallery.hidden = false;
  }

  // ── Blob fetching ──────────────────────────────────────────────────────

  function fetchItemBlob(itemId) {
    if (blobUrls.has(itemId)) return Promise.resolve(blobUrls.get(itemId));
    if (blobPromises.has(itemId)) return blobPromises.get(itemId);
    var p = window.lmui.call('node', itemApiPath(itemId, false)).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      blobUrls.set(itemId, url);
      blobPromises.delete(itemId);
      return url;
    }).catch(function (err) {
      blobPromises.delete(itemId);
      throw err;
    });
    blobPromises.set(itemId, p);
    return p;
  }

  function fetchItemText(itemId) {
    return window.lmui.call('node', itemApiPath(itemId, false)).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });
  }

  function revokeAllBlobs() {
    blobUrls.forEach(function (url) { URL.revokeObjectURL(url); });
    blobUrls.clear();
    blobPromises.clear();
  }

  // ── Viewer Registry ────────────────────────────────────────────────────

  var VIEWER_REGISTRY = Object.create(null);

  function registerViewer(kind, def) { VIEWER_REGISTRY[kind] = def; }
  function getViewer(kind) { return VIEWER_REGISTRY[kind] || VIEWER_REGISTRY.other; }

  registerViewer('image', {
    supportsZoom: true,
    supportsAnnotations: true,
    render: function (item, ctx) {
      var wrap = document.createElement('div');
      wrap.className = 'fp-state';
      var sp = document.createElement('div');
      sp.className = 'fp-spinner';
      var h = document.createElement('h2');
      h.textContent = 'Loading image…';
      wrap.appendChild(sp);
      wrap.appendChild(h);
      ctx.container.innerHTML = '';
      ctx.container.appendChild(wrap);

      return fetchItemBlob(item.itemId).then(function (url) {
        if (!ctx.isCurrent()) return;
        var stageWrap = document.createElement('div');
        stageWrap.className = 'fp-img-stage-wrap';

        var img = document.createElement('img');
        img.className = 'fp-v-img';
        img.alt = itemDisplayLabel(item, ctx.index);
        img.src = url;
        img.draggable = false;

        var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'fp-ann-svg');
        svg.setAttribute('viewBox', '0 0 1000 1000');
        svg.setAttribute('preserveAspectRatio', 'none');

        stageWrap.appendChild(img);
        stageWrap.appendChild(svg);
        ctx.container.innerHTML = '';
        ctx.container.appendChild(stageWrap);

        activeWrapEl = stageWrap;
        activeImgEl = img;
        activeSvgEl = svg;
        resetTransform();
        renderAnnotationSvg(item.itemId, null);

        elVDownload.href = url;
        elVDownload.download = sanitizedDownloadFilename(item, ctx.index);
      }).catch(function (err) {
        if (!ctx.isCurrent()) return;
        renderErrorFallback(ctx.container, 'Failed to load image (' + err.message + ')');
      });
    },
  });

  function renderTextLike(item, ctx, kindLabel) {
    var pre = document.createElement('pre');
    pre.className = 'fp-text-pane';
    pre.textContent = 'Loading ' + kindLabel + '…';
    ctx.container.innerHTML = '';
    ctx.container.appendChild(pre);

    return fetchItemText(item.itemId).then(function (text) {
      if (!ctx.isCurrent()) return;
      pre.textContent = text;
      var blob = new Blob([text], { type: item.mime || 'text/plain;charset=utf-8' });
      elVDownload.href = URL.createObjectURL(blob);
      elVDownload.download = sanitizedDownloadFilename(item, ctx.index);
    }).catch(function (err) {
      if (!ctx.isCurrent()) return;
      renderErrorFallback(ctx.container, 'Failed to load ' + kindLabel + ' (' + err.message + ')');
    });
  }

  registerViewer('markdown', {
    supportsZoom: false,
    render: function (item, ctx) { return renderTextLike(item, ctx, 'markdown'); },
  });

  registerViewer('text', {
    supportsZoom: false,
    render: function (item, ctx) { return renderTextLike(item, ctx, 'text file'); },
  });

  registerViewer('other', {
    supportsZoom: false,
    render: function (item, ctx) {
      var box = document.createElement('div');
      box.className = 'fp-fallback';
      var title = document.createElement('h2');
      title.textContent = itemDisplayLabel(item, ctx.index);
      var p = document.createElement('p');
      p.textContent = 'Inline preview for "' + item.kind + '" items is not enabled yet. ' + fmtItemMeta(item);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'v-btn';
      btn.textContent = 'Download item';
      btn.addEventListener('click', function () { triggerBlobDownload(item, ctx.index); });
      box.appendChild(title);
      box.appendChild(p);
      box.appendChild(btn);
      ctx.container.innerHTML = '';
      ctx.container.appendChild(box);
    },
  });

  function renderErrorFallback(container, msg) {
    var box = document.createElement('div');
    box.className = 'fp-fallback';
    var p = document.createElement('p');
    p.textContent = msg;
    box.appendChild(p);
    container.innerHTML = '';
    container.appendChild(box);
  }

  function triggerBlobDownload(item, fallbackIdx) {
    fetchItemBlob(item.itemId).then(function (url) {
      var a = document.createElement('a');
      a.href = url;
      a.download = sanitizedDownloadFilename(item, fallbackIdx);
      document.body.appendChild(a);
      a.click();
      a.remove();
    }).catch(function () {});
  }

  window.assistFilePreview = { registerViewer: registerViewer, getViewer: getViewer };

  // ── Image transform ────────────────────────────────────────────────────

  function applyTransform() {
    if (!activeWrapEl) return;
    activeWrapEl.style.transform =
      'translate(' + imgTx.toFixed(1) + 'px,' + imgTy.toFixed(1) + 'px) ' +
      'scale(' + imgScale.toFixed(3) + ') ' +
      'rotate(' + imgRot + 'deg)';
    elVZoomPct.textContent = Math.round(imgScale * 100) + '%';
  }

  function resetTransform() {
    imgScale = 1; imgRot = 0; imgTx = 0; imgTy = 0;
    applyTransform();
  }

  function zoomBy(factor) {
    if (!activeWrapEl) return;
    imgScale = Math.min(8, Math.max(0.25, imgScale * factor));
    if (imgScale <= 1.01) { imgTx = 0; imgTy = 0; }
    applyTransform();
  }

  function rotate90() {
    if (!activeWrapEl) return;
    imgRot = (imgRot + 90) % 360;
    applyTransform();
  }

  // ── Annotation Rendering & Controls ────────────────────────────────────

  function setTool(tool) {
    activeTool = tool;
    var btns = elAnnBar.querySelectorAll('.ann-tool');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('on', btns[i].getAttribute('data-tool') === tool);
    }
    elVStage.classList.toggle('annotating', tool !== 'pan');
  }

  function svgEl(tag, attrs) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (var k in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, k)) {
        el.setAttribute(k, String(attrs[k]));
      }
    }
    return el;
  }

  function renderAnnotationSvg(itemId, draft) {
    if (!activeSvgEl) return;
    while (activeSvgEl.firstChild) activeSvgEl.removeChild(activeSvgEl.firstChild);

    var list = getAnns(itemId).slice();
    if (draft) list.push(draft);

    for (var i = 0; i < list.length; i++) {
      var ann = list[i];
      var color = ANN_COLORS[(ann.index - 1) % ANN_COLORS.length];
      var bx = 10, by = 10;

      if (ann.kind === 'rect' && ann.bbox) {
        var x = ann.bbox[0] * 1000;
        var y = ann.bbox[1] * 1000;
        var w = ann.bbox[2] * 1000;
        var h = ann.bbox[3] * 1000;
        activeSvgEl.appendChild(svgEl('rect', {
          x: x.toFixed(1), y: y.toFixed(1), width: w.toFixed(1), height: h.toFixed(1),
          fill: color, 'fill-opacity': '0.16', stroke: '#ffffff', 'stroke-width': '4',
          'vector-effect': 'non-scaling-stroke',
        }));
        activeSvgEl.appendChild(svgEl('rect', {
          x: x.toFixed(1), y: y.toFixed(1), width: w.toFixed(1), height: h.toFixed(1),
          fill: 'none', stroke: color, 'stroke-width': '2',
          'vector-effect': 'non-scaling-stroke',
        }));
        bx = x; by = y >= 32 ? y - 28 : y + 4;
      } else if (ann.kind === 'point' && ann.points && ann.points[0]) {
        var cx = ann.points[0][0] * 1000;
        var cy = ann.points[0][1] * 1000;
        activeSvgEl.appendChild(svgEl('circle', {
          cx: cx.toFixed(1), cy: cy.toFixed(1), r: '14',
          fill: 'none', stroke: '#ffffff', 'stroke-width': '3',
          'vector-effect': 'non-scaling-stroke',
        }));
        activeSvgEl.appendChild(svgEl('circle', {
          cx: cx.toFixed(1), cy: cy.toFixed(1), r: '8',
          fill: color, stroke: '#ffffff', 'stroke-width': '1.5',
          'vector-effect': 'non-scaling-stroke',
        }));
        bx = Math.min(950, cx + 16); by = Math.max(4, cy - 14);
      } else if (ann.kind === 'lasso' && ann.points && ann.points.length >= 2) {
        var ptsStr = ann.points.map(function (p) {
          return (p[0] * 1000).toFixed(1) + ',' + (p[1] * 1000).toFixed(1);
        }).join(' ');
        activeSvgEl.appendChild(svgEl('polygon', {
          points: ptsStr, fill: color, 'fill-opacity': '0.16', stroke: '#ffffff',
          'stroke-width': '4', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke',
        }));
        activeSvgEl.appendChild(svgEl('polygon', {
          points: ptsStr, fill: 'none', stroke: color,
          'stroke-width': '2', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke',
        }));
        bx = ann.points[0][0] * 1000;
        by = Math.max(4, ann.points[0][1] * 1000 - 28);
      } else {
        continue;
      }

      if (!draft || i < list.length - 1) {
        var label = '#' + ann.index;
        var bw = Math.max(28, label.length * 14 + 12);
        var delW = 22;
        var totalW = bw + delW;
        var rx = Math.max(2, Math.min(1000 - totalW - 2, bx));
        var ry = Math.max(2, Math.min(970, by));
        var g = svgEl('g', {});
        g.appendChild(svgEl('rect', {
          x: rx.toFixed(1),
          y: ry.toFixed(1),
          width: bw, height: 26, rx: 5, fill: color, stroke: '#fff', 'stroke-width': '1',
        }));
        var t = svgEl('text', {
          x: (rx + bw / 2).toFixed(1),
          y: (ry + 18).toFixed(1),
          fill: '#fff', 'font-size': '16', 'font-weight': '700',
          'font-family': 'sans-serif', 'text-anchor': 'middle',
        });
        t.textContent = label;
        g.appendChild(t);

        // Inline delete button on the selection tag itself
        var delG = svgEl('g', { class: 'fp-ann-badge-del' });
        var delTitle = svgEl('title', {});
        delTitle.textContent = 'Delete selection tag #' + ann.index;
        delG.appendChild(delTitle);
        delG.appendChild(svgEl('rect', {
          x: (rx + bw - 2).toFixed(1),
          y: ry.toFixed(1),
          width: delW + 2, height: 26, rx: 5, fill: 'rgba(14,16,20,0.88)', stroke: '#fff', 'stroke-width': '1',
        }));
        var dt = svgEl('text', {
          x: (rx + bw + delW / 2).toFixed(1),
          y: (ry + 18).toFixed(1),
          fill: '#fff', 'font-size': '15', 'font-weight': '700',
          'font-family': 'sans-serif', 'text-anchor': 'middle',
        });
        dt.textContent = '×';
        delG.appendChild(dt);
        (function (annIdx) {
          delG.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); });
          delG.addEventListener('click', function (ev) {
            ev.stopPropagation();
            var annsList = getAnns(itemId);
            if (annIdx < 0 || annIdx >= annsList.length) return;
            pushUndo(itemId);
            annsList.splice(annIdx, 1);
            renumberAnns(annsList);
            renderAnnotationSvg(itemId, null);
            refreshAnnotationUI(itemId);
            renderGalleryBadges();
            saveItemComments(itemId);
          });
        })(i);
        g.appendChild(delG);

        activeSvgEl.appendChild(g);
      }
    }
  }

  function refreshCommentsUI(itemId) {
    var cmts = getComments(itemId);
    var anns = getAnns(itemId);
    var total = cmts.length + anns.length;
    elAnnCountBadge.textContent = String(total);
    elAnnTogglePanel.classList.toggle('on', annPanelOpen || total > 0);
    if (elCmtCount) elCmtCount.textContent = String(cmts.length);
    if (elCmtClear) elCmtClear.hidden = cmts.length === 0;
    if (!elCmtList) return;
    elCmtList.innerHTML = '';
    if (cmts.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'fp-ann-empty';
      empty.textContent = 'No comments yet. Add one above to save with this photo.';
      elCmtList.appendChild(empty);
      return;
    }
    cmts.forEach(function (cmt, idx) {
      var card = document.createElement('div');
      card.className = 'fp-cmt-item';

      var txt = document.createElement('div');
      txt.className = 'fp-cmt-text';
      txt.textContent = cmt.text;

      var meta = document.createElement('div');
      meta.className = 'fp-cmt-meta';
      var ts = document.createElement('span');
      ts.textContent = fmtShortTime(cmt.createdAt);

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'fp-ann-del';
      del.title = 'Delete comment';
      del.textContent = '✕';
      del.addEventListener('click', function () {
        cmts.splice(idx, 1);
        refreshCommentsUI(itemId);
        updateViewerChatTarget();
        renderGalleryBadges();
        saveItemComments(itemId);
      });

      meta.appendChild(ts);
      meta.appendChild(del);
      card.appendChild(txt);
      card.appendChild(meta);
      elCmtList.appendChild(card);
    });
  }

  function refreshAnnotationUI(itemId) {
    var list = getAnns(itemId);
    refreshCommentsUI(itemId);
    elAnnUndo.disabled = !(undoStacks.get(itemId) && undoStacks.get(itemId).length > 0);
    elAnnRedo.disabled = !(redoStacks.get(itemId) && redoStacks.get(itemId).length > 0);

    elAnnList.innerHTML = '';
    if (list.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'fp-ann-empty';
      empty.textContent = 'Select Rect, Point, or Lasso above and draw on the image.';
      elAnnList.appendChild(empty);
    } else {
      list.forEach(function (ann, idx) {
        var color = ANN_COLORS[(ann.index - 1) % ANN_COLORS.length];
        var card = document.createElement('div');
        card.className = 'fp-ann-item';

        var head = document.createElement('div');
        head.className = 'fp-ann-item-head';
        var chip = document.createElement('span');
        chip.className = 'fp-ann-chip';
        var sw = document.createElement('span');
        sw.className = 'fp-ann-swatch';
        sw.style.background = color;
        chip.appendChild(sw);
        chip.appendChild(document.createTextNode('#' + ann.index + ' ' + ann.kind));

        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'fp-ann-del';
        del.title = 'Delete annotation';
        del.textContent = '✕';
        del.addEventListener('click', function () {
          pushUndo(itemId);
          list.splice(idx, 1);
          renumberAnns(list);
          renderAnnotationSvg(itemId, null);
          refreshAnnotationUI(itemId);
          renderGalleryBadges();
          saveItemComments(itemId);
        });

        head.appendChild(chip);
        head.appendChild(del);

        var coords = document.createElement('div');
        coords.className = 'fp-ann-coords';
        if (ann.kind === 'rect' && ann.bbox) {
          coords.textContent = 'bbox [' + ann.bbox.map(fmtNorm).join(', ') + ']';
        } else if (ann.kind === 'point' && ann.points && ann.points[0]) {
          coords.textContent = 'pt [' + fmtNorm(ann.points[0][0]) + ', ' + fmtNorm(ann.points[0][1]) + ']';
        } else if (ann.kind === 'lasso' && ann.points) {
          coords.textContent = 'lasso ' + ann.points.length + ' pts';
        }

        var note = document.createElement('input');
        note.type = 'text';
        note.className = 'fp-ann-note';
        note.placeholder = 'Optional note for #' + ann.index + '…';
        note.value = ann.note || '';
        note.maxLength = 1000;
        note.addEventListener('input', function () {
          ann.note = note.value;
          scheduleSaveItemComments(itemId);
        });

        card.appendChild(head);
        card.appendChild(coords);
        card.appendChild(note);
        elAnnList.appendChild(card);
      });
    }

    updateViewerChatTarget();
  }

  function updateViewerChatTarget() {
    if (activeIdx < 0 || !visibleItems[activeIdx]) {
      elVChatTarget.textContent = '';
      return;
    }
    var item = visibleItems[activeIdx];
    var count = getAnns(item.itemId).length;
    var cmtCount = getComments(item.itemId).length;
    var label = itemDisplayLabel(item, activeIdx);
    var parts = [label];
    if (cmtCount > 0) parts.push(cmtCount + ' comment' + (cmtCount === 1 ? '' : 's'));
    if (count > 0) parts.push(count + ' region' + (count === 1 ? '' : 's'));
    elVChatTarget.textContent = parts.join(' · ');
  }

  function clientToNormalized(clientX, clientY) {
    if (!activeImgEl) return null;
    var rect = activeImgEl.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    // Account for 90/270 deg rotation when mapping screen coords back to unrotated image coords
    var cx = rect.left + rect.width / 2;
    var cy = rect.top + rect.height / 2;
    var dx = clientX - cx;
    var dy = clientY - cy;
    var rad = (-imgRot * Math.PI) / 180;
    var rx = dx * Math.cos(rad) - dy * Math.sin(rad);
    var ry = dx * Math.sin(rad) + dy * Math.cos(rad);
    var uw = activeImgEl.offsetWidth * imgScale;
    var uh = activeImgEl.offsetHeight * imgScale;
    if (uw <= 0 || uh <= 0) return null;
    return [clamp01(rx / uw + 0.5), clamp01(ry / uh + 0.5)];
  }

  // ── Viewer modal ───────────────────────────────────────────────────────

  var renderToken = 0;

  function setZoomControlsVisible(show) {
    elVZoomOut.hidden = !show;
    elVZoomIn.hidden = !show;
    elVZoomPct.hidden = !show;
    elVFit.hidden = !show;
    elVRotate.hidden = !show;
  }

  function openViewer(idx) {
    if (idx < 0 || idx >= visibleItems.length) return;
    activeIdx = idx;
    var item = visibleItems[idx];
    var myToken = ++renderToken;
    activeImgEl = null;
    activeWrapEl = null;
    activeSvgEl = null;

    elViewer.hidden = false;
    elVIndex.textContent = (idx + 1) + ' / ' + visibleItems.length;
    elVName.textContent = itemDisplayLabel(item, idx);
    elVMeta.textContent = fmtItemMeta(item);
    elVPrev.disabled = idx === 0;
    elVNext.disabled = idx === visibleItems.length - 1;
    elVDownload.href = '#';
    elVDownload.download = sanitizedDownloadFilename(item, idx);

    var viewer = getViewer(item.kind);
    setZoomControlsVisible(!!viewer.supportsZoom);
    elAnnBar.hidden = !viewer.supportsAnnotations;
    if (!viewer.supportsAnnotations) {
      elAnnPanel.hidden = true;
      setTool('pan');
    } else {
      if (!annPanelOpen && window.innerWidth >= 820 && (getComments(item.itemId).length > 0 || getAnns(item.itemId).length > 0)) {
        annPanelOpen = true;
      }
      elAnnPanel.hidden = !annPanelOpen;
      refreshAnnotationUI(item.itemId);
    }

    resetTransform();
    updateViewerChatTarget();

    viewer.render(item, {
      index: idx,
      container: elVContent,
      isCurrent: function () { return renderToken === myToken; },
    });

    var stripBtns = elVStrip.querySelectorAll('.fp-strip-btn');
    for (var i = 0; i < stripBtns.length; i++) {
      var isOn = i === idx;
      stripBtns[i].classList.toggle('on', isOn);
      if (isOn && stripBtns[i].scrollIntoView) {
        stripBtns[i].scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      }
    }
  }

  function closeViewer() {
    elViewer.hidden = true;
    activeIdx = -1;
    activeImgEl = null;
    activeWrapEl = null;
    activeSvgEl = null;
    renderToken++;
    elVContent.innerHTML = '';
    setTool('pan');
    renderGalleryBadges();
  }

  function stepViewer(delta) {
    if (activeIdx < 0) return;
    var next = activeIdx + delta;
    if (next >= 0 && next < visibleItems.length) openViewer(next);
  }

  // ── Multi-select & Floating Tray ───────────────────────────────────────

  function toggleSelectMode(force) {
    selectMode = typeof force === 'boolean' ? force : !selectMode;
    document.body.classList.toggle('select-mode', selectMode);
    elSelectModeBtn.classList.toggle('on', selectMode);
    elSelectModeBtn.textContent = selectMode ? 'Done' : 'Select';
  }

  function updateTray() {
    var count = selectedIds.size;
    elTray.hidden = count === 0;
    if (count === 0) return;
    elTrayCount.textContent = count + ' selected';
    elTrayCompare.disabled = count < 2;
    elTrayThumbs.innerHTML = '';

    selectedIds.forEach(function (id) {
      var it = findItemById(id);
      if (!it) return;
      var box = document.createElement('div');
      box.className = 'fp-tray-thumb';
      if (it.kind === 'image' && blobUrls.has(id)) {
        var img = document.createElement('img');
        img.src = blobUrls.get(id);
        img.alt = itemDisplayLabel(it);
        box.appendChild(img);
      }
      var rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.title = 'Remove from selection';
      rm.addEventListener('click', function (e) {
        e.stopPropagation();
        selectedIds.delete(id);
        syncCardSelectionClasses();
        updateTray();
      });
      box.appendChild(rm);
      elTrayThumbs.appendChild(box);
    });
  }

  function syncCardSelectionClasses() {
    var cards = elGallery.querySelectorAll('.fp-card');
    for (var i = 0; i < cards.length; i++) {
      var id = cards[i].getAttribute('data-item-id');
      cards[i].classList.toggle('selected', selectedIds.has(id));
    }
  }

  function handleSelectToggle(idx, item, shiftKey) {
    if (shiftKey && lastSelectedVisibleIdx >= 0) {
      var lo = Math.min(lastSelectedVisibleIdx, idx);
      var hi = Math.max(lastSelectedVisibleIdx, idx);
      for (var i = lo; i <= hi; i++) {
        if (visibleItems[i]) selectedIds.add(visibleItems[i].itemId);
      }
    } else if (selectedIds.has(item.itemId)) {
      selectedIds.delete(item.itemId);
    } else {
      selectedIds.add(item.itemId);
    }
    lastSelectedVisibleIdx = idx;
    syncCardSelectionClasses();
    updateTray();
  }

  function openCompareModal() {
    var ids = Array.from(selectedIds);
    if (ids.length < 2) return;
    elCmpCount.textContent = ids.length + ' items';
    elCmpGrid.innerHTML = '';
    ids.forEach(function (id) {
      var it = findItemById(id);
      if (!it) return;
      var cell = document.createElement('div');
      cell.className = 'fp-cmp-cell';
      var head = document.createElement('div');
      head.className = 'fp-cmp-cell-head';
      head.textContent = itemDisplayLabel(it);
      var body = document.createElement('div');
      body.className = 'fp-cmp-cell-body';
      if (it.kind === 'image') {
        var img = document.createElement('img');
        img.alt = itemDisplayLabel(it);
        body.appendChild(img);
        fetchItemBlob(id).then(function (u) { img.src = u; }).catch(function () {});
      } else {
        body.textContent = kindGlyph(it.kind);
      }
      cell.appendChild(head);
      cell.appendChild(body);
      elCmpGrid.appendChild(cell);
    });
    elCompare.hidden = false;
  }

  function openBatchChatModal() {
    var ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    elBcCount.textContent = ids.length + ' item' + (ids.length === 1 ? '' : 's');
    elBcThumbs.innerHTML = '';
    ids.forEach(function (id) {
      var it = findItemById(id);
      if (!it) return;
      var box = document.createElement('div');
      box.className = 'fp-tray-thumb';
      if (it.kind === 'image' && blobUrls.has(id)) {
        var img = document.createElement('img');
        img.src = blobUrls.get(id);
        img.alt = itemDisplayLabel(it);
        box.appendChild(img);
      }
      elBcThumbs.appendChild(box);
    });
    elBatchModal.hidden = false;
    elBcInput.focus();
  }

  // ── Origin provenance & lifecycle UI (lmui-kit) ───────────────────────

  function getKit() {
    return window.lmuiKit || null;
  }

  function syncOriginUI(set) {
    var kit = getKit();
    if (originHeaderCtrl) {
      originHeaderCtrl.destroy();
      originHeaderCtrl = null;
    }
    var origin = set && set.origin ? set.origin : null;
    if (kit && origin && elOriginBar) {
      originHeaderCtrl = kit.renderConversationHeader(elOriginBar, origin, {
        expiresAt: set.expiresAt,
      });
      if (elReceiptBanner) {
        if (origin.handoffStatus === 'consumed_by_ai' || origin.handoffStatus === 'expired') {
          kit.renderReceiptBanner(elReceiptBanner, origin.handoffStatus, origin);
        } else {
          elReceiptBanner.hidden = true;
        }
      }
      if (elBcTitle) {
        elBcTitle.textContent = 'Send Selected to ' + kit.formatHandoffTarget(origin);
      }
    } else {
      if (elOriginBar) elOriginBar.hidden = true;
      if (elReceiptBanner) elReceiptBanner.hidden = true;
      if (elBcTitle) elBcTitle.textContent = 'Send Selected to AI';
    }
  }

  // ── Handoff API submission & modal ─────────────────────────────────────

  function submitHandoff(prompt, itemIds, submitBtn) {
    if (!setId || !itemIds.length || setExpired) return;
    var payloadItems = itemIds.map(function (id) {
      var anns = getAnns(id).map(function (a) {
        var out = { index: a.index, kind: a.kind };
        if (a.bbox) out.bbox = a.bbox;
        if (a.points) out.points = a.points;
        if (a.note && a.note.trim()) out.note = a.note.trim();
        return out;
      });
      var cmts = getComments(id).map(function (c) {
        var out = { text: c.text };
        if (c.id) out.id = c.id;
        if (c.createdAt) out.createdAt = c.createdAt;
        if (c.updatedAt) out.updatedAt = c.updatedAt;
        return out;
      });
      var entry = { itemId: id };
      if (anns.length > 0) entry.annotations = anns;
      if (cmts.length > 0) entry.comments = cmts;
      return entry;
    });

    var origLabel = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Minting…';

    window.lmui.call('node', '/file-preview/sets/' + encodeURIComponent(setId) + '/handoff', {
      method: 'POST',
      body: { prompt: prompt || '', items: payloadItems },
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok || body.success === false) {
          throw new Error((body.error && body.error.message) || ('HTTP ' + r.status));
        }
        return body.data || body;
      });
    }).then(function (data) {
      elBatchModal.hidden = true;
      if (currentSet && currentSet.origin) {
        currentSet.origin.handoffStatus = 'handoff_ready';
      }
      if (originHeaderCtrl) {
        originHeaderCtrl.updateStatus('handoff_ready');
      }
      showHandoffModal(data);
    }).catch(function (err) {
      alert('Failed to create handoff code: ' + (err.message || 'Unknown error'));
    }).finally(function () {
      if (!setExpired) submitBtn.disabled = false;
      submitBtn.textContent = origLabel;
    });
  }

  function showHandoffModal(data) {
    var kit = getKit();
    var origin = currentSet && currentSet.origin ? currentSet.origin : null;

    if (elHoTitle) {
      elHoTitle.textContent = kit && origin ? kit.formatHandoffHeading(origin) : 'AI Handoff Ready';
    }
    if (elHoNote) {
      elHoNote.textContent = kit && origin
        ? 'Paste this into ' + kit.formatHandoffTarget(origin) + '. The one-time code contains zero filenames or paths.'
        : 'Paste this into your AI chat (Gemini / Antigravity / Claude). The code works once and contains zero filenames or paths.';
    }
    if (elHoBackChat) {
      var backHref = kit && origin ? kit.safeReturnUrl(origin.returnUrl) : '';
      if (backHref) {
        elHoBackChat.href = backHref;
        elHoBackChat.hidden = false;
      } else {
        elHoBackChat.hidden = true;
      }
    }
    if (elHoReceipt) elHoReceipt.hidden = true;
    elHoCopy.disabled = false;

    elHoText.value = data.handoffText || '';
    elHoItems.textContent = data.itemCount + ' item' + (data.itemCount === 1 ? '' : 's');
    elHoCopied.hidden = true;
    elHandoffModal.hidden = false;

    if (handoffTtlTimer) clearInterval(handoffTtlTimer);
    var expMs = Date.parse(data.expiresAt);
    function tick() {
      var left = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
      if (left <= 0) {
        elHoTtl.textContent = 'Expired';
        elHoCopy.disabled = true;
        if (kit && elHoReceipt) {
          kit.renderReceiptBanner(elHoReceipt, 'expired', origin, {
            detail: 'This one-time handoff code expired before being consumed. Close this dialog and create a fresh handoff.',
          });
        }
        clearInterval(handoffTtlTimer);
        handoffTtlTimer = null;
        return;
      }
      var m = Math.floor(left / 60);
      var s = left % 60;
      elHoTtl.textContent = 'Expires in ' + m + 'm ' + (s < 10 ? '0' : '') + s + 's';
    }
    if (isFinite(expMs)) {
      tick();
      handoffTtlTimer = setInterval(tick, 1000);
    } else {
      elHoTtl.textContent = '10m TTL';
    }
  }

  function copyHandoffText() {
    var txt = elHoText.value;
    if (!txt) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () {
        elHoCopied.hidden = false;
      }).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
    function fallbackCopy() {
      elHoText.focus();
      elHoText.select();
      try { document.execCommand('copy'); elHoCopied.hidden = false; } catch (e) {}
    }
  }

  // ── Gallery & filters ──────────────────────────────────────────────────

  function renderGalleryBadges() {
    var cards = elGallery.querySelectorAll('.fp-card');
    for (var i = 0; i < cards.length; i++) {
      var id = cards[i].getAttribute('data-item-id');
      var wrap = cards[i].querySelector('.fp-thumb-wrap');
      if (!wrap) continue;
      var existing = wrap.querySelector('.fp-ann-dot');
      var annCount = getAnns(id).length;
      var cmtCount = getComments(id).length;
      var badgeParts = [];
      if (cmtCount > 0) badgeParts.push(cmtCount + ' cmt');
      if (annCount > 0) badgeParts.push(annCount + ' ann');
      if (badgeParts.length > 0) {
        if (!existing) {
          existing = document.createElement('span');
          existing.className = 'fp-ann-dot';
          wrap.appendChild(existing);
        }
        existing.textContent = badgeParts.join(' · ');
      } else if (existing) {
        existing.remove();
      }
    }
  }

  function buildFilters(set) {
    var kinds = Object.keys(set.kinds || {});
    if (kinds.length <= 1) { elFilters.hidden = true; return; }
    elFilters.hidden = false;
    elFilters.innerHTML = '';
    ['all'].concat(kinds.sort()).forEach(function (k) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-btn' + (activeKind === k ? ' on' : '');
      var count = k === 'all' ? set.count : set.kinds[k];
      btn.textContent = k + ' (' + count + ')';
      btn.addEventListener('click', function () {
        activeKind = k;
        buildFilters(set);
        renderGallery();
      });
      elFilters.appendChild(btn);
    });
  }

  function renderFilmstrip() {
    elVStrip.innerHTML = '';
    elVStrip.hidden = visibleItems.length <= 1;
    visibleItems.forEach(function (item, idx) {
      var label = itemDisplayLabel(item, idx);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fp-strip-btn' + (idx === activeIdx ? ' on' : '');
      btn.title = label;
      if (item.kind === 'image') {
        var img = document.createElement('img');
        img.alt = label;
        btn.appendChild(img);
        if (blobUrls.has(item.itemId)) img.src = blobUrls.get(item.itemId);
        else fetchItemBlob(item.itemId).then(function (u) { img.src = u; }).catch(function () {});
      } else {
        btn.textContent = kindGlyph(item.kind);
      }
      btn.addEventListener('click', function () { openViewer(idx); });
      elVStrip.appendChild(btn);
    });
  }

  function renderGallery() {
    if (!currentSet) return;
    visibleItems = currentSet.items.filter(function (it) {
      return activeKind === 'all' || it.kind === activeKind;
    });
    elGallery.innerHTML = '';
    if (visibleItems.length === 0) {
      showState('No matching items', 'Adjust the filter above to see items in this set.');
      return;
    }
    showGallery();

    visibleItems.forEach(function (item, idx) {
      var label = itemDisplayLabel(item, idx);
      var card = document.createElement('div');
      card.className = 'fp-card' + (selectedIds.has(item.itemId) ? ' selected' : '');
      card.setAttribute('data-item-id', item.itemId);
      card.tabIndex = 0;
      card.setAttribute('role', 'button');

      var check = document.createElement('button');
      check.type = 'button';
      check.className = 'fp-check';
      check.setAttribute('aria-label', 'Select ' + label);
      check.textContent = '✓';
      check.addEventListener('click', function (e) {
        e.stopPropagation();
        handleSelectToggle(idx, item, e.shiftKey);
      });

      var wrap = document.createElement('div');
      wrap.className = 'fp-thumb-wrap';

      if (item.kind === 'image') {
        var img = document.createElement('img');
        img.alt = label;
        img.loading = 'lazy';
        wrap.appendChild(img);
        fetchItemBlob(item.itemId).then(function (url) { img.src = url; }).catch(function () {
          wrap.innerHTML = '';
          var g = document.createElement('span');
          g.className = 'fp-glyph';
          g.textContent = 'ERR';
          wrap.appendChild(g);
        });
      } else {
        var glyph = document.createElement('span');
        glyph.className = 'fp-glyph';
        glyph.textContent = kindGlyph(item.kind);
        wrap.appendChild(glyph);
      }

      var badge = document.createElement('span');
      badge.className = 'fp-kind-badge';
      badge.textContent = item.kind;
      wrap.appendChild(badge);

      var body = document.createElement('div');
      body.className = 'fp-card-body';
      var nameEl = document.createElement('div');
      nameEl.className = 'fp-card-name';
      nameEl.textContent = label;
      nameEl.title = label;
      var sub = document.createElement('div');
      sub.className = 'fp-card-sub';
      sub.textContent = fmtItemMeta(item);
      body.appendChild(nameEl);
      body.appendChild(sub);

      card.appendChild(check);
      card.appendChild(wrap);
      card.appendChild(body);

      // Long-press entry into Select mode (iPad/Mobile)
      var lpTimer = null;
      var lpFired = false;
      card.addEventListener('pointerdown', function (e) {
        if (e.target === check || e.pointerType !== 'touch') return;
        lpFired = false;
        lpTimer = setTimeout(function () {
          lpFired = true;
          toggleSelectMode(true);
          selectedIds.add(item.itemId);
          lastSelectedVisibleIdx = idx;
          syncCardSelectionClasses();
          updateTray();
        }, 480);
      });
      function cancelLp() { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } }
      card.addEventListener('pointerup', cancelLp);
      card.addEventListener('pointercancel', cancelLp);
      card.addEventListener('pointermove', cancelLp);

      card.addEventListener('click', function (e) {
        if (lpFired) { lpFired = false; return; }
        if (selectMode || e.ctrlKey || e.metaKey || e.shiftKey) {
          handleSelectToggle(idx, item, e.shiftKey);
        } else {
          openViewer(idx);
        }
      });

      elGallery.appendChild(card);
    });

    renderGalleryBadges();
    renderFilmstrip();
  }

  function startExpiryCountdown(expiresAtIso) {
    if (expiryTimer) clearInterval(expiryTimer);
    var expMs = Date.parse(expiresAtIso);
    if (!isFinite(expMs)) { elExpiry.hidden = true; return; }
    elExpiry.hidden = false;
    setExpired = false;
    var kit = getKit();
    var guardedBtns = [elVChatSubmit, elBcSubmit, elTraySend, elCmpSend];
    function tick() {
      var ttl = kit
        ? kit.computeTtlState(expiresAtIso)
        : (function () {
            var left = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
            return {
              remainingSec: left,
              expired: left <= 0,
              warning: left > 0 && left <= 300,
              label: left <= 0 ? 'Expired' : (Math.floor(left / 60) + 'm ' + ((left % 60) < 10 ? '0' : '') + (left % 60) + 's left'),
            };
          })();

      elExpiry.classList.toggle('warn', !!ttl.warning && !ttl.expired);
      elExpiry.classList.toggle('expired', !!ttl.expired);
      if (originHeaderCtrl) originHeaderCtrl.updateTtl(expiresAtIso);
      if (kit) kit.applyExpiryGuard(guardedBtns, ttl);

      if (ttl.expired) {
        setExpired = true;
        elExpiry.textContent = 'Expired';
        if (kit && elReceiptBanner) {
          kit.renderReceiptBanner(elReceiptBanner, 'expired', currentSet && currentSet.origin);
        }
        clearInterval(expiryTimer);
        expiryTimer = null;
        return;
      }
      elExpiry.textContent = 'Expires in ' + ttl.label.replace(/\s+left$/, '');
    }
    tick();
    expiryTimer = setInterval(tick, 1000);
  }

  // ── Load preview set ───────────────────────────────────────────────────

  function loadSet() {
    if (!setId) {
      showState(
        'No preview set selected',
        'Open a link generated by the preview_files MCP tool (includes ?set=fp_…).',
      );
      return;
    }
    showState('Loading preview set…', 'Fetching selected items from the node.', { loading: true });

    window.lmui.call('node', '/file-preview/sets/' + encodeURIComponent(setId))
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (!r.ok || body.success === false) {
            var err = new Error((body.error && body.error.message) || ('HTTP ' + r.status));
            err.status = r.status;
            throw err;
          }
          return body.data || body;
        });
      })
      .then(function (set) {
        revokeAllBlobs();
        currentSet = set;
        // Hydrate persisted comments & annotations from set.items
        if (Array.isArray(set.items)) {
          set.items.forEach(function (it) {
            if (!it || !it.itemId) return;
            if (Array.isArray(it.comments)) {
              commentsByItem.set(it.itemId, it.comments.slice());
            } else if (!commentsByItem.has(it.itemId)) {
              commentsByItem.set(it.itemId, []);
            }
            if (Array.isArray(it.annotations)) {
              annotationsByItem.set(it.itemId, cloneAnns(it.annotations));
            } else if (!annotationsByItem.has(it.itemId)) {
              annotationsByItem.set(it.itemId, []);
            }
          });
        }
        elTitle.textContent = set.title || 'File Preview';
        elMeta.hidden = false;
        elMeta.textContent = set.count + ' item' + (set.count === 1 ? '' : 's');
        syncOriginUI(set);
        startExpiryCountdown(set.expiresAt);
        buildFilters(set);
        renderGallery();
      })
      .catch(function (err) {
        if (err.status === 404) {
          showState('Preview expired or not found', 'This temporary preview link has expired or been removed.', { error: true });
        } else {
          showState('Unable to load preview', err.message || 'Unknown error', { error: true });
        }
      });
  }

  // ── Events ─────────────────────────────────────────────────────────────

  elRefresh.addEventListener('click', loadSet);
  elSelectModeBtn.addEventListener('click', function () { toggleSelectMode(); });
  elTrayClear.addEventListener('click', function () {
    selectedIds.clear();
    syncCardSelectionClasses();
    updateTray();
  });
  elTrayCompare.addEventListener('click', openCompareModal);
  elTraySend.addEventListener('click', openBatchChatModal);
  elCmpClose.addEventListener('click', function () { elCompare.hidden = true; });
  elCmpSend.addEventListener('click', function () { elCompare.hidden = true; openBatchChatModal(); });

  elVClose.addEventListener('click', closeViewer);
  elVPrev.addEventListener('click', function () { stepViewer(-1); });
  elVNext.addEventListener('click', function () { stepViewer(1); });
  elVZoomIn.addEventListener('click', function () { zoomBy(1.25); });
  elVZoomOut.addEventListener('click', function () { zoomBy(0.8); });
  elVFit.addEventListener('click', resetTransform);
  elVRotate.addEventListener('click', rotate90);

  elVDownload.addEventListener('click', function (e) {
    if (elVDownload.getAttribute('href') === '#' && activeIdx >= 0) {
      e.preventDefault();
      triggerBlobDownload(visibleItems[activeIdx], activeIdx);
    }
  });

  // Annotation toolbar buttons
  var toolBtns = elAnnBar.querySelectorAll('.ann-tool');
  for (var ti = 0; ti < toolBtns.length; ti++) {
    toolBtns[ti].addEventListener('click', function () {
      setTool(this.getAttribute('data-tool'));
    });
  }

  elAnnTogglePanel.addEventListener('click', function () {
    annPanelOpen = !annPanelOpen;
    elAnnPanel.hidden = !annPanelOpen;
    if (annPanelOpen && activeIdx >= 0 && visibleItems[activeIdx]) {
      refreshAnnotationUI(visibleItems[activeIdx].itemId);
    }
  });

  if (elCmtForm) {
    elCmtForm.addEventListener('submit', function (e) {
      e.preventDefault();
      if (activeIdx < 0 || !visibleItems[activeIdx]) return;
      var text = elCmtInput ? elCmtInput.value.trim() : '';
      if (!text) return;
      var itemId = visibleItems[activeIdx].itemId;
      var cmts = getComments(itemId);
      cmts.push({
        id: 'cmt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        text: text,
        createdAt: new Date().toISOString(),
      });
      if (elCmtInput) elCmtInput.value = '';
      refreshCommentsUI(itemId);
      updateViewerChatTarget();
      renderGalleryBadges();
      saveItemComments(itemId);
    });
  }

  if (elCmtClear) {
    elCmtClear.addEventListener('click', function () {
      if (activeIdx < 0 || !visibleItems[activeIdx]) return;
      var itemId = visibleItems[activeIdx].itemId;
      if (getComments(itemId).length === 0) return;
      commentsByItem.set(itemId, []);
      refreshCommentsUI(itemId);
      updateViewerChatTarget();
      renderGalleryBadges();
      saveItemComments(itemId);
    });
  }

  elAnnUndo.addEventListener('click', function () {
    if (activeIdx < 0) return;
    var itemId = visibleItems[activeIdx].itemId;
    var stack = undoStacks.get(itemId);
    if (!stack || stack.length === 0) return;
    if (!redoStacks.has(itemId)) redoStacks.set(itemId, []);
    redoStacks.get(itemId).push(cloneAnns(getAnns(itemId)));
    annotationsByItem.set(itemId, stack.pop());
    renderAnnotationSvg(itemId, null);
    refreshAnnotationUI(itemId);
    renderGalleryBadges();
    saveItemComments(itemId);
  });

  elAnnRedo.addEventListener('click', function () {
    if (activeIdx < 0) return;
    var itemId = visibleItems[activeIdx].itemId;
    var stack = redoStacks.get(itemId);
    if (!stack || stack.length === 0) return;
    if (!undoStacks.has(itemId)) undoStacks.set(itemId, []);
    undoStacks.get(itemId).push(cloneAnns(getAnns(itemId)));
    annotationsByItem.set(itemId, stack.pop());
    renderAnnotationSvg(itemId, null);
    refreshAnnotationUI(itemId);
    renderGalleryBadges();
    saveItemComments(itemId);
  });

  elAnnClear.addEventListener('click', function () {
    if (activeIdx < 0) return;
    var itemId = visibleItems[activeIdx].itemId;
    var list = getAnns(itemId);
    if (list.length === 0) return;
    pushUndo(itemId);
    annotationsByItem.set(itemId, []);
    renderAnnotationSvg(itemId, null);
    refreshAnnotationUI(itemId);
    renderGalleryBadges();
    saveItemComments(itemId);
  });

  // In-image chat submit
  elVChatForm.addEventListener('submit', function (e) {
    e.preventDefault();
    if (activeIdx < 0 || !visibleItems[activeIdx]) return;
    var itemId = visibleItems[activeIdx].itemId;
    submitHandoff(elVChatInput.value.trim(), [itemId], elVChatSubmit);
  });

  // Batch chat submit
  elBcForm.addEventListener('submit', function (e) {
    e.preventDefault();
    submitHandoff(elBcInput.value.trim(), Array.from(selectedIds), elBcSubmit);
  });

  elBcClose.addEventListener('click', function () { elBatchModal.hidden = true; });
  elHoClose.addEventListener('click', function () {
    elHandoffModal.hidden = true;
    if (handoffTtlTimer) { clearInterval(handoffTtlTimer); handoffTtlTimer = null; }
  });
  elHoCopy.addEventListener('click', copyHandoffText);

  // Keyboard shortcuts
  window.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (e.key === 'Escape') {
        e.target.blur();
      }
      return;
    }
    if (!elHandoffModal.hidden && e.key === 'Escape') { elHoClose.click(); return; }
    if (!elBatchModal.hidden && e.key === 'Escape') { elBcClose.click(); return; }
    if (!elCompare.hidden && e.key === 'Escape') { elCmpClose.click(); return; }
    if (elViewer.hidden) return;
    if (e.key === 'Escape') closeViewer();
    else if (e.key === 'ArrowLeft') stepViewer(-1);
    else if (e.key === 'ArrowRight') stepViewer(1);
    else if (e.key === '+' || e.key === '=') zoomBy(1.25);
    else if (e.key === '-') zoomBy(0.8);
    else if (e.key === '0') resetTransform();
    else if (e.key === 'r' || e.key === 'R') rotate90();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) elAnnRedo.click();
      else elAnnUndo.click();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      elAnnRedo.click();
    } else if (!elAnnBar.hidden) {
      if (e.key.toLowerCase() === 'v') setTool('pan');
      else if (e.key.toLowerCase() === 'b') setTool('rect');
      else if (e.key.toLowerCase() === 'p') setTool('point');
      else if (e.key.toLowerCase() === 'l') setTool('lasso');
    }
  });

  // Wheel zoom on desktop
  elVStage.addEventListener('wheel', function (e) {
    if (!activeWrapEl) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.12 : 0.89);
  }, { passive: false });

  // Non-conflicting pointer gestures:
  //   - 2 pointers ALWAYS pinch-zoom & pan (even in annotation mode!)
  //   - 1 pointer in 'pan' mode = drag-pan / swipe / double-tap zoom
  //   - 1 pointer in 'rect'/'point'/'lasso' mode = draw normalized annotation
  var ptrs = new Map();
  var dragStart = null;
  var drawState = null; // { itemId, tool, startPt, points, draft }
  var pinchStartDist = 0;
  var pinchStartScale = 1;
  var lastTapTime = 0;

  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  elVStage.addEventListener('pointerdown', function (e) {
    if (e.target.closest('button') || e.target.closest('.fp-text-pane') || e.target.closest('.fp-ann-badge-del')) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (ptrs.size === 2) {
      // Switch immediately to 2-finger pinch-zoom & cancel any in-progress 1-finger draw
      if (drawState && activeIdx >= 0) {
        renderAnnotationSvg(drawState.itemId, null);
        drawState = null;
      }
      var arr = Array.from(ptrs.values());
      pinchStartDist = dist(arr[0], arr[1]);
      pinchStartScale = imgScale;
      dragStart = null;
      return;
    }

    if (ptrs.size === 1) {
      if (activeTool !== 'pan' && activeImgEl && activeIdx >= 0) {
        var pt = clientToNormalized(e.clientX, e.clientY);
        if (!pt) return;
        var itemId = visibleItems[activeIdx].itemId;
        var nextIdx = getAnns(itemId).length + 1;
        if (activeTool === 'point') {
          pushUndo(itemId);
          getAnns(itemId).push({ index: nextIdx, kind: 'point', points: [pt] });
          renderAnnotationSvg(itemId, null);
          refreshAnnotationUI(itemId);
          renderGalleryBadges();
          if (!annPanelOpen) { annPanelOpen = true; elAnnPanel.hidden = false; }
          saveItemComments(itemId);
          drawState = null;
        } else if (activeTool === 'rect') {
          drawState = { itemId: itemId, tool: 'rect', startPt: pt, draft: { index: nextIdx, kind: 'rect', bbox: [pt[0], pt[1], 0.001, 0.001] } };
          renderAnnotationSvg(itemId, drawState.draft);
        } else if (activeTool === 'lasso') {
          drawState = { itemId: itemId, tool: 'lasso', points: [pt], draft: { index: nextIdx, kind: 'lasso', points: [pt] } };
          renderAnnotationSvg(itemId, drawState.draft);
        }
        return;
      }

      dragStart = { x: e.clientX, y: e.clientY, tx: imgTx, ty: imgTy, moved: false };
      if (activeWrapEl) activeWrapEl.classList.add('dragging');
    }
  });

  elVStage.addEventListener('pointermove', function (e) {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (ptrs.size === 2 && activeWrapEl && pinchStartDist > 0) {
      var arr = Array.from(ptrs.values());
      imgScale = Math.min(8, Math.max(0.25, pinchStartScale * (dist(arr[0], arr[1]) / pinchStartDist)));
      applyTransform();
      return;
    }

    if (drawState && ptrs.size === 1) {
      var pt = clientToNormalized(e.clientX, e.clientY);
      if (!pt) return;
      if (drawState.tool === 'rect') {
        var sx = drawState.startPt[0], sy = drawState.startPt[1];
        var x = Math.min(sx, pt[0]), y = Math.min(sy, pt[1]);
        var w = Math.max(0.001, Math.abs(pt[0] - sx));
        var h = Math.max(0.001, Math.abs(pt[1] - sy));
        drawState.draft.bbox = [x, y, w, h];
        renderAnnotationSvg(drawState.itemId, drawState.draft);
      } else if (drawState.tool === 'lasso') {
        var last = drawState.points[drawState.points.length - 1];
        if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 0.006 && drawState.points.length < 1500) {
          drawState.points.push(pt);
          drawState.draft.points = drawState.points;
          renderAnnotationSvg(drawState.itemId, drawState.draft);
        }
      }
      return;
    }

    if (ptrs.size === 1 && dragStart) {
      var dx = e.clientX - dragStart.x;
      var dy = e.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 8) dragStart.moved = true;
      if (activeWrapEl && imgScale > 1.02) {
        imgTx = dragStart.tx + dx;
        imgTy = dragStart.ty + dy;
        applyTransform();
      }
    }
  });

  function onPointerUp(e) {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    if (activeWrapEl) activeWrapEl.classList.remove('dragging');

    if (drawState && ptrs.size === 0) {
      var st = drawState;
      drawState = null;
      var list = getAnns(st.itemId);
      var changed = false;
      if (st.tool === 'rect' && st.draft.bbox[2] >= 0.01 && st.draft.bbox[3] >= 0.01) {
        pushUndo(st.itemId);
        list.push({ index: list.length + 1, kind: 'rect', bbox: st.draft.bbox.slice() });
        changed = true;
        if (!annPanelOpen) { annPanelOpen = true; elAnnPanel.hidden = false; }
      } else if (st.tool === 'lasso' && st.points.length >= 3) {
        pushUndo(st.itemId);
        list.push({ index: list.length + 1, kind: 'lasso', points: st.points.slice() });
        changed = true;
        if (!annPanelOpen) { annPanelOpen = true; elAnnPanel.hidden = false; }
      }
      renderAnnotationSvg(st.itemId, null);
      refreshAnnotationUI(st.itemId);
      renderGalleryBadges();
      if (changed) saveItemComments(st.itemId);
      return;
    }

    if (dragStart && ptrs.size === 0) {
      var dx = e.clientX - dragStart.x;
      var dy = e.clientY - dragStart.y;
      if (imgScale <= 1.02 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        stepViewer(dx < 0 ? 1 : -1);
      } else if (!dragStart.moved && activeWrapEl) {
        var now = Date.now();
        if (now - lastTapTime < 300) {
          if (imgScale > 1.1) resetTransform();
          else { imgScale = 2.25; applyTransform(); }
          lastTapTime = 0;
        } else {
          lastTapTime = now;
        }
      }
      dragStart = null;
    }
    if (ptrs.size < 2) pinchStartDist = 0;
  }

  elVStage.addEventListener('pointerup', onPointerUp);
  elVStage.addEventListener('pointercancel', onPointerUp);

  window.addEventListener('beforeunload', revokeAllBlobs);

  loadSet();
})();
