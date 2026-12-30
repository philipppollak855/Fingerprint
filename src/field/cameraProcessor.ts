import {
  generateRealisticFingerprintPhoto,
  type FingerprintPattern,
} from '../utils/fingerprintGenerator';
import {
  computeForensicRidgeField,
  renderConfidenceOverlayRgba,
  selectOptimalRidgeChannel,
  type ForensicDiagnostics,
} from '../utils/fingerprintExtractor';
import type { RidgeChannelMode } from '../types';
import {
  analyzeOvalFrame,
  type CaptureQualityLevel,
} from './qualityAnalyzer';
import type { TriggerSensitivity } from './types';
import { releaseCanvas } from '../utils/releaseCanvas';

// Reusable scratch buffers for zero-GC-lag live Linien-Modus rendering
let liveLineBufW = 0;
let liveLineBufH = 0;
let liveLineGray: Uint8Array | null = null;
let liveLineSat: Int32Array | null = null;

/**
 * Renders a real-time local-adaptive grayscale ridge view directly onto a target 2D context.
 * Uses pre-allocated Int32Array Summed-Area Table + skin-ridge channel (Green+Blue, Green, or Blue)
 * with zero per-frame allocations so mobile live Linien-Modus runs smoothly in ~2-3 ms/frame.
 */
export function renderLiveLineOverlay(params: {
  sourceCanvas?: HTMLCanvasElement;
  targetCtx: CanvasRenderingContext2D;
  width: number;
  height: number;
  contrastLevel: number; // 0..100, default 65
  channelMode?: RidgeChannelMode;
  /** Neutral paper/ink luminance mode for photographed inkpad stamps */
  inkpadMode?: boolean;
}) {
  const {
    sourceCanvas,
    targetCtx,
    width,
    height,
    contrastLevel,
    channelMode = 'gb',
    inkpadMode = false,
  } = params;
  if (sourceCanvas) {
    targetCtx.drawImage(sourceCanvas, 0, 0, width, height);
  }
  const imgData = targetCtx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const total = width * height;
  const stride = width + 1;

  if (liveLineBufW !== width || liveLineBufH !== height || !liveLineGray || !liveLineSat) {
    liveLineBufW = width;
    liveLineBufH = height;
    liveLineGray = new Uint8Array(total);
    liveLineSat = new Int32Array(stride * (height + 1));
  }

  const gray = liveLineGray;
  const sat = liveLineSat;

  if (inkpadMode) {
    // Neutral luminance captures black, dark blue, and dark red ink evenly on white paper
    for (let i = 0, p = 0; i < total; i++, p += 4) {
      gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }
  } else {
    const resolvedChannel =
      channelMode === 'auto'
        ? selectOptimalRidgeChannel(data, width, height, 'auto').selectedChannel
        : channelMode;

    if (resolvedChannel === 'green') {
      for (let i = 0, p = 0; i < total; i++, p += 4) {
        gray[i] = data[p + 1];
      }
    } else if (resolvedChannel === 'blue') {
      for (let i = 0, p = 0; i < total; i++, p += 4) {
        gray[i] = data[p + 2];
      }
    } else {
      // Skin-ridge weighted integer channel (~0.66*G + 0.34*B) makes faint ridges pop cleanly
      for (let i = 0, p = 0; i < total; i++, p += 4) {
        gray[i] = (data[p + 1] * 170 + data[p + 2] * 86) >> 8;
      }
    }
  }

  // Clear first row of SAT
  sat.fill(0, 0, stride);

  // Build 1-padded Int32 Summed-Area Table for O(1) local box mean
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const srcRow = y * width;
    const satRow = (y + 1) * stride;
    const prevRow = y * stride;
    sat[satRow] = 0;
    for (let x = 0; x < width; x++) {
      rowSum += gray[srcRow + x];
      sat[satRow + x + 1] = sat[prevRow + x + 1] + rowSum;
    }
  }

  const radius = Math.max(5, Math.min(11, Math.round(Math.min(width, height) * 0.032)));
  const gain = 2.6 + (contrastLevel / 100) * 4.6;

  for (let y = 0; y < height; y++) {
    const y0 = y > radius ? y - radius : 0;
    const y1 = y + radius < height ? y + radius : height - 1;
    const r0 = y0 * stride;
    const r1 = (y1 + 1) * stride;
    const hSpan = y1 - y0 + 1;
    const row = y * width;

    for (let x = 0; x < width; x++) {
      const x0 = x > radius ? x - radius : 0;
      const x1 = x + radius < width ? x + radius : width - 1;
      const area = (x1 - x0 + 1) * hSpan;
      const localSum = sat[r1 + x1 + 1] - sat[r0 + x1 + 1] - sat[r1 + x0] + sat[r0 + x0];
      const idx = row + x;
      const diff = gray[idx] - localSum / area;
      let v = (152 + diff * gain) | 0;
      if (v < 0) v = 0;
      else if (v > 255) v = 255;
      const p = idx << 2;
      data[p] = v;
      data[p + 1] = v;
      data[p + 2] = v;
      data[p + 3] = 255;
    }
  }

  targetCtx.putImageData(imgData, 0, 0);
}

/**
 * Generates a lightweight high-contrast grayscale preview Data URL from an unmodified original photo,
 * renders the 1:1 authenticity confidence overlay (green = readable ridges, red = glare/unreadable),
 * AND evaluates genuine papillary ridge visibility on the actual captured photo.
 */
export function createContrastPreviewDataUrl(
  originalDataUrl: string,
  contrastLevel = 68,
  sensitivity: TriggerSensitivity = 'normal',
  options?: {
    channelMode?: RidgeChannelMode;
    seniorSkinMode?: boolean;
    /** Dedicated Paper/Ink profile for photographed inkpad stamps */
    inkpadMode?: boolean;
  },
): Promise<{
  previewDataUrl: string;
  confidenceOverlayDataUrl: string;
  width: number;
  height: number;
  qualityScore: number;
  qualityLabel: string;
  qualityLevel: CaptureQualityLevel;
  highlightClippingDetected: boolean;
  highlightClipRatio: number;
  diagnostics: ForensicDiagnostics;
}> {
  const channelMode = options?.channelMode ?? 'auto';
  const seniorSkinMode = options?.seniorSkinMode ?? false;
  const inkpadMode = options?.inkpadMode ?? false;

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

      // Evaluate actual ridge visibility on the centered fingertip oval at 360x450
      const evalCanvas = document.createElement('canvas');
      evalCanvas.width = 360;
      evalCanvas.height = 450;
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
      const roiW = baseW * 0.64;
      const roiH = baseH * 0.64;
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
        seniorSkinMode,
      });

      // Compute compact forensic diagnostics + 1:1 confidence overlay for Review Prüf-Karte
      const diagMax = 320;
      const diagScale = Math.min(1, diagMax / Math.max(pw, ph));
      const dw = Math.max(64, Math.round(pw * diagScale));
      const dh = Math.max(64, Math.round(ph * diagScale));
      const diagCanvas = document.createElement('canvas');
      diagCanvas.width = dw;
      diagCanvas.height = dh;
      const dctx = diagCanvas.getContext('2d', { willReadFrequently: true })!;
      dctx.drawImage(srcCanvas, 0, 0, dw, dh);
      const diagRgba = dctx.getImageData(0, 0, dw, dh).data;

      const ridgeField = computeForensicRidgeField({
        rgba: diagRgba,
        width: dw,
        height: dh,
        channelMode: inkpadMode ? 'auto' : channelMode,
        suppressCreases: !inkpadMode,
        inkpadMode,
      });

      const confCanvas = document.createElement('canvas');
      confCanvas.width = dw;
      confCanvas.height = dh;
      const cctx = confCanvas.getContext('2d')!;
      const confImg = cctx.createImageData(dw, dh);
      confImg.data.set(renderConfidenceOverlayRgba(ridgeField));
      cctx.putImageData(confImg, 0, 0);
      const confidenceOverlayDataUrl = confCanvas.toDataURL('image/png');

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
        channelMode: ridgeField.diagnostics.selectedChannel,
        inkpadMode,
      });

      let qualityScore = metrics.sharpnessScore;
      let qualityLabel = metrics.qualityRatingText;
      let qualityLevel: CaptureQualityLevel = metrics.qualityLevel;
      let highlightClippingDetected = metrics.highlightClippingDetected;
      let highlightClipRatio = metrics.highlightClipRatio;

      if (inkpadMode) {
        // White paper is intentional background, never specular skin glare
        highlightClippingDetected = false;
        highlightClipRatio = 0;
        const readable = ridgeField.diagnostics.readablePercent;
        const core = ridgeField.diagnostics.largestCorePercent;
        if (readable >= 45 && core >= 25) {
          qualityLevel = 'good';
          qualityScore = Math.max(72, Math.min(96, Math.round(50 + readable * 0.5)));
          qualityLabel = 'Tuschpad-Abdruck klar lesbar';
        } else if (readable >= 25 && core >= 15) {
          qualityLevel = 'fair';
          qualityScore = Math.max(54, Math.min(78, Math.round(42 + readable * 0.5)));
          qualityLabel = 'Tuschpad-Abdruck brauchbar';
        } else {
          qualityLevel = 'poor';
          qualityScore = Math.max(24, Math.min(45, Math.round(20 + readable * 0.6)));
          qualityLabel = 'Wenig klare Linien im Tuschpad-Foto';
        }
      }

      const previewDataUrl = outCanvas.toDataURL('image/jpeg', 0.88);
      [srcCanvas, evalCanvas, diagCanvas, confCanvas, outCanvas].forEach(releaseCanvas);
      img.onload = img.onerror = null;
      img.src = '';

      resolve({
        previewDataUrl,
        confidenceOverlayDataUrl,
        width: origW,
        height: origH,
        qualityScore,
        qualityLabel,
        qualityLevel,
        highlightClippingDetected,
        highlightClipRatio,
        diagnostics: ridgeField.diagnostics,
      });
    };
    img.onerror = () => reject(new Error('Aufnahme konnte nicht verarbeitet werden.'));
    img.src = originalDataUrl;
  });
}

export type DemoCameraCondition = 'optimal' | 'shaky' | 'dark' | 'glare';

/**
 * Generates a realistic live camera simulation canvas when no physical rear camera is available
 * (e.g. desktop testing or denied camera permission), so the entire live quality ring,
 * auto-trigger, zoom, torch, glare warning, and Linien-Ansicht work identically to a real phone.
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

    // Continuous hand jitter only in 'shaky' test mode; steady in 'optimal', 'dark', and 'glare'.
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

    // Simulate blown-out specular glare streak (typical with black gloves + frontal LED light)
    if (condition === 'glare') {
      ctx.filter = 'none';
      const grad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.48,
        width * 0.04,
        width * 0.5,
        height * 0.48,
        width * 0.24,
      );
      grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
      grad.addColorStop(0.55, 'rgba(255, 254, 252, 0.96)');
      grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();
  }

  public captureFullResolution(
    zoom: number,
    torchOn: boolean,
    condition: DemoCameraCondition = 'optimal',
  ): {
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
      condition,
    });
    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.94),
      width,
      height,
    };
  }
}
