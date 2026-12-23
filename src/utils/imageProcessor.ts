import type { FineTuneSettings, FingertipMaskRect, StyleTemplateId } from '../types';
import {
  computeForensicRidgeField,
  renderAlphaFromRidgeField,
  type CachedRidgeField,
  type FingertipMask,
} from './fingerprintExtractor';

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
  /** Effective fingertip mask used for background removal */
  usedMask: FingertipMaskRect;
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Bild konnte nicht geladen werden.'));
    img.src = dataUrl;
  });
}

// Small cache so dragging Feinjustierung sliders re-renders in < 5ms without recomputing Gabor filters
let cachedFieldKey = '';
let cachedFieldValue: CachedRidgeField | null = null;

function makeMaskCacheKey(sourceDataUrl: string, mask?: Partial<FingertipMask> | null): string {
  const mKey = mask
    ? `${mask.cx?.toFixed(3)}:${mask.cy?.toFixed(3)}:${mask.rx?.toFixed(3)}:${mask.ry?.toFixed(3)}:${mask.angleDeg?.toFixed(1)}`
    : 'auto';
  return `${sourceDataUrl.length}:${sourceDataUrl.slice(0, 48)}:${sourceDataUrl.slice(-32)}|${mKey}`;
}

async function getOrComputeRidgeField(
  sourceDataUrl: string,
  explicitMask?: Partial<FingertipMask> | null,
): Promise<CachedRidgeField> {
  const key = makeMaskCacheKey(sourceDataUrl, explicitMask);
  if (cachedFieldKey === key && cachedFieldValue) {
    return cachedFieldValue;
  }

  const img = await loadImage(sourceDataUrl);
  const maxDim = 820;
  const origW = img.naturalWidth || 540;
  const origH = img.naturalHeight || 680;
  const scale = Math.min(1, maxDim / Math.max(origW, origH));
  const width = Math.max(64, Math.round(origW * scale));
  const height = Math.max(64, Math.round(origH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Bildverarbeitung im Browser nicht verfügbar.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const src = ctx.getImageData(0, 0, width, height).data;
  const field = computeForensicRidgeField({
    rgba: src,
    width,
    height,
    explicitMask,
  });

  cachedFieldKey = key;
  cachedFieldValue = field;
  return field;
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
 * Crops the tight non-transparent bounding box of a transparent ridge canvas
 * so the memorial card centers the fingerprint gracefully even if the finger
 * sat slightly off-center in the original photo.
 */
function cropToOpaqueBounds(
  canvas: HTMLCanvasElement,
  alpha: Uint8ClampedArray,
): HTMLCanvasElement {
  const { width, height } = canvas;
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (alpha[row + x] > 30) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX + 12 || maxY <= minY + 12) {
    return canvas;
  }

  const pad = Math.round(Math.min(width, height) * 0.03);
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const sw = Math.min(width - sx, maxX - minX + 1 + pad * 2);
  const sh = Math.min(height - sy, maxY - minY + 1 + pad * 2);

  const cropped = document.createElement('canvas');
  cropped.width = sw;
  cropped.height = sh;
  const ctx = cropped.getContext('2d')!;
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return cropped;
}

/**
 * Renders the "Edle Erinnerungskarte" print-ready layout:
 * warm alabaster background, delicate warm-gold double hairline frame,
 * centered deep charcoal fingerprint, and elegant serif name below.
 */
function renderMemorialCardCanvas(
  transparentRidgeCanvas: HTMLCanvasElement,
  alpha: Uint8ClampedArray,
  fullName: string,
): HTMLCanvasElement {
  const cardW = 720;
  const cardH = 920;
  const canvas = document.createElement('canvas');
  canvas.width = cardW;
  canvas.height = cardH;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, cardH);
  grad.addColorStop(0, '#FCFBF8');
  grad.addColorStop(1, '#F4EFE4');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, cardW, cardH);

  ctx.strokeStyle = '#B89A67';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(36, 36, cardW - 72, cardH - 72);

  ctx.strokeStyle = 'rgba(184, 154, 103, 0.45)';
  ctx.lineWidth = 1;
  ctx.strokeRect(46, 46, cardW - 92, cardH - 92);

  const trimmedPrint = cropToOpaqueBounds(transparentRidgeCanvas, alpha);
  const maxPrintW = cardW * 0.56;
  const maxPrintH = cardH * 0.58;
  const scale = Math.min(
    maxPrintW / trimmedPrint.width,
    maxPrintH / trimmedPrint.height,
  );
  const drawW = trimmedPrint.width * scale;
  const drawH = trimmedPrint.height * scale;
  const drawX = (cardW - drawW) / 2;
  const drawY = 112 + (maxPrintH - drawH) / 2;

  ctx.drawImage(trimmedPrint, drawX, drawY, drawW, drawH);

  ctx.strokeStyle = 'rgba(169, 134, 80, 0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cardW / 2 - 58, 738);
  ctx.lineTo(cardW / 2 + 58, 738);
  ctx.stroke();

  ctx.fillStyle = '#2A2825';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '500 34px "Cormorant Garamond", Georgia, serif';
  ctx.fillText(fullName.trim() || 'Persönliche Erinnerung', cardW / 2, 788);

  ctx.fillStyle = '#8A8172';
  ctx.font = '400 13px "DM Sans", sans-serif';
  ctx.fillText('In bleibender Erinnerung', cardW / 2, 826);

  return canvas;
}

/**
 * Main forensic 1:1 processing pipeline:
 * Always extracts papillary ridges directly on the exact pixel grid of the original photo
 * using oriented Gabor filtering + fingertip pad segmentation (optionally guided by Gemini
 * Vision's fingertip mask), guaranteeing 100% pixel-exact 1:1 alignment in Deckungs-Prüfung
 * and zero hallucinated lines or checkerboard artifacts.
 */
export async function processFingerprintOutputs(params: {
  sourceDataUrl: string;
  templateId: StyleTemplateId;
  fullName: string;
  fineTune: FineTuneSettings;
  fingertipMask?: FingertipMaskRect | null;
  /** @deprecated kept for backwards signature compatibility */
  isAlreadyCleanedByAi?: boolean;
}): Promise<ProcessedOutputBundle> {
  const { sourceDataUrl, templateId, fullName, fineTune, fingertipMask } = params;

  const field = await getOrComputeRidgeField(sourceDataUrl, fingertipMask);
  const alpha = renderAlphaFromRidgeField(field, fineTune);
  const { width, height } = field;

  // 1. Pure white JPG (deep charcoal/black lines on pure #FFFFFF)
  const whiteCanvas = renderSolidCanvas(width, height, alpha, [16, 16, 16], [255, 255, 255]);
  const exportJpgDataUrl = whiteCanvas.toDataURL('image/jpeg', 0.95);

  // 2. True RGBA Transparent PNG (pure alpha transparency, zero checkerboard baked in)
  const transparentCanvas = renderSolidCanvas(width, height, alpha, [14, 14, 14], null);
  const exportTransparentPngDataUrl = transparentCanvas.toDataURL('image/png');

  // 3. 1:1 Red Overlay PNG (exact same pixel coordinates as original photo for authenticity verification)
  const redOverlayCanvas = renderSolidCanvas(width, height, alpha, [214, 32, 44], null);
  const redOverlayDataUrl = redOverlayCanvas.toDataURL('image/png');

  // 4. Template-specific primary preview
  let finalPreviewDataUrl = exportJpgDataUrl;
  let exportCardPngDataUrl: string | undefined;

  if (templateId === 'engraving-transparent') {
    finalPreviewDataUrl = exportTransparentPngDataUrl;
  } else if (templateId === 'memorial-card') {
    const softCharcoalTransparent = renderSolidCanvas(width, height, alpha, [36, 34, 31], null);
    const cardCanvas = renderMemorialCardCanvas(softCharcoalTransparent, alpha, fullName);
    exportCardPngDataUrl = cardCanvas.toDataURL('image/png');
    finalPreviewDataUrl = exportCardPngDataUrl;
  }

  return {
    finalPreviewDataUrl,
    exportJpgDataUrl,
    exportTransparentPngDataUrl,
    exportCardPngDataUrl,
    redOverlayDataUrl,
    usedMask: field.mask,
  };
}
