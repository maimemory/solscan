// Barcode / QR scanning with ZXing (works on iOS Safari, which has no BarcodeDetector).
import { loadScript, openCamera, stopStream } from './util.js';

const ZXING_SRC = 'vendor/zxing-library.min.js';

let reader = null;
let stream = null;

export async function startBarcode(video, onResult) {
  await loadScript(ZXING_SRC);
  const ZX = window.ZXing;
  const hints = new Map();
  hints.set(ZX.DecodeHintType.TRY_HARDER, true);
  reader = new ZX.BrowserMultiFormatReader(hints, 250);

  stream = await openCamera();
  await reader.decodeFromStream(stream, video, (result) => {
    if (!result) return; // NotFound on most frames is normal
    const format = ZX.BarcodeFormat[result.getBarcodeFormat()] || '';
    onResult(result.getText(), format);
  });
  return stream;
}

export function stopBarcode() {
  try { reader?.reset(); } catch { /* ignore */ }
  stopStream(stream);
  reader = null;
  stream = null;
}

/** For self-tests: decode a code from an image URL. */
export async function decodeImage(url) {
  await loadScript(ZXING_SRC);
  const r = new window.ZXing.BrowserMultiFormatReader();
  const res = await r.decodeFromImageUrl(url);
  return { text: res.getText(), format: window.ZXing.BarcodeFormat[res.getBarcodeFormat()] };
}
