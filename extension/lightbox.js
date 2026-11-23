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
    img.addEventListener('error', showError);
    fig.append(img, cap);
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
    if (src) img.src = src; else showError();
    btn.focus();
    return { close, shadow };
  }

  root.SeeUrMedsLightbox = { showLightbox };
})(typeof self !== 'undefined' ? self : this);
