(function () {
  'use strict';

  if (window.__lichessPipLoaded) return;
  window.__lichessPipLoaded = true;

  // ── Capture Chessground ResizeObserver callbacks at document_start ──
  const roCallbacks = new WeakMap();
  const NativeResizeObserver = window.ResizeObserver;
  if (NativeResizeObserver) {
    window.ResizeObserver = class LichessPipResizeObserver extends NativeResizeObserver {
      constructor(cb) {
        super(cb);
        this.__lpCb = cb;
      }
      observe(target, options) {
        if (target && typeof this.__lpCb === 'function') {
          roCallbacks.set(target, { cb: this.__lpCb, ro: this });
        }
        return super.observe(target, options);
      }
    };
  }

  // ── Constants & State ─────────────────────────────────────────
  const STORAGE_SIZE_KEY = 'lp_pip_window_size_v2';
  const STORAGE_NOTIF_ASKED_KEY = 'lp_notif_asked_v1';
  const SESSION_REOPEN_KEY = 'lp_reopen_until_v2';
  const REOPEN_TTL_MS = 90000;
  const BAR_H = 32;
  const MIN_BOARD = 160;
  const DEFAULT_W = 368;
  const DEFAULT_H = DEFAULT_W + BAR_H * 2;

  let pipWin = null;
  let syncTimer = null;
  let movedEl = null;
  let cgWrapEl = null;
  let origParent = null;
  let placeholderNode = null;
  let origInlineStyle = '';
  let origInsertBefore = null;
  let origRemoveChild = null;
  let timerBridgeCleanup = null;
  let eventBridgeCleanup = null;
  let gameOverDismissed = false;
  let lastGameOverKey = '';
  let pendingConfirm = null; // { kind: 'draw'|'resign', expiresAt: number }
  let saveSizeTimer = null;
  let resumePillActive = false;
  let resumePillTimer = null;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  // ── Toast (main page) ─────────────────────────────────────────
  function showToast(msg, isError) {
    const existing = $('#lp-toast');
    if (existing) existing.remove();
    const d = document.createElement('div');
    d.id = 'lp-toast';
    d.textContent = msg;
    d.setAttribute('style', [
      'position:fixed', 'bottom:20px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:2147483647', 'max-width:min(440px,92vw)', 'padding:10px 16px',
      'border-radius:8px', 'font:500 13px/1.4 system-ui,-apple-system,sans-serif',
      'box-shadow:0 6px 20px rgba(0,0,0,.5)',
      'background:' + (isError ? '#8b2e2e' : '#262421'),
      'border:1px solid ' + (isError ? '#b84242' : '#403d39'),
      'color:#f5f5f5', 'pointer-events:none', 'transition:opacity .2s',
    ].join(';'));
    (document.body || document.documentElement).appendChild(d);
    setTimeout(() => {
      d.style.opacity = '0';
      setTimeout(() => { try { d.remove(); } catch (_) {} }, 250);
    }, 4200);
  }

  // ── Board Discovery ───────────────────────────────────────────
  function findBoardElements() {
    const mainBoard =
      $('.round__app__board.main-board') ||
      $('.puzzle__board.main-board') ||
      $('.analyse__board.main-board') ||
      $('.main-board');
    if (mainBoard) {
      const wrap = $('.cg-wrap', mainBoard) || $('cg-wrap', mainBoard);
      if (wrap) return { container: mainBoard, wrap };
    }
    const wrap = $('.round__app .cg-wrap') || $('.round__app cg-wrap') || $('.cg-wrap') || $('cg-wrap');
    if (wrap) return { container: wrap, wrap };
    return null;
  }

  // ── Between-Games Reopen Handoff ──────────────────────────────
  function markReopenIntent() {
    try {
      sessionStorage.setItem(SESSION_REOPEN_KEY, JSON.stringify({
        until: Date.now() + REOPEN_TTL_MS,
        fromUrl: window.location.href,
      }));
    } catch (_) {}
  }

  function hasPendingReopenIntent() {
    try {
      const raw = sessionStorage.getItem(SESSION_REOPEN_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.until || parsed.until <= Date.now()) {
        sessionStorage.removeItem(SESSION_REOPEN_KEY);
        return false;
      }
      // Never consume on the same game page that created the intent
      if (parsed.fromUrl && parsed.fromUrl === window.location.href) return false;
      return true;
    } catch (_) {
      try { sessionStorage.removeItem(SESSION_REOPEN_KEY); } catch (__) {}
      return false;
    }
  }

  function clearReopenIntent() {
    try { sessionStorage.removeItem(SESSION_REOPEN_KEY); } catch (_) {}
  }

  function maybeRequestNotificationPermission() {
    try {
      if (!('Notification' in window)) return;
      if (Notification.permission !== 'default') return;
      if (localStorage.getItem(STORAGE_NOTIF_ASKED_KEY) === '1') return;
      localStorage.setItem(STORAGE_NOTIF_ASKED_KEY, '1');
      Notification.requestPermission().catch(() => {});
    } catch (_) {}
  }

  function notifyNewGameReady() {
    if (!document.hidden) return;
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const n = new Notification('Lichess PiP — партия началась', {
        body: 'Нажмите, чтобы вернуться на вкладку и открыть PiP (Alt+P)',
        tag: 'lichess-pip-ready',
        renotify: true,
      });
      n.onclick = () => {
        try { window.focus(); } catch (_) {}
        try { n.close(); } catch (_) {}
      };
      const closeOnVisible = () => {
        if (!document.hidden) {
          try { n.close(); } catch (_) {}
          document.removeEventListener('visibilitychange', closeOnVisible);
        }
      };
      document.addEventListener('visibilitychange', closeOnVisible);
      setTimeout(() => { try { n.close(); } catch (_) {} }, 12000);
    } catch (_) {}
  }

  function removeResumePill() {
    resumePillActive = false;
    if (resumePillTimer) {
      clearTimeout(resumePillTimer);
      resumePillTimer = null;
    }
    const pill = $('#lp-resume-pill');
    if (pill) pill.remove();
  }

  function injectResumePill(host) {
    if (!host || $('#lp-resume-pill')) return;

    const pill = document.createElement('div');
    pill.id = 'lp-resume-pill';
    pill.setAttribute('style', [
      'position:absolute', 'top:10px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:215', 'display:flex', 'align-items:center', 'gap:4px',
      'padding:4px 6px 4px 10px', 'border-radius:999px',
      'background:rgba(22,21,18,.92)', 'border:1px solid rgba(98,153,36,.85)',
      'box-shadow:0 6px 22px rgba(0,0,0,.55)', 'backdrop-filter:blur(6px)',
      'font:600 13px/1.2 system-ui,-apple-system,sans-serif', 'color:#fff',
      'white-space:nowrap',
    ].join(';'));

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" style="flex:0 0 auto;display:block">' +
      '<path d="M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z"/>' +
      '</svg><span>Вернуться в PiP (Alt+P)</span>';
    openBtn.setAttribute('style', [
      'appearance:none', 'border:none', 'background:#629924', 'color:#fff',
      'border-radius:999px', 'padding:6px 12px', 'cursor:pointer',
      'display:inline-flex', 'align-items:center', 'gap:6px',
      'font:inherit', 'transition:filter .15s',
    ].join(';'));
    openBtn.addEventListener('mouseenter', () => { openBtn.style.filter = 'brightness(1.12)'; });
    openBtn.addEventListener('mouseleave', () => { openBtn.style.filter = ''; });
    openBtn.addEventListener('mousedown', (e) => e.stopPropagation());
    openBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeResumePill();
      toggle();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.title = 'Скрыть';
    closeBtn.setAttribute('style', [
      'appearance:none', 'border:none', 'background:transparent', 'color:#aaa',
      'width:24px', 'height:24px', 'border-radius:50%', 'cursor:pointer',
      'font-size:16px', 'line-height:1', 'display:inline-flex',
      'align-items:center', 'justify-content:center', 'padding:0',
    ].join(';'));
    closeBtn.addEventListener('mouseenter', () => { closeBtn.style.color = '#fff'; });
    closeBtn.addEventListener('mouseleave', () => { closeBtn.style.color = '#aaa'; });
    closeBtn.addEventListener('mousedown', (e) => e.stopPropagation());
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeResumePill();
    });

    pill.appendChild(openBtn);
    pill.appendChild(closeBtn);
    host.appendChild(pill);

    if (!resumePillTimer) {
      resumePillTimer = setTimeout(() => { removeResumePill(); }, 30000);
    }
  }

  // ── Init & Button Injection ───────────────────────────────────
  function init() {
    let reopenNotified = false;

    const tryInject = () => {
      if (pipWin && !pipWin.closed) return;
      const found = findBoardElements();
      if (found && !$('#lp-pip-btn')) {
        injectButton(found.container);
      }
      // Trigger seamless resume pill + background notification ONLY once a real game (.round__app) opens
      if (!reopenNotified && found && $('.round__app') && hasPendingReopenIntent()) {
        reopenNotified = true;
        resumePillActive = true;
        clearReopenIntent();
        notifyNewGameReady();
      }
      // Re-attach pill if Snabbdom hydration replaces .main-board right after initial SSR load
      if (resumePillActive && found && !$('#lp-resume-pill')) {
        injectResumePill(found.container);
      }
    };

    tryInject();
    if (document.body) {
      new MutationObserver(tryInject).observe(document.body, {
        childList: true,
        subtree: true,
      });
    }

    // Keyboard shortcut Alt+P on main Lichess tab
    window.addEventListener('keydown', (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyP') {
        const tag = (e.target && e.target.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable)) return;
        e.preventDefault();
        toggle();
      }
    });
  }

  function injectButton(host) {
    if (!host || $('#lp-pip-btn')) return;

    const b = document.createElement('button');
    b.id = 'lp-pip-btn';
    b.type = 'button';
    b.title = 'Picture-in-Picture (Alt+P)';
    b.setAttribute('aria-label', 'Picture-in-Picture');
    b.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">' +
      '<path d="M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z"/>' +
      '</svg>';
    b.setAttribute('style', [
      'position:absolute', 'top:6px', 'right:6px', 'z-index:210',
      'width:30px', 'height:30px', 'border:1px solid rgba(255,255,255,.16)', 'border-radius:6px',
      'background:rgba(22,21,18,.72)', 'color:#fff', 'backdrop-filter:blur(4px)',
      'cursor:pointer', 'display:flex', 'align-items:center',
      'justify-content:center', 'opacity:.55', 'transition:opacity .15s,transform .15s,background .15s',
      'padding:0', 'box-shadow:0 2px 6px rgba(0,0,0,.35)',
    ].join(';'));
    b.addEventListener('mouseenter', () => {
      b.style.opacity = '1';
      b.style.background = 'rgba(22,21,18,.92)';
    });
    b.addEventListener('mouseleave', () => {
      b.style.opacity = '.55';
      b.style.background = 'rgba(22,21,18,.72)';
    });
    b.addEventListener('mousedown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggle();
    });
    host.appendChild(b);
  }

  // ── Saved PiP Size ────────────────────────────────────────────
  function loadSavedSize() {
    try {
      const raw = localStorage.getItem(STORAGE_SIZE_KEY);
      if (!raw) return { width: DEFAULT_W, height: DEFAULT_H };
      const parsed = JSON.parse(raw);
      const w = Number(parsed && parsed.width);
      const h = Number(parsed && parsed.height);
      if (w >= 200 && w <= 1200 && h >= 260 && h <= 1300) {
        return { width: Math.round(w), height: Math.round(h) };
      }
    } catch (_) {}
    return { width: DEFAULT_W, height: DEFAULT_H };
  }

  function scheduleSaveSize(win) {
    if (saveSizeTimer) clearTimeout(saveSizeTimer);
    saveSizeTimer = setTimeout(() => {
      saveSizeTimer = null;
      if (!win || win.closed) return;
      try {
        const w = win.innerWidth;
        const h = win.innerHeight;
        if (w >= 200 && h >= 260) {
          localStorage.setItem(STORAGE_SIZE_KEY, JSON.stringify({ width: w, height: h }));
        }
      } catch (_) {}
    }, 300);
  }

  // ── Zero-Throttling Timer & rAF Bridge ────────────────────────
  // When user watches YouTube, Chrome suspends rAF and throttles setTimeout in
  // the hidden Lichess tab. Delegating both to the visible PiP window keeps
  // piece dragging, board redraws, animations, and 100ms clock ticks at 60fps.
  function installTimerBridge(win) {
    const origRAF = window.requestAnimationFrame.bind(window);
    const origCAF = window.cancelAnimationFrame.bind(window);
    const origST = window.setTimeout.bind(window);
    const origCT = window.clearTimeout.bind(window);
    const origPerfNow = performance.now.bind(performance);

    let nextRafId = 100000;
    const rafMap = new Map(); // proxyId -> { pipId, cb }

    let nextTimeoutId = 100000;
    const timeoutMap = new Map(); // proxyId -> { pipId, fn, args, dueAt }

    let active = true;

    window.requestAnimationFrame = function patchedRAF(cb) {
      if (!active || !win || win.closed) return origRAF(cb);
      const id = ++nextRafId;
      try {
        const pipId = win.requestAnimationFrame(() => {
          rafMap.delete(id);
          // Pass main-window performance.now() so Chessground animations share time origin
          cb(origPerfNow());
        });
        rafMap.set(id, { pipId, cb });
        return id;
      } catch (_) {
        return origRAF(cb);
      }
    };

    window.cancelAnimationFrame = function patchedCAF(id) {
      const entry = rafMap.get(id);
      if (entry) {
        rafMap.delete(id);
        try { if (win && !win.closed) win.cancelAnimationFrame(entry.pipId); } catch (_) {}
        return;
      }
      origCAF(id);
    };

    window.setTimeout = function patchedST(fn, delay, ...args) {
      if (!active || !win || win.closed || typeof fn !== 'function') {
        return origST(fn, delay, ...args);
      }
      const ms = Math.max(0, Number(delay) || 0);
      const id = ++nextTimeoutId;
      const dueAt = origPerfNow() + ms;
      try {
        const pipId = win.setTimeout(() => {
          timeoutMap.delete(id);
          fn.apply(window, args);
        }, ms);
        timeoutMap.set(id, { pipId, fn, args, dueAt });
        return id;
      } catch (_) {
        return origST(fn, delay, ...args);
      }
    };

    window.clearTimeout = function patchedCT(id) {
      const entry = timeoutMap.get(id);
      if (entry) {
        timeoutMap.delete(id);
        try { if (win && !win.closed) win.clearTimeout(entry.pipId); } catch (_) {}
        return;
      }
      origCT(id);
    };

    return function uninstallTimerBridge() {
      if (!active) return;
      active = false;
      window.requestAnimationFrame = origRAF;
      window.cancelAnimationFrame = origCAF;
      window.setTimeout = origST;
      window.clearTimeout = origCT;

      // Migrate any still-pending rAF callbacks back to main window so
      // Chessground's debounceRedraw flag never gets stuck.
      for (const [, entry] of rafMap) {
        try { if (win && !win.closed) win.cancelAnimationFrame(entry.pipId); } catch (_) {}
        try { origRAF(entry.cb); } catch (_) {}
      }
      rafMap.clear();

      // Migrate any still-pending timeouts (e.g. Lichess clock tick!) back to main window.
      const now = origPerfNow();
      for (const [, entry] of timeoutMap) {
        try { if (win && !win.closed) win.clearTimeout(entry.pipId); } catch (_) {}
        const remaining = Math.max(0, entry.dueAt - now);
        try { origST(() => entry.fn.apply(window, entry.args), remaining); } catch (_) {}
      }
      timeoutMap.clear();
    };
  }

  // ── Event Bridge (Drag, Drop, Draw Arrows, Touch, Keys) ───────
  // Chessground attaches mousedown/touchstart to cg-board (now inside pipWin),
  // but attaches mousemove/mouseup/touchmove/touchend to the main tab's `document`.
  function installEventBridge(win, doc) {
    const isDraggingOrDrawing = () => {
      if (!movedEl) return false;
      if (movedEl.querySelector('piece.dragging')) return true;
      return false;
    };

    const isInsideUiChrome = (target) => {
      if (!target || typeof target.closest !== 'function') return false;
      return !!target.closest('#lp-top, #lp-bot, #lp-banner, #lp-gameover');
    };

    const dispatchMouseToMain = (type, e) => {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        button: e.button,
        buttons: e.buttons,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
      });
      document.dispatchEvent(ev);
    };

    let mouseDownOnBoard = false;

    const onMouseDown = (e) => {
      if (!isInsideUiChrome(e.target)) {
        mouseDownOnBoard = true;
      }
    };

    const onMouseMove = (e) => {
      // Safety net: if user released mouse outside window and came back with buttons === 0
      if (mouseDownOnBoard && e.buttons === 0) {
        mouseDownOnBoard = false;
        dispatchMouseToMain('mouseup', e);
        return;
      }
      if (!mouseDownOnBoard && !isDraggingOrDrawing()) return;
      dispatchMouseToMain('mousemove', e);
    };

    const onMouseUp = (e) => {
      const wasDown = mouseDownOnBoard;
      mouseDownOnBoard = false;
      if (!wasDown && !isDraggingOrDrawing() && isInsideUiChrome(e.target)) return;
      dispatchMouseToMain('mouseup', e);
    };

    const onBlur = () => {
      if (mouseDownOnBoard || isDraggingOrDrawing()) {
        mouseDownOnBoard = false;
        document.dispatchEvent(new MouseEvent('mouseup', {
          bubbles: true,
          cancelable: true,
          clientX: -9999,
          clientY: -9999,
        }));
      }
    };

    // Touch forwarding (for touchscreens)
    const forwardTouch = (e) => {
      try {
        const mapTouch = (t) => new Touch({
          identifier: t.identifier,
          target: document.body,
          clientX: t.clientX,
          clientY: t.clientY,
          screenX: t.screenX,
          screenY: t.screenY,
          pageX: t.pageX,
          pageY: t.pageY,
        });
        const te = new TouchEvent(e.type, {
          bubbles: true,
          cancelable: true,
          touches: Array.from(e.touches).map(mapTouch),
          targetTouches: Array.from(e.targetTouches).map(mapTouch),
          changedTouches: Array.from(e.changedTouches).map(mapTouch),
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
        });
        document.dispatchEvent(te);
      } catch (_) {
        // Fallback to mouse coordinates if Touch constructor unavailable
        const t = e.changedTouches && e.changedTouches[0];
        if (!t) return;
        const mType = e.type === 'touchmove' ? 'mousemove' : 'mouseup';
        document.dispatchEvent(new MouseEvent(mType, {
          bubbles: true,
          cancelable: true,
          clientX: t.clientX,
          clientY: t.clientY,
        }));
      }
    };

    const onKeyDown = (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyP') {
        e.preventDefault();
        win.close();
        return;
      }
      if (e.key === 'Escape') {
        const promo = $('#promotion-choice', doc);
        if (promo) {
          promo.click();
          return;
        }
        const go = $('#lp-gameover', doc);
        if (go && go.classList.contains('visible')) {
          gameOverDismissed = true;
          go.classList.remove('visible');
          return;
        }
      }
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'f', 'F'].includes(e.key)) {
        document.dispatchEvent(new KeyboardEvent('keydown', {
          key: e.key,
          code: e.code,
          keyCode: e.keyCode,
          which: e.which,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          bubbles: true,
          cancelable: true,
        }));
      }
    };

    win.addEventListener('mousedown', onMouseDown, true);
    win.addEventListener('mousemove', onMouseMove, true);
    win.addEventListener('mouseup', onMouseUp, true);
    win.addEventListener('blur', onBlur);
    win.addEventListener('touchmove', forwardTouch, { capture: true, passive: true });
    win.addEventListener('touchend', forwardTouch, { capture: true, passive: true });
    win.addEventListener('touchcancel', forwardTouch, { capture: true, passive: true });
    win.addEventListener('keydown', onKeyDown, true);

    return function uninstallEventBridge() {
      try {
        win.removeEventListener('mousedown', onMouseDown, true);
        win.removeEventListener('mousemove', onMouseMove, true);
        win.removeEventListener('mouseup', onMouseUp, true);
        win.removeEventListener('blur', onBlur);
        win.removeEventListener('touchmove', forwardTouch, true);
        win.removeEventListener('touchend', forwardTouch, true);
        win.removeEventListener('touchcancel', forwardTouch, true);
        win.removeEventListener('keydown', onKeyDown, true);
      } catch (_) {}
    };
  }

  // ── Trigger Chessground Resize & Clear Cached Bounds ──────────
  function notifyChessgroundResize(wrap) {
    // 1. Clear Chessground's memoized bounds() (bound to window resize)
    try { window.dispatchEvent(new Event('resize')); } catch (_) {}
    // 2. Invoke captured ResizeObserver callback directly (guaranteed even across documents)
    if (wrap) {
      const entry = roCallbacks.get(wrap);
      if (entry && typeof entry.cb === 'function') {
        try {
          const rect = wrap.getBoundingClientRect();
          entry.cb([{ target: wrap, contentRect: rect }], entry.ro);
        } catch (_) {}
      }
    }
    // 3. Fallback custom event for older Chessground
    try { document.body.dispatchEvent(new Event('chessground.resize')); } catch (_) {}
  }

  // ── Copy Lichess Theme & Stylesheets into PiP ─────────────────
  function copyStylesToPip(doc, onStylesheetLoad) {
    // Base URL ensures any relative url(...) resolves against lichess.org
    const base = doc.createElement('base');
    base.href = window.location.origin + '/';
    doc.head.appendChild(base);

    // Mirror html & body classes, data-* attributes, and inline CSS vars
    const mirrorAttrs = (src, dst) => {
      dst.className = src.className;
      for (const a of src.attributes) {
        if (a.name.startsWith('data-') || a.name === 'style') {
          dst.setAttribute(a.name, a.value);
        }
      }
    };
    mirrorAttrs(document.documentElement, doc.documentElement);
    mirrorAttrs(document.body, doc.body);

    // Clone all <link rel="stylesheet"> with absolute href + <style>
    $$('link[rel="stylesheet"], style').forEach((el) => {
      if (el.tagName === 'LINK') {
        const clone = doc.createElement('link');
        clone.rel = 'stylesheet';
        clone.href = el.href; // resolved absolute URL
        if (el.id) clone.id = el.id;
        if (el.media) clone.media = el.media;
        if (onStylesheetLoad) clone.addEventListener('load', onStylesheetLoad, { once: true });
        doc.head.appendChild(clone);
      } else {
        const clone = doc.createElement('style');
        clone.textContent = el.textContent;
        doc.head.appendChild(clone);
      }
    });

    // Serialize adoptedStyleSheets (cannot be assigned directly across documents)
    try {
      if (document.adoptedStyleSheets && document.adoptedStyleSheets.length) {
        for (const sheet of document.adoptedStyleSheets) {
          try {
            let css = '';
            for (const rule of sheet.cssRules) css += rule.cssText + '\n';
            if (css) {
              const s = doc.createElement('style');
              s.textContent = css;
              doc.head.appendChild(s);
            }
          } catch (_) {}
        }
      }
    } catch (_) {}

    // Catch dynamically-inserted CSSOM rules in inline stylesheets
    for (const sh of document.styleSheets) {
      try {
        if (!sh.href && sh.ownerNode && sh.cssRules && sh.cssRules.length) {
          const orig = sh.ownerNode.textContent || '';
          let serialized = '';
          for (const r of sh.cssRules) serialized += r.cssText + '\n';
          if (serialized.length > orig.length + 50) {
            const s = doc.createElement('style');
            s.textContent = serialized;
            doc.head.appendChild(s);
          }
        }
      } catch (_) {}
    }
  }

  // ── PiP Widget CSS ────────────────────────────────────────────
  function buildPipCss() {
    return `
      *, *::before, *::after { box-sizing: border-box; }
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
        height: 100% !important;
        overflow: hidden !important;
        background: #161512 !important;
        color: #bababa !important;
        font-family: 'Noto Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif !important;
        user-select: none !important;
        -webkit-user-select: none !important;
      }
      #lp-root {
        display: flex;
        flex-direction: column;
        width: 100vw;
        height: 100vh;
        overflow: hidden;
        background: #161512;
      }
      .lp-bar {
        flex: 0 0 ${BAR_H}px;
        height: ${BAR_H}px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 0 8px;
        background: #1f1e1b;
        border-color: rgba(255,255,255,.07);
        border-style: solid;
        border-width: 0;
        position: relative;
        z-index: 30;
        transition: background .18s, box-shadow .18s;
      }
      #lp-top { border-bottom-width: 1px; }
      #lp-bot { border-top-width: 1px; }
      #lp-bot.my-turn {
        background: #22251d;
        box-shadow: inset 0 2px 0 #629924;
      }
      #lp-bot.my-turn.low-time {
        background: #2b1a19;
        box-shadow: inset 0 2px 0 #cc3333;
      }

      .lp-player {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        flex: 1 1 auto;
        font-size: 12px;
        line-height: 1;
        color: #ccc;
      }
      .lp-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 600;
        color: #ddd;
      }
      .lp-rating {
        flex: 0 0 auto;
        font-size: 11px;
        color: #8f8c87;
        font-variant-numeric: tabular-nums;
      }
      .lp-mat {
        flex: 0 0 auto;
        font-size: 11px;
        font-weight: 700;
        color: #9e9b95;
        font-variant-numeric: tabular-nums;
      }

      .lp-controls {
        display: flex;
        align-items: center;
        gap: 3px;
        flex: 0 1 auto;
      }
      .lp-btn {
        appearance: none;
        border: 1px solid transparent;
        background: transparent;
        color: #9a9791;
        height: 22px;
        min-width: 24px;
        padding: 0 5px;
        border-radius: 4px;
        font-size: 12px;
        font-weight: 600;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 3px;
        transition: background .12s, color .12s, border-color .12s;
      }
      .lp-btn:hover {
        background: rgba(255,255,255,.1);
        color: #fff;
      }
      .lp-btn.hidden { display: none !important; }
      .lp-btn.confirm {
        background: #9e2a2b !important;
        border-color: #d94c4c !important;
        color: #fff !important;
        padding: 0 7px;
      }
      .lp-btn.confirm-draw {
        background: #2b6cb0 !important;
        border-color: #4a90d9 !important;
        color: #fff !important;
        padding: 0 7px;
      }
      .lp-btn svg {
        width: 13px;
        height: 13px;
        fill: currentColor;
        display: block;
      }

      .lp-clock {
        flex: 0 0 auto;
        min-width: 54px;
        height: 22px;
        padding: 0 7px;
        border-radius: 4px;
        background: #2c2a26;
        color: #a5a29c;
        font-family: 'Roboto Mono', ui-monospace, SFMono-Regular, Consolas, monospace;
        font-size: 13px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        letter-spacing: -0.02em;
        transition: background .15s, color .15s;
      }
      .lp-clock.hidden { display: none !important; }
      .lp-clock.running {
        background: #384722;
        color: #f3f7ec;
      }
      .lp-clock.running.emerg {
        background: #8f2424;
        color: #fff;
        animation: lp-pulse 1s ease-in-out infinite;
      }
      .lp-clock.outoftime {
        background: #5e1919;
        color: #ffcccc;
      }
      .lp-clock.turn-pill {
        font-family: inherit;
        font-size: 11px;
        font-weight: 600;
        padding: 0 8px;
      }
      .lp-clock sep.low { opacity: .45; }
      .lp-clock tenths { font-size: 10px; opacity: .9; }
      @keyframes lp-pulse {
        0%, 100% { background: #8f2424; }
        50% { background: #b52d2d; }
      }

      /* Board stage: centered crisp square */
      #lp-stage {
        flex: 1 1 auto;
        min-height: 0;
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        background: #161512;
      }
      #lp-stage > .main-board,
      #lp-stage > .cg-wrap,
      #lp-stage > cg-wrap {
        position: relative !important;
        inset: auto !important;
        margin: 0 !important;
        padding: 0 !important;
        grid-area: unset !important;
        flex: 0 0 auto !important;
        max-width: none !important;
        max-height: none !important;
        box-shadow: none !important;
      }
      #lp-stage .main-board > .cg-wrap,
      #lp-stage .main-board > cg-wrap {
        position: absolute !important;
        top: 0 !important;
        left: 0 !important;
        width: 100% !important;
        height: 100% !important;
      }
      #lp-stage cg-container {
        left: 0 !important;
        right: auto !important;
      }
      #lp-stage cg-resize {
        display: none !important;
      }
      #lp-stage #promotion-choice {
        top: 0 !important;
        left: 0 !important;
        right: auto !important;
        width: var(---cg-width, 100%) !important;
        height: var(---cg-height, 100%) !important;
      }
      #lp-pip-btn,
      #lp-resume-pill {
        display: none !important;
      }

      /* Incoming offer banner (draw / takeback / opponent gone) */
      #lp-banner {
        display: none;
        position: absolute;
        left: 8px;
        right: 8px;
        bottom: 8px;
        z-index: 250;
        padding: 6px 8px;
        border-radius: 6px;
        background: rgba(24, 23, 20, .94);
        border: 1px solid rgba(255,255,255,.16);
        box-shadow: 0 4px 16px rgba(0,0,0,.6);
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 12px;
        color: #f0f0f0;
      }
      #lp-banner.visible { display: flex; }
      #lp-banner-text {
        flex: 1 1 auto;
        min-width: 0;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      #lp-banner-actions {
        display: flex;
        align-items: center;
        gap: 4px;
        flex: 0 0 auto;
      }
      .lp-pill-btn {
        appearance: none;
        border: none;
        border-radius: 4px;
        padding: 4px 9px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        color: #fff;
        background: #3c3934;
        transition: filter .12s;
      }
      .lp-pill-btn:hover { filter: brightness(1.15); }
      .lp-pill-btn.yes { background: #629924; }
      .lp-pill-btn.no { background: #8c2d2d; }

      /* Game-over compact overlay */
      #lp-gameover {
        display: none;
        position: absolute;
        left: 50%;
        top: 50%;
        transform: translate(-50%, -50%);
        z-index: 260;
        min-width: 190px;
        max-width: calc(100% - 20px);
        padding: 12px 14px;
        border-radius: 10px;
        background: rgba(24, 23, 20, .94);
        border: 1px solid rgba(255,255,255,.15);
        box-shadow: 0 10px 28px rgba(0,0,0,.65);
        text-align: center;
        backdrop-filter: blur(6px);
      }
      #lp-gameover.visible { display: block; }
      #lp-go-close {
        position: absolute;
        top: 4px;
        right: 5px;
        width: 22px;
        height: 22px;
        border: none;
        background: transparent;
        color: #999;
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
        border-radius: 4px;
      }
      #lp-go-close:hover { color: #fff; background: rgba(255,255,255,.1); }
      #lp-go-result {
        font-size: 17px;
        font-weight: 800;
        color: #fff;
        letter-spacing: 0.02em;
      }
      #lp-go-status {
        margin-top: 2px;
        font-size: 12px;
        color: #b5b2ac;
      }
      #lp-go-actions {
        margin-top: 10px;
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 6px;
      }
      .lp-go-btn {
        appearance: none;
        border: none;
        border-radius: 6px;
        padding: 7px 12px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        color: #fff;
        background: #3893e8;
        transition: filter .12s, transform .1s;
      }
      .lp-go-btn:hover { filter: brightness(1.12); }
      .lp-go-btn:active { transform: scale(.98); }
      .lp-go-btn.primary { background: #629924; }
      .lp-go-btn.glow {
        background: #d87a16;
        box-shadow: 0 0 0 2px rgba(216,122,22,.45);
      }
      .lp-go-btn.secondary { background: #3c3934; color: #e2e0dc; }
      .lp-go-btn:disabled { opacity: .45; cursor: default; filter: none; }
    `;
  }

  // ── Toggle PiP ────────────────────────────────────────────────
  async function toggle() {
    if (pipWin && !pipWin.closed) {
      pipWin.close();
      return;
    }

    const found = findBoardElements();
    if (!found) {
      showToast('Шахматная доска не найдена на этой странице.', true);
      return;
    }

    if (!('documentPictureInPicture' in window)) {
      showToast('Document Picture-in-Picture недоступен. Нужен Chrome или Edge 116+.', true);
      return;
    }

    const savedSize = loadSavedSize();
    removeResumePill();
    clearReopenIntent();

    try {
      pipWin = await documentPictureInPicture.requestWindow({
        width: savedSize.width,
        height: savedSize.height,
        preferInitialWindowPlacement: true,
      });
    } catch (e) {
      console.error('[Lichess PiP]', e);
      showToast('Не удалось открыть окно Picture-in-Picture.', true);
      return;
    }

    const doc = pipWin.document;
    const { container, wrap } = found;
    gameOverDismissed = false;
    lastGameOverKey = '';
    pendingConfirm = null;

    // 1. Copy Lichess stylesheets & theme attributes
    let doResize = () => {};
    copyStylesToPip(doc, () => doResize());

    const customStyle = doc.createElement('style');
    customStyle.id = 'lp-custom-style';
    customStyle.textContent = buildPipCss();
    doc.head.appendChild(customStyle);

    // Detect 2D/3D board mode from ancestor
    const modeAncestor = container.closest('.is2d, .is3d');
    const modeClass = modeAncestor && modeAncestor.classList.contains('is3d') ? 'is3d' : 'is2d';

    // 2. Build clean layout: slim top bar + unobstructed board + slim bottom bar
    doc.body.innerHTML = `
      <div id="lp-root">
        <div class="lp-bar" id="lp-top">
          <div class="lp-player">
            <span class="lp-name" id="lp-top-name"></span>
            <span class="lp-rating" id="lp-top-rating"></span>
            <span class="lp-mat" id="lp-top-mat"></span>
          </div>
          <div class="lp-clock" id="lp-ct"><span id="lp-tt">–:––</span></div>
        </div>
        <div id="lp-stage" class="${modeClass}">
          <div id="lp-banner">
            <span id="lp-banner-text"></span>
            <div id="lp-banner-actions"></div>
          </div>
          <div id="lp-gameover">
            <button id="lp-go-close" type="button" title="Скрыть">×</button>
            <div id="lp-go-result"></div>
            <div id="lp-go-status"></div>
            <div id="lp-go-actions"></div>
          </div>
        </div>
        <div class="lp-bar" id="lp-bot">
          <div class="lp-controls" id="lp-controls">
            <button class="lp-btn hidden" id="lp-btn-abort" type="button" title="Отменить партию">✕</button>
            <button class="lp-btn hidden" id="lp-btn-takeback" type="button" title="Предложить возврат хода">↩</button>
            <button class="lp-btn hidden" id="lp-btn-draw" type="button" title="Предложить ничью">½</button>
            <button class="lp-btn hidden" id="lp-btn-resign" type="button" title="Сдаться">⚑</button>
            <button class="lp-btn" id="lp-btn-flip" type="button" title="Перевернуть доску (F)">⇅</button>
            <button class="lp-btn" id="lp-btn-focus" type="button" title="Перейти на вкладку Lichess">↗</button>
            <span class="lp-mat" id="lp-bot-mat"></span>
          </div>
          <div class="lp-clock" id="lp-cb"><span id="lp-tb">–:––</span></div>
        </div>
      </div>
    `;

    // 3. Move real .main-board (contains both cg-wrap and #promotion-choice) safely
    origParent = container.parentNode;
    origInlineStyle = container.getAttribute('style') || '';
    movedEl = container;
    cgWrapEl = wrap;

    placeholderNode = document.createComment('lichess-pip-placeholder');
    origParent.insertBefore(placeholderNode, container);

    // Guard Snabbdom DOM reconciliation while container is in PiP
    origInsertBefore = origParent.insertBefore;
    origRemoveChild = origParent.removeChild;
    origParent.insertBefore = function guardedInsertBefore(newNode, refNode) {
      if (refNode === movedEl && placeholderNode && placeholderNode.parentNode === origParent) {
        return origInsertBefore.call(this, newNode, placeholderNode);
      }
      return origInsertBefore.call(this, newNode, refNode);
    };
    origParent.removeChild = function guardedRemoveChild(child) {
      if (child === movedEl) {
        if (placeholderNode && placeholderNode.parentNode === origParent) {
          return origRemoveChild.call(this, placeholderNode);
        }
        return child;
      }
      return origRemoveChild.call(this, child);
    };

    const stage = $('#lp-stage', doc);
    stage.insertBefore(container, stage.firstChild);

    // 4. Install zero-throttling Timer/rAF bridge & Mouse/Touch/Key Event bridge
    timerBridgeCleanup = installTimerBridge(pipWin);
    eventBridgeCleanup = installEventBridge(pipWin, doc);

    // 5. Pixel-exact square sizing (no CSS zoom!)
    let lastSize = 0;
    doResize = (force) => {
      if (!pipWin || pipWin.closed || !movedEl) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dpr = window.devicePixelRatio || pipWin.devicePixelRatio || 1;
      const rawMin = Math.max(MIN_BOARD, Math.min(rect.width, rect.height));
      const snapped = Math.max(MIN_BOARD, (Math.floor((rawMin * dpr) / 8) * 8) / dpr);

      if (force || Math.abs(snapped - lastSize) >= 0.5) {
        lastSize = snapped;
        // Tiny epsilon prevents Blink subpixel float rounding from dropping an 8-px step inside Chessground
        const targetPx = (snapped + 0.02) + 'px';
        movedEl.style.width = targetPx;
        movedEl.style.height = targetPx;
      }

      // Always recalculate Chessground bounds after layout frame
      pipWin.requestAnimationFrame(() => {
        if (!pipWin || pipWin.closed || !movedEl) return;
        notifyChessgroundResize(cgWrapEl);
        const cgContainer = $('cg-container', movedEl);
        const cw = cgContainer && cgContainer.style.width ? cgContainer.style.width : snapped + 'px';
        const ch = cgContainer && cgContainer.style.height ? cgContainer.style.height : snapped + 'px';
        doc.body.style.setProperty('---cg-width', cw);
        doc.body.style.setProperty('---cg-height', ch);
        movedEl.style.setProperty('---cg-width', cw);
        movedEl.style.setProperty('---cg-height', ch);
      });
    };

    doResize(true);
    pipWin.setTimeout(() => doResize(true), 120);
    pipWin.setTimeout(() => doResize(true), 400);

    pipWin.addEventListener('resize', () => {
      doResize(false);
      scheduleSaveSize(pipWin);
    });

    // 6. Wire PiP controls
    wireControls(doc);

    // 7. Sync loop runs on pipWin (visible window -> never throttled by background tab!)
    syncAll();
    syncTimer = pipWin.setInterval(() => {
      if (!pipWin || pipWin.closed) {
        cleanup();
        return;
      }
      syncAll();
    }, 100);

    const onMainBeforeUnload = () => {
      // Preserve reopen intent if Lichess navigates automatically (e.g. rematch accepted or arena pairing)
      if (pipWin && !pipWin.closed) markReopenIntent();
      cleanup();
    };
    pipWin.addEventListener('pagehide', () => {
      window.removeEventListener('beforeunload', onMainBeforeUnload);
      cleanup();
    }, { once: true });
    window.addEventListener('beforeunload', onMainBeforeUnload, { once: true });
  }

  // ── Controls Wiring ───────────────────────────────────────────
  function clickLichessConfirmIfShown() {
    setTimeout(() => {
      const yes = $('.rcontrols .act-confirm .yes');
      if (yes) yes.click();
    }, 40);
  }

  function wireControls(doc) {
    const abortBtn = $('#lp-btn-abort', doc);
    const takebackBtn = $('#lp-btn-takeback', doc);
    const drawBtn = $('#lp-btn-draw', doc);
    const resignBtn = $('#lp-btn-resign', doc);
    const flipBtn = $('#lp-btn-flip', doc);
    const focusBtn = $('#lp-btn-focus', doc);
    const goClose = $('#lp-go-close', doc);

    abortBtn.addEventListener('click', () => {
      const orig = $('.rcontrols button.abort');
      if (orig && !orig.disabled) orig.click();
    });

    takebackBtn.addEventListener('click', () => {
      const orig = $('.rcontrols button.takeback-yes');
      if (orig && !orig.disabled) orig.click();
    });

    drawBtn.addEventListener('click', () => {
      const orig = $('.rcontrols button.draw-yes');
      if (!orig || orig.disabled) return;
      const now = Date.now();
      if (pendingConfirm && pendingConfirm.kind === 'draw' && pendingConfirm.expiresAt > now) {
        pendingConfirm = null;
        orig.click();
        clickLichessConfirmIfShown();
        syncControls(doc);
      } else {
        pendingConfirm = { kind: 'draw', expiresAt: now + 3000 };
        syncControls(doc);
      }
    });

    resignBtn.addEventListener('click', () => {
      const orig = $('.rcontrols button.resign');
      if (!orig || orig.disabled) return;
      const now = Date.now();
      if (pendingConfirm && pendingConfirm.kind === 'resign' && pendingConfirm.expiresAt > now) {
        pendingConfirm = null;
        orig.click();
        clickLichessConfirmIfShown();
        syncControls(doc);
      } else {
        pendingConfirm = { kind: 'resign', expiresAt: now + 3000 };
        syncControls(doc);
      }
    });

    flipBtn.addEventListener('click', () => {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        keyCode: 70,
        which: 70,
        bubbles: true,
        cancelable: true,
      }));
    });

    focusBtn.addEventListener('click', () => {
      try { window.focus(); } catch (_) {}
    });

    goClose.addEventListener('click', () => {
      gameOverDismissed = true;
      const go = $('#lp-gameover', doc);
      if (go) go.classList.remove('visible');
    });
  }

  // ── Live State Sync ───────────────────────────────────────────
  function syncAll() {
    if (!pipWin || pipWin.closed) return;
    const doc = pipWin.document;
    syncPlayers(doc);
    syncClocks(doc);
    syncControls(doc);
    syncBanner(doc);
    syncGameOver(doc);
  }

  function extractPlayerInfo(sel) {
    const el = $(sel);
    if (!el) return { name: '', rating: '' };
    const nameEl = $('a.user-link, .user-link, name', el) || el;
    const ratingEl = $('rating', el);
    let name = '';
    if (nameEl) {
      // Exclude rating text from name if nested
      const clone = nameEl.cloneNode(true);
      clone.querySelectorAll('rating, .utitle, .offline, icon').forEach((n) => n.remove());
      name = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    }
    const rating = ratingEl ? (ratingEl.textContent || '').trim() : '';
    return { name, rating };
  }

  function syncPlayers(doc) {
    const top = extractPlayerInfo('.ruser-top');
    const nameEl = $('#lp-top-name', doc);
    const ratingEl = $('#lp-top-rating', doc);
    if (nameEl && nameEl.textContent !== top.name) nameEl.textContent = top.name;
    if (ratingEl && ratingEl.textContent !== top.rating) ratingEl.textContent = top.rating;

    // Material diff on top and bottom bars if available
    const topMatSrc = $('.material-top .mono-num, .material-top score');
    const topMatEl = $('#lp-top-mat', doc);
    const topMatText = topMatSrc ? (topMatSrc.textContent || '').trim() : '';
    if (topMatEl && topMatEl.textContent !== topMatText) topMatEl.textContent = topMatText;

    const botMatSrc = $('.material-bottom .mono-num, .material-bottom score');
    const botMatEl = $('#lp-bot-mat', doc);
    const botMatText = botMatSrc ? (botMatSrc.textContent || '').trim() : '';
    if (botMatEl && botMatEl.textContent !== botMatText) botMatEl.textContent = botMatText;
  }

  function syncClocks(doc) {
    const topState = syncOneClock($('.rclock-top'), $('#lp-ct', doc), $('#lp-tt', doc));
    const botState = syncOneClock($('.rclock-bottom'), $('#lp-cb', doc), $('#lp-tb', doc));

    const botBar = $('#lp-bot', doc);
    if (botBar) {
      botBar.classList.toggle('my-turn', botState.running);
      botBar.classList.toggle('low-time', botState.running && botState.emerg);
    }
    // Keep topState referenced to avoid lint issues
    void topState;
  }

  function syncOneClock(origCk, pipDiv, pipTime) {
    if (!pipDiv || !pipTime) return { running: false, emerg: false };
    if (!origCk) {
      pipDiv.classList.add('hidden');
      return { running: false, emerg: false };
    }

    const timeEl = $('.time', origCk);
    const turnEl = $('.rclock-turn__text', origCk);

    if (timeEl) {
      pipDiv.classList.remove('hidden', 'turn-pill');
      const html = timeEl.innerHTML;
      if (pipTime.innerHTML !== html) pipTime.innerHTML = html;

      const running =
        origCk.classList.contains('running') ||
        origCk.classList.contains('clock--running') ||
        !!$('.running', origCk);
      const emerg =
        origCk.classList.contains('emerg') ||
        origCk.classList.contains('clock--emerg');
      const out = origCk.classList.contains('outoftime');

      pipDiv.classList.toggle('running', running);
      pipDiv.classList.toggle('emerg', running && emerg);
      pipDiv.classList.toggle('outoftime', out);
      return { running, emerg };
    }

    if (turnEl) {
      pipDiv.classList.remove('hidden', 'emerg', 'outoftime');
      pipDiv.classList.add('turn-pill', 'running');
      const txt = (turnEl.textContent || '').trim();
      if (pipTime.textContent !== txt) pipTime.textContent = txt;
      return { running: true, emerg: false };
    }

    pipDiv.classList.add('hidden');
    return { running: false, emerg: false };
  }

  function syncControls(doc) {
    if (pendingConfirm && pendingConfirm.expiresAt <= Date.now()) {
      pendingConfirm = null;
    }

    const abortOrig = $('.rcontrols button.abort');
    const takebackOrig = $('.rcontrols button.takeback-yes');
    const drawOrig = $('.rcontrols button.draw-yes');
    const resignOrig = $('.rcontrols button.resign');

    const abortBtn = $('#lp-btn-abort', doc);
    const takebackBtn = $('#lp-btn-takeback', doc);
    const drawBtn = $('#lp-btn-draw', doc);
    const resignBtn = $('#lp-btn-resign', doc);

    const canAbort = !!(abortOrig && !abortOrig.disabled);
    const canTakeback = !canAbort && !!(takebackOrig && !takebackOrig.disabled);
    const canDraw = !!(drawOrig && !drawOrig.disabled);
    const canResign = !!(resignOrig && !resignOrig.disabled);

    abortBtn.classList.toggle('hidden', !canAbort);
    takebackBtn.classList.toggle('hidden', !canTakeback);
    drawBtn.classList.toggle('hidden', !canDraw);
    resignBtn.classList.toggle('hidden', !canResign);

    const confirmingDraw = !!(pendingConfirm && pendingConfirm.kind === 'draw');
    drawBtn.classList.toggle('confirm-draw', confirmingDraw);
    drawBtn.textContent = confirmingDraw ? '½?' : '½';

    const confirmingResign = !!(pendingConfirm && pendingConfirm.kind === 'resign');
    resignBtn.classList.toggle('confirm', confirmingResign);
    resignBtn.textContent = confirmingResign ? '⚑?' : '⚑';
  }

  function syncBanner(doc) {
    const banner = $('#lp-banner', doc);
    const textEl = $('#lp-banner-text', doc);
    const actionsEl = $('#lp-banner-actions', doc);
    if (!banner || !textEl || !actionsEl) return;

    // 1. Incoming question (draw offer / takeback proposal)
    const question = $('.rcontrols .question');
    if (question) {
      const promptText = ($('p', question)?.textContent || '').trim();
      const yesOrig = $('a.yes, button.yes', question);
      const noOrig = $('a.no, button.no', question);
      const sig = 'q:' + promptText + ':' + !!yesOrig + ':' + !!noOrig;
      if (banner.dataset.sig !== sig) {
        banner.dataset.sig = sig;
        textEl.textContent = promptText || 'Предложение от соперника';
        actionsEl.innerHTML = '';
        if (yesOrig) {
          const b = doc.createElement('button');
          b.type = 'button';
          b.className = 'lp-pill-btn yes';
          b.textContent = '✓';
          b.title = yesOrig.title || 'Принять';
          b.addEventListener('click', () => {
            const cur = $('.rcontrols .question a.yes, .rcontrols .question button.yes');
            if (cur) cur.click();
          });
          actionsEl.appendChild(b);
        }
        if (noOrig) {
          const b = doc.createElement('button');
          b.type = 'button';
          b.className = 'lp-pill-btn no';
          b.textContent = '✕';
          b.title = noOrig.title || 'Отклонить';
          b.addEventListener('click', () => {
            const cur = $('.rcontrols .question a.no, .rcontrols .question button.no');
            if (cur) cur.click();
          });
          actionsEl.appendChild(b);
        }
      }
      banner.classList.add('visible');
      return;
    }

    // 2. Opponent left game -> claim victory / draw
    const gone = $('.rcontrols .opponent-gone, .rcontrols .claim-victory');
    if (gone) {
      const btns = $$('button', gone);
      const label = ($('p, div', gone)?.textContent || 'Соперник вышел').trim().slice(0, 48);
      const sig = 'gone:' + label + ':' + btns.map((b) => b.textContent).join('|');
      if (banner.dataset.sig !== sig) {
        banner.dataset.sig = sig;
        textEl.textContent = label;
        actionsEl.innerHTML = '';
        btns.forEach((origBtn, idx) => {
          const b = doc.createElement('button');
          b.type = 'button';
          b.className = 'lp-pill-btn ' + (idx === 0 ? 'yes' : '');
          b.textContent = (origBtn.textContent || 'OK').trim();
          b.addEventListener('click', () => {
            const curBtns = $$('.rcontrols .opponent-gone button, .rcontrols .claim-victory button');
            if (curBtns[idx]) curBtns[idx].click();
          });
          actionsEl.appendChild(b);
        });
      }
      banner.classList.add('visible');
      return;
    }

    banner.dataset.sig = '';
    banner.classList.remove('visible');
  }

  function findFollowUpControls() {
    const followUp = $('.round__app .follow-up') || $('.follow-up');
    if (!followUp) return null;

    const rematch = $('button.rematch, a.rematch', followUp);
    const newOpp =
      $('button.new-opponent', followUp) ||
      $('a[href*="hook_like"]', followUp) ||
      $$('a, button', followUp).find((el) => /new opponent|новый соперник/i.test(el.textContent || ''));
    const tournament = $('a[href^="/tournament/"], a[href^="/swiss/"]', followUp);

    return { followUp, rematch, newOpp, tournament };
  }

  function syncGameOver(doc) {
    const go = $('#lp-gameover', doc);
    const resEl = $('#lp-go-result', doc);
    const statusEl = $('#lp-go-status', doc);
    const actionsEl = $('#lp-go-actions', doc);
    if (!go || !resEl || !statusEl || !actionsEl) return;

    const fu = findFollowUpControls();
    const resultWrap = $('.result-wrap');
    const isEnded = !!(fu || resultWrap);

    if (!isEnded) {
      lastGameOverKey = '';
      gameOverDismissed = false;
      go.classList.remove('visible');
      return;
    }

    const resultText = ($('.result', resultWrap)?.textContent || '').trim();
    const statusText = ($('.status', resultWrap)?.textContent || '').trim();
    const rematchGlowing = !!(fu && fu.rematch && fu.rematch.classList.contains('glowing'));
    const rematchPending = !!(fu && fu.rematch && fu.rematch.classList.contains('me'));
    const rematchDisabled = !!(fu && fu.rematch && fu.rematch.disabled);

    const stateKey = [
      resultText,
      statusText,
      !!(fu && fu.rematch),
      rematchGlowing,
      rematchPending,
      rematchDisabled,
      !!(fu && fu.newOpp),
      !!(fu && fu.tournament),
    ].join('|');

    // Re-show overlay if opponent sends a rematch offer even after user dismissed it
    if (rematchGlowing && lastGameOverKey !== stateKey) {
      gameOverDismissed = false;
    }

    if (lastGameOverKey !== stateKey) {
      lastGameOverKey = stateKey;
      resEl.textContent = resultText || 'Партия окончена';
      statusEl.textContent = statusText;
      actionsEl.innerHTML = '';

      if (fu && fu.rematch) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'lp-go-btn ' + (rematchGlowing ? 'glow' : 'primary');
        b.disabled = rematchDisabled;
        b.textContent = rematchGlowing
          ? 'Принять реванш'
          : rematchPending
            ? 'Отменить реванш'
            : 'Реванш';
        b.addEventListener('click', () => {
          markReopenIntent();
          maybeRequestNotificationPermission();
          const cur = findFollowUpControls()?.rematch;
          if (cur) cur.click();
        });
        actionsEl.appendChild(b);
      }

      if (fu && fu.newOpp) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'lp-go-btn ' + (fu.rematch ? 'secondary' : 'primary');
        b.textContent = 'Новый соперник';
        b.addEventListener('click', () => {
          markReopenIntent();
          maybeRequestNotificationPermission();
          const cur = findFollowUpControls()?.newOpp;
          if (cur) {
            cur.click();
            if (cur.tagName === 'A' && cur.href) window.location.href = cur.href;
          }
        });
        actionsEl.appendChild(b);
      }

      if (fu && fu.tournament) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'lp-go-btn primary';
        b.textContent = (fu.tournament.textContent || 'В турнир').trim();
        b.addEventListener('click', () => {
          markReopenIntent();
          maybeRequestNotificationPermission();
          const cur = findFollowUpControls()?.tournament;
          if (cur) {
            cur.click();
            if (cur.href) window.location.href = cur.href;
          }
        });
        actionsEl.appendChild(b);
      }
    }

    go.classList.toggle('visible', !gameOverDismissed);
  }

  // ── Cleanup — Restore Everything Cleanly ──────────────────────
  function cleanup() {
    if (syncTimer) {
      try { if (pipWin && !pipWin.closed) pipWin.clearInterval(syncTimer); } catch (_) {}
      try { clearInterval(syncTimer); } catch (_) {}
      syncTimer = null;
    }

    if (saveSizeTimer) {
      clearTimeout(saveSizeTimer);
      saveSizeTimer = null;
    }

    if (eventBridgeCleanup) {
      eventBridgeCleanup();
      eventBridgeCleanup = null;
    }

    if (timerBridgeCleanup) {
      timerBridgeCleanup();
      timerBridgeCleanup = null;
    }

    if (origParent) {
      if (origInsertBefore) {
        origParent.insertBefore = origInsertBefore;
        origInsertBefore = null;
      }
      if (origRemoveChild) {
        origParent.removeChild = origRemoveChild;
        origRemoveChild = null;
      }
    }

    const wrapToResize = cgWrapEl;

    if (movedEl && origParent) {
      if (origInlineStyle) movedEl.setAttribute('style', origInlineStyle);
      else movedEl.removeAttribute('style');

      try {
        if (placeholderNode && placeholderNode.parentNode === origParent) {
          origParent.replaceChild(movedEl, placeholderNode);
        } else {
          origParent.appendChild(movedEl);
        }
      } catch (_) {}
    } else if (placeholderNode && placeholderNode.parentNode) {
      try { placeholderNode.remove(); } catch (_) {}
    }

    movedEl = null;
    cgWrapEl = null;
    origParent = null;
    placeholderNode = null;
    origInlineStyle = '';
    pendingConfirm = null;
    pipWin = null;

    // Recalculate Chessground bounds back in the main tab
    requestAnimationFrame(() => {
      notifyChessgroundResize(wrapToResize);
    });
  }

  // ── Bootstrap ─────────────────────────────────────────────────
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
