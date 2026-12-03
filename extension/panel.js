(function () {
  'use strict';
  const { groupMeds, lookup, lookupLicense, groupLabs, longTermMeds, interactionPrompt } = self.SeeUrMeds;
  // 有許可證字號(食藥署許可證頁)就用字號找,否則用藥名
  const findDrug = (data, m) => (m.license && lookupLicense(data, m.license)) || lookup(data, m.drug);
  const IMG = 'https://mcp.fda.gov.tw/insert/shapeImg/';
  const $ = (id) => document.getElementById(id);
  let dataPromise = null, labDictPromise = null;

  const loadData = () => (dataPromise ||= fetch(chrome.runtime.getURL('data/drugs.json')).then((r) => r.json()));

  const loadLabDict = () => (labDictPromise ||= fetch(chrome.runtime.getURL('data/labs.json')).then((r) => r.json()));

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  function medCard(m, info) {
    const card = el('div', 'med');
    const pic = el('div', 'pic');
    if (info && info.img) {
      const img = el('img');
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.alt = info.name_zh || m.drug;
      img.title = '點一下放大';
      // 食藥署有的照片網址要多 _img_1;對照表 2026-11-16 版把它去掉了,讀不到就補上再試一次
      const srcs = [IMG + info.img];
      if (!/_img_\d+$/.test(info.img)) srcs.push(IMG + info.img + '_img_1');
      img.addEventListener('click', () => zoom(img.src, [m.drug, info.name_zh].filter(Boolean).join('　')));
      pic.append(img);
      self.SeeUrMedsLightbox.loadPhoto(img, srcs, pic, () => { pic.textContent = '外觀照讀取失敗'; });   // 兩個網址都失敗才算
    } else {
      pic.textContent = info ? '食藥署沒有這顆藥的外觀照' : '無外觀資料';
    }
    const body = el('div');
    body.append(el('div', 'name', m.drug));
    if ((info && info.name_zh) || m.alt) body.append(el('div', 'zh', (info && info.name_zh) || m.alt));
    const ing = m.ingredient || (info && info.ingredients);
    if (ing) body.append(el('div', 'sub', ing));
    if (info) {
      const parts = [['形狀', info.shape], ['顏色', info.colors], ['刻痕', info.score], ['標註', info.marks], ['尺寸', info.size_mm]]
        .filter(([, v]) => v);
      if (parts.length) {
        const look = el('div', 'look');
        parts.forEach(([k, v], i) => {
          if (i) look.append('　');
          look.append(el('b', '', k + ' '), v.replace(/;/g, '、'));
        });
        body.append(look);
      }
      if (info.form) body.append(el('span', 'tag', info.form));
      if (info.license) body.append(el('span', 'lic', info.license));
    } else {
      body.append(el('div', 'sub nomatch', '對照表裡找不到這個藥名（中藥濃縮製劑沒有外觀資料）'));
    }
    if (m.cls) body.append(el('span', 'tag', m.cls));      // 健康存摺才有的藥理分類,例「降血壓藥」
    if (m.info) {                                           // 健康存摺的醫囑代碼連結(食藥署藥品查詢)
      const a = el('a', 'lic', '食藥署藥品資料');
      a.href = m.info; a.target = '_blank'; a.rel = 'noopener noreferrer';
      body.append(a);
    }
    const license = (info && info.license) || m.license;
    if (license) {
      const btn = el('button', 'docbtn', '仿單');
      btn.type = 'button';
      btn.title = '看食藥署的仿單（會向食藥署查這個許可證字號）';
      btn.addEventListener('click', () => showInserts(license, (info && info.name_zh) || m.alt || m.drug));
      body.append(btn);
    }
    const use = [m.usage, m.days && m.days + ' 天', m.qty && '總量 ' + m.qty].filter(Boolean).join('・');
    if (use) body.append(el('div', 'sub', use));
    card.append(pic, body);
    return card;
  }

  // ───────── 檢驗 ─────────
  const SVG = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, text) {
    const e = document.createElementNS(SVG, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text) e.textContent = text;
    return e;
  }
  const dayOf = (t) => Date.UTC(Math.floor(t / 10000), Math.floor(t / 100) % 100 - 1, t % 100) / 864e5;
  const fmt = (n) => String(Math.round(n * 100) / 100);

  // 趨勢圖:x 依日期、y 依數值;有參考範圍就畫底色帶。big=false 是列上的小圖
  function chart(points, big) {
    const pts = points.filter((p) => p.plot).slice().reverse();          // 舊到新
    const W = big ? 320 : 84, H = big ? 130 : 26, L = big ? 34 : 3, R = big ? 10 : 3, T = big ? 10 : 3, B = big ? 22 : 3;
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: big ? 'chart' : 'spark', role: 'img' });
    const range = pts[pts.length - 1].range;
    let lo = Math.min(...pts.map((p) => p.num)), hi = Math.max(...pts.map((p) => p.num));
    if (big && range) { if (range.lo !== null) lo = Math.min(lo, range.lo); if (range.hi !== null) hi = Math.max(hi, range.hi); }
    if (hi === lo) { hi += 1; lo -= 1; }
    const lo0 = lo, hi0 = hi, pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const x0 = dayOf(pts[0].t), x1 = dayOf(pts[pts.length - 1].t);
    // 全部同一天(同日兩筆)就依序平均排開,不要疊成一條直線
    const X = (p) => L + (x1 === x0 ? (pts.length > 1 ? pts.indexOf(p) / (pts.length - 1) : 0.5) : (dayOf(p.t) - x0) / (x1 - x0)) * (W - L - R);
    const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    if (big && range) {
      const top = range.hi !== null ? Y(range.hi) : T, bottom = range.lo !== null ? Y(range.lo) : H - B;
      root.append(svg('rect', { x: L, y: top, width: W - L - R, height: Math.max(0, bottom - top), class: 'band' }));
    }
    if (big) {
      root.append(svg('text', { x: L - 4, y: Y(hi0) + 3, class: 'axis', 'text-anchor': 'end' }, fmt(hi0)));
      root.append(svg('text', { x: L - 4, y: Y(lo0) + 3, class: 'axis', 'text-anchor': 'end' }, fmt(lo0)));
      root.append(svg('text', { x: L, y: H - 6, class: 'axis' }, pts[0].date));
      if (pts.length > 1) root.append(svg('text', { x: W - R, y: H - 6, class: 'axis', 'text-anchor': 'end' }, pts[pts.length - 1].date));
    }
    root.append(svg('polyline', { points: pts.map((p) => X(p).toFixed(1) + ',' + Y(p.num).toFixed(1)).join(' '), class: 'line' }));
    pts.forEach((p, i) => {
      if (!big && i < pts.length - 1) return;
      const dot = svg('circle', { cx: X(p).toFixed(1), cy: Y(p.num).toFixed(1), r: big ? 3 : 2.2, class: 'dot ' + p.flag });
      dot.append(svg('title', {}, `${p.date}　${p.text} ${p.unit}　${p.source}`));
      root.append(dot);
    });
    return root;
  }

  // 參考值:讀得懂就寫成「70–100」「≤130」,讀不懂照原文
  const refText = (p) => (!p.range ? p.ref : p.range.lo !== null && p.range.hi !== null ? `${p.range.lo}–${p.range.hi}`
    : p.range.hi !== null ? '≤' + p.range.hi : '≥' + p.range.lo);
  const ARROW = { H: ' ↑', L: ' ↓' };
  const short = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

  function labRow(g) {
    const box = el('details', 'lab');
    const sum = el('summary');
    const p0 = g.points[0], n = g.points.filter((p) => p.plot).length;
    sum.append(el('span', 'lname' + (g.matched ? '' : ' raw'), g.name));
    const mid = el('span', 'lspark');
    if (n >= 2) mid.append(chart(g.points, false));
    sum.append(mid);
    const val = el('span', 'lval ' + p0.flag, short(p0.text, 14) + (ARROW[p0.flag] || ''));
    if (p0.unit) val.append(el('small', '', ' ' + p0.unit));
    sum.append(val, el('span', 'ldate', p0.date + (g.points.length > 1 ? `・共 ${g.points.length} 次` : '')));
    box.append(sum);
    box.addEventListener('toggle', () => {
      if (!box.open || box.dataset.done) return;
      box.dataset.done = '1';
      if (n >= 2) box.append(chart(g.points, true));
      const table = el('table', 'hist');
      for (const p of g.points) {
        const tr = el('tr', p.flag);
        tr.append(el('td', '', p.date), el('td', 'v', p.text + (ARROW[p.flag] || '') + (p.unit ? ' ' + p.unit : '')),
          el('td', 'sub', [p.ref && '參考 ' + refText(p), p.source, p.item !== g.name && '原名：' + p.item,
            p.num !== null && !p.plot && '單位不同，未畫進圖'].filter(Boolean).join('・')));
        table.append(tr);
      }
      box.append(table);
    });
    return box;
  }

  async function renderLabs(labs) {
    const list = $('list'), status = $('status');
    if (!labs.length) { list.replaceChildren(); status.textContent = '檢驗表格是空的。'; return; }
    const dict = await loadLabDict();
    $('built').textContent = '檢驗名稱字典 ' + dict.built + '。';
    const frag = document.createDocumentFragment();
    let kinds = 0, trend = 0;
    for (const c of groupLabs(labs, dict)) {
      const fold = c.cat === '影像與篩檢';
      const wrap = fold ? el('details', 'cat') : frag;
      if (fold) { wrap.append(el('summary', '', `${c.cat}（${c.items.length} 項，不是檢驗數值，點開看）`)); frag.append(wrap); }
      else frag.append(el('h2', '', c.cat));
      for (const g of c.items) {
        kinds++; if (g.points.filter((p) => p.plot).length >= 2) trend++;
        wrap.append(labRow(g));
      }
    }
    list.replaceChildren(frag);
    status.textContent = `畫面上 ${labs.length} 筆，整理成 ${kinds} 種，${trend} 種有兩次以上可看趨勢。異常值變色：↑ 紅、↓ 藍，依各院所自己的參考值；健保雲端標紅的列也算。單位不同不換算。只讀目前這一頁顯示的列。`;
  }

  // 燈箱開在健保雲端/健康存摺那一頁(畫面大);那一頁沒有內容腳本就開在側欄裡。
  // 回傳一個函式,之後的更新(例:仿單載完)送到同一個地方
  async function openOverlay(msg) {
    const LB = self.SeeUrMedsLightbox;
    const local = (m) => (m.type === 'seeurmeds:showDocs' ? LB.showDocs(document, m) : LB.showLightbox(document, { ...m, fetchOriginal }));
    try {
      const id = await activeTabId();
      if (id !== null && await chrome.tabs.sendMessage(id, msg, { frameId: 0 })) {
        return (m) => chrome.tabs.sendMessage(id, m, { frameId: 0 }).catch(() => {});
      }
    } catch (e) { /* 這個分頁沒有內容腳本 */ }
    local(msg);
    return local;
  }
  const zoom = (src, title) => openOverlay({ type: 'seeurmeds:showImage', src, title });

  // 原圖:頁面不能直接向食藥署下載(會被擋),由側欄代載、回報進度,載完把圖交回去
  const fetchOriginal = (url, onProgress) => self.SeeUrMeds.fetchOriginalImage(url, onProgress, { fetch });
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'seeurmeds:fetchOriginal' || !sender.tab) return;
    const tell = (got, total) => chrome.tabs.sendMessage(sender.tab.id, { type: 'seeurmeds:originalProgress', id: msg.id, got, total },
      { frameId: sender.frameId }).catch(() => {});
    fetchOriginal(msg.url, tell).then((data) => sendResponse({ data }), () => sendResponse({ error: true }));
    return true;      // 非同步回話
  });

  // 按「仿單」:先開框顯示載入中,再向食藥署查(只帶許可證字號),查到就在框裡顯示 PDF
  let docsToken = 0;
  const storage = (() => { try { return window.localStorage; } catch (e) { return { getItem: () => null, setItem() {} }; } })();
  async function showInserts(license, title) {
    const token = ++docsToken, page = self.SeeUrMeds.insertUrl(license);
    const send = await openOverlay({ type: 'seeurmeds:showDocs', token, title, page, state: 'loading' });
    let res;
    try {
      res = { files: await self.SeeUrMeds.getInserts(license, { fetch, storage, parse: (html) => new DOMParser().parseFromString(html, 'text/html') }) };
    } catch (e) { res = { error: true }; }
    send({ type: 'seeurmeds:showDocs', token, title, page, update: true, ...res });
  }

  // 輸入想加的藥 → 和長期用藥一起做成提示詞放進剪貼簿,由使用者自己貼到慣用的 AI 對話裡(這裡不連任何 AI 服務)
  function promptButton(items) {
    const wrap = el('div', 'prompt'), LABEL = '📋 取得交互作用查詢提示詞';
    const input = el('input');
    input.type = 'text';
    input.placeholder = '想加的藥（學名或商品名）';
    input.setAttribute('aria-label', '想加的藥');
    const btn = el('button', '', LABEL);
    btn.type = 'button';
    const note = el('div', 'sub', '複製後貼到您慣用的 AI 對話。只含藥名、成分、用法。');
    const go = async () => {
      if (!input.value.trim()) { note.textContent = '請先輸入想加的藥。'; note.classList.add('nomatch'); input.focus(); return; }
      const text = interactionPrompt(items, input.value);
      let ok = true;
      try { await navigator.clipboard.writeText(text); } catch (e) {
        const ta = el('textarea'); ta.value = text; document.body.append(ta); ta.select();
        ok = document.execCommand('copy'); ta.remove();
      }
      note.classList.toggle('nomatch', !ok);
      note.textContent = ok ? '已複製，貼到您慣用的 AI 對話即可。只含藥名、成分、用法。' : '複製失敗，請再按一次。';
      btn.textContent = ok ? '✓ 已複製' : LABEL;
      setTimeout(() => { btn.textContent = LABEL; }, 1800);
    };
    btn.addEventListener('click', go);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    wrap.append(input, btn, note);
    return wrap;
  }

  async function activeTabId() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab ? tab.id : null;
  }

  async function refresh() {
    const list = $('list'), status = $('status');
    let meds = null, labs = null;
    try {
      const id = await activeTabId();
      const res = id !== null ? await chrome.tabs.sendMessage(id, { type: 'seeurmeds:read' }) : null;
      meds = res && res.meds; labs = res && res.labs;
    } catch (e) { meds = null; }
    document.body.classList.toggle('labs', !meds && !!labs);
    if (!meds && labs) return renderLabs(labs);
    if (!meds) {
      list.replaceChildren();
      status.textContent = '這個分頁找不到用藥或檢驗表格。請開啟健保雲端查詢系統的「雲端藥歷」或「檢查與檢驗 → 檢查檢驗結果」，查到病人後再按「重新讀取」；或開健康存摺的「用藥紀錄詳細資料」。剛安裝或更新後要先重新整理那一頁。';
      return;
    }
    if (!meds.length) { list.replaceChildren(); status.textContent = '用藥表格是空的。'; return; }
    const data = await loadData();
    $('built').textContent = '對照表 ' + data.built + '。';
    const frag = document.createDocumentFragment();
    let hit = 0, total = 0;
    const long = longTermMeds(meds);
    if (long.length) {
      const box = el('details', 'long');
      box.open = true;
      box.append(el('summary', '', `長期用藥（近半年、28 天以上）${long.length} 種`));
      const ul = el('ul'), items = [];
      for (const m of long) {
        const info = findDrug(data, m);
        const li = el('li');
        li.append(el('b', '', m.drug));
        if (info && info.name_zh) li.append(' ', el('span', 'zh', info.name_zh));
        const ing = m.ingredient || (info && info.ingredients);
        const sub = [ing, [m.usage, m.days + ' 天'].filter(Boolean).join(' '), '最近 ' + m.date + ' ' + m.source].filter(Boolean).join('・');
        li.append(el('div', 'sub', sub));
        ul.append(li);
        items.push({ drug: m.drug, zh: info && info.name_zh, ingredient: ing, usage: m.usage });
      }
      box.append(ul, promptButton(items));
      frag.append(box);
    }
    for (const g of groupMeds(meds)) {
      const h = el('h2', '', g.date || (g.items[0] && g.items[0].license) || '（沒有日期）');   // 食藥署許可證頁沒有就醫日期,標題放字號
      if (g.icd) h.append(el('span', 'icd', g.icd));
      h.append(el('small', '', g.source));
      frag.append(h);
      for (const m of g.items) {
        const info = findDrug(data, m);
        total++; if (info && info.img) hit++;
        frag.append(medCard(m, info));
      }
    }
    list.replaceChildren(frag);
    status.textContent = `畫面上 ${meds.length} 筆，合併後 ${total} 項，${hit} 項有外觀照。只讀目前這一頁顯示的列。`;
  }

  $('reload').addEventListener('click', refresh);
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || msg.type !== 'seeurmeds:changed' || !sender.tab) return;
    activeTabId().then((id) => { if (id === sender.tab.id) refresh(); });
  });
  chrome.tabs.onActivated.addListener(refresh);
  refresh();
})();
