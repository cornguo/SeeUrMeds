// 只讀用藥表格(藥名、成分、就醫日期、院所、用法、天數、主診斷 ICD-10 碼)、健康存摺的用藥明細(同上,加醫囑代碼、藥理分類)與檢驗表格(項目、結果、單位、參考值、檢體、日期、院所);不讀身分欄位、不存檔、不連網
(function () {
  'use strict';
  const { readPageMeds, readLabs } = self.SeeUrMeds;

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'seeurmeds:read') return;
    const meds = readPageMeds(document), labs = meds ? null : readLabs(document);
    if (meds || labs) sendResponse({ meds, labs });   // 沒有表格的 frame 不回話,讓有表格的 frame 回
  });

  // 側欄點外觀照或「仿單」:在頁面上開燈箱(只在最上層的 frame 開,免得每個 frame 各開一個)
  // 原圖由側欄代載(它有權限),進度一路傳回來
  const progress = new Map();
  const fetchOriginal = (url, onProgress) => new Promise((ok, no) => {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2);
    progress.set(id, onProgress);
    const end = () => progress.delete(id);
    chrome.runtime.sendMessage({ type: 'seeurmeds:fetchOriginal', url, id })
      .then((r) => { end(); if (r && r.data) ok(r.data); else no(new Error('側欄沒有載到')); }, (e) => { end(); no(e); });
  });
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || window !== window.top) return;
    const lb = self.SeeUrMedsLightbox;
    if (msg.type === 'seeurmeds:originalProgress') { const f = progress.get(msg.id); if (f) f(msg.got, msg.total); return; }
    if (msg.type === 'seeurmeds:showImage') lb.showLightbox(document, { src: msg.src, title: msg.title, fetchOriginal });
    else if (msg.type === 'seeurmeds:showDocs') lb.showDocs(document, msg);
    else return;
    sendResponse(true);
  });

  // 表格內容變了(換病人、換頁、排序)就通知側欄重讀
  let timer = null, last = '';
  const notify = () => {
    const meds = readPageMeds(document), labs = meds ? null : readLabs(document);
    if (!meds && !labs && !last) return;
    // 表格不見了(換病人、離開用藥頁)也要通知,側欄才會清掉上一位的結果
    const sig = meds ? meds.length + '|' + meds.map((m) => m.date + m.icd + m.drug).join('|')
      : labs ? 'L' + labs.length + '|' + labs.map((l) => l.date + l.item + l.result).join('|') : '';
    if (sig === last) return;
    last = sig;
    try { chrome.runtime.sendMessage({ type: 'seeurmeds:changed' }).catch(() => {}); } catch (e) { /* 側欄沒開 */ }
  };
  new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(notify, 600); })
    .observe(document.documentElement, { childList: true, characterData: true, subtree: true });   // characterData:健康存摺(Vue)換筆、切中英是直接改文字
})();
