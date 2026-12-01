// Camera barcode scanning for the Prices page (UPC box in Add item, and the search box).
// Uses the browser's own BarcodeDetector when it reads UPCs (Chrome on Android, Mac and
// ChromeOS). Elsewhere (iPhone/iPad Safari, Firefox) it loads the ZXing barcode reader from
// the CDN, only when Scan is tapped. Needs HTTPS (or localhost) and camera permission.

const ZXING = 'https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/+esm';
const FORMATS = ['upc_a', 'ean_13', 'upc_e', 'ean_8'];

export const canScan = () => Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia);

async function nativeDetector() {
  if (!('BarcodeDetector' in window)) return null;
  try {
    const supported = await window.BarcodeDetector.getSupportedFormats();
    const formats = FORMATS.filter((f) => supported.includes(f));
    // Chrome on Mac lists no upc_a but reads UPC-A barcodes as EAN-13 with a leading 0, which
    // normalizeUpc treats as the same UPC.
    return formats.includes('upc_a') || formats.includes('ean_13') ? new window.BarcodeDetector({ formats }) : null;
  } catch {
    return null;
  }
}

function cameraError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The camera is blocked for this site. Allow camera access in the browser settings, then tap Scan again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError') return 'The camera is busy in another app. Close it and try again.';
  return `Couldn't start the camera: ${err?.message || err}`;
}

// Opens the camera over the page. Resolves with the barcode's digits, or null if cancelled.
export function scanBarcode({ title = 'Scan a barcode' } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'scan-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', title);
    overlay.innerHTML = `<div class="scan-box">
      <p class="scan-title">${title}</p>
      <div class="scan-view"><video playsinline muted autoplay></video><span class="scan-line"></span></div>
      <p class="scan-help" data-scan-help>Starting the camera…</p>
      <button class="btn btn--ghost" type="button" data-scan-cancel>Cancel</button>
    </div>`;
    document.body.appendChild(overlay);
    const video = overlay.querySelector('video');
    const help = overlay.querySelector('[data-scan-help]');
    let stream = null;
    let controls = null;
    let timer = null;
    let done = false;

    const stop = () => {
      clearTimeout(timer);
      try { controls?.stop(); } catch { /* already stopped */ }
      stream?.getTracks().forEach((t) => t.stop());
      overlay.remove();
      document.removeEventListener('keydown', onKey);
    };
    const finish = (value) => {
      if (done) return;
      done = true;
      if (value && navigator.vibrate) navigator.vibrate(60);
      stop();
      resolve(value);
    };
    const onKey = (event) => { if (event.key === 'Escape') finish(null); };
    document.addEventListener('keydown', onKey);
    overlay.querySelector('[data-scan-cancel]').addEventListener('click', () => finish(null));

    const constraints = { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false };
    (async () => {
      try {
        const detector = await nativeDetector();
        if (detector) {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
          if (done) { stream.getTracks().forEach((t) => t.stop()); return; }
          video.srcObject = stream;
          await video.play();
          help.textContent = 'Hold the barcode inside the box, about a hand\'s width away.';
          const tick = async () => {
            if (done) return;
            try {
              const codes = await detector.detect(video);
              const code = codes.find((c) => /^\d{6,14}$/.test(c.rawValue));
              if (code) return finish(code.rawValue);
            } catch { /* frame not ready */ }
            timer = setTimeout(tick, 120);
          };
          tick();
          return;
        }
        help.textContent = 'Loading the barcode reader…';
        let library;
        try {
          library = await import(ZXING);
        } catch {
          help.textContent = 'Couldn\'t load the barcode reader. Check the internet connection, or type the number.';
          return;
        }
        const { BrowserMultiFormatReader } = library;
        if (done) return;
        const reader = new BrowserMultiFormatReader();
        controls = await reader.decodeFromConstraints(constraints, video, (result) => {
          const text = result?.getText?.();
          if (text && /^\d{6,14}$/.test(text)) finish(text);
        });
        if (done) { controls.stop(); return; }
        help.textContent = 'Hold the barcode inside the box, about a hand\'s width away.';
      } catch (err) {
        if (!done) help.textContent = cameraError(err);
      }
    })();
  });
}
