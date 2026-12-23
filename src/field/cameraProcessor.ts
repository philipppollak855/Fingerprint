import {
  generateRealisticFingerprintPhoto,
  type FingerprintPattern,
} from '../utils/fingerprintGenerator';

/**
 * Renders a real-time grayscale + high-contrast ridge enhancement directly onto a target 2D context.
 * Used for the live "Linien-Ansicht" camera overlay without altering the saved full-resolution original.
 */
export function renderLiveLineOverlay(params: {
  sourceCanvas: HTMLCanvasElement;
  targetCtx: CanvasRenderingContext2D;
  width: number;
  height: number;
  contrastLevel: number; // 0..100, default 65
}) {
  const { sourceCanvas, targetCtx, width, height, contrastLevel } = params;
  targetCtx.drawImage(sourceCanvas, 0, 0, width, height);
  const imgData = targetCtx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const total = width * height;
  const gray = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }

  // Fast 3x3 unsharp / edge boost so papillary ridges pop crisply in real time
  const gain = 1.6 + (contrastLevel / 100) * 3.8;
  const edgeBoost = 0.8 + (contrastLevel / 100) * 1.9;

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const c = gray[idx];
      const localAvg =
        (gray[idx - 1] +
          gray[idx + 1] +
          gray[idx - width] +
          gray[idx + width] +
          gray[idx - width - 1] +
          gray[idx - width + 1] +
          gray[idx + width - 1] +
          gray[idx + width + 1]) *
        0.125;

      const detail = (c - localAvg) * edgeBoost;
      const enhanced = (c + detail - 128) * gain + 128;
      const v = Math.max(0, Math.min(255, Math.round(enhanced)));
      const p = idx * 4;
      data[p] = v;
      data[p + 1] = v;
      data[p + 2] = v;
      data[p + 3] = 255;
    }
  }

  targetCtx.putImageData(imgData, 0, 0);
}

/**
 * Generates a lightweight high-contrast grayscale preview Data URL from an unmodified original photo.
 * Always keeps the original photo untouched while giving the field team an instant ridge check.
 */
export function createContrastPreviewDataUrl(
  originalDataUrl: string,
  contrastLevel = 68,
): Promise<{ previewDataUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const origW = img.naturalWidth || 720;
      const origH = img.naturalHeight || 960;

      const maxPreview = 640;
      const scale = Math.min(1, maxPreview / Math.max(origW, origH));
      const pw = Math.max(64, Math.round(origW * scale));
      const ph = Math.max(64, Math.round(origH * scale));

      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = pw;
      srcCanvas.height = ph;
      const sctx = srcCanvas.getContext('2d');
      if (!sctx) {
        reject(new Error('Vorschau konnte nicht erzeugt werden.'));
        return;
      }
      sctx.drawImage(img, 0, 0, pw, ph);

      const outCanvas = document.createElement('canvas');
      outCanvas.width = pw;
      outCanvas.height = ph;
      const octx = outCanvas.getContext('2d', { willReadFrequently: true })!;
      renderLiveLineOverlay({
        sourceCanvas: srcCanvas,
        targetCtx: octx,
        width: pw,
        height: ph,
        contrastLevel,
      });

      resolve({
        previewDataUrl: outCanvas.toDataURL('image/jpeg', 0.88),
        width: origW,
        height: origH,
      });
    };
    img.onerror = () => reject(new Error('Aufnahme konnte nicht verarbeitet werden.'));
    img.src = originalDataUrl;
  });
}

export type DemoCameraCondition = 'optimal' | 'shaky' | 'dark';

/**
 * Generates a realistic live camera simulation canvas when no physical rear camera is available
 * (e.g. desktop testing or denied camera permission), so the entire live quality ring,
 * 0.6s auto-trigger, zoom, torch, and Linien-Ansicht work identically to a real Android phone.
 */
export class SimulatedFingerprintCamera {
  private baseImg: HTMLImageElement | null = null;
  private ready = false;
  private startTime = performance.now();

  constructor(pattern: FingerprintPattern = 'whorl', seed = 23) {
    const dataUrl = generateRealisticFingerprintPhoto({
      pattern,
      seed,
      width: 720,
      height: 920,
      tint: 'skin-macro',
    });
    const img = new Image();
    img.onload = () => {
      this.baseImg = img;
      this.ready = true;
    };
    img.src = dataUrl;
  }

  public isReady(): boolean {
    return this.ready && this.baseImg !== null;
  }

  public drawFrame(params: {
    ctx: CanvasRenderingContext2D;
    width: number;
    height: number;
    zoom: number;
    torchOn: boolean;
    condition: DemoCameraCondition;
  }) {
    const { ctx, width, height, zoom, torchOn, condition } = params;
    const elapsed = (performance.now() - this.startTime) / 1000;

    ctx.fillStyle = '#181715';
    ctx.fillRect(0, 0, width, height);

    if (!this.baseImg) return;

    // Continuous hand jitter only in 'shaky' test mode; steady in 'optimal' and 'dark' modes.
    const swayFactor = condition === 'shaky' ? 1 : 0;
    const swayX = Math.sin(elapsed * 13) * 18 * swayFactor;
    const swayY = Math.cos(elapsed * 11) * 14 * swayFactor;

    const scale = Math.max(width / this.baseImg.width, height / this.baseImg.height) * zoom;
    const drawW = this.baseImg.width * scale;
    const drawH = this.baseImg.height * scale;
    const dx = (width - drawW) / 2 + swayX;
    const dy = (height - drawH) / 2 + swayY;

    ctx.save();
    if (condition === 'dark' && !torchOn) {
      ctx.filter = 'brightness(0.28) blur(1px)';
    } else if (condition === 'shaky') {
      ctx.filter = 'blur(2.2px)';
    } else if (torchOn) {
      ctx.filter = 'brightness(1.12) contrast(1.06)';
    } else {
      ctx.filter = 'none';
    }
    ctx.drawImage(this.baseImg, dx, dy, drawW, drawH);
    ctx.restore();
  }

  public captureFullResolution(zoom: number, torchOn: boolean): {
    dataUrl: string;
    width: number;
    height: number;
  } {
    const width = 900;
    const height = 1160;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    this.drawFrame({
      ctx,
      width,
      height,
      zoom,
      torchOn,
      condition: 'optimal',
    });
    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.94),
      width,
      height,
    };
  }
}
