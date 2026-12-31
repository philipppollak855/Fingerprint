import type {
  FineTuneSettings,
  FingerprintPhoto,
  FingertipMaskRect,
  MemorialCardText,
  PostMaskAlignmentStatus,
  RidgeChannelMode,
  StyleTemplateId,
} from '../types';
import {
  computeCardPrintDrawBox,
  computeDarkInkTrimBounds,
  computeMemorialCardLayout,
  resolveCardPrintTransform,
  resolveEffectiveCardText,
  resolveMemorialCardAppearance,
  wrapCardLines,
} from './cardText';
import {
  AI_POST_MASK_STRICT_MIN_CONFIDENCE,
  applyConfidenceMaskToAiInkRgba,
  computeForensicRidgeField,
  evaluateSilhouetteAlignment,
  renderAlphaFromRidgeField,
  renderConfidenceOverlayRgba,
  renderHighResAlphaFromRidgeField,
  type CachedRidgeField,
  type FingertipMask,
  type ForensicDiagnostics,
} from './fingerprintExtractor';
import { renderRealisticInkPrintCanvas } from './inkPrintRenderer';
import {
  antialiasRgba,
  renderSourceOwnerOverlayRgba,
  type FusedSeriesResult,
  type FusionInputFrame,
} from './multiViewFusion';
import { fuseSeriesInBackground } from './fusionClient';
import { vectorizeRidgeFieldToSvg } from './svgVectorizer';

export interface ProcessedOutputBundle {
  /** Preview matching the selected style template */
  finalPreviewDataUrl: string;
  /** High-resolution (2400px+) pure white background JPG for standard viewing/printing */
  exportJpgDataUrl: string;
  /** High-resolution (2400px+) true RGBA transparent PNG for engraving & jewelry */
  exportTransparentPngDataUrl: string;
  /** True infinitely scalable vector SVG for goldsmiths, laser engraving & print */
  exportSvgDataUrl: string;
  /** High-resolution (2400px+) realistic hand-taken stamp-pad ink JPG on neutral archival paper */
  exportInkJpgDataUrl?: string;
  /** Print-ready 2160x2880 Memorial card PNG (populated when memorial-card template is active) */
  exportCardPngDataUrl?: string;
  /** Crimson-tinted transparent ridge layer for 1:1 authenticity overlay */
  redOverlayDataUrl: string;
  /** 1:1 transparent RGBA authenticity confidence map (green = verified ridges, red = glare/unreadable) */
  confidenceOverlayDataUrl: string;
  /** Effective fingertip mask used for background removal */
  usedMask: FingertipMaskRect;
  /** Authenticity, glare-clipping, crease, and channel diagnostics */
  diagnostics: ForensicDiagnostics;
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
 * Rasterizes the clean vector SVG fingerprint (`data:image/svg+xml;...`) onto a
 * crisp 3:4 pure-white (#FFFFFF) PNG canvas with balanced margins so Gemini image
 * generation receives ONLY the exact black SVG ridge lines without any skin/photo noise.
 */
export async function rasterizeSvgDataUrlToWhitePng(
  svgDataUrl: string,
  targetWidth = 1200,
): Promise<string> {
  const img = await loadImage(svgDataUrl);
  const canvasW = Math.max(600, Math.round(targetWidth));
  const canvasH = Math.round((canvasW * 4) / 3);
  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Zeichenfläche für SVG-Umwandlung nicht verfügbar.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvasW, canvasH);

  const srcW = Math.max(1, img.naturalWidth || img.width || 1200);
  const srcH = Math.max(1, img.naturalHeight || img.height || 1600);
  const maxDrawW = canvasW * 0.74;
  const maxDrawH = canvasH * 0.8;
  const scale = Math.min(maxDrawW / srcW, maxDrawH / srcH);
  const drawW = Math.round(srcW * scale);
  const drawH = Math.round(srcH * scale);
  const dx = Math.round((canvasW - drawW) / 2);
  const dy = Math.round((canvasH - drawH) / 2);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, dx, dy, drawW, drawH);

  return canvas.toDataURL('image/png');
}

// Small cache so dragging Feinjustierung sliders re-renders in < 5ms without recomputing Gabor filters
let cachedFieldKey = '';
let cachedFieldValue: CachedRidgeField | null = null;

function makeMaskCacheKey(
  sourceDataUrl: string,
  mask: Partial<FingertipMask> | null | undefined,
  channelMode: RidgeChannelMode,
  suppressCreases: boolean,
  inkpadMode: boolean,
): string {
  const mKey = mask
    ? `${mask.cx?.toFixed(3)}:${mask.cy?.toFixed(3)}:${mask.rx?.toFixed(3)}:${mask.ry?.toFixed(3)}:${mask.angleDeg?.toFixed(1)}`
    : 'auto';
  return `${sourceDataUrl.length}:${sourceDataUrl.slice(0, 48)}:${sourceDataUrl.slice(-32)}|${mKey}|${channelMode}|${suppressCreases ? 'c1' : 'c0'}|${inkpadMode ? 'ink1' : 'ink0'}`;
}

async function getOrComputeRidgeField(
  sourceDataUrl: string,
  explicitMask?: Partial<FingertipMask> | null,
  channelMode: RidgeChannelMode = 'auto',
  suppressCreases = true,
  inkpadMode = false,
): Promise<CachedRidgeField> {
  const key = makeMaskCacheKey(
    sourceDataUrl,
    explicitMask,
    channelMode,
    suppressCreases,
    inkpadMode,
  );
  if (cachedFieldKey === key && cachedFieldValue) {
    return cachedFieldValue;
  }

  const img = await loadImage(sourceDataUrl);
  const maxDim = 1100;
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
    channelMode,
    suppressCreases,
    inkpadMode,
  });

  cachedFieldKey = key;
  cachedFieldValue = field;
  return field;
}

export interface SeriesFusionBundle {
  fused: FusedSeriesResult;
  sourceOwnerOverlayDataUrl: string;
  confidenceOverlayDataUrl: string;
  bestSingleDataUrl: string;
  anchorDataUrl: string;
}

let cachedSeriesKey = '';
let cachedSeriesBundle: Promise<SeriesFusionBundle> | null = null;

function makeSeriesCacheKey(
  photos: FingerprintPhoto[],
  explicitMask: Partial<FingertipMask> | null | undefined,
  channelMode: RidgeChannelMode,
  suppressCreases: boolean,
  inkpadMode: boolean,
  maxWorkingDim: number,
): string {
  const mKey = explicitMask
    ? `${explicitMask.cx?.toFixed(3)}:${explicitMask.cy?.toFixed(3)}:${explicitMask.rx?.toFixed(3)}:${explicitMask.ry?.toFixed(3)}:${explicitMask.angleDeg?.toFixed(1)}`
    : 'auto';
  const pKey = photos
    .map(
      (p) =>
        `${p.id}:${p.excludedFromFusion ? 'x' : p.forcedIntoFusion ? 'f' : '1'}:${p.manualAlignment ? JSON.stringify(p.manualAlignment) : ''}:${p.seriesRole ?? ''}:${p.angleDeltaDeg ?? ''}:${p.originalDataUrl.length}:${p.originalDataUrl.slice(-20)}`,
    )
    .join(',');
  return `${pKey}|${mKey}|${channelMode}|${suppressCreases ? 'c1' : 'c0'}|${inkpadMode ? 'ink1' : 'ink0'}|${maxWorkingDim}`;
}

async function decodePhotoToWorkingRgba(
  dataUrl: string,
  maxDim: number,
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  const img = await loadImage(dataUrl);
  const origW = img.naturalWidth || img.width || 540;
  const origH = img.naturalHeight || img.height || 680;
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
  const pixels = ctx.getImageData(0, 0, width, height).data;
  return {
    rgba: scale < 1 ? antialiasRgba(pixels, width, height) : pixels,
    width,
    height,
  };
}

/**
 * Decodes and deterministically fuses a multi-angle hard-case series in the browser,
 * caching the fused ridge field so dragging Feinjustierung sliders re-renders instantly
 * without re-running frame alignment.
 */
export async function fuseSeriesPhotoDataUrls(params: {
  photos: FingerprintPhoto[];
  explicitMask?: Partial<FingertipMask> | null;
  channelMode?: RidgeChannelMode;
  suppressCreases?: boolean;
  inkpadMode?: boolean;
  maxWorkingDim?: number;
}): Promise<SeriesFusionBundle> {
  const {
    photos,
    explicitMask,
    channelMode = 'auto',
    suppressCreases = true,
    inkpadMode = false,
    maxWorkingDim = 768,
  } = params;

  const key = makeSeriesCacheKey(
    photos,
    explicitMask,
    channelMode,
    suppressCreases,
    inkpadMode,
    maxWorkingDim,
  );
  // Shared while still running, so re-renders don't start the same fusion twice
  if (cachedSeriesKey === key && cachedSeriesBundle) {
    return cachedSeriesBundle;
  }

  const run = async (): Promise<SeriesFusionBundle> => {
    const decoded = await Promise.all(
      photos.map((p) => decodePhotoToWorkingRgba(p.originalDataUrl, maxWorkingDim)),
    );

    const frames: FusionInputFrame[] = photos.map((p, idx) => ({
      photoId: p.id,
      rgba: decoded[idx].rgba,
      width: decoded[idx].width,
      height: decoded[idx].height,
      seriesRole: p.seriesRole,
      seriesIndex: p.seriesIndex ?? idx,
      angleDeltaDeg: p.angleDeltaDeg,
      torchUsed: p.torchUsed,
      excludedByUser: Boolean(p.excludedFromFusion),
      forceIncluded: Boolean(p.forcedIntoFusion),
    }));

    const fused = await fuseSeriesInBackground(frames, {
      explicitMask,
      channelMode,
      suppressCreases,
      inkpadMode,
      maxWorkingDim,
      manualAnchors: Object.fromEntries(
        photos.flatMap((p) => (p.manualAlignment ? [[p.id, p.manualAlignment]] : [])),
      ),
    });

    const sourceOwnerOverlayDataUrl = renderRgbaCanvasDataUrl(
      fused.width,
      fused.height,
      renderSourceOwnerOverlayRgba(fused),
    );
    const confidenceOverlayDataUrl = renderRgbaCanvasDataUrl(
      fused.width,
      fused.height,
      renderConfidenceOverlayRgba(fused.field),
    );

    const anchorPhoto = photos.find((p) => p.id === fused.anchorPhotoId) ?? photos[0];
    const bestSinglePhoto = photos.find((p) => p.id === fused.bestSinglePhotoId) ?? anchorPhoto;

    let anchorDataUrl =
      // a fallback result carries the best single shot's ridge field, so render on that image
      (fused.fusionFallbackUsed ? bestSinglePhoto : anchorPhoto)?.originalDataUrl ?? '';
    // The comparison view lays the print over the photo, which needs the same canvas
    if (fused.anchorFrame && anchorDataUrl) {
      const { x, y, width, height } = fused.anchorFrame;
      const canvas = document.createElement('canvas');
      canvas.width = fused.width;
      canvas.height = fused.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, fused.width, fused.height);
        ctx.drawImage(await loadImage(anchorDataUrl), x, y, width, height);
        anchorDataUrl = canvas.toDataURL('image/jpeg', 0.92);
      }
    }

    const bundle: SeriesFusionBundle = {
      fused,
      sourceOwnerOverlayDataUrl,
      confidenceOverlayDataUrl,
      bestSingleDataUrl: bestSinglePhoto?.originalDataUrl ?? '',
      anchorDataUrl,
    };

    return bundle;
  };

  const pending = run();
  cachedSeriesKey = key;
  cachedSeriesBundle = pending;
  pending.catch(() => {
    if (cachedSeriesBundle === pending) cachedSeriesBundle = null;
  });
  return pending;
}

export interface ApplyConfidencePostMaskResult {
  dataUrl: string;
  erasedPixels: number;
  alignmentStatus: PostMaskAlignmentStatus;
  alignmentIou: number;
  aspectRatioDiff: number;
  erasedOverlayDataUrl?: string;
}

/**
 * Hard mathematical Post-Masking for AI-generated ink prints:
 * 1. Checks 64x64 silhouette IoU & aspect ratio between AI ink print and original fingertip.
 *    If geometry deviates (`mismatch_warning`), returns unmodified image so the mask is never
 *    shifted blindly onto misaligned ridges, and surfaces an explicit warning to Office review.
 * 2. Otherwise applies strict readability masking (`AI_POST_MASK_STRICT_MIN_CONFIDENCE = 0.28`)
 *    plus strict `#FFFFFF` glare wiping and returns an optional erased-zone overlay DataURL.
 */
export async function applyConfidencePostMaskToAiInk(params: {
  aiInkDataUrl: string;
  sourceDataUrl: string;
  explicitMask?: Partial<FingertipMask> | null;
  fineTune: FineTuneSettings;
  inkpadMode?: boolean;
  /** Optional pre-computed (e.g. multi-view fused) ridge field */
  overrideRidgeField?: CachedRidgeField;
  /** Optional residual unreadable blind-zone mask from multi-view fusion (1 = force #FFFFFF) */
  overrideUnreadableMask?: Uint8Array;
}): Promise<ApplyConfidencePostMaskResult> {
  const {
    aiInkDataUrl,
    sourceDataUrl,
    explicitMask,
    fineTune,
    overrideRidgeField,
    overrideUnreadableMask,
  } = params;
  const inkpadMode = params.inkpadMode ?? fineTune.captureProfile === 'inkpad';
  const baseField =
    overrideRidgeField ??
    (await getOrComputeRidgeField(
      sourceDataUrl,
      explicitMask,
      fineTune.channelMode ?? 'auto',
      fineTune.suppressCreases ?? true,
      inkpadMode,
    ));

  let field = baseField;
  if (
    overrideUnreadableMask &&
    overrideUnreadableMask.length === baseField.width * baseField.height
  ) {
    const mergedClipped = new Uint8Array(baseField.clippedMask.length);
    for (let i = 0; i < mergedClipped.length; i++) {
      mergedClipped[i] = baseField.clippedMask[i] === 1 || overrideUnreadableMask[i] === 1 ? 1 : 0;
    }
    field = { ...baseField, clippedMask: mergedClipped };
  }

  const aiImg = await loadImage(aiInkDataUrl);
  const aiW = Math.max(1, aiImg.naturalWidth || aiImg.width);
  const aiH = Math.max(1, aiImg.naturalHeight || aiImg.height);

  const canvas = document.createElement('canvas');
  canvas.width = aiW;
  canvas.height = aiH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      dataUrl: aiInkDataUrl,
      erasedPixels: 0,
      alignmentStatus: 'ok',
      alignmentIou: 1,
      aspectRatioDiff: 0,
    };
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, aiW, aiH);
  ctx.drawImage(aiImg, 0, 0, aiW, aiH);

  const imgData = ctx.getImageData(0, 0, aiW, aiH);
  const aiBounds = computeDarkInkTrimBounds(imgData.data, aiW, aiH, 236, 0);

  // Compute bounding box of the fingertip ellipse inside field coordinates
  const { width: fW, height: fH, mask } = field;
  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  let fMinX = fW;
  let fMinY = fH;
  let fMaxX = 0;
  let fMaxY = 0;
  for (let y = 0; y < fH; y++) {
    const ny = y / fH - mask.cy;
    for (let x = 0; x < fW; x++) {
      const nx = x / fW - mask.cx;
      const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
      const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
      if (
        rxLoc * rxLoc + ryLoc * ryLoc <= 1.0 &&
        (!field.sourceMask || field.silhouetteMask![y * fW + x] > 0.25)
      ) {
        if (x < fMinX) fMinX = x;
        if (x > fMaxX) fMaxX = x;
        if (y < fMinY) fMinY = y;
        if (y > fMaxY) fMaxY = y;
      }
    }
  }
  const fieldBounds =
    fMaxX > fMinX + 8 && fMaxY > fMinY + 8
      ? { x: fMinX, y: fMinY, width: fMaxX - fMinX + 1, height: fMaxY - fMinY + 1 }
      : { x: 0, y: 0, width: fW, height: fH };

  // If almost the entire fingertip is verified & zero glare, still verify silhouette geometry
  if (field.diagnostics.clippedPercent === 0 && field.diagnostics.readablePercent >= 96) {
    const align = evaluateSilhouetteAlignment({
      aiRgba: imgData.data,
      aiWidth: aiW,
      aiHeight: aiH,
      aiBounds,
      field,
      fieldBounds,
    });
    return {
      dataUrl: aiInkDataUrl,
      erasedPixels: 0,
      alignmentStatus: align.status,
      alignmentIou: align.iou,
      aspectRatioDiff: align.aspectRatioDiff,
    };
  }

  const masked = applyConfidenceMaskToAiInkRgba({
    aiRgba: imgData.data,
    aiWidth: aiW,
    aiHeight: aiH,
    field,
    minConfidence: AI_POST_MASK_STRICT_MIN_CONFIDENCE,
    aiBounds,
    fieldBounds,
    checkSilhouetteAlignment: true,
  });

  if (masked.alignmentStatus === 'mismatch_warning') {
    return {
      dataUrl: aiInkDataUrl,
      erasedPixels: 0,
      alignmentStatus: 'mismatch_warning',
      alignmentIou: masked.alignmentIou,
      aspectRatioDiff: masked.aspectRatioDiff,
    };
  }

  if (masked.erasedPixels === 0 && masked.totalMaskedPixels === 0) {
    return {
      dataUrl: aiInkDataUrl,
      erasedPixels: 0,
      alignmentStatus: 'ok',
      alignmentIou: masked.alignmentIou,
      aspectRatioDiff: masked.aspectRatioDiff,
    };
  }

  imgData.data.set(masked.rgba);
  ctx.putImageData(imgData, 0, 0);
  const erasedOverlayDataUrl =
    masked.erasedOverlayRgba && masked.totalMaskedPixels > 0
      ? renderRgbaCanvasDataUrl(aiW, aiH, masked.erasedOverlayRgba)
      : undefined;

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.96),
    erasedPixels: masked.erasedPixels,
    alignmentStatus: 'ok',
    alignmentIou: masked.alignmentIou,
    aspectRatioDiff: masked.aspectRatioDiff,
    erasedOverlayDataUrl,
  };
}

function renderRgbaCanvasDataUrl(
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(rgba);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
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

function drawFittedCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  fontBuilder: (sizePx: number) => string,
  startSize: number,
  minSize: number,
) {
  let size = startSize;
  while (size > minSize) {
    ctx.font = fontBuilder(size);
    if (ctx.measureText(text).width <= maxWidth) break;
    size -= 2;
  }
  ctx.font = fontBuilder(size);
  ctx.fillText(text, x, y);
}

/**
 * Loads an AI-generated ink-pad fingerprint image, lifts faint off-white scanner/JPEG haze
 * cleanly to pure #FFFFFF, and trims excess white borders so it scales, centers, and rotates
 * identically to the vector fingerprint on the memorial card.
 */
async function prepareAiInkPrintCanvas(aiInkDataUrl: string): Promise<HTMLCanvasElement> {
  const img = await loadImage(aiInkDataUrl);
  const w = Math.max(1, img.naturalWidth || img.width);
  const h = Math.max(1, img.naturalHeight || img.height);

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
  sctx.fillStyle = '#FFFFFF';
  sctx.fillRect(0, 0, w, h);
  sctx.drawImage(img, 0, 0, w, h);

  const imgData = sctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // Lift faint off-white background noise (>= 242) to exact #FFFFFF so multiply compositing
  // leaves zero rectangular tint edge on both pure white and warm ivory cards.
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma >= 242) {
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = 255;
    } else if (luma > 224) {
      const t = (luma - 224) / (242 - 224);
      const lift = t * t;
      data[i] = Math.round(r + (255 - r) * lift);
      data[i + 1] = Math.round(g + (255 - g) * lift);
      data[i + 2] = Math.round(b + (255 - b) * lift);
      data[i + 3] = 255;
    }
  }
  sctx.putImageData(imgData, 0, 0);

  const margin = Math.max(8, Math.round(Math.min(w, h) * 0.015));
  const bounds = computeDarkInkTrimBounds(data, w, h, 236, margin);

  const trimmed = document.createElement('canvas');
  trimmed.width = bounds.width;
  trimmed.height = bounds.height;
  const tctx = trimmed.getContext('2d')!;
  tctx.fillStyle = '#FFFFFF';
  tctx.fillRect(0, 0, bounds.width, bounds.height);
  tctx.drawImage(
    srcCanvas,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    0,
    0,
    bounds.width,
    bounds.height,
  );
  return trimmed;
}

/**
 * Renders the "Edle Erinnerungskarte" print-ready luxury stationery layout (1080×1440, 3:4):
 * pure archival white (#FFFFFF) when displaying the AI-generated ink print (or warm cotton
 * ivory for classic vector prints), architectural champagne-gold double hairline frame with
 * subtle corner filigree brackets, optional header line, centered fingerprint centerpiece,
 * delicate diamond ornament divider, and customizable serif & small-caps typography.
 */
function renderMemorialCardCanvas(
  transparentRidgeCanvas: HTMLCanvasElement,
  alpha: Uint8ClampedArray,
  fullName: string,
  cardText?: MemorialCardText,
  aiInkCanvas?: HTMLCanvasElement | null,
): HTMLCanvasElement {
  const cardW = 1080;
  const cardH = 1440;
  const cardScale = 2; // 2160×2880 true 300-DPI print resolution
  const canvas = document.createElement('canvas');
  canvas.width = cardW * cardScale;
  canvas.height = cardH * cardScale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(cardScale, cardScale);

  const resolved = resolveEffectiveCardText(cardText, fullName);
  const maxTextW = cardW - 216;

  // Pre-wrap optional 2nd subtitle / quote so vertical layout centers every active zone cleanly
  ctx.font = 'italic 400 27px "Cormorant Garamond", Georgia, serif';
  const footerLines = resolved.footerLine
    ? wrapCardLines(resolved.footerLine, maxTextW, (s) => ctx.measureText(s).width, 2)
    : [];

  const layout = computeMemorialCardLayout({
    hasTopLine: Boolean(resolved.topLine),
    hasTitle: Boolean(resolved.title),
    hasSubtitle: Boolean(resolved.subtitle),
    footerLineCount: footerLines.length,
  });

  const appearance = resolveMemorialCardAppearance(cardText, Boolean(aiInkCanvas));
  const isWhiteCard = appearance.effectiveBackground === 'white';

  // 1. Card paper backdrop: crisp pure white (#FFFFFF) for AI ink prints, warm ivory otherwise
  if (isWhiteCard) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cardW, cardH);
  } else {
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
  }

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

  const centerX = cardW / 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Optional header line above the fingerprint medallion
  if (resolved.topLine && layout.topLineY !== null) {
    ctx.fillStyle = '#857966';
    drawFittedCenteredText(
      ctx,
      resolved.topLine.toUpperCase().split('').join(' '),
      centerX,
      layout.topLineY,
      maxTextW,
      (s) => `500 ${s}px "DM Sans", sans-serif`,
      18,
      12,
    );
  }

  // 3. Compute scaled & rotated fingerprint geometry and inner print bounds
  const { printCenterY, haloRx, haloRy, maxPrintRatio } = layout;
  const printTransform = resolveCardPrintTransform(cardText);
  const usingAiInk = appearance.useAiInkPrint && Boolean(aiInkCanvas);
  const trimmedPrint =
    usingAiInk && aiInkCanvas ? aiInkCanvas : cropToOpaqueBounds(transparentRidgeCanvas, alpha);
  const drawBox = computeCardPrintDrawBox({
    cardW,
    cardH,
    trimmedW: trimmedPrint.width,
    trimmedH: trimmedPrint.height,
    maxPrintRatio,
    printCenterY,
    scaleFactor: printTransform.scaleFactor,
    rotationDeg: printTransform.rotationDeg,
  });

  const clipLeft = innerPad + 16;
  const clipRight = cardW - innerPad - 16;
  const clipTop = layout.topLineY !== null ? layout.topLineY + 26 : innerPad + 16;
  const clipBottom = layout.dividerY !== null ? layout.dividerY - 16 : cardH - innerPad - 16;
  const clipW = Math.max(10, clipRight - clipLeft);
  const clipH = Math.max(10, clipBottom - clipTop);

  // Soft luminous ivory medallion halo framing the fingerprint centerpiece (ivory paper only)
  const cosA = Math.abs(Math.cos(drawBox.rotationRad));
  const sinA = Math.abs(Math.sin(drawBox.rotationRad));
  const rotatedHalfW = (drawBox.drawW * cosA + drawBox.drawH * sinA) / 2;
  const rotatedHalfH = (drawBox.drawW * sinA + drawBox.drawH * cosA) / 2;
  const availHalfW = clipW / 2;
  const availHalfH = Math.min(printCenterY - clipTop, clipBottom - printCenterY);

  const glowRadius = Math.max(
    haloRx,
    haloRy,
    Math.min(Math.max(rotatedHalfW, rotatedHalfH) * 1.18, Math.max(availHalfW, availHalfH) * 1.08),
  );

  ctx.save();
  ctx.beginPath();
  ctx.rect(clipLeft, clipTop, clipW, clipH);
  ctx.clip();

  if (!isWhiteCard) {
    const haloGrad = ctx.createRadialGradient(
      centerX,
      printCenterY,
      40,
      centerX,
      printCenterY,
      glowRadius,
    );
    haloGrad.addColorStop(0, 'rgba(255, 255, 255, 0.88)');
    haloGrad.addColorStop(0.68, 'rgba(255, 253, 248, 0.48)');
    haloGrad.addColorStop(1, 'rgba(255, 253, 248, 0)');
    ctx.fillStyle = haloGrad;
    ctx.fillRect(clipLeft, clipTop, clipW, clipH);
  }

  // Delicate ultra-fine oval medallion hairline aligned with the print whenever it fits cleanly
  const ovalRx = Math.max(Math.round(haloRx * 0.92), Math.round(drawBox.drawW * 0.56));
  const ovalRy = Math.max(Math.round(haloRy * 0.94), Math.round(drawBox.drawH * 0.56));
  const ovalRotHalfW = Math.hypot(ovalRx * cosA, ovalRy * sinA);
  const ovalRotHalfH = Math.hypot(ovalRx * sinA, ovalRy * cosA);
  if (ovalRotHalfW <= availHalfW - 6 && ovalRotHalfH <= availHalfH - 6) {
    ctx.strokeStyle = isWhiteCard ? 'rgba(184, 154, 100, 0.28)' : 'rgba(184, 154, 100, 0.24)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(centerX, printCenterY, ovalRx, ovalRy, drawBox.rotationRad, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 4. Centered fingerprint with user scale & rotation (multiply blend keeps AI ink background 100% seamless)
  ctx.translate(drawBox.centerX, drawBox.centerY);
  if (drawBox.rotationRad !== 0) {
    ctx.rotate(drawBox.rotationRad);
  }
  if (usingAiInk) {
    ctx.globalCompositeOperation = 'multiply';
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    trimmedPrint,
    -drawBox.drawW / 2,
    -drawBox.drawH / 2,
    drawBox.drawW,
    drawBox.drawH,
  );
  ctx.restore();

  // 5. Refined gold ornament divider (shown whenever any bottom text is active)
  if (layout.dividerY !== null) {
    const divY = layout.dividerY;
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
  }

  // 6. Dignified main title / name
  if (resolved.title && layout.titleY !== null) {
    ctx.fillStyle = '#252320';
    drawFittedCenteredText(
      ctx,
      resolved.title,
      centerX,
      layout.titleY,
      maxTextW,
      (s) => `500 ${s}px "Cormorant Garamond", Georgia, serif`,
      58,
      32,
    );
  }

  // 7. Custom subtitle (supports dates like "* 14.03.1942 † 18.12.2026" or memorial phrases)
  if (resolved.subtitle && layout.subtitleY !== null) {
    const isShortTrackedPhrase =
      resolved.subtitle.length <= 30 && !/[0-9*†+]/.test(resolved.subtitle);
    ctx.fillStyle = '#7C705D';
    if (isShortTrackedPhrase) {
      drawFittedCenteredText(
        ctx,
        resolved.subtitle.toUpperCase().split('').join(' '),
        centerX,
        layout.subtitleY,
        maxTextW,
        (s) => `500 ${s}px "DM Sans", sans-serif`,
        18,
        12,
      );
    } else {
      drawFittedCenteredText(
        ctx,
        resolved.subtitle,
        centerX,
        layout.subtitleY,
        maxTextW,
        (s) => `500 ${s}px "Cormorant Garamond", Georgia, serif`,
        32,
        20,
      );
    }
  }

  // 8. Optional 2nd subtitle / memorial quote (1–2 gracefully wrapped italic serif lines)
  if (footerLines.length > 0 && layout.footerStartY !== null) {
    ctx.fillStyle = '#6E6454';
    footerLines.forEach((line, idx) => {
      drawFittedCenteredText(
        ctx,
        line,
        centerX,
        layout.footerStartY! + idx * layout.footerLineStep,
        maxTextW,
        (s) => `italic 400 ${s}px "Cormorant Garamond", Georgia, serif`,
        27,
        18,
      );
    });
  }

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
  cardText?: MemorialCardText;
  fineTune: FineTuneSettings;
  fingertipMask?: FingertipMaskRect | null;
  /** Existing AI-generated ink-pad fingerprint image to preserve across template/card renders */
  existingAiInkDataUrl?: string;
  /** Optional pre-computed (e.g. deterministically fused multi-view) ridge field */
  overrideRidgeField?: CachedRidgeField;
  /** @deprecated kept for backwards signature compatibility */
  isAlreadyCleanedByAi?: boolean;
}): Promise<ProcessedOutputBundle> {
  const {
    sourceDataUrl,
    templateId,
    selectedTemplates,
    fullName,
    cardText,
    fineTune,
    fingertipMask,
    existingAiInkDataUrl,
    overrideRidgeField,
  } = params;

  const needsMemorialCard =
    templateId === 'memorial-card' ||
    (Array.isArray(selectedTemplates) && selectedTemplates.includes('memorial-card'));
  const needsInkHandprint =
    templateId === 'ink-handprint' ||
    (Array.isArray(selectedTemplates) && selectedTemplates.includes('ink-handprint'));

  if (needsMemorialCard && typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // fallback cleanly to Georgia serif
    }
  }

  const channelMode = fineTune.channelMode ?? 'auto';
  const inkpadMode = fineTune.captureProfile === 'inkpad';
  const suppressCreases = inkpadMode ? false : (fineTune.suppressCreases ?? true);
  const field =
    overrideRidgeField ??
    (await getOrComputeRidgeField(
      sourceDataUrl,
      fingertipMask,
      channelMode,
      suppressCreases,
      inkpadMode,
    ));
  const nativeAlpha = renderAlphaFromRidgeField(field, fineTune);
  const { width, height } = field;

  // Supersample continuous Gabor field to 2400px long edge BEFORE thresholding -> silky smooth 300-DPI curves
  const highRes = renderHighResAlphaFromRidgeField(field, fineTune, 2400, nativeAlpha);

  // 1. High-res Pure white JPG (deep charcoal/black lines on pure #FFFFFF, quality 0.98)
  const whiteCanvas = renderSolidCanvas(
    highRes.width,
    highRes.height,
    highRes.alpha,
    [14, 14, 14],
    [255, 255, 255],
  );
  const exportJpgDataUrl = whiteCanvas.toDataURL('image/jpeg', 0.98);

  // 2. High-res True RGBA Transparent PNG (pure alpha transparency, zero checkerboard baked in)
  const transparentCanvas = renderSolidCanvas(
    highRes.width,
    highRes.height,
    highRes.alpha,
    [12, 12, 12],
    null,
  );
  const exportTransparentPngDataUrl = transparentCanvas.toDataURL('image/png');

  // 3. Infinitely scalable True Vector SVG (smooth closed Bezier contours from continuous ridge field)
  const svgResult = vectorizeRidgeFieldToSvg(field, fineTune, {
    color: '#0E0E0E',
    targetLongEdge: 2400,
    cropToContent: true,
  });
  const exportSvgDataUrl = svgResult.dataUrl;

  // 4. 1:1 Red Overlay PNG & Authenticity Confidence Map PNG
  const redOverlayCanvas = renderSolidCanvas(width, height, nativeAlpha, [214, 32, 44], null);
  const redOverlayDataUrl = redOverlayCanvas.toDataURL('image/png');
  const confidenceOverlayDataUrl = renderRgbaCanvasDataUrl(
    width,
    height,
    renderConfidenceOverlayRgba(field),
  );

  // 5. Optional Realistic Hand-Taken Ink Pad JPG (prefers AI-generated image when available)
  let exportInkJpgDataUrl: string | undefined;
  if (needsInkHandprint) {
    if (existingAiInkDataUrl) {
      exportInkJpgDataUrl = existingAiInkDataUrl;
    } else {
      const inkCanvas = renderRealisticInkPrintCanvas(
        highRes.width,
        highRes.height,
        highRes.alpha,
        137,
      );
      exportInkJpgDataUrl = inkCanvas.toDataURL('image/jpeg', 0.97);
    }
  }

  // 6. Optional Print-Ready 2160×2880 Memorial Card PNG (automatically uses AI ink print on pure white when available)
  let exportCardPngDataUrl: string | undefined;
  if (needsMemorialCard) {
    const softCharcoalTransparent = renderSolidCanvas(
      highRes.width,
      highRes.height,
      highRes.alpha,
      [34, 32, 29],
      null,
    );
    let aiInkCanvas: HTMLCanvasElement | null = null;
    if (existingAiInkDataUrl && resolveMemorialCardAppearance(cardText, true).useAiInkPrint) {
      try {
        aiInkCanvas = await prepareAiInkPrintCanvas(existingAiInkDataUrl);
      } catch {
        aiInkCanvas = null;
      }
    }
    const cardCanvas = renderMemorialCardCanvas(
      softCharcoalTransparent,
      highRes.alpha,
      fullName,
      cardText,
      aiInkCanvas,
    );
    exportCardPngDataUrl = cardCanvas.toDataURL('image/png');
  }

  // 7. Active preview matching the currently focused template
  let finalPreviewDataUrl = exportJpgDataUrl;
  if (templateId === 'engraving-transparent') {
    finalPreviewDataUrl = exportTransparentPngDataUrl;
  } else if (templateId === 'ink-handprint' && exportInkJpgDataUrl) {
    finalPreviewDataUrl = exportInkJpgDataUrl;
  } else if (templateId === 'memorial-card' && exportCardPngDataUrl) {
    finalPreviewDataUrl = exportCardPngDataUrl;
  }

  return {
    finalPreviewDataUrl,
    exportJpgDataUrl,
    exportTransparentPngDataUrl,
    exportSvgDataUrl,
    exportInkJpgDataUrl,
    exportCardPngDataUrl,
    redOverlayDataUrl,
    confidenceOverlayDataUrl,
    usedMask: field.sourceMask ?? field.mask,
    diagnostics: field.diagnostics,
  };
}
