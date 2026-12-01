// Live number OCR with Tesseract.js (all files served locally so it works offline).
import { loadScript, openCamera, stopStream } from './util.js';

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
const NUMBER = /[0-9](?:[0-9 .,/\-]*[0-9])?/g;
const MAX_CANDIDATES = 8;
const MIN_GAP_MS = 600;

let worker = null;
let workerPromise = null;
let stream = null;
let running = false;
let timer = null;

/** Create the OCR worker once. onProgress(text) gets Thai status lines while loading. */
export function ensureWorker(onProgress) {
  if (worker) return Promise.resolve(worker);
  if (!workerPromise) {
    workerPromise = (async () => {
      await loadScript(BASE + 'tesseract.min.js');
      const w = await window.Tesseract.createWorker('eng', 1, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE + 'core',
        langPath: BASE + 'lang',
        workerBlobURL: false,
        gzip: true,
        logger: m => {
          if (m.status && m.status !== 'recognizing text') {
            const pct = m.progress ? ` ${Math.round(m.progress * 100)}%` : '';
            onProgress?.(`กำลังเตรียมตัวอ่านตัวเลข…${pct}`);
          }
        },
      });
      await w.setParameters({
        tessedit_char_whitelist: '0123456789 -./,',
        tessedit_pageseg_mode: '6', // a uniform block of text
      });
      worker = w;
      return w;
    })().catch(e => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

/** Digit groups per line; spaces inside a group are removed ("1234 5678" -> "12345678"). */
export function extractNumbers(text) {
  const found = new Set();
  for (const line of String(text).split(/\n+/)) {
    for (const m of line.matchAll(NUMBER)) {
      const s = m[0].replace(/\s+/g, '').replace(/[.,/\-]+$/, '');
      if (s) found.add(s);
    }
  }
  const digits = s => (s.match(/[0-9]/g) || []).length;
  return [...found].sort((a, b) => digits(b) - digits(a)).slice(0, MAX_CANDIDATES);
}

/** Crop the part of the video that is under `frameEl` (video uses object-fit: cover). */
function grabFrame(video, frameEl, canvas) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const vr = video.getBoundingClientRect();
  const fr = frameEl.getBoundingClientRect();
  const scale = Math.max(vr.width / vw, vr.height / vh);
  const offX = (vw * scale - vr.width) / 2;
  const offY = (vh * scale - vr.height) / 2;
  let sx = (fr.left - vr.left + offX) / scale;
  let sy = (fr.top - vr.top + offY) / scale;
  let sw = fr.width / scale;
  let sh = fr.height / scale;
  sx = Math.max(0, sx); sy = Math.max(0, sy);
  sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
  if (sw < 10 || sh < 10) return null;

  // Upscale small crops a bit; Tesseract prefers digits ~30px+ tall.
  const outScale = Math.min(2, 1200 / sw);
  canvas.width = Math.round(sw * outScale);
  canvas.height = Math.round(sh * outScale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

  // Grayscale + contrast stretch.
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  let min = 255, max = 0;
  for (let i = 0; i < d.length; i += 4) {
    const g = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
    d[i] = g;
    if (g < min) min = g;
    if (g > max) max = g;
  }
  const range = Math.max(1, max - min);
  for (let i = 0; i < d.length; i += 4) {
    const g = ((d[i] - min) * 255 / range) | 0;
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Start camera + OCR loop. onCandidates(list) is called after each pass;
 * isPaused() lets the UI freeze recognition.
 */
export async function startOcr(video, frameEl, { onCandidates, onStatus, isPaused }) {
  stream = await openCamera();
  video.srcObject = stream;
  await video.play().catch(() => {});
  running = true;

  const w = await ensureWorker(onStatus);
  if (!running) return stream;
  onStatus?.('');

  const canvas = document.createElement('canvas');
  const loop = async () => {
    if (!running) return;
    const started = performance.now();
    if (!isPaused()) {
      const c = grabFrame(video, frameEl, canvas);
      if (c) {
        try {
          const { data } = await w.recognize(c);
          if (running && !isPaused()) onCandidates(extractNumbers(data.text));
        } catch (e) {
          console.warn('ocr', e);
        }
      }
    }
    if (running) timer = setTimeout(loop, Math.max(150, MIN_GAP_MS - (performance.now() - started)));
  };
  loop();
  return stream;
}

export function stopOcr() {
  running = false;
  clearTimeout(timer);
  stopStream(stream);
  stream = null;
}

/** For self-tests: OCR an image/canvas directly. */
export async function recognizeNumbers(source) {
  const w = await ensureWorker();
  const { data } = await w.recognize(source);
  return extractNumbers(data.text);
}
