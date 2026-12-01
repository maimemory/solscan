// Scan records kept in this browser (localStorage). Newest first.
// Record shape: { t: epoch ms, f: format, c: content, s: synced-to-Sheets }

const KEY = 'solscan.records.v1';
let records = load();

function load() {
  try {
    const arr = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(arr) ? arr.filter(r => r && typeof r.c === 'string') : [];
  } catch {
    return [];
  }
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(records));
  } catch (e) {
    console.error('save failed', e);
  }
}

/** Re-read from storage (another tab may have changed it). */
export function reload() { records = load(); }

export function all() { return records; }

export function add(format, content) {
  const r = { t: Date.now(), f: format || '', c: content, s: false };
  records.unshift(r);
  save();
  return r;
}

export function remove(record) {
  const i = records.indexOf(record);
  if (i >= 0) { records.splice(i, 1); save(); }
}

export function clear() { records = []; save(); }

/** Not yet sent to Google Sheets, oldest first so sheet rows stay chronological. */
export function unsynced() { return records.filter(r => !r.s).reverse(); }

export function unsyncedCount() { return records.reduce((n, r) => n + (r.s ? 0 : 1), 0); }

export function markSynced(list) {
  // Match by time+content: `records` may have been reloaded since the batch was taken.
  const keys = new Set(list.map(r => r.t + '\u0000' + r.c));
  for (const r of records) if (keys.has(r.t + '\u0000' + r.c)) r.s = true;
  save();
}

export function resetSynced() { for (const r of records) r.s = false; save(); }

// ---------- Export ----------

const pad = n => String(n).padStart(2, '0');

export function formatDate(t, forFile = false) {
  const d = new Date(t);
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return forFile ? `${date.replace(/-/g, '')}_${time.replace(/:/g, '')}` : `${date} ${time}`;
}

export function displayDate(t) {
  const d = new Date(t);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function csvField(s) {
  if (s == null) return '';
  s = String(s);
  // Numeric codes: ="..." so Excel keeps leading zeros and does not show 1.2E+12.
  if (/^[0-9]{2,}$/.test(s)) return `="${s}"`;
  const quote = /[",\r\n]/.test(s);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // block spreadsheet formula injection
  s = s.replace(/"/g, '""');
  return quote ? `"${s}"` : s;
}

/** CSV with UTF-8 BOM (Excel shows Thai correctly). Same layout as the Android app. */
export function exportCsv() {
  const lines = ['No,DateTime,Format,Code'];
  const n = records.length;
  for (let i = n - 1; i >= 0; i--) {
    const r = records[i];
    lines.push([n - i, formatDate(r.t), csvField(r.f), csvField(r.c)].join(','));
  }
  const name = `scans_${formatDate(Date.now(), true)}.csv`;
  return new File(['﻿' + lines.join('\r\n') + '\r\n'], name, { type: 'text/csv' });
}

/** Codes only, one per line. */
export function exportTxt() {
  const lines = [];
  for (let i = records.length - 1; i >= 0; i--) lines.push(records[i].c);
  const name = `scans_${formatDate(Date.now(), true)}.txt`;
  return new File([lines.join('\r\n') + '\r\n'], name, { type: 'text/plain' });
}
