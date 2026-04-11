(function () {
  'use strict';

  let pipWin = null;
  let syncTimer = null;
  let movedWrap = null;
  let origParent = null;
  let origNextSibling = null;
  let origInlineStyle = '';
  let capturedSize = 0;

  const $ = (sel, root) => (root || document).querySelector(sel);

  function showToast(msg, isError) {
    const d = document.createElement('div');
    d.textContent = msg;
    d.setAttribute('style', [
      'position:fixed', 'bottom:20px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:2147483647', 'max-width:min(420px,92vw)', 'padding:10px 14px',
      'border-radius:8px', 'font:13px/1.4 system-ui,sans-serif',
      'box-shadow:0 4px 16px rgba(0,0,0,.45)',
      'background:' + (isError ? '#8b2e2e' : '#2d2d2d'),
      'color:#f5f5f5',
    ].join(';'));
    document.body.appendChild(d);
    setTimeout(() => { try { d.remove(); } catch (_) {} }, 5500);
  }

  // ── Init ──────────────────────────────────────────────────────

  function init() {
    const tryInject = () => {
      if ($('.round__app') && !$('#lp-pip-btn')) injectButton();
    };
    tryInject();
    new MutationObserver(tryInject)
      .observe(document.body, { childList: true, subtree: true });
  }

  function injectButton() {
    const wrap = $('.round__app cg-wrap') || $('.round__app .cg-wrap');
    if (!wrap) return;

    const b = document.createElement('button');
    b.id = 'lp-pip-btn';
    b.title = 'Picture-in-Picture';
    b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z"/></svg>';
    b.setAttribute('style', [
      'position:absolute', 'top:3px', 'right:3px', 'z-index:99',
      'width:28px', 'height:28px', 'border:none', 'border-radius:4px',
      'background:rgba(0,0,0,.55)', 'color:#fff',
      'cursor:pointer', 'display:flex', 'align-items:center',
      'justify-content:center', 'opacity:.5', 'transition:opacity .15s',
      'padding:0',
    ].join(';'));
    b.onmouseenter = () => (b.style.opacity = '1');
    b.onmouseleave = () => (b.style.opacity = '.5');
    b.onclick = toggle;
    wrap.appendChild(b);
  }

  // ── Capture computed board/piece styles BEFORE moving ──────────

  function captureStyles() {
    const board = $('cg-board');
    if (!board) return '';
    let css = '';

    // Capture each piece type's background
    const seen = new Set();
    board.querySelectorAll('piece').forEach(p => {
      const cls = p.className;
      if (seen.has(cls)) return;
      seen.add(cls);
      const cs = getComputedStyle(p);
      const bg = cs.backgroundImage;
      if (bg && bg !== 'none') {
        const sel = 'piece.' + cls.trim().split(/\s+/).join('.');
        css += `${sel}{background-image:${bg}!important;background-size:cover!important}\n`;
      }
    });

    // Board texture
    try {
      const beforeBg = getComputedStyle(board, '::before').backgroundImage;
      if (beforeBg && beforeBg !== 'none') {
        css += `cg-board::before{background-image:${beforeBg}!important;background-size:cover!important}\n`;
      }
    } catch (_) {}

    // Ensure piece base styles
    css += `piece{position:absolute!important;background-size:cover!important;width:12.5%!important;height:12.5%!important}\n`;
    css += `cg-board::before{position:absolute!important;content:""!important;width:100%!important;height:100%!important;background-size:cover!important}\n`;

    return css;
  }

  // ── Toggle ────────────────────────────────────────────────────

  async function toggle() {
    if (pipWin && !pipWin.closed) {
      pipWin.close();
      return;
    }

    const wrap = $('.round__app cg-wrap') || $('.round__app .cg-wrap') || $('cg-wrap');
    if (!wrap) {
      showToast('No chess board found on this page.', true);
      return;
    }

    if (!('documentPictureInPicture' in window)) {
      showToast('Document Picture-in-Picture is not available. Use Chrome or Edge 116+.', true);
      return;
    }

    // ── Capture EVERYTHING before moving ──
    // Use inline style width (set by chessground) for zoom calculation
    capturedSize = parseFloat(wrap.style.width) || wrap.getBoundingClientRect().width;
    const computedCSS = captureStyles();

    try {
      pipWin = await documentPictureInPicture.requestWindow({
        width: 400,
        height: 400,
      });
    } catch (e) {
      console.error('[Lichess PiP]', e);
      return;
    }

    const doc = pipWin.document;

    // ── Copy html/body attributes for theme ──
    doc.documentElement.className = document.documentElement.className;
    for (const a of document.documentElement.attributes)
      if (a.name.startsWith('data-')) doc.documentElement.setAttribute(a.name, a.value);

    doc.body.className = document.body.className;
    for (const a of document.body.attributes)
      if (a.name.startsWith('data-')) doc.body.setAttribute(a.name, a.value);

    const bodyStyle = document.body.getAttribute('style');
    if (bodyStyle) doc.body.setAttribute('style', bodyStyle);

    // ── Copy stylesheets ──
    document.querySelectorAll('link[rel="stylesheet"], style').forEach(el => {
      doc.head.appendChild(el.cloneNode(true));
    });
    try {
      if (document.adoptedStyleSheets?.length)
        doc.adoptedStyleSheets = [...document.adoptedStyleSheets];
    } catch (_) {}
    for (const sh of document.styleSheets) {
      try {
        if (!sh.href && sh.ownerNode && sh.cssRules?.length) {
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

    // ── Inject captured piece/board backgrounds ──
    if (computedCSS) {
      const cs = doc.createElement('style');
      cs.textContent = computedCSS;
      doc.head.appendChild(cs);
    }

    // ── Our custom overrides (LAST so they win) ──
    const s = doc.createElement('style');
    s.textContent = `
      *,*::before,*::after{box-sizing:border-box}
      html,body{margin:0!important;padding:0!important;overflow:hidden!important;height:100%!important}
      body{background:#161512!important}
      #lp-bd{width:100vw;height:100vh;position:relative;overflow:hidden;background:#161512}
      #lp-bd cg-wrap{
        display:block!important;position:relative!important;
        top:0!important;left:0!important;right:auto!important;bottom:auto!important;
        inset:unset!important;float:none!important;
        margin:0!important;padding:0!important;
        transform-origin:top left!important;
      }
      #lp-bd coords,#lp-bd coord,#lp-bd .coords{display:none!important;width:0!important;height:0!important;overflow:hidden!important}
      cg-wrap{overflow:hidden!important}
      cg-container{position:absolute!important;width:100%!important;height:100%!important;top:0!important;left:0!important;display:block!important;overflow:hidden!important}
      cg-board{position:absolute!important;width:100%!important;height:100%!important;top:0!important;left:0!important;display:block!important}
      .lp-ck{position:absolute;z-index:10;padding:2px 5px;border-radius:3px;
        background:rgba(0,0,0,.55);color:#ddd;font-size:13px;font-weight:700;
        font-variant-numeric:tabular-nums;line-height:1;pointer-events:none;
        transition:background .15s,color .15s}
      .lp-ck.on{background:rgba(56,147,232,.75);color:#fff}
      .lp-ck.low{background:rgba(179,52,48,.8);color:#fff}
      #lp-ct{top:3px;right:3px}
      #lp-cb{bottom:3px;left:3px}
      #lp-new-game{display:none;position:absolute;z-index:20;
        top:50%;left:50%;transform:translate(-50%,-50%);
        padding:10px 20px;border:none;border-radius:6px;
        background:#629924;color:#fff;font-size:15px;font-weight:700;
        cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.4)}
      #lp-new-game:hover{background:#4e7d1c}
      #lp-new-game.visible{display:block}
    `;
    doc.head.appendChild(s);

    // ── Build PiP body ──
    doc.body.innerHTML =
      '<div id="lp-bd" class="is2d">' +
      '<div class="lp-ck" id="lp-ct"><span id="lp-tt">&ndash;:&ndash;&ndash;</span></div>' +
      '<div class="lp-ck" id="lp-cb"><span id="lp-tb">&ndash;:&ndash;&ndash;</span></div>' +
      '<button id="lp-new-game">New opponent</button>' +
      '</div>';

    // ── Move the REAL board ──
    origParent = wrap.parentNode;
    origNextSibling = wrap.nextSibling;
    origInlineStyle = wrap.getAttribute('style') || '';
    movedWrap = wrap;

    const pipBtn = wrap.querySelector('#lp-pip-btn');
    if (pipBtn) pipBtn.style.display = 'none';

    // Ensure wrap has explicit size (chessground usually sets this inline)
    if (!wrap.style.width) wrap.style.width = capturedSize + 'px';
    if (!wrap.style.height) wrap.style.height = capturedSize + 'px';

    // Add .is2d to the wrap itself — Lichess CSS matches .is2d on board ancestors
    wrap.classList.add('is2d');

    const bd = $('#lp-bd', doc);
    bd.appendChild(wrap);

    // ── Scale to fit PiP window (fill width, board is square) ──
    const doResize = () => {
      if (!pipWin || pipWin.closed || !movedWrap) return;
      const w = bd.getBoundingClientRect().width;
      if (capturedSize > 0) movedWrap.style.zoom = String(w / capturedSize);
    };
    setTimeout(doResize, 80);
    pipWin.addEventListener('resize', doResize);

    // ── "New opponent" button ──
    const newBtn = $('#lp-new-game', doc);
    if (newBtn) {
      newBtn.addEventListener('click', () => {
        const link = findNewOpponentLink();
        if (link) {
          link.click();
          if (link.href) window.location.href = link.href;
        }
      });
    }

    // ── Clock sync ──
    syncClocks();
    syncTimer = setInterval(() => {
      if (!pipWin || pipWin.closed) { cleanup(); return; }
      syncClocks();
      syncGameOver();
    }, 200);

    pipWin.addEventListener('pagehide', cleanup);
  }

  // ── Sync ──────────────────────────────────────────────────────

  function syncClocks() {
    if (!pipWin || pipWin.closed) return;
    const d = pipWin.document;
    syncOneClock($('.rclock-top'), $('#lp-ct', d), $('#lp-tt', d));
    syncOneClock($('.rclock-bottom'), $('#lp-cb', d), $('#lp-tb', d));
  }

  function syncOneClock(origCk, pipDiv, pipTime) {
    if (!origCk) return;
    const t = $('.time', origCk);
    if (t && pipTime) pipTime.textContent = t.textContent.trim();
    if (pipDiv) {
      const running = origCk.classList.contains('clock--running') || !!$('.running', origCk);
      const low = origCk.classList.contains('clock--emerg') || origCk.classList.contains('emerg');
      pipDiv.classList.toggle('on', running && !low);
      pipDiv.classList.toggle('low', running && low);
    }
  }

  function findNewOpponentLink() {
    const byHref = document.querySelector('.follow-up a[href*="hook_like"]');
    if (byHref) return byHref;
    const followUp = document.querySelector('.round__app .follow-up') ||
                     document.querySelector('.follow-up');
    if (!followUp) return null;
    const links = [...followUp.querySelectorAll('a')];
    return links.find(a => /new opponent|новый соперник/i.test(a.textContent)) ||
           links.find(a => a.href && a.href.includes('hook_like')) ||
           null;
  }

  function syncGameOver() {
    if (!pipWin || pipWin.closed) return;
    const d = pipWin.document;
    const btn = $('#lp-new-game', d);
    if (!btn) return;
    btn.classList.toggle('visible', !!findNewOpponentLink());
  }

  // ── Cleanup — move the board back ─────────────────────────────

  function cleanup() {
    if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }

    if (movedWrap && origParent) {
      movedWrap.setAttribute('style', origInlineStyle);
      movedWrap.classList.remove('is2d');
      const pipBtn = movedWrap.querySelector('#lp-pip-btn');
      if (pipBtn) pipBtn.style.display = '';

      if (origNextSibling && origNextSibling.parentNode === origParent) {
        origParent.insertBefore(movedWrap, origNextSibling);
      } else {
        origParent.appendChild(movedWrap);
      }
    }

    movedWrap = null;
    origParent = null;
    origNextSibling = null;
    origInlineStyle = '';
    capturedSize = 0;
    pipWin = null;
  }

  // ── Bootstrap ─────────────────────────────────────────────────

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
