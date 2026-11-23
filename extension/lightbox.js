// 蓋在整個畫面上的燈箱:點外觀照放大、按「仿單」看食藥署的仿單 PDF。
// 內容腳本(畫在健保雲端/健康存摺頁上)和側欄(找不到內容腳本時)共用。
// 放在 closed shadow root 裡:頁面的 CSS 影響不到它,它也不會影響頁面
(function (root) {
  'use strict';
  let current = null;   // 目前開著的框:{ close, token, before }

  const CSS = `
    .bg { position:fixed; inset:0; background:rgba(0,0,0,.82); display:flex; align-items:center; justify-content:center;
      font:14px/1.5 system-ui,"Noto Sans TC","Microsoft JhengHei",sans-serif; color:#fff; }
    figure { margin:0; display:flex; flex-direction:column; align-items:center; gap:10px; max-width:92vw; }
    img { display:block; max-width:90vw; max-height:84vh; object-fit:contain; background:#fff; border-radius:6px; }
    .wait { display:none; flex-direction:column; align-items:center; gap:12px; padding:24px; }
    .loading .wait, .docs .wait { display:flex; }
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
    .x:hover, .x:focus-visible { background:rgba(255,255,255,.3); outline:2px solid #fff; }
    figure { position:relative; }
    .pane { max-width:90vw; max-height:84vh; overflow:auto; border-radius:6px; }
    .orig img { max-width:none; max-height:none; }
    .olabel { display:none; position:absolute; top:8px; left:8px; padding:2px 10px; border-radius:4px; background:rgba(0,0,0,.75); color:#fff; font-size:13px; }
    .busy .olabel { display:block; }
    .note { font-size:13px; color:#fc9; }
    .zoom { position:fixed; top:12px; right:64px; width:40px; height:40px; border:0; border-radius:50%;
      background:rgba(255,255,255,.15); color:#fff; cursor:pointer; display:flex; align-items:center; justify-content:center; padding:0; }
    .zoom:hover, .zoom:focus-visible { background:rgba(255,255,255,.3); outline:2px solid #fff; }
    .docs { width:90vw; height:88vh; display:flex; flex-direction:column; gap:8px; }
    .dhead { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 14px; padding-right:52px; }
    .tabs { display:flex; flex-wrap:wrap; gap:6px; }
    .tab { border:1px solid rgba(255,255,255,.35); background:transparent; color:#fff; border-radius:6px; padding:3px 10px; font:inherit; font-size:13px; cursor:pointer; }
    .tab[aria-pressed="true"] { background:#fff; color:#111; }
    iframe { flex:1; width:100%; border:0; border-radius:6px; background:#fff; }
    .docs .err, .docs .wait { margin:auto; }`;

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

  // 原圖(?c=o):先在背景載,載好才換上去,原本的照片一直留著;載不到就呼叫 onFail,照片不動
  function loadOriginal(img, src, box, onFail, onLoad) {
    box.classList.add('busy');
    box.setAttribute('aria-busy', 'true');
    const pre = new (img.ownerDocument.defaultView.Image)();
    pre.referrerPolicy = 'no-referrer';
    const done = () => { box.classList.remove('busy'); box.removeAttribute('aria-busy'); };
    pre.addEventListener('load', () => { img.src = src; done(); box.classList.add('orig'); if (onLoad) onLoad(); });
    pre.addEventListener('error', () => { done(); onFail(); });
    pre.src = src;
  }

  // 只收 https 網址;path 有給就只收 mcp.fda.gov.tw 底下那個路徑(仿單 PDF、仿單頁)
  function safeUrl(u, path) {
    try {
      const x = new URL(u);
      if (x.protocol !== 'https:') return '';
      if (path && (x.hostname !== 'mcp.fda.gov.tw' || !x.pathname.startsWith(path))) return '';
      return x.href;
    } catch (e) { return ''; }
  }

  // 開一個蓋住畫面的框;已經有就換掉(焦點最後回到第一個框打開前的地方)。內容放在 × 鈕前面
  function openFrame(doc, label, token) {
    const before = current ? current.before : doc.activeElement;
    if (current) current.close(true);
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
    bg.setAttribute('aria-label', label);
    const btn = el(doc, 'button', 'x', '×');
    btn.type = 'button';
    btn.setAttribute('aria-label', '關閉');
    bg.append(btn);
    shadow.append(style, bg);
    // Esc:焦點在仿單 PDF(別的網站的 iframe)裡時收不到,那時用 × 或點背景
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    const state = { close, token, before };
    function close(replacing) {
      if (current !== state) return;
      current = null;
      doc.removeEventListener('keydown', onKey, true);
      host.remove();
      if (!replacing && before && before.focus && before.isConnected) before.focus();
    }
    bg.addEventListener('click', (e) => { if (e.target === bg) close(); });   // 點背景關,點內容不關
    btn.addEventListener('click', () => close());
    doc.addEventListener('keydown', onKey, true);
    (doc.body || doc.documentElement).append(host);
    current = state;
    return { shadow, bg, btn, close: () => close(), add: (node) => bg.insertBefore(node, btn) };
  }

  // 外觀照放大。回傳 { close, shadow }(shadow 給測試用,頁面拿不到)
  function showLightbox(doc, { src, title }) {
    src = safeUrl(src);
    const f = openFrame(doc, title || '外觀照');
    const fig = el(doc, 'figure');
    const img = el(doc, 'img');
    img.alt = title || '外觀照';
    img.referrerPolicy = 'no-referrer';
    const cap = el(doc, 'figcaption', '', title);
    const wait = el(doc, 'div', 'wait');
    wait.append(el(doc, 'div', 'spin'), el(doc, 'div', '', '載入中…'));
    const showError = () => {
      const box = el(doc, 'div', 'err', '外觀照讀取失敗。');
      if (src) box.append(' ', link(doc, src, '在新視窗開啟'));
      img.replaceWith(box);
    };
    const pane = el(doc, 'div', 'pane');
    pane.append(img);
    fig.append(wait, pane, el(doc, 'div', 'olabel', '載入原圖中…'), cap);
    f.add(fig);
    // 食藥署的外觀照才有原圖(網址加 ?c=o,檔案大很多):按鈕才載,原尺寸顯示、可以捲動;再按一次縮回畫面大小
    if (safeUrl(src, '/insert/shapeImg/') && !/\?c=o$/.test(src)) {
      const zoomBtn = el(doc, 'button', 'zoom');
      zoomBtn.type = 'button';
      const ICON = { in: 'M11 4a7 7 0 1 0 4.2 12.6l4.6 4.6 1.4-1.4-4.6-4.6A7 7 0 0 0 11 4zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm-1 2v2H8v2h2v2h2v-2h2v-2h-2V8z',
        out: 'M11 4a7 7 0 1 0 4.2 12.6l4.6 4.6 1.4-1.4-4.6-4.6A7 7 0 0 0 11 4zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm-3 4v2h6v-2z' };
      const setIcon = (big) => {
        const label = big ? '縮回畫面大小' : '放大原圖';
        zoomBtn.setAttribute('aria-label', label); zoomBtn.title = label;
        const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '22'); svg.setAttribute('height', '22'); svg.setAttribute('aria-hidden', 'true');
        path.setAttribute('d', big ? ICON.out : ICON.in); path.setAttribute('fill', 'currentColor');
        svg.append(path); zoomBtn.replaceChildren(svg);
      };
      setIcon(false);
      let got = false;
      zoomBtn.addEventListener('click', () => {
        if (fig.classList.contains('busy')) return;
        if (got) { setIcon(fig.classList.toggle('orig')); return; }
        loadOriginal(img, src + '?c=o', fig, () => {
          if (!fig.querySelector('.note')) fig.append(el(doc, 'div', 'note', '原圖讀取失敗，先看一般大小的照片。'));
        }, () => { got = true; setIcon(true); });
      });
      f.add(zoomBtn);
    }
    if (src) loadPhoto(img, [src], f.bg, () => { showError(); const z = f.shadow.querySelector('.zoom'); if (z) z.remove(); }); else showError();
    f.btn.focus();
    return { close: f.close, shadow: f.shadow };
  }

  function link(doc, href, text) {
    const a = el(doc, 'a', '', text);
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  }

  // 仿單:state 'loading' 先開框顯示載入中;之後用同一個 token、update:true 送 files 或 error 換掉內容。
  // 使用者在載完前就關掉了(token 對不上),之後的更新就不再開框。回傳 { close, shadow },不開就回 null
  function showDocs(doc, { token, title, page, files, error, state, update }) {
    if (update && (!current || current.token !== token)) return null;
    page = safeUrl(page, '/im_detail_1/');
    const name = (title ? title + '　' : '') + '仿單';
    const f = openFrame(doc, name, token);
    const box = el(doc, 'div', 'docs');
    const head = el(doc, 'div', 'dhead');
    head.append(el(doc, 'b', '', name));
    box.append(head);
    if (state === 'loading') {
      f.bg.setAttribute('aria-busy', 'true');
      const wait = el(doc, 'div', 'wait');
      wait.append(el(doc, 'div', 'spin'), el(doc, 'div', '', '載入中…'));
      box.append(wait);
    } else {
      const list = (files || []).map((x) => ({ name: String(x.name || '仿單'), url: safeUrl(x.url, '/insert/pdfcasefile/') })).filter((x) => x.url);
      if (!list.length) {
        const msg = el(doc, 'div', 'err', error ? '仿單讀取失敗，請再按一次「仿單」重試。' : '食藥署查無這個藥的仿單。');
        if (page) msg.append(' ', link(doc, page, '到食藥署仿單頁看看'));
        box.append(msg);
      } else {
        const tabs = el(doc, 'div', 'tabs'), frame = el(doc, 'iframe'), open = link(doc, list[0].url, '在新視窗開啟');
        frame.referrerPolicy = 'no-referrer';
        const pick = (i) => {
          frame.src = list[i].url; frame.title = list[i].name; open.href = list[i].url;
          tabs.querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
        };
        if (list.length > 1) {
          list.forEach((x, i) => {
            const b = el(doc, 'button', 'tab', x.name);
            b.type = 'button';
            b.addEventListener('click', () => pick(i));
            tabs.append(b);
          });
        }
        head.append(open);
        box.append(tabs, frame);
        pick(0);
      }
    }
    f.add(box);
    f.btn.focus();
    return { close: f.close, shadow: f.shadow };
  }

  root.SeeUrMedsLightbox = { showLightbox, showDocs, loadPhoto, loadOriginal };
})(typeof self !== 'undefined' ? self : this);
