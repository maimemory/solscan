import * as store from './store.js';
import * as sheets from './sheets.js';
import { SHEET_TITLE } from './config.js';
import { startBarcode, stopBarcode, decodeImage } from './scanner.js';
import { startOcr, stopOcr, recognizeNumbers, extractNumbers } from './ocr.js';
import { escapeHtml, torchControl, unlockAudio, beep } from './util.js';

const $ = id => document.getElementById(id);

const ui = {
  count: $('count'), list: $('list'), empty: $('empty'), continuous: $('continuous'),
  sheetsBtn: $('btn-sheets'), toast: $('toast'),
  modal: $('modal'), modalTitle: $('modal-title'), modalMsg: $('modal-msg'), modalActions: $('modal-actions'),
};

// ---------- Small UI helpers ----------

let toastTimer = null;
function toast(msg, ms = 2200) {
  ui.toast.textContent = msg;
  ui.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('show'), ms);
}

/** Bottom action sheet. actions: [{ label, danger?, run }]. Resolves when closed. */
function sheet(title, message, actions, cancelLabel = 'ยกเลิก') {
  ui.modalTitle.textContent = title;
  ui.modalMsg.textContent = message || '';
  ui.modalActions.innerHTML = '';
  const close = () => { ui.modal.hidden = true; };
  for (const a of actions) {
    const b = document.createElement('button');
    b.textContent = a.label;
    if (a.danger) b.className = 'danger';
    b.onclick = () => { close(); a.run(); };
    ui.modalActions.appendChild(b);
  }
  if (cancelLabel) {
    const c = document.createElement('button');
    c.className = 'cancel';
    c.textContent = cancelLabel;
    c.onclick = close;
    ui.modalActions.appendChild(c);
  }
  ui.modal.hidden = false;
  ui.modalActions.firstChild?.focus();
}

ui.modal.addEventListener('click', e => { if (e.target === ui.modal) ui.modal.hidden = true; });

function alertBox(title, message) { sheet(title, message, [], 'ตกลง'); }

// ---------- List ----------

function render() {
  const recs = store.all();
  const n = recs.length;
  ui.count.textContent = `บันทึกไว้ ${n} รายการ`;
  ui.empty.hidden = n > 0;
  const connected = sheets.isConfigured() && sheets.isConnected();
  ui.list.innerHTML = recs.map((r, i) => {
    let meta = `#${n - i}  ·  ${escapeHtml(r.f.replace(/_/g, ' '))}  ·  ${store.displayDate(r.t)}`;
    if (connected) meta += `  ·  ${r.s ? '☁✓' : '☁ รอส่ง'}`;
    return `<button class="item" data-i="${i}"><div class="item-code">${escapeHtml(r.c)}</div>` +
      `<div class="item-meta">${meta}</div></button>`;
  }).join('');
  renderSheetsButton();
}

ui.list.addEventListener('click', e => {
  const btn = e.target.closest('.item');
  if (btn) showItemMenu(store.all()[Number(btn.dataset.i)]);
});

function addRecord(format, content) {
  const recs = store.all();
  const dup = recs.length > 0 && recs[0].c === content;
  store.add(format, content);
  render();
  toast(dup ? `บันทึกแล้ว (ซ้ำกับรายการล่าสุด): ${content}` : `บันทึกแล้ว: ${content}`);
  requestSync(false);
}

function showItemMenu(r) {
  if (!r) return;
  const actions = [
    { label: 'คัดลอก', run: () => copy(r.c) },
    { label: 'แชร์ข้อความ', run: () => shareText(r.c) },
  ];
  if (/^https?:\/\//i.test(r.c.trim())) {
    actions.push({ label: 'เปิดลิงก์', run: () => window.open(r.c.trim(), '_blank', 'noopener') });
  }
  actions.push({ label: 'ลบรายการนี้', danger: true, run: () => { store.remove(r); render(); } });
  const title = r.c.length > 80 ? r.c.slice(0, 80) + '…' : r.c;
  sheet(title, '', actions);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('คัดลอกแล้ว');
  } catch {
    toast('คัดลอกไม่สำเร็จ');
  }
}

async function shareText(text) {
  if (navigator.share) {
    try { await navigator.share({ text }); } catch { /* cancelled */ }
  } else {
    copy(text);
  }
}

// ---------- Share files ----------

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function shareFile(csv) {
  if (store.all().length === 0) { toast('ยังไม่มีข้อมูลให้แชร์'); return; }
  const file = csv ? store.exportCsv() : store.exportTxt();
  // Call share() synchronously inside the tap handler: iOS requires a fresh user gesture.
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
    } catch (e) {
      if (e.name !== 'AbortError') downloadFile(file);
    }
  } else {
    downloadFile(file);
    toast(`ดาวน์โหลด ${file.name} แล้ว`);
  }
}

$('btn-csv').onclick = () => shareFile(true);
$('btn-txt').onclick = () => shareFile(false);
$('btn-clear').onclick = () => {
  const n = store.all().length;
  if (!n) return;
  sheet('ล้างข้อมูลทั้งหมด?',
    `จะลบ ${n} รายการในเครื่อง และกู้คืนไม่ได้` +
    (sheets.isConnected() ? '\n(ข้อมูลที่ส่งเข้า Google Sheet แล้วจะไม่ถูกลบ)' : ''),
    [{ label: 'ลบทั้งหมด', danger: true, run: () => { store.clear(); render(); } }]);
};

// ---------- Continuous mode ----------

ui.continuous.checked = localStorage.getItem('solscan.continuous') === '1';
ui.continuous.onchange = () => localStorage.setItem('solscan.continuous', ui.continuous.checked ? '1' : '');

// ---------- Barcode / QR scanner ----------

const scanView = $('scan-view');
let lastScan = { text: '', at: 0 };

async function openBarcode() {
  unlockAudio();
  scanView.hidden = false;
  $('scan-hint').textContent = ui.continuous.checked
    ? 'โหมดต่อเนื่อง — กด ปิด เพื่อหยุด'
    : 'เล็งกล้องไปที่ Barcode หรือ QR code';
  try {
    // Add ?debug to the URL to show live frame/decoder info for troubleshooting on a phone.
    const debug = new URLSearchParams(location.search).has('debug')
      ? info => { $('scan-hint').textContent = info; }
      : null;
    const stream = await startBarcode($('scan-video'), $('scan-frame'), onBarcode, debug);
    setupTorch($('scan-torch'), stream);
  } catch (e) {
    closeBarcode();
    alertBox('สแกนไม่ได้', e.message);
  }
}

function onBarcode(text, format) {
  const now = Date.now();
  // The same code stays in view for many frames; ignore repeats for a moment.
  if (text === lastScan.text && now - lastScan.at < 2500) return;
  lastScan = { text, at: now };
  beep();
  addRecord(format, text);
  if (!ui.continuous.checked) closeBarcode();
}

function closeBarcode() {
  stopBarcode();
  scanView.hidden = true;
  $('scan-torch').hidden = true;
}

$('btn-scan').onclick = openBarcode;
$('scan-close').onclick = closeBarcode;

function setupTorch(btn, stream) {
  const torch = torchControl(stream);
  btn.hidden = !torch;
  btn.textContent = 'ไฟฉาย';
  btn.onclick = async () => {
    try { btn.textContent = (await torch.toggle()) ? 'ปิดไฟ' : 'ไฟฉาย'; } catch { /* unsupported */ }
  };
}

// ---------- Number OCR ----------

const ocrView = $('ocr-view');
const ocrInput = $('ocr-input');
const ocrChips = $('ocr-chips');
let ocrPaused = false;
let shownCandidates = '';

function setOcrPaused(p) {
  ocrPaused = p;
  $('ocr-pause').textContent = p ? 'อ่านต่อ' : 'หยุดภาพ';
}

function showCandidates(list) {
  const key = list.join('|');
  if (key === shownCandidates) return;
  shownCandidates = key;
  $('ocr-hint').textContent = list.length
    ? 'แตะตัวเลขที่ต้องการ แล้วแก้ไขได้ก่อนกดบันทึก'
    : 'เล็งกล้องให้ตัวเลขอยู่ในกรอบ…';
  ocrChips.innerHTML = '';
  for (const s of list) {
    const b = document.createElement('button');
    b.textContent = s;
    b.onclick = () => { ocrInput.value = s; setOcrPaused(true); };
    ocrChips.appendChild(b);
  }
}

function setOcrStatus(text) {
  const el = $('ocr-status');
  el.textContent = text;
  el.hidden = !text;
}

async function openNumber() {
  unlockAudio();
  ocrView.hidden = false;
  ocrInput.value = '';
  shownCandidates = null;
  showCandidates([]);
  setOcrPaused(false);
  setOcrStatus('กำลังเปิดกล้อง…');
  try {
    const stream = await startOcr($('ocr-video'), $('ocr-frame'), {
      onCandidates: showCandidates,
      onStatus: setOcrStatus,
      isPaused: () => ocrPaused,
    });
    setupTorch($('ocr-torch'), stream);
  } catch (e) {
    closeNumber();
    alertBox('สแกนตัวเลขไม่ได้', e.message);
  }
}

function closeNumber() {
  stopOcr();
  ocrView.hidden = true;
  $('ocr-torch').hidden = true;
  setOcrStatus('');
}

function saveNumber() {
  const v = ocrInput.value.trim();
  if (!v) { toast('ยังไม่ได้เลือกหรือพิมพ์ตัวเลข'); return; }
  beep();
  addRecord('NUMBER_OCR', v);
  if (ui.continuous.checked) {
    ocrInput.value = '';
    ocrInput.blur();
    setOcrPaused(false);
  } else {
    closeNumber();
  }
}

$('btn-number').onclick = openNumber;
$('ocr-close').onclick = closeNumber;
$('ocr-pause').onclick = () => setOcrPaused(!ocrPaused);
$('ocr-save').onclick = saveNumber;
ocrInput.addEventListener('keydown', e => { if (e.key === 'Enter') saveNumber(); });
ocrInput.addEventListener('focus', () => setOcrPaused(true));

// ---------- Google Sheets ----------

let busy = false;
let syncAgain = false;

function renderSheetsButton() {
  const b = ui.sheetsBtn;
  b.hidden = !sheets.isConfigured();
  if (b.hidden) return;
  if (!sheets.isConnected()) b.textContent = '☁ Google Sheets';
  else if (busy) b.textContent = '☁ กำลังส่ง…';
  else {
    const p = store.unsyncedCount();
    b.textContent = p === 0 ? '☁ Sheets ✓' : `☁ รอส่ง ${p}`;
  }
}

ui.sheetsBtn.onclick = () => {
  if (!sheets.isConnected()) {
    sheet('เชื่อมต่อ Google Sheets',
      `แอปจะสร้าง Spreadsheet ชื่อ "${SHEET_TITLE}" ใน Google Drive ของคุณ แล้วส่งผลสแกนทุกรายการเข้าไป\n\n` +
      'แอปเข้าถึงได้เฉพาะไฟล์ที่แอปสร้างเอง ไม่เห็นไฟล์อื่นใน Drive',
      [{ label: 'เชื่อมต่อ Google', run: () => sheets.beginLogin('connect', false) }]);
    return;
  }
  const p = store.unsyncedCount();
  sheet(p === 0 ? 'Google Sheets · ส่งครบแล้ว' : `Google Sheets · รอส่ง ${p} รายการ`, '', [
    { label: 'ซิงก์ตอนนี้', run: () => requestSync(true) },
    { label: 'เปิด Sheet', run: () => window.open(sheets.sheetUrl(sheets.sheetId()), '_blank', 'noopener') },
    {
      label: 'สร้าง Sheet ใหม่', run: () => sheet('สร้าง Sheet ใหม่',
        `จะสร้าง Spreadsheet ใหม่ และส่งข้อมูลทั้งหมด ${store.all().length} รายการในเครื่องเข้าไป Sheet เดิมยังอยู่ใน Drive`,
        [{ label: 'สร้าง', run: () => withToken('newsheet') }]),
    },
    {
      label: 'ยกเลิกการเชื่อมต่อ', danger: true, run: () => sheet('ยกเลิกการเชื่อมต่อ',
        'แอปจะหยุดส่งข้อมูลเข้า Sheet (Sheet และข้อมูลใน Drive ยังอยู่)\n\n' +
        'หากต้องการถอนสิทธิ์ทั้งหมด ไปที่ myaccount.google.com → ความปลอดภัย → การเชื่อมต่อกับแอปของบุคคลที่สาม',
        [{ label: 'ยกเลิกการเชื่อมต่อ', danger: true, run: () => { sheets.disconnect(); render(); } }]),
    },
  ]);
};

/** Run `after` with a token; leaves the page for Google sign-in if none is held. */
function withToken(after) {
  const token = sheets.validToken();
  if (token) runAfter(after, token, true);
  else sheets.beginLogin(after, true);
}

/** Upload pending rows. Non-interactive calls never leave the page to sign in. */
function requestSync(interactive) {
  if (!sheets.isConfigured() || !sheets.isConnected()) return;
  if (store.unsyncedCount() === 0) {
    if (interactive) toast('ส่งครบทุกรายการแล้ว');
    return;
  }
  if (busy) { syncAgain = true; return; }
  const token = sheets.validToken();
  if (token) runAfter('sync', token, interactive);
  else if (interactive) sheets.beginLogin('sync', true);
  // else: rows wait until the user taps sync (a token lasts ~1 hour in the browser)
}

async function runAfter(after, token, interactive) {
  if (busy) { toast('กำลังทำงานกับ Google Sheets อยู่ รอสักครู่'); return; }
  busy = true;
  renderSheetsButton();
  try {
    if (after === 'connect' || after === 'newsheet' || !sheets.isConnected()) {
      const id = await sheets.createSheet(token, SHEET_TITLE);
      sheets.setSheetId(id);
      store.resetSynced();
      toast(`สร้าง Spreadsheet "${SHEET_TITLE}" แล้ว`);
      render();
    }
    const batch = store.unsynced();
    if (batch.length) {
      await sheets.appendRecords(token, sheets.sheetId(), batch);
      store.markSynced(batch);
      if (interactive) toast(`ส่งเข้า Google Sheet แล้ว ${batch.length} รายการ`);
    }
  } catch (e) {
    syncAgain = false;
    handleSheetsError(e, after, interactive);
  } finally {
    busy = false;
    render();
    if (syncAgain) { syncAgain = false; requestSync(false); }
  }
}

function handleSheetsError(e, after, interactive) {
  let msg;
  if (e instanceof sheets.HttpError) {
    if (e.status === 401) {
      sheets.dropToken();
      if (interactive) { sheets.beginLogin(after, true); return; }
      return; // wait for the user to tap sync
    }
    if (e.status === 404) msg = 'ไม่พบ Sheet (อาจถูกลบไปแล้ว) — เลือก "สร้าง Sheet ใหม่" ในเมนู Google Sheets';
    else if (e.status === 403) msg = 'ไม่มีสิทธิ์เขียน Sheet หรือยังไม่ได้เปิด Google Sheets API ใน Google Cloud';
    else msg = `ส่งข้อมูลไม่สำเร็จ (รหัส ${e.status})`;
  } else {
    // fetch() network failure
    if (!interactive) return; // offline during auto-sync: rows wait in the device
    msg = 'เชื่อมต่ออินเทอร์เน็ตไม่ได้ ข้อมูลยังเก็บอยู่ในเครื่อง และจะส่งเมื่อออนไลน์';
  }
  if (interactive) alertBox('Google Sheets', msg);
  else toast(msg, 4000);
}

function handleRedirect() {
  const res = sheets.consumeRedirect();
  if (!res) return;
  if (res.error) {
    if (res.wasSilent && sheets.needsInteractive(res.error)) {
      sheets.beginLogin(res.after, false); // consent not yet given: show the real sign-in
      return;
    }
    const msg = {
      access_denied: 'ยกเลิกการเข้าสู่ระบบ',
      scope_denied: 'ต้องอนุญาตให้แอปสร้างและแก้ไขไฟล์ใน Drive จึงจะส่งเข้า Sheet ได้',
      state_mismatch: 'การเข้าสู่ระบบไม่ถูกต้อง ลองใหม่อีกครั้ง',
    }[res.error] || `เข้าสู่ระบบ Google ไม่สำเร็จ: ${res.error}`;
    alertBox('Google Sheets', msg);
    return;
  }
  runAfter(res.after, sheets.validToken(), true);
}

window.addEventListener('online', () => requestSync(false));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    store.reload();
    render();
    requestSync(false);
  } else {
    // iOS keeps the camera light on in the background otherwise.
    if (!scanView.hidden) closeBarcode();
    if (!ocrView.hidden) closeNumber();
  }
});

// ---------- Startup ----------

render();
handleRedirect();
requestSync(false);

navigator.storage?.persist?.().catch(() => {});

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('sw', e));
}

// Hooks for automated self-tests (no effect on normal use).
window.__solscan = { store, decodeImage, recognizeNumbers, extractNumbers, addRecord, render };
