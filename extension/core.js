// 藥看仔細 SeeUrMeds — 不碰 chrome API 的純函式,content script、側欄、測試共用
(function (root) {
  'use strict';

  const PACK = /[(（](鋁箔|塑膠瓶|玻璃瓶|盒裝|瓶裝|PTP|塑瓶|鋁袋)[^)）]*[)）]/g;

  // 藥名正規化:去包裝註記,只留英文大寫、數字、中文(與 tools/build_data.py 的資料同一套規則)
  function normName(name) {
    return (name || '').toUpperCase().replace(PACK, '').replace(/[^A-Z0-9一-鿿]/g, '').slice(0, 300);
  }

  // 從主診斷欄取 ICD-10 碼(例「急性上呼吸道感染 J069」→ J069);取不到回空字串
  function icdCode(text) {
    const m = /\b[A-Z]\d[0-9A-Z](?:\.?[0-9A-Z]{1,4})?\b/.exec((text || '').toUpperCase());
    return m ? m[0] : '';
  }

  const squash = (s) => (s || '').replace(/\s+/g, '');
  const clean = (s) => (s || '').replace(/[ \t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  const cellText = (el) => clean(el.innerText !== undefined ? el.innerText : el.textContent);

  // 表頭關鍵字 → 欄位。用「包含」比對,健保署改欄名的空白或換行不會壞
  const COLS = [
    ['drug', '藥品名稱'], ['ingredient', '成分名稱'], ['date', '就醫日期'], ['source', '來源'],
    ['usage', '用法用量'], ['days', '給藥日數'], ['qty', '藥品用量'], ['diag', '主診斷'],
  ];

  function headerMap(cells) {
    const map = {};
    cells.forEach((c, i) => {
      const t = squash(String(c.textContent));     // 表頭常一字一行(給/藥/日/數),整格去空白再比
      for (const [key, label] of COLS) if (!(key in map) && t.includes(label)) map[key] = i;
    });
    return ('drug' in map && 'date' in map) ? map : null;
  }

  // 把表格展開成矩形格子:rowspan 向下重複(同一次就醫的院所、日期合併儲存格),colspan 只填第一格
  function expandTable(table) {
    const trs = Array.from(table.rows || table.querySelectorAll('tr'));
    const grid = trs.map(() => []);
    trs.forEach((tr, r) => {
      let c = 0;
      for (const cell of Array.from(tr.children).filter((x) => /^(TH|TD)$/.test(x.tagName))) {
        while (grid[r][c] !== undefined) c++;
        const rs = Math.min(cell.rowSpan || 1, trs.length - r), cs = cell.colSpan || 1;
        const text = cellText(cell);
        for (let dr = 0; dr < rs; dr++) for (let dc = 0; dc < cs; dc++) grid[r + dr][c + dc] = dc === 0 ? text : '';
        c += cs;
      }
    });
    return grid.map((row, r) => Object.assign(Array.from(row, (v) => (v === undefined ? '' : v)), { tr: trs[r] }));
  }

  // 健保雲端自己把異常的列標成紅字;讀得到就拿來用(參考值分男女、或寫法認不得時靠它)
  function markedRed(tr) {
    const view = tr && tr.ownerDocument && tr.ownerDocument.defaultView;
    if (!view || !view.getComputedStyle) return false;
    for (const td of Array.from(tr.children)) {
      for (const node of [td, td.firstElementChild]) {
        const m = node && /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(view.getComputedStyle(node).color || '');
        if (m && +m[1] > 150 && +m[1] - Math.max(+m[2], +m[3]) > 70) return true;
      }
    }
    return false;
  }

  // 在文件裡找用藥表格。表頭與內容可能被拆成兩張 table(凍結表頭的表格元件),所以內容列另外找
  function findMedTable(doc) {
    for (const table of doc.querySelectorAll('table')) {
      const grid = expandTable(table);
      for (let r = 0; r < grid.length; r++) {
        const map = headerMap(grid[r].map((t) => ({ textContent: t })));
        if (!map) continue;
        const n = grid[r].length;
        let rows = grid.slice(r + 1).filter((row) => row.length === n);
        if (!rows.length) {
          let box = table.parentElement;
          for (let i = 0; i < 4 && box && !rows.length; i++, box = box.parentElement) {
            for (const other of box.querySelectorAll('table')) {
              if (other === table || table.contains(other) || other.contains(table)) continue;
              rows = rows.concat(expandTable(other).filter((row) => row.length === n));
            }
          }
        }
        return { table, map, rows };
      }
    }
    return null;
  }

  function readMeds(doc) {
    const found = findMedTable(doc);
    if (!found) return null;
    const { map, rows } = found;
    const get = (row, key) => (key in map && row[map[key]] ? row[map[key]] : '');
    const meds = [];
    for (const row of rows) {
      const drug = get(row, 'drug').replace(/\n/g, ' ');
      if (!drug || squash(drug) === '藥品名稱') continue;
      meds.push({
        drug,
        ingredient: get(row, 'ingredient').replace(/\n/g, ' '),
        date: squash(get(row, 'date')),
        source: get(row, 'source').split('\n')[0],     // 只留院所名,不留機構代碼
        usage: get(row, 'usage').replace(/\n/g, ' '),
        days: squash(get(row, 'days')),
        qty: squash(get(row, 'qty')),
        icd: icdCode(get(row, 'diag')),
      });
    }
    return meds;
  }

  // ───────── 健康存摺「用藥紀錄詳細資料」 ─────────
  // 這頁沒有 <table>:每個欄位是 <li><span class="title">標籤</span>(中間夾隱藏 input)<span class="ctn">值</span></li>。
  // 標籤去空白後要「完全相同」才算(健保雲端表頭用「包含」;這裡不行:其他檢驗資料頁有「檢驗檢查醫囑名稱」)。
  // 只在找不到用藥表格時才用,健保雲端的表格比對不受影響
  // 這頁有中英切換(EN,直接換掉畫面上的字):.multiLang 的元素後面跟著 <input type=hidden value="中文||English">。
  // 標籤與值都取隱藏 input 的中文那半,切到英文版讀到的跟中文版一樣;沒有 input 才看畫面上的字
  function bilingual(el) {
    if (el.classList && el.classList.contains('multiLang')) {
      for (let n = el.nextElementSibling; n && n.tagName === 'INPUT'; n = n.nextElementSibling) {
        if (n.type === 'hidden' && n.value.includes('||')) {
          const [zh, en] = n.value.split('||');
          return { zh: clean(zh), en: clean(en || '') };
        }
      }
    }
    return null;
  }
  const zhText = (el) => { const b = bilingual(el); return (b && b.zh) || cellText(el); };
  // 沒有隱藏 input、畫面又是英文時的標籤(健康存摺 EN 模式實際的字)
  const EN_LABELS = {
    provider: '醫事機構', internationalclassificationofdiseases: '疾病分類', ordercodemedication: '醫囑代碼',
    medication: '醫囑名稱', classificationofpharmacology: '藥品藥理分類',
    nooforders: '藥品用量', medicationdays: '給藥日數',
  };
  function liLabel(li) {
    const t = li.querySelector('.title');
    if (!t) return '';
    const s = squash(zhText(t)).replace(/[:：]$/, '');
    return EN_LABELS[s.toLowerCase().replace(/[^a-z]/g, '')] || s;
  }
  function liValue(li) {
    const v = li.querySelector('.ctn');
    if (v) return zhText(v);
    const t = li.querySelector('.title');
    return clean(li.textContent.replace(t ? t.textContent : '', ''));
  }
  const labeled = (root, label) => Array.from(root.querySelectorAll('li')).filter((li) => liLabel(li) === label);
  const field = (root, label) => { const li = labeled(root, label)[0]; return li ? liValue(li) : ''; };
  // 從 el 往上找,第一個含有 label 欄位的祖先
  function upTo(el, label) {
    for (let p = el; p && p.querySelectorAll; p = p.parentElement) if (labeled(p, label).length) return p;
    return null;
  }

  // 醫囑代碼連到食藥署的藥品查詢;只收這個網站的 https 連結
  function drugInfoUrl(li) {
    const a = li && li.querySelector('.ctn a[href]');
    if (!a) return '';
    try {
      const u = new URL(a.getAttribute('href'), a.ownerDocument.baseURI);
      return u.protocol === 'https:' && u.hostname === 'lmspiq.fda.gov.tw' ? u.href : '';
    } catch (e) { return ''; }
  }

  function readMhbMeds(doc) {
    const names = labeled(doc, '醫囑名稱');
    if (!names.length) return null;
    const meds = [];
    for (const li of names) {
      // 藥名:對照表用的是健保署的英文藥名,所以先取英文那半,中文那半留著顯示
      const v = li.querySelector('.ctn'), b = v && bilingual(v);
      const zh = b ? b.zh : '', en = b ? b.en : '';
      const drug = (en || liValue(li)).replace(/\n/g, ' ');
      if (!drug) continue;
      // 一筆藥品醫囑一個 .blue_group;沒有這個 class 就往上找到含「給藥日數」的那層
      const group = li.closest('.blue_group') || upTo(li, '給藥日數') || li.parentElement;
      // 同一組裡要有藥品才有的欄位,才算用藥紀錄
      if (!labeled(group, '給藥日數').length && !labeled(group, '藥品藥理分類').length) continue;
      const record = upTo(group, '醫事機構') || doc;
      const cal = record.querySelector('.calendar');
      const date = /\d{2,4}\/\d{1,2}\/\d{1,2}/.exec(cal ? cal.textContent : '');   // 「115/11/10　藥局」→ 115/11/10
      meds.push({
        drug,
        ingredient: '',
        date: date ? date[0] : '',
        source: field(record, '醫事機構').split('\n')[0],
        usage: '',
        days: squash(field(group, '給藥日數')).replace(/天$/, ''),
        qty: squash(field(group, '藥品用量')),
        icd: icdCode(field(record, '疾病分類')),      // 「I10/本態性(原發性)高血壓」→ I10
        code: squash(field(group, '醫囑代碼')),
        cls: field(group, '藥品藥理分類'),
        info: drugInfoUrl(labeled(group, '醫囑代碼')[0]),
        alt: zh && zh !== drug ? zh : '',               // 健康存摺中文版顯示的藥名(和英文藥名不同時)
      });
    }
    return meds.length ? meds : null;     // 沒有一筆像藥品的就當作不是用藥頁
  }

  // 內容腳本用:先找健保雲端的用藥表格,找不到再看是不是健康存摺的用藥明細
  // ───────── 食藥署藥品許可證頁(lmspiq.fda.gov.tw DRPIQ1000Result) ─────────
  // 一顆藥,不是病人紀錄。標籤是 td.header-cell,值是緊接的 td.cell;許可證字號在 td.title。
  // 資料要等幾秒才來,之前品名都是「--」,這時回 null,等 MutationObserver 下一次再讀
  function readFdaLicense(doc) {
    const lic = Array.from(doc.querySelectorAll('td.title'), (td) => squash(td.textContent)).find((t) => /字第\d{6}號$/.test(t));
    if (!lic) return null;
    const pairs = {};
    for (const td of doc.querySelectorAll('td.header-cell')) {
      const k = squash(td.textContent), v = td.nextElementSibling;
      if (!(k in pairs) && v && v.classList.contains('cell')) pairs[k] = clean(v.textContent);
    }
    if (!('中文品名' in pairs) || !('英文品名' in pairs)) return null;
    const val = (k) => (pairs[k] && pairs[k] !== '--' ? pairs[k] : '');
    const en = val('英文品名'), zh = val('中文品名');
    if (!en) return null;
    return [{
      drug: en, alt: zh !== en ? zh : '', license: lic,
      ingredient: val('主成分略述'), cls: val('藥品類別'),
      date: '', source: val('藥商名稱'), usage: '', days: '', qty: '', icd: '', code: lic,
    }];
  }
  const isFdaPage = (doc) => !!(doc.location && doc.location.hostname === 'lmspiq.fda.gov.tw');

  // 內容腳本用:健保雲端的用藥表格 → 健康存摺的用藥明細 → 食藥署許可證頁(只在那個網站),依序找
  const readPageMeds = (doc) => readMeds(doc) || readMhbMeds(doc) || (isFdaPage(doc) ? readFdaLicense(doc) : null);

  // 依就醫日期(新到舊)+ 院所分組;同組同藥合併
  function groupMeds(meds) {
    const groups = new Map();
    for (const m of meds) {
      const key = m.date + '\u0001' + m.source + '\u0001' + (m.icd || '');
      if (!groups.has(key)) groups.set(key, { date: m.date, source: m.source, icd: m.icd || '', items: new Map() });
      const items = groups.get(key).items;
      const k = normName(m.drug) || m.drug;
      if (!items.has(k)) items.set(k, m);
    }
    return Array.from(groups.values())
      .map((g) => ({ date: g.date, source: g.source, icd: g.icd, items: Array.from(g.items.values()) }))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }

  // ───────── 仿單(食藥署 mcp.fda.gov.tw/im_detail_1/<許可證字號>) ─────────
  const MCP = 'https://mcp.fda.gov.tw';
  // 現行仿單 = 表頭剛好是「序號|結果」那張表裡的 /insert/pdfcasefile/ 連結(版本表、歷史仿單不算)。
  // 有的字號會被轉到 /im_detail_pdf/ 頁,那裡仿單放在「項次|檔案名稱|上傳日期」表;一般頁的這種表放別的附件、沒有 pdfcasefile 連結。
  // 先找「序號|結果」,沒有才找「項次|檔案名稱|上傳日期」。一律轉成 https、只收 mcp.fda.gov.tw
  function parseInsertPage(doc) {
    for (const want of ['序號結果', '項次檔案名稱上傳日期']) {
      const files = insertFiles(doc, want);
      if (files.length) return files;
    }
    return [];
  }
  function insertFiles(doc, want) {
    for (const table of doc.querySelectorAll('table')) {
      const head = table.rows && table.rows[0];
      if (!head || squash(head.textContent) !== want) continue;
      const files = [];
      for (const a of table.querySelectorAll('a[href*="/insert/pdfcasefile/"]')) {
        try {
          const u = new URL(a.getAttribute('href'), MCP);
          if (u.hostname !== 'mcp.fda.gov.tw') continue;
          u.protocol = 'https:';
          files.push({ name: clean(a.textContent) || '仿單', url: u.href });
        } catch (e) { /* 壞掉的網址略過 */ }
      }
      if (files.length) return files;
    }
    return [];
  }

  // 食藥署的頁面有 onclick 等行內事件和 <script>;側欄用 DOMParser 解析時 Chrome 會擋下並在主控台報 CSP 違規。
  // 解析前先拿掉(只需要表格和連結)
  const stripScripts = (html) => html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // 只在使用者按「仿單」時才連線,只帶許可證字號。結果存在 storage(有檔案 7 天、查無 1 天);連線失敗不存,下次再試
  const INSERT_DAYS = { found: 7, none: 1 };
  const insertUrl = (license) => MCP + '/im_detail_1/' + encodeURIComponent(license);
  async function getInserts(license, { fetch: get, storage, parse, now = Date.now() }) {
    const key = 'seeurmeds:insert2:' + license;   // 2:im_detail_pdf 頁也讀得到之後,舊的「查無」快取不用
    try {
      const c = JSON.parse(storage.getItem(key));
      if (c && Array.isArray(c.files) && now - c.t < (c.files.length ? INSERT_DAYS.found : INSERT_DAYS.none) * 864e5) return c.files;
    } catch (e) { /* 沒有快取 */ }
    const r = await get(insertUrl(license), { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const files = parseInsertPage(parse(stripScripts(await r.text())));
    try { storage.setItem(key, JSON.stringify({ t: now, files })); } catch (e) { /* 存不了就算了 */ }
    return files;
  }

  // 外觀照原圖(…/shapeImg/<編號>?c=o):邊下載邊回報進度(onProgress(已下載, 總大小)),載完回傳 data:image 網址。
  // 只收食藥署外觀照的原圖網址;給側欄用(它有 mcp.fda.gov.tw 權限),再交給頁面上的燈箱
  const ORIGINAL_RE = /^https:\/\/mcp\.fda\.gov\.tw\/insert\/shapeImg\/[\w-]+\?c=o$/;
  async function fetchOriginalImage(url, onProgress, { fetch: get, now = () => Date.now() }) {
    if (!ORIGINAL_RE.test(url)) throw new Error('不是食藥署外觀照原圖網址');
    const r = await get(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
    const type = (r.headers.get('content-type') || '').split(';')[0].trim();
    if (!/^image\//.test(type)) throw new Error('不是圖片');
    const total = +r.headers.get('content-length') || 0, reader = r.body.getReader(), parts = [];
    let got = 0, last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      if (now() - last >= 100) { last = now(); onProgress(got, total); }      // 最多每 0.1 秒報一次
    }
    if (!got) throw new Error('空的');
    onProgress(got, total || got);
    let bin = '';
    for (const p of parts) for (let i = 0; i < p.length; i += 0x8000) bin += String.fromCharCode.apply(null, p.subarray(i, i + 0x8000));
    return 'data:' + type + ';base64,' + btoa(bin);
  }

  // 用許可證字號找(食藥署許可證頁有字號,比藥名準)
  function lookupLicense(data, license) {
    if (!data._byLic) Object.defineProperty(data, '_byLic', { value: new Map(data.lic.map((r, i) => [r[0], i])) });
    const i = data._byLic.get(license);
    if (i === undefined) return null;
    const row = data.lic[i], o = {};
    data.fields.forEach((f, j) => { o[f] = row[j] ?? ''; });
    return o;
  }

  function lookup(data, drugName) {
    const i = data.names[normName(drugName)];
    if (i === undefined) return null;
    const row = data.lic[i], o = {};
    data.fields.forEach((f, j) => { o[f] = row[j] ?? ''; });   // 列尾的空欄位沒寫進檔案
    return o;
  }

  // ───────── 檢驗 ─────────
  const LAB_COLS = [
    ['item', '檢驗項目'], ['result', '檢驗結果'], ['date', '檢驗日期'], ['unit', '單位'],
    ['ref', '參考值'], ['specimen', '檢體'], ['source', '來源'],
  ];

  function labHeaderMap(cells) {
    const map = {};
    cells.forEach((c, i) => {
      const t = squash(String(c).split('\n')[0]);
      for (const [key, label] of LAB_COLS) if (!(key in map) && t.includes(label)) map[key] = i;
    });
    return ('item' in map && 'result' in map) ? map : null;
  }

  // 找「檢查檢驗結果」表格(表頭要同時有 檢驗項目、檢驗結果);表頭與內容分兩張 table 的情形同用藥表
  function findLabTable(doc) {
    for (const table of doc.querySelectorAll('table')) {
      const grid = expandTable(table);
      for (let r = 0; r < grid.length; r++) {
        const map = labHeaderMap(grid[r]);
        if (!map) continue;
        const n = grid[r].length;
        let rows = grid.slice(r + 1).filter((row) => row.length === n);
        if (!rows.length) {
          let box = table.parentElement;
          for (let i = 0; i < 4 && box && !rows.length; i++, box = box.parentElement) {
            for (const other of box.querySelectorAll('table')) {
              if (other === table || table.contains(other) || other.contains(table)) continue;
              rows = rows.concat(expandTable(other).filter((row) => row.length === n));
            }
          }
        }
        return { table, map, rows };
      }
    }
    return null;
  }

  const oneLine = (s) => (s || '').replace(/\s*\n\s*/g, ' ').trim();

  function readLabs(doc) {
    const found = findLabTable(doc);
    if (!found) return null;
    const { map, rows } = found;
    const get = (row, key) => (key in map && row[map[key]] ? row[map[key]] : '');
    const labs = [];
    for (const row of rows) {
      const item = oneLine(get(row, 'item'));
      if (!item || squash(item) === '檢驗項目') continue;
      labs.push({
        item,
        result: oneLine(get(row, 'result')),
        unit: oneLine(get(row, 'unit')),
        ref: oneLine(get(row, 'ref')),
        specimen: oneLine(get(row, 'specimen')),
        date: squash(get(row, 'date')),
        source: get(row, 'source').split('\n')[0],     // 只留院所名
        marked: markedRed(row.tr),
      });
    }
    return labs;
  }

  // 項目名稱正規化:全形轉半形、小寫、去開頭的健保醫令碼、空白壓成一格
  function normLabName(name) {
    return (name || '').normalize('NFKC').toLowerCase().replace(/^\s*\d{5}[a-z]\d?\s*[-:]?\s*/, '')
      .replace(/\s+/g, ' ').trim();
  }

  // 檢體:'u' 尿液、'b' 血液、'' 看不出來。尿素氮、尿酸的「尿」不算
  function labCtx(lab) {
    const name = normLabName(lab.item).replace(/尿素氮|尿酸|尿素/g, '');
    const sp = (lab.specimen || '').toLowerCase();
    if (/尿|urine/.test(sp) || /尿|urine|urinary|\(u\)|\bu-|sediment/.test(name) || /\/\s*[hl]pf/i.test(lab.unit + ' ' + lab.result)) return 'u';
    if (/血|serum|plasma/.test(sp) || /血清|serum|gas|vein|\(v\)|arter|靜脈|動脈/.test(name)) return 'b';
    return '';
  }

  function compileLabDict(dict) {
    if (!dict._rules) {
      Object.defineProperty(dict, '_rules', { value: dict.items.map((it) => ({ ...it, rx: new RegExp(it.re, 'i') })) });
    }
    return dict._rules;
  }

  // 回傳字典項目;對不到回 null(不猜)
  function matchLab(dict, lab) {
    const name = normLabName(lab.item), ctx = labCtx(lab);
    if (dict.skip && (dict._skip || Object.defineProperty(dict, '_skip', { value: new RegExp(dict.skip, 'i') })._skip).test(name)) return null;
    for (const r of compileLabDict(dict)) {
      if (r.ctx === 'u' && ctx !== 'u') continue;
      if (r.ctx === 'b' && ctx !== 'b') continue;
      if (r.ctx === 'u?' && ctx === 'b') continue;
      if (r.ctx === 'b?' && ctx === 'u') continue;
      if (r.rx.test(name)) return r;
    }
    return null;
  }

  const normUnit = (u) => (u || '').normalize('NFKC').toLowerCase().replace(/[\s^]/g, '').replace(/[μµ]/g, 'u')
    .replace(/^(-|無|none|na|n\/a)$/, '');
  const unitCompat = (a, b) => !a || !b || a === b || a.startsWith(b) || b.startsWith(a);

  // 檢驗結果 → 數值與顯示文字。「32.1 g/dL」→ 32.1;「Negative -」→ 文字 Negative;「<0.5」保留比較符號
  function parseResult(result, unit) {
    let text = (result || '').normalize('NFKC').trim();      // 全形數字、全形 < > 轉半形
    unit = (unit || '').normalize('NFKC');
    if (unit && text.toLowerCase().endsWith(unit.toLowerCase())) text = text.slice(0, text.length - unit.length).trim();
    text = text.replace(/\s+-$/, '').trim();
    const m = /^([<>≦≧≤≥]=?)?\s*(-?\d+(?:,\d{3})*(?:\.\d+)?)(?![\d\/:+-])/.exec(text);
    let num = null, rest = '';
    if (m) {
      num = parseFloat(m[2].replace(/,/g, ''));
      rest = text.slice(m[0].length).trim();
      if (!unit && rest) { unit = rest; }
      text = (m[1] || '') + m[2];
    }
    return { text, num: m && !m[1] ? num : null, approx: m && m[1] ? num : null, op: m && m[1] ? m[1][0] : '', unit: unit || '' };
  }

  // 參考值 →{lo, hi}。看得懂的格式:[31-36][]、[上限][下限]、<130、>60、3.5~5.0;[0][0]、分男女的不判斷
  function parseRef(ref) {
    const t = (ref || '').normalize('NFKC').replace(/\s+/g, '');
    if (!t || /男|女|[mf]:/i.test(t)) return null;
    const parts = Array.from(t.matchAll(/\[([^\]]*)\]/g), (m) => m[1]);
    const num = (s) => (/^-?\d+(\.\d+)?$/.test(s) ? parseFloat(s) : null);
    const range = (s) => {
      let m = /^(-?\d+(?:\.\d+)?)[-~~至](-?\d+(?:\.\d+)?)$/.exec(s);
      if (m) return { lo: parseFloat(m[1]), hi: parseFloat(m[2]) };
      m = /^[<≦≤]=?(\d+(?:\.\d+)?)$/.exec(s);
      if (m) return { lo: null, hi: parseFloat(m[1]) };
      m = /^[>≧≥]=?(\d+(?:\.\d+)?)$/.exec(s);
      if (m) return { lo: parseFloat(m[1]), hi: null };
      return null;
    };
    let out = null;
    if (parts.length) {
      const a = parts[0], b = parts[1] || '';
      out = range(a) || (a === '' ? range(b) : null);       // 有的院所寫成 [][<150]
      if (!out && num(a) !== null && num(b) !== null) out = { lo: num(b), hi: num(a) };
      if (!out && num(a) !== null && b === '') out = null;
    } else out = range(t);
    if (!out) return null;
    if ((out.lo || 0) === 0 && (out.hi || 0) === 0) return null;
    if (out.lo !== null && out.hi !== null && out.lo > out.hi) return null;
    return out;
  }

  // op:結果寫成「>1000」「<0.5」時的符號。只有方向確定才判(>1000 超過上限算高;<0.5 不知道實際多少,不拿來判高)
  function labFlag(num, ref, approx, op) {
    if (num === null && ref && approx != null) {
      if (/[>≧≥]/.test(op) && ref.hi !== null && approx >= ref.hi) return 'H';
      if (/[<≦≤]/.test(op) && ref.lo !== null && approx <= ref.lo) return 'L';
      return '';
    }
    if (num === null || !ref) return '';
    if (ref.hi !== null && num > ref.hi) return 'H';
    if (ref.lo !== null && num < ref.lo) return 'L';
    return '';
  }

  // 民國或西元日期 → 可比較的數字(yyyymmdd);看不懂回 0
  function dateNum(d) {
    const m = /^(\d{2,4})[\/.-](\d{1,2})[\/.-](\d{1,2})/.exec(d || '');
    if (!m) return 0;
    const y = +m[1] < 1911 ? +m[1] + 1911 : +m[1];
    return y * 10000 + +m[2] * 100 + +m[3];
  }

  // 長期用藥:最近半年內、給藥日數 ≥ 28 天;同一個藥(不分院所、不分次)只留最近一次,新到舊
  // today:Date,預設現在
  function longTermMeds(meds, today) {
    const t = today || new Date();
    const c = new Date(t.getFullYear(), t.getMonth() - 6, t.getDate());
    const cutoff = c.getFullYear() * 10000 + (c.getMonth() + 1) * 100 + c.getDate();
    const seen = new Map();
    for (const m of meds) {
      const d = dateNum(m.date);
      if (!d || d < cutoff || !(parseInt(m.days, 10) >= 28)) continue;
      const k = normName(m.drug) || m.drug;
      const old = seen.get(k);
      if (!old || d > old.d) seen.set(k, { d, m });
    }
    return Array.from(seen.values()).sort((a, b) => b.d - a.d).map((x) => x.m);
  }

  // 同一種檢驗(不分院所、不分寫法)收在一起,新到舊;對不到字典的照原名各自成組放「其他」
  function groupLabs(labs, dict) {
    const groups = new Map();
    for (const lab of labs) {
      const hit = matchLab(dict, lab);
      const key = hit ? hit.key : 'raw:' + normLabName(lab.item) + (labCtx(lab) === 'u' ? '|u' : '');
      if (!groups.has(key)) {
        const nonlab = !hit && dict.nonlab && new RegExp(dict.nonlab, 'i').test(normLabName(lab.item));
        groups.set(key, { key, name: hit ? hit.name : lab.item, cat: hit ? hit.cat : nonlab ? '影像與篩檢' : '未歸類', matched: !!hit, points: [], seen: new Set() });
      }
      const g = groups.get(key);
      const r = parseResult(lab.result, lab.unit), ref = parseRef(lab.ref);
      const sig = [lab.date, lab.source, lab.item, lab.result].join('\u0001');
      if (g.seen.has(sig)) continue;
      g.seen.add(sig);
      g.points.push({
        date: lab.date, t: dateNum(lab.date), text: r.text, num: r.num, unit: r.unit, ref: lab.ref, range: ref,
        flag: labFlag(r.num, ref, r.approx, r.op) || (lab.marked ? 'A' : ''), source: lab.source, item: lab.item,   // A=健保雲端標紅,方向不明
      });
    }
    const out = dict.cats.map((cat) => ({ cat, items: [] }));
    for (const g of groups.values()) {
      g.points.sort((a, b) => b.t - a.t);
      // 圖只畫單位相同(或沒寫單位)的數值;以最新一筆有單位的為準,不換算
      const base = normUnit((g.points.find((p) => p.num !== null && normUnit(p.unit)) || {}).unit);
      for (const p of g.points) p.plot = p.num !== null && p.t > 0 && unitCompat(normUnit(p.unit), base);
      delete g.seen;
      out.find((c) => c.cat === g.cat).items.push(g);
    }
    for (const c of out) c.items.sort((a, b) => (b.points[0].t - a.points[0].t) || a.name.localeCompare(b.name));
    return out.filter((c) => c.items.length);
  }

  // 長期用藥 → 可貼進 AI 對話的提示詞(查「再加一個藥」的交互作用)。只放藥名、成分、用法;不放院所、日期、診斷
  // items:[{drug, zh, ingredient, usage}];add:想加的藥(使用者在輸入框打的字)
  function interactionPrompt(items, add) {
    const lines = items.map((x, i) => `${i + 1}. ${x.drug}${x.zh ? '（' + x.zh + '）' : ''}`
      + (x.ingredient ? '｜成分：' + x.ingredient : '') + (x.usage ? '｜用法：' + x.usage : ''));
    return [
      '我是醫師。以下是一位病人目前的長期用藥（近半年內、每次開立 28 天以上），共 ' + items.length + ' 種：',
      '',
      ...lines,
      '',
      '我想再加上這個藥：' + String(add || '').replace(/\s+/g, ' ').trim(),
      '',
      '請幫我檢查：',
      '1. 新加的藥和上面每一個藥之間的交互作用。逐項列出：嚴重程度（禁忌／嚴重／中度／輕度）、機轉、臨床上會看到什麼、建議怎麼處理（避免併用、調整劑量、監測項目）。',
      '2. 複方藥請拆成各成分來看。',
      '3. 沒有已知交互作用的組合，請明講「未查到」，不要省略。',
      '4. 順帶指出上面長期用藥彼此之間嚴重程度屬於「禁忌」或「嚴重」的交互作用，以及重複用藥（同成分或同類藥）。',
      '5. 不確定或資料不足的地方請直接說不確定，不要猜；請註明依據（仿單、交互作用資料庫或文獻）。',
      '',
      '請用繁體中文回答，藥名寫英文學名並附台灣商品名，先用一張表列出重點，再分項說明。',
    ].join('\n');
  }

  const api = { icdCode, normName, readMeds, readMhbMeds, readFdaLicense, readPageMeds, groupMeds, lookup, lookupLicense, parseInsertPage, getInserts, insertUrl, fetchOriginalImage, stripScripts, findMedTable,
    readLabs, findLabTable, normLabName, labCtx, matchLab, parseResult, parseRef, labFlag, dateNum, groupLabs, longTermMeds, interactionPrompt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SeeUrMeds = api;
})(typeof self !== 'undefined' ? self : this);
