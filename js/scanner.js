// Barcode / QR scanning with ZXing (iOS Safari has no BarcodeDetector).
//
// We run our own capture loop instead of ZXing's BrowserMultiFormatReader: its loop sizes
// the capture canvas once from the first frame and never updates it. iPhones often report
// landscape dimensions first and portrait a moment later, so every later frame was squashed
// into the wrong shape and nothing ever decoded. Its loop also stops silently on any
// unexpected error. Here the canvas follows the live frame size and errors never stop us.
import { loadScript, openCamera, stopStream } from './util.js';

const ZXING_SRC = 'vendor/zxing-library.min.js';
const MAX_SIDE = 1000;      // downscale big frames: faster, and plenty for codes
const LOOP_DELAY_MS = 80;

let stream = null;
let running = false;
let timer = null;
let reader = null;
let pass = 0;
const canvas = document.createElement('canvas');

function makeReader() {
  const ZX = window.ZXing;
  const F = ZX.BarcodeFormat;
  const hints = new Map();
  hints.set(ZX.DecodeHintType.TRY_HARDER, true); // also tries 1D codes rotated 90°
  hints.set(ZX.DecodeHintType.POSSIBLE_FORMATS, [
    F.QR_CODE, F.DATA_MATRIX, F.AZTEC, F.PDF_417,
    F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E,
    F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR,
  ]);
  const r = new ZX.MultiFormatReader();
  r.setHints(hints);
  return r;
}

function sourceSize(src) {
  return {
    w: src.videoWidth || src.naturalWidth || src.width || 0,
    h: src.videoHeight || src.naturalHeight || src.height || 0,
  };
}

/**
 * Region of the source (in source pixels) that is under `el` on screen, given that the
 * source is drawn with object-fit: cover. Falls back to the whole source.
 */
function regionUnder(src, w, h, el, margin = 0) {
  const vr = src.getBoundingClientRect?.();
  if (!el || !vr || !vr.width || !vr.height) return { x: 0, y: 0, w, h };
  const r = el.getBoundingClientRect();
  const scale = Math.max(vr.width / w, vr.height / h);
  const offX = (w * scale - vr.width) / 2;
  const offY = (h * scale - vr.height) / 2;
  let x = (r.left - vr.left + offX) / scale - (r.width / scale) * margin;
  let y = (r.top - vr.top + offY) / scale - (r.height / scale) * margin;
  let rw = (r.width / scale) * (1 + 2 * margin);
  let rh = (r.height / scale) * (1 + 2 * margin);
  x = Math.max(0, x); y = Math.max(0, y);
  rw = Math.min(w - x, rw); rh = Math.min(h - y, rh);
  return rw > 20 && rh > 20 ? { x, y, w: rw, h: rh } : { x: 0, y: 0, w, h };
}

/**
 * Try to decode one frame. Alternates between the area around the on-screen frame
 * (small codes, more detail) and everything visible (wide 1D barcodes).
 * Returns { text, format } or null.
 */
export function decodeFrom(src, frameEl) {
  const ZX = window.ZXing;
  const { w, h } = sourceSize(src);
  if (!w || !h) return null;
  reader = reader || makeReader();

  pass = (pass + 1) % 2;
  const visible = regionUnder(src, w, h, frameEl ? src.parentElement : null);
  const reg = pass === 0 && frameEl ? regionUnder(src, w, h, frameEl, 0.15) : visible;

  const scale = Math.min(1, MAX_SIDE / Math.max(reg.w, reg.h));
  const cw = Math.max(1, Math.round(reg.w * scale));
  const ch = Math.max(1, Math.round(reg.h * scale));
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, reg.x, reg.y, reg.w, reg.h, 0, 0, cw, ch);

  const bitmap = new ZX.BinaryBitmap(new ZX.HybridBinarizer(new ZX.HTMLCanvasElementLuminanceSource(canvas)));
  try {
    const res = reader.decodeWithState(bitmap);
    return { text: res.getText(), format: ZX.BarcodeFormat[res.getBarcodeFormat()] || '' };
  } catch (e) {
    if (e instanceof ZX.NotFoundException || e instanceof ZX.ChecksumException || e instanceof ZX.FormatException) {
      return null;
    }
    throw e;
  } finally {
    reader.reset();
  }
}

/**
 * Open the camera into `video` and call onResult(text, format) for every decode.
 * onDebug(info) (optional) receives frame size / counters for troubleshooting.
 */
export async function startBarcode(video, frameEl, onResult, onDebug) {
  await loadScript(ZXING_SRC);
  reader = makeReader();
  stream = await openCamera();
  video.srcObject = stream;
  await video.play().catch(() => {});
  running = true;

  let frames = 0, errors = 0, lastError = '';
  const loop = () => {
    if (!running) return;
    try {
      frames++;
      const res = decodeFrom(video, frameEl);
      if (res) onResult(res.text, res.format);
    } catch (e) {
      errors++;
      lastError = e?.name || String(e);
      console.warn('decode', e);
    }
    if (onDebug && frames % 10 === 0) {
      onDebug(`video ${video.videoWidth}x${video.videoHeight} · canvas ${canvas.width}x${canvas.height} · ` +
        `frames ${frames} · errors ${errors}${lastError ? ' (' + lastError + ')' : ''}`);
    }
    if (running) timer = setTimeout(loop, LOOP_DELAY_MS);
  };
  loop();
  return stream;
}

export function stopBarcode() {
  running = false;
  clearTimeout(timer);
  stopStream(stream);
  stream = null;
}

/** For self-tests: decode a code from an image URL. */
export async function decodeImage(url) {
  await loadScript(ZXING_SRC);
  reader = reader || makeReader();
  const img = new Image();
  img.src = url;
  await img.decode();
  return decodeFrom(img, null);
}
