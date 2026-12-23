import type { FineTuneSettings, StyleTemplateId } from '../types';

export interface ProcessedOutputBundle {
  /** Preview matching the selected style template */
  finalPreviewDataUrl: string;
  /** Pure white background JPG for standard viewing/printing */
  exportJpgDataUrl: string;
  /** True RGBA transparent PNG for engraving & jewelry */
  exportTransparentPngDataUrl: string;
  /** Memorial card PNG (populated when memorial-card template is active) */
  exportCardPngDataUrl?: string;
  /** Crimson-tinted transparent ridge layer for 1:1 authenticity overlay */
  redOverlayDataUrl: string;
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Bild konnte nicht geladen werden.'));
    img.src = dataUrl;
  });
}

/**
 * Fast separable horizontal+vertical box blur on a Float32Array grayscale buffer
 * to estimate local illumination (removes uneven shadows & skin redness without moving ridges).
 */
function computeLocalMean(gray: Float32Array, width: number, height: number, radius: number): Float32Array {
  const temp = new Float32Array(width * height);
  const out = new Float32Array(width * height);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    let sum = 0;
    let count = 0;
    for (let x = 0; x <= Math.min(radius, width - 1); x++) {
      sum += gray[rowOffset + x];
      count++;
    }
    for (let x = 0; x < width; x++) {
      temp[rowOffset + x] = sum / count;
      const right = x + radius + 1;
      if (right < width) {
        sum += gray[rowOffset + right];
        count++;
      }
      const left = x - radius;
      if (left >= 0) {
        sum -= gray[rowOffset + left];
        count--;
      }
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y <= Math.min(radius, height - 1); y++) {
      sum += temp[y * width + x];
      count++;
    }
    for (let y = 0; y < height; y++) {
      out[y * width + x] = sum / count;
      const bottom = y + radius + 1;
      if (bottom < height) {
        sum += temp[bottom * width + x];
        count++;
      }
      const top = y - radius;
      if (top >= 0) {
        sum -= temp[top * width + x];
        count--;
      }
    }
  }

  return out;
}

/**
 * Computes an alpha mask [0..255] of exact fingerprint ridges directly from a source image
 * (either raw field photo or AI-cleaned image) while preserving 100% of ridge geometry.
 */
async function extractRidgeAlphaMap(
  sourceDataUrl: string,
  fineTune: FineTuneSettings,
  isAlreadyCleanedByAi: boolean,
): Promise<{ width: number; height: number; alpha: Uint8ClampedArray }> {
  const img = await loadImage(sourceDataUrl);
  const maxDim = 900;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 540, img.naturalHeight || 680));
  const width = Math.max(64, Math.round((img.naturalWidth || 540) * scale));
  const height = Math.max(64, Math.round((img.naturalHeight || 680) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Bildverarbeitung im Browser nicht verfügbar.');

  // Fill white first so transparent inputs flatten cleanly before measuring luminance
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const src = ctx.getImageData(0, 0, width, height).data;
  const total = width * height;
  const gray = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    // Weighted luminance emphasizing red/green ridge contrast on skin & paper
    gray[i] = 0.299 * src[p] + 0.587 * src[p + 1] + 0.114 * src[p + 2];
  }

  // Local illumination flattening removes shadows, warm skin gradients, and uneven lighting
  const blurRadius = Math.max(10, Math.round(Math.min(width, height) * 0.032));
  const localMean = isAlreadyCleanedByAi ? null : computeLocalMean(gray, width, height, blurRadius);

  // Map intuitive 0..100 user sliders to extraction parameters
  // contrast: higher -> thicker/stronger dark ridges
  // brightness: higher -> cleaner/whiter background (higher ridge threshold)
  const contrastGain = 1.4 + (fineTune.contrast / 100) * 4.2;
  const brightnessOffset = (fineTune.brightness - 50) * 0.65;
  const edgeSoftFactor = fineTune.edgeSoftness / 100;

  const alpha = new Uint8ClampedArray(total);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const rx = width * 0.48;
  const ry = height * 0.48;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      let darkness: number;

      if (isAlreadyCleanedByAi || !localMean) {
        // AI image is already white-backed; measure direct darkness from white
        darkness = (255 - gray[idx]) - brightnessOffset * 1.1;
      } else {
        // Combine local ridge depression (below localMean) with global darkness
        const localDiff = localMean[idx] - gray[idx];
        const globalDark = Math.max(0, 228 - gray[idx]) * 0.22;
        darkness = localDiff * 2.15 + globalDark - (18 + brightnessOffset * 0.55);
      }

      // Soft-knee contrast curve for crisp yet anti-aliased ridges
      let ridgeAlpha = Math.max(0, Math.min(255, darkness * contrastGain));

      // Suppress faint dust/noise below subtle floor
      if (ridgeAlpha < 26) {
        ridgeAlpha = 0;
      } else if (ridgeAlpha > 215) {
        ridgeAlpha = 255;
      }

      // Optional gentle elliptical edge feathering ("Rand-Weichzeichnung")
      if (edgeSoftFactor > 0.02 && ridgeAlpha > 0) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const dist = Math.sqrt(nx * nx + ny * ny);
        const startFade = 1.02 - edgeSoftFactor * 0.42;
        if (dist > startFade) {
          const t = Math.max(0, Math.min(1, (1.08 - dist) / Math.max(0.08, 1.08 - startFade)));
          ridgeAlpha = Math.round(ridgeAlpha * t * t);
        }
      }

      alpha[idx] = ridgeAlpha;
    }
  }

  return { width, height, alpha };
}

function renderSolidCanvas(
  width: number,
  height: number,
  alpha: Uint8ClampedArray,
  ridgeRgb: [number, number, number],
  bgRgb: [number, number, number] | null,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const out = ctx.createImageData(width, height);
  const data = out.data;

  for (let i = 0; i < alpha.length; i++) {
    const a = alpha[i];
    const p = i * 4;
    if (bgRgb === null) {
      data[p] = ridgeRgb[0];
      data[p + 1] = ridgeRgb[1];
      data[p + 2] = ridgeRgb[2];
      data[p + 3] = a;
    } else {
      const f = a / 255;
      const inv = 1 - f;
      data[p] = Math.round(bgRgb[0] * inv + ridgeRgb[0] * f);
      data[p + 1] = Math.round(bgRgb[1] * inv + ridgeRgb[1] * f);
      data[p + 2] = Math.round(bgRgb[2] * inv + ridgeRgb[2] * f);
      data[p + 3] = 255;
    }
  }

  ctx.putImageData(out, 0, 0);
  return canvas;
}

/**
 * Renders the "Edle Erinnerungskarte" print-ready layout:
 * warm alabaster background, delicate warm-gold double hairline frame,
 * centered deep charcoal fingerprint, and elegant serif name below.
 */
function renderMemorialCardCanvas(
  transparentRidgeCanvas: HTMLCanvasElement,
  fullName: string,
): HTMLCanvasElement {
  const cardW = 720;
  const cardH = 920;
  const canvas = document.createElement('canvas');
  canvas.width = cardW;
  canvas.height = cardH;
  const ctx = canvas.getContext('2d')!;

  // Soft warm parchment background
  const grad = ctx.createLinearGradient(0, 0, 0, cardH);
  grad.addColorStop(0, '#FCFBF8');
  grad.addColorStop(1, '#F4EFE4');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, cardW, cardH);

  // Outer fine gold frame
  ctx.strokeStyle = '#B89A67';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(36, 36, cardW - 72, cardH - 72);

  // Inner subtle hairline frame
  ctx.strokeStyle = 'rgba(184, 154, 103, 0.45)';
  ctx.lineWidth = 1;
  ctx.strokeRect(46, 46, cardW - 92, cardH - 92);

  // Draw extracted fingerprint centered in upper-middle focal area
  const maxPrintW = cardW * 0.62;
  const maxPrintH = cardH * 0.6;
  const scale = Math.min(
    maxPrintW / transparentRidgeCanvas.width,
    maxPrintH / transparentRidgeCanvas.height,
  );
  const drawW = transparentRidgeCanvas.width * scale;
  const drawH = transparentRidgeCanvas.height * scale;
  const drawX = (cardW - drawW) / 2;
  const drawY = 112 + (maxPrintH - drawH) / 2;

  ctx.drawImage(transparentRidgeCanvas, drawX, drawY, drawW, drawH);

  // Delicate horizontal rule above name
  ctx.strokeStyle = 'rgba(169, 134, 80, 0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cardW / 2 - 58, 738);
  ctx.lineTo(cardW / 2 + 58, 738);
  ctx.stroke();

  // Elegant serif name below the print
  ctx.fillStyle = '#2A2825';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '500 34px "Cormorant Garamond", Georgia, serif';
  ctx.fillText(fullName.trim() || 'Persönliche Erinnerung', cardW / 2, 788);

  // Subtle understated caption
  ctx.fillStyle = '#8A8172';
  ctx.font = '400 13px "DM Sans", sans-serif';
  ctx.fillText('In bleibender Erinnerung', cardW / 2, 826);

  return canvas;
}

/**
 * Main processing pipeline: takes either the original photo (local high-contrast mode)
 * or an AI-cleaned base image, applies the user's live fine-tuning sliders,
 * and builds all required preview & export artifacts.
 */
export async function processFingerprintOutputs(params: {
  sourceDataUrl: string;
  templateId: StyleTemplateId;
  fullName: string;
  fineTune: FineTuneSettings;
  isAlreadyCleanedByAi?: boolean;
}): Promise<ProcessedOutputBundle> {
  const { sourceDataUrl, templateId, fullName, fineTune, isAlreadyCleanedByAi = false } = params;

  const { width, height, alpha } = await extractRidgeAlphaMap(
    sourceDataUrl,
    fineTune,
    isAlreadyCleanedByAi,
  );

  // 1. Pure white JPG (deep charcoal/black lines on pure #FFFFFF)
  const whiteCanvas = renderSolidCanvas(width, height, alpha, [18, 18, 18], [255, 255, 255]);
  const exportJpgDataUrl = whiteCanvas.toDataURL('image/jpeg', 0.95);

  // 2. Transparent RGBA PNG (for engraving & jewelry)
  const transparentCanvas = renderSolidCanvas(width, height, alpha, [16, 16, 16], null);
  const exportTransparentPngDataUrl = transparentCanvas.toDataURL('image/png');

  // 3. Red overlay PNG (for 1:1 visual authenticity alignment over original photo)
  const redOverlayCanvas = renderSolidCanvas(width, height, alpha, [214, 38, 48], null);
  const redOverlayDataUrl = redOverlayCanvas.toDataURL('image/png');

  // 4. Template-specific primary preview
  let finalPreviewDataUrl = exportJpgDataUrl;
  let exportCardPngDataUrl: string | undefined;

  if (templateId === 'engraving-transparent') {
    finalPreviewDataUrl = exportTransparentPngDataUrl;
  } else if (templateId === 'memorial-card') {
    const softCharcoalTransparent = renderSolidCanvas(width, height, alpha, [36, 34, 31], null);
    const cardCanvas = renderMemorialCardCanvas(softCharcoalTransparent, fullName);
    exportCardPngDataUrl = cardCanvas.toDataURL('image/png');
    finalPreviewDataUrl = exportCardPngDataUrl;
  }

  return {
    finalPreviewDataUrl,
    exportJpgDataUrl,
    exportTransparentPngDataUrl,
    exportCardPngDataUrl,
    redOverlayDataUrl,
  };
}
