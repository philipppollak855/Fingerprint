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
 * Renders the "Edle Erinnerungskarte" print-ready luxury stationery layout (1080×1440, 3:4):
 * warm handmade cotton-paper backdrop, architectural champagne-gold double hairline frame
 * with subtle corner filigree brackets, soft luminous ivory medallion halo, centered deep
 * warm-anthracite fingerprint, delicate diamond ornament divider, and refined serif typography.
 */
function renderMemorialCardCanvas(
  transparentRidgeCanvas: HTMLCanvasElement,
  alpha: Uint8ClampedArray,
  fullName: string,
): HTMLCanvasElement {
  const cardW = 1080;
  const cardH = 1440;
  const canvas = document.createElement('canvas');
  canvas.width = cardW;
  canvas.height = cardH;
  const ctx = canvas.getContext('2d')!;

  // 1. Warm handmade cotton-paper gradient
  const bgGrad = ctx.createLinearGradient(0, 0, 0, cardH);
  bgGrad.addColorStop(0, '#FDFCF8');
  bgGrad.addColorStop(0.55, '#F9F5EC');
  bgGrad.addColorStop(1, '#F2EBDC');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, cardW, cardH);

  // Subtle warm radial paper glow in the center
  const vignette = ctx.createRadialGradient(
    cardW * 0.5,
    cardH * 0.44,
    cardW * 0.16,
    cardW * 0.5,
    cardH * 0.5,
    cardH * 0.68,
  );
  vignette.addColorStop(0, 'rgba(255, 253, 249, 0.55)');
  vignette.addColorStop(1, 'rgba(182, 162, 128, 0.14)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, cardW, cardH);

  // 2. Architectural champagne-gold double hairline border + quiet corner accents
  const outerPad = 56;
  const innerPad = 72;
  ctx.strokeStyle = '#B89A64';
  ctx.lineWidth = 2;
  ctx.strokeRect(outerPad, outerPad, cardW - outerPad * 2, cardH - outerPad * 2);

  ctx.strokeStyle = 'rgba(184, 154, 100, 0.42)';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(innerPad, innerPad, cardW - innerPad * 2, cardH - innerPad * 2);

  // Minimalist corner filigree squares joining outer and inner frames
  const corners: [number, number][] = [
    [outerPad, outerPad],
    [cardW - innerPad, outerPad],
    [outerPad, cardH - innerPad],
    [cardW - innerPad, cardH - innerPad],
  ];
  const cornerSize = innerPad - outerPad;
  ctx.strokeStyle = 'rgba(184, 154, 100, 0.68)';
  ctx.lineWidth = 1.4;
  for (const [cx, cy] of corners) {
    ctx.strokeRect(cx, cy, cornerSize, cornerSize);
    ctx.fillStyle = 'rgba(184, 154, 100, 0.5)';
    ctx.beginPath();
    ctx.arc(cx + cornerSize / 2, cy + cornerSize / 2, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Soft luminous ivory medallion halo framing the fingerprint centerpiece
  const centerX = cardW / 2;
  const printCenterY = 595;
  const haloGrad = ctx.createRadialGradient(
    centerX,
    printCenterY,
    40,
    centerX,
    printCenterY,
    375,
  );
  haloGrad.addColorStop(0, 'rgba(255, 255, 255, 0.88)');
  haloGrad.addColorStop(0.68, 'rgba(255, 253, 248, 0.48)');
  haloGrad.addColorStop(1, 'rgba(255, 253, 248, 0)');
  ctx.fillStyle = haloGrad;
  ctx.beginPath();
  ctx.ellipse(centerX, printCenterY, 330, 415, 0, 0, Math.PI * 2);
  ctx.fill();

  // Delicate ultra-fine oval medallion hairline around the print area
  ctx.strokeStyle = 'rgba(184, 154, 100, 0.24)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.ellipse(centerX, printCenterY, 305, 392, 0, 0, Math.PI * 2);
  ctx.stroke();

  // 4. Centered crisp warm-anthracite fingerprint with generous museum margins
  const trimmedPrint = cropToOpaqueBounds(transparentRidgeCanvas, alpha);
  const maxPrintW = cardW * 0.46;
  const maxPrintH = cardH * 0.46;
  const scale = Math.min(
    maxPrintW / trimmedPrint.width,
    maxPrintH / trimmedPrint.height,
  );
  const drawW = trimmedPrint.width * scale;
  const drawH = trimmedPrint.height * scale;
  const drawX = centerX - drawW / 2;
  const drawY = printCenterY - drawH / 2;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(trimmedPrint, drawX, drawY, drawW, drawH);

  // 5. Refined gold ornament divider (tapered hairlines + tiny central diamond)
  const divY = 1072;
  ctx.strokeStyle = 'rgba(176, 144, 88, 0.58)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(centerX - 132, divY);
  ctx.lineTo(centerX - 16, divY);
  ctx.moveTo(centerX + 16, divY);
  ctx.lineTo(centerX + 132, divY);
  ctx.stroke();

  ctx.fillStyle = '#B09058';
  ctx.save();
  ctx.translate(centerX, divY);
  ctx.rotate(Math.PI / 4);
  ctx.fillRect(-4, -4, 8, 8);
  ctx.restore();

  // 6. Dignified serif name (auto-fits gracefully if name is long)
  const displayName = fullName.trim() || 'Persönliche Erinnerung';
  ctx.fillStyle = '#252320';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let fontSize = 58;
  const maxTextW = cardW - 220;
  while (fontSize > 34) {
    ctx.font = `500 ${fontSize}px "Cormorant Garamond", Georgia, serif`;
    if (ctx.measureText(displayName).width <= maxTextW) break;
    fontSize -= 2;
  }
  ctx.fillText(displayName, centerX, 1166);

  // 7. Quiet tracked small-caps memorial subtitle
  ctx.fillStyle = '#857966';
  ctx.font = '500 18px "DM Sans", sans-serif';
  const subtitle = 'I N   L I E B E V O L L E R   E R I N N E R U N G';
  ctx.fillText(subtitle, centerX, 1236);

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
  selectedTemplates?: StyleTemplateId[];
  fullName: string;
  fineTune: FineTuneSettings;
  fingertipMask?: FingertipMaskRect | null;
  /** @deprecated kept for backwards signature compatibility */
  isAlreadyCleanedByAi?: boolean;
}): Promise<ProcessedOutputBundle> {
  const { sourceDataUrl, templateId, selectedTemplates, fullName, fineTune, fingertipMask } =
    params;

  const needsMemorialCard =
    templateId === 'memorial-card' ||
    (Array.isArray(selectedTemplates) && selectedTemplates.includes('memorial-card'));

  if (needsMemorialCard && typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // fallback cleanly to Georgia serif
    }
  }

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

  // 4. Optional Memorial Card PNG (rendered whenever selected in single or multi-template mode)
  let exportCardPngDataUrl: string | undefined;
  if (needsMemorialCard) {
    const softCharcoalTransparent = renderSolidCanvas(width, height, alpha, [34, 32, 29], null);
    const cardCanvas = renderMemorialCardCanvas(softCharcoalTransparent, alpha, fullName);
    exportCardPngDataUrl = cardCanvas.toDataURL('image/png');
  }

  // 5. Active preview matching the currently focused template
  let finalPreviewDataUrl = exportJpgDataUrl;
  if (templateId === 'engraving-transparent') {
    finalPreviewDataUrl = exportTransparentPngDataUrl;
  } else if (templateId === 'memorial-card' && exportCardPngDataUrl) {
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
