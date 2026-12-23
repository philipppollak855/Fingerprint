import {
  generateRealisticFingerprintPhoto,
  type FingerprintPattern,
} from '../utils/fingerprintGenerator';
import {
  analyzeOvalFrame,
  type CaptureQualityLevel,
} from './qualityAnalyzer';
import type { TriggerSensitivity } from './types';

/**
 * Renders a real-time local-adaptive grayscale ridge view directly onto a target 2D context.
 * Uses a fast Summed-Area Table (Integral Image) to subtract local lighting/shadows instead of
 * a fixed global threshold — so shaded or backlit fingertips are never crushed to solid black
 * and genuine papillary ridges (or their absence) are immediately obvious to the user.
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

  // Build 1-padded Summed-Area Table (Integral Image) for O(1) local box mean
  const stride = width + 1;
  const sat = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const srcRow = y * width;
    const satRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < width; x++) {
      rowSum += gray[srcRow + x];
      sat[satRow + x + 1] = sat[prevRow + x + 1] + rowSum;
    }
  }

  const radius = Math.max(6, Math.min(14, Math.round(Math.min(width, height) * 0.028)));
  const gain = 2.4 + (contrastLevel / 100) * 4.4;

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    const r0 = y0 * stride;
    const r1 = (y1 + 1) * stride;
    const row = y * width;

    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const localSum = sat[r1 + x1 + 1] - sat[r0 + x1 + 1] - sat[r1 + x0] + sat[r0 + x0];
      const localMean = localSum / area;

      const idx = row + x;
      const diff = gray[idx] - localMean;
      // Preserve slight natural shading context while making local ridges pop cleanly around mid-gray
      const enhanced = 148 + diff * gain;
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
 * Generates a lightweight high-contrast grayscale preview Data URL from an unmodified original photo
 * AND evaluates genuine papillary ridge visibility on the actual captured photo.
 */
export function createContrastPreviewDataUrl(
  originalDataUrl: string,
  contrastLevel = 68,
  sensitivity: TriggerSensitivity = 'normal',
): Promise<{
  previewDataUrl: string;
  width: number;
  height: number;
  qualityScore: number;
  qualityLabel: string;
  qualityLevel: CaptureQualityLevel;
}> {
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
      const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
      if (!sctx) {
        reject(new Error('Vorschau konnte nicht erzeugt werden.'));
        return;
      }
      sctx.drawImage(img, 0, 0, pw, ph);

      // Evaluate actual ridge visibility on the centered fingertip oval at 280x350
      const evalCanvas = document.createElement('canvas');
      evalCanvas.width = 280;
      evalCanvas.height = 350;
      const ectx = evalCanvas.getContext('2d', { willReadFrequently: true })!;
      const targetAspect = evalCanvas.width / evalCanvas.height;
      const imgAspect = origW / Math.max(1, origH);
      let baseW = origW;
      let baseH = origH;
      if (imgAspect > targetAspect) {
        baseW = origH * targetAspect;
      } else {
        baseH = origW / targetAspect;
      }
      const roiW = baseW * 0.72;
      const roiH = baseH * 0.72;
      ectx.drawImage(
        img,
        (origW - roiW) / 2,
        (origH - roiH) / 2,
        roiW,
        roiH,
        0,
        0,
        evalCanvas.width,
        evalCanvas.height,
      );
      const evalData = ectx.getImageData(0, 0, evalCanvas.width, evalCanvas.height);
      const metrics = analyzeOvalFrame({
        rgba: evalData.data,
        width: evalCanvas.width,
        height: evalCanvas.height,
        prevLuma: null,
        sensitivity,
      });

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
        qualityScore: metrics.sharpnessScore,
        qualityLabel: metrics.qualityRatingText,
        qualityLevel: metrics.qualityLevel,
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
