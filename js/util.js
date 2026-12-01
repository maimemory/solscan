const loaded = new Map();

/** Load a classic script once (vendor libraries are only fetched when first needed). */
export function loadScript(src) {
  if (!loaded.has(src)) {
    loaded.set(src, new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => { loaded.delete(src); reject(new Error('โหลดไฟล์ไม่สำเร็จ: ' + src)); };
      document.head.appendChild(s);
    }));
  }
  return loaded.get(src);
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** Rear camera stream; throws a user-readable Thai message on failure. */
export async function openCamera(extra = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(window.isSecureContext
      ? 'เบราว์เซอร์นี้ไม่รองรับการใช้กล้อง'
      : 'ต้องเปิดผ่านลิงก์ https:// จึงจะใช้กล้องได้');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, ...extra },
    });
  } catch (e) {
    if (e.name === 'NotAllowedError') {
      throw new Error('ไม่ได้รับอนุญาตให้ใช้กล้อง — เปิดได้ที่ การตั้งค่า > Safari > กล้อง');
    }
    if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') throw new Error('ไม่พบกล้อง');
    throw new Error('เปิดกล้องไม่ได้: ' + e.message);
  }
}

export function stopStream(stream) {
  stream?.getTracks().forEach(t => t.stop());
}

/** Torch control where supported (Android Chrome); iOS Safari does not expose it. */
export function torchControl(stream) {
  const track = stream?.getVideoTracks()[0];
  const caps = track?.getCapabilities?.();
  if (!caps || !caps.torch) return null;
  let on = false;
  return {
    toggle: async () => {
      on = !on;
      await track.applyConstraints({ advanced: [{ torch: on }] });
      return on;
    },
  };
}

let audioCtx = null;

/** Must be called from a user gesture once (iOS), then beep() works later. */
export function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* no audio */ }
}

export function beep() {
  if (!audioCtx) return;
  try {
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = 1800;
    g.gain.value = 0.15;
    o.connect(g).connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + 0.09);
  } catch { /* ignore */ }
  navigator.vibrate?.(60);
}
