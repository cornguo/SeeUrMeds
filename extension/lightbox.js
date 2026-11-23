// 點外觀照放大:蓋在整個畫面上的燈箱。內容腳本(畫在健保雲端/健康存摺頁上)和側欄(找不到內容腳本時)共用。
// 放在 closed shadow root 裡:頁面的 CSS 影響不到它,它也不會影響頁面
(function (root) {
  'use strict';
  let closeCurrent = null;

  const CSS = `
    .bg { position:fixed; inset:0; background:rgba(0,0,0,.82); display:flex; align-items:center; justify-content:center;
      font:14px/1.5 system-ui,"Noto Sans TC","Microsoft JhengHei",sans-serif; color:#fff; }
    figure { margin:0; display:flex; flex-direction:column; align-items:center; gap:10px; max-width:92vw; }
    img { display:block; max-width:90vw; max-height:84vh; object-fit:contain; background:#fff; border-radius:6px; }
    .wait { display:none; flex-direction:column; align-items:center; gap:12px; padding:24px; }
    .loading .wait { display:flex; }
    .loading img { position:absolute; opacity:0; pointer-events:none; }
    .ready img { animation:fade .2s ease-out; }
    .spin { width:36px; height:36px; border:3px solid rgba(255,255,255,.25); border-top-color:#fff; border-radius:50%; animation:spin 1s linear infinite; }
    @keyframes spin { to { transform:rotate(360deg); } }
    @keyframes fade { from { opacity:0; } }
    @media (prefers-reduced-motion: reduce) { .spin { animation:none; border-top-color:rgba(255,255,255,.25); } .ready img { animation:none; } }
    figcaption { text-align:center; max-width:90vw; word-break:break-word; }
    .err { padding:24px; background:#222; border-radius:8px; text-align:center; }
    a { color:#9cf; }
    .x { position:fixed; top:12px; right:16px; width:40px; height:40px; border:0; border-radius:50%;
      background:rgba(255,255,255,.15); color:#fff; font-size:26px; line-height:40px; cursor:pointer; }
    .x:hover, .x:focus-visible { background:rgba(255,255,255,.3); outline:2px solid #fff; }`;

  function el(doc, tag, cls, text) {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  // 依序試 srcs(例:原網址、加 _img_1 的網址),全部失敗才呼叫 onFail。
  // 載入期間 box 有 class "loading" 與 aria-busy(放「載入中…」),載好換成 "ready";瀏覽器快取裡已經有的就不顯示載入中
  function loadPhoto(img, srcs, box, onFail) {
    let k = 0;
    const settle = (ok) => {
      box.classList.remove('loading');
      box.removeAttribute('aria-busy');
      if (ok) box.classList.add('ready'); else onFail();
    };
    img.addEventListener('load', () => settle(true));
    img.addEventListener('error', () => { if (++k < srcs.length) img.src = srcs[k]; else settle(false); });
    box.classList.add('loading');
    box.setAttribute('aria-busy', 'true');
    img.src = srcs[0];
    if (img.complete && img.naturalWidth) settle(true);
  }

  // 只收 https 圖片網址
  const safeUrl = (u) => { try { return new URL(u).protocol === 'https:' ? u : ''; } catch (e) { return ''; } };

  // 開燈箱;已經有一個就先關掉。回傳 { close, shadow }(shadow 給測試用,頁面拿不到)
  function showLightbox(doc, { src, title }) {
    if (closeCurrent) closeCurrent();
    src = safeUrl(src);
    const host = el(doc, 'seeurmeds-lightbox');
    for (const [k, v] of [['all', 'initial'], ['position', 'fixed'], ['inset', '0'], ['z-index', '2147483647'], ['display', 'block']]) {
      host.style.setProperty(k, v, 'important');   // inline + important,頁面的 !important 規則也蓋不掉
    }
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = el(doc, 'style');
    style.textContent = CSS;
    const bg = el(doc, 'div', 'bg');
    bg.setAttribute('role', 'dialog');
    bg.setAttribute('aria-modal', 'true');
    bg.setAttribute('aria-label', title || '外觀照');
    const fig = el(doc, 'figure');
    const img = el(doc, 'img');
    img.alt = title || '外觀照';
    img.referrerPolicy = 'no-referrer';
    const cap = el(doc, 'figcaption', '', title);
    const wait = el(doc, 'div', 'wait');
    wait.append(el(doc, 'div', 'spin'), el(doc, 'div', '', '載入中…'));
    const btn = el(doc, 'button', 'x', '×');
    btn.type = 'button';
    btn.setAttribute('aria-label', '關閉');
    const showError = () => {
      const box = el(doc, 'div', 'err', '外觀照讀取失敗。');
      if (src) {
        const a = el(doc, 'a', '', '在新視窗開啟');
        a.href = src; a.target = '_blank'; a.rel = 'noopener noreferrer';
        box.append(' ', a);
      }
      img.replaceWith(box);
    };
    fig.append(wait, img, cap);
    bg.append(fig, btn);
    shadow.append(style, bg);

    const before = doc.activeElement;
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    function close() {
      if (closeCurrent !== close) return;
      closeCurrent = null;
      doc.removeEventListener('keydown', onKey, true);
      host.remove();
      if (before && before.focus && before.isConnected) before.focus();
    }
    bg.addEventListener('click', (e) => { if (e.target === bg) close(); });   // 點背景關,點照片不關
    btn.addEventListener('click', close);
    doc.addEventListener('keydown', onKey, true);
    (doc.body || doc.documentElement).append(host);
    closeCurrent = close;
    if (src) loadPhoto(img, [src], bg, showError); else showError();
    btn.focus();
    return { close, shadow };
  }

  root.SeeUrMedsLightbox = { showLightbox, loadPhoto };
})(typeof self !== 'undefined' ? self : this);
