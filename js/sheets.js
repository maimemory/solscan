// Google Sheets via OAuth 2.0 redirect flow (works inside an iOS home-screen web app,
// where pop-up based sign-in is unreliable) + Sheets REST API.
import { GOOGLE_CLIENT_ID } from './config.js';
import { formatDate } from './store.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file'; // only files this app creates
const API = 'https://sheets.googleapis.com/v4/spreadsheets';

const K_TOKEN = 'solscan.gtoken';
const K_SHEET = 'solscan.sheetId';
const K_STATE = 'solscan.oauthState';
const K_AFTER = 'solscan.oauthAfter';
const K_SILENT = 'solscan.oauthSilent';

export class HttpError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}: ${body}`);
    this.status = status;
  }
}

export const isConfigured = () => !!GOOGLE_CLIENT_ID;

export const sheetId = () => localStorage.getItem(K_SHEET);
export const setSheetId = id => localStorage.setItem(K_SHEET, id);
export const isConnected = () => !!sheetId();
export const sheetUrl = id => `https://docs.google.com/spreadsheets/d/${id}/edit`;

export function disconnect() {
  localStorage.removeItem(K_SHEET);
  localStorage.removeItem(K_TOKEN);
}

/** Access token if one is held and valid for at least another minute. */
export function validToken() {
  try {
    const t = JSON.parse(localStorage.getItem(K_TOKEN) || 'null');
    return t && t.exp > Date.now() + 60_000 ? t.token : null;
  } catch {
    return null;
  }
}

export function dropToken() { localStorage.removeItem(K_TOKEN); }

/** The page URL without query/hash; must be registered as an Authorized redirect URI. */
export function redirectUri() {
  return location.origin + location.pathname.replace(/index\.html$/, '');
}

/**
 * Leave the page for Google sign-in. `after` is what to do on return.
 * silent=true tries prompt=none first (no screen if consent already given).
 */
export function beginLogin(after, silent) {
  const state = crypto.getRandomValues(new Uint32Array(4)).join('-');
  localStorage.setItem(K_STATE, state);
  localStorage.setItem(K_AFTER, after);
  localStorage.setItem(K_SILENT, silent ? '1' : '');
  const p = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'token',
    scope: SCOPE,
    include_granted_scopes: 'true',
    state,
    prompt: silent ? 'none' : 'select_account',
  });
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + p);
}

/**
 * Call once at startup. If we are returning from Google, stores the token and returns
 * { after, error, wasSilent }; otherwise null. Cleans the URL either way.
 */
export function consumeRedirect() {
  if (!location.hash || !/(access_token|error)=/.test(location.hash)) return null;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);

  const expected = localStorage.getItem(K_STATE);
  const after = localStorage.getItem(K_AFTER) || 'sync';
  const wasSilent = !!localStorage.getItem(K_SILENT);
  localStorage.removeItem(K_STATE);
  localStorage.removeItem(K_AFTER);
  localStorage.removeItem(K_SILENT);

  if (!expected || p.get('state') !== expected) return { after, error: 'state_mismatch', wasSilent };
  if (p.get('error')) return { after, error: p.get('error'), wasSilent };

  const token = p.get('access_token');
  const granted = (p.get('scope') || '').split(' ');
  if (!token) return { after, error: 'no_token', wasSilent };
  if (!granted.includes(SCOPE)) return { after, error: 'scope_denied', wasSilent };

  const exp = Date.now() + (Number(p.get('expires_in')) || 3600) * 1000;
  localStorage.setItem(K_TOKEN, JSON.stringify({ token, exp }));
  return { after, error: null, wasSilent };
}

/** Errors from prompt=none that mean "show the normal sign-in screen instead". */
export const needsInteractive = err =>
  ['interaction_required', 'login_required', 'consent_required', 'account_selection_required'].includes(err);

async function request(method, url, token, body) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=utf-8' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, text);
  return text ? JSON.parse(text) : {};
}

async function appendRows(token, id, values) {
  // RAW keeps codes as plain text (leading zeros, no number/date conversion).
  const url = `${API}/${id}/values/A:C:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  await request('POST', url, token, { values });
}

/** Creates a spreadsheet with a header row (same layout as the Android app); returns its id. */
export async function createSheet(token, title) {
  const res = await request('POST', API, token, {
    properties: { title },
    sheets: [{ properties: { title: 'Scans', gridProperties: { frozenRowCount: 1 } } }],
  });
  await appendRows(token, res.spreadsheetId, [['DateTime', 'Format', 'Code']]);
  return res.spreadsheetId;
}

export async function appendRecords(token, id, records) {
  await appendRows(token, id, records.map(r => [formatDate(r.t), r.f, r.c]));
}
