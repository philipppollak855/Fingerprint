import type {
  AiHallucinationRisk,
  CaptureProfile,
  FineTuneSettings,
  PostMaskAlignmentStatus,
  RidgeChannelMode,
} from '../types';

export type { RidgeChannelMode };

/** Shared pre-Gabor confidence cutoff for green "verified readable" ridges in Prüf-Karte */
export const READABLE_CONFIDENCE_THRESHOLD = 0.32;
/** Strict post-masking cutoff aligned with Prüf-Karte readability (wipes uncertain zones < 0.28 while keeping green ridges intact) */
export const AI_POST_MASK_STRICT_MIN_CONFIDENCE = 0.28;
/** Minimum 64x64 silhouette IoU required before applying AI confidence post-masking */
export const AI_SILHOUETTE_MIN_IOU = 0.65;
/** Maximum allowed relative aspect-ratio difference (20%) between AI ink silhouette and original fingertip */
export const AI_SILHOUETTE_MAX_ASPECT_DIFF = 0.20;

export interface FingertipMask {
  /** Normalized horizontal center (0..1) */
  cx: number;
  /** Normalized vertical center (0..1) */
  cy: number;
  /** Normalized horizontal semi-axis (0.08..0.55) */
  rx: number;
  /** Normalized vertical semi-axis (0.10..0.55) */
  ry: number;
  /** Rotation in degrees (-45..45), clockwise positive */
  angleDeg: number;
}

export type ResolvedRidgeChannel = 'gb' | 'green' | 'blue';

export interface ForensicDiagnostics {
  /** Percentage (0..100) of fingertip area with pre-Gabor verified coherent papillary ridges */
  readablePercent: number;
  /** Percentage (0..100) of fingertip area covered by the largest contiguous readable core cluster */
  largestCorePercent: number;
  /** Percentage (0..100) of fingertip area lost to specular glare / highlight clipping */
  clippedPercent: number;
  /** Percentage (0..100) of fingertip area affected by deep aging creases */
  creasePercent: number;
  /** Estimated dominant papillary ridge wavelength in pixels (outlier-resistant weighted median) */
  ridgeWavelengthPx: number;
  /** Color channel chosen automatically or by user */
  selectedChannel: ResolvedRidgeChannel;
  /** Processing profile used ('skin' for finger photos, 'inkpad' for dark ink on white paper) */
  captureProfile: CaptureProfile;
  /** Honest risk assessment for generative AI ink reconstruction */
  aiHallucinationRisk: AiHallucinationRisk;
}

export interface ForensicExtractionResult {
  width: number;
  height: number;
  /** Anti-aliased ridge alpha mask [0..255], 100% pixel-aligned with the input photo */
  alpha: Uint8ClampedArray;
  /** Effective fingertip mask used for background removal */
  mask: FingertipMask;
  /** Estimated local ridge wavelength in pixels */
  ridgeWavelengthPx: number;
  /** Fraction (0..1) of masked fingertip area containing coherent ridges */
  ridgeCoverage: number;
  /** Authenticity & glare diagnostics for review and AI hallucination protection */
  diagnostics: ForensicDiagnostics;
}

export interface CachedRidgeField {
  width: number;
  height: number;
  /** Continuous Gabor-enhanced ridge response (positive = ridge, negative = valley) */
  response: Float32Array;
  /** Per-pixel local ridge coherence confidence [0..1] */
  confidence: Float32Array;
  /** Per-pixel specular highlight clipping mask (1 = clipped/blown-out) */
  clippedMask: Uint8Array;
  /** Per-pixel deep aging crease strength [0..1] */
  creaseMask: Float32Array;
  /** Effective fingertip mask */
  mask: FingertipMask;
  /** Mask on the source photo, set when `mask` describes a canvas enlarged beyond it */
  sourceMask?: FingertipMask;
  /** Estimated ridge wavelength in pixels */
  ridgeWavelengthPx: number;
  /** Overall ridge coverage inside fingertip mask */
  ridgeCoverage: number;
  /** Authenticity & glare diagnostics */
  diagnostics: ForensicDiagnostics;
  /** Smooth [0..1] detected fingertip pad silhouette mask (strictly 0 on background/table/middle phalanx) */
  silhouetteMask?: Float32Array;
  /** 1 = pixel counts towards the readability percentages */
  countedMask?: Uint8Array;
  /** Detected median upper-third finger width in pixels (used for multi-view scale pre-alignment) */
  fingerWidthPx?: number;
  /** Detected longitudinal finger axis angle in degrees clockwise from upright (used for multi-view rotation pre-alignment) */
  fingerAxisDeg?: number;
}

/**
 * Separable O(N) horizontal + vertical box blur on a Float32Array.
 */
export function boxBlurFloat(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const temp = new Float32Array(width * height);
  const out = new Float32Array(width * height);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    let count = 0;
    const initEnd = Math.min(r, width - 1);
    for (let x = 0; x <= initEnd; x++) {
      sum += src[row + x];
      count++;
    }
    for (let x = 0; x < width; x++) {
      temp[row + x] = sum / count;
      const right = x + r + 1;
      if (right < width) {
        sum += src[row + right];
        count++;
      }
      const left = x - r;
      if (left >= 0) {
        sum -= src[row + left];
        count--;
      }
    }
  }

  for (let x = 0; x < width; x++) {
    let sum = 0;
    let count = 0;
    const initEnd = Math.min(r, height - 1);
    for (let y = 0; y <= initEnd; y++) {
      sum += temp[y * width + x];
      count++;
    }
    for (let y = 0; y < height; y++) {
      out[y * width + x] = sum / count;
      const bottom = y + r + 1;
      if (bottom < height) {
        sum += temp[bottom * width + x];
        count++;
      }
      const top = y - r;
      if (top >= 0) {
        sum -= temp[top * width + x];
        count--;
      }
    }
  }

  return out;
}

/**
 * Converts RGBA pixels into a ridge-optimized grayscale channel.
 * On real human skin, subsurface scattering washes out fine papillary ridges in Red,
 * whereas Green & Blue preserve 2-3x stronger ridge shadows. On black-ink paper prints,
 * R ≈ G ≈ B so this channel works identically well for both photos and ink scans.
 */
export function extractSkinRidgeChannel(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  channel: ResolvedRidgeChannel = 'gb',
  inkpadMode = false,
): Float32Array {
  const total = width * height;
  const out = new Float32Array(total);
  if (inkpadMode) {
    // Neutral paper/ink luminance preserves full dark-ink contrast without skin-color assumptions
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      out[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    }
    return out;
  }
  if (channel === 'green') {
    for (let i = 0; i < total; i++) {
      out[i] = rgba[i * 4 + 1];
    }
    return out;
  }
  if (channel === 'blue') {
    for (let i = 0; i < total; i++) {
      out[i] = rgba[i * 4 + 2];
    }
    return out;
  }
  // Contrast-balanced Green+Blue blend: prevents warm-light Blue underexposure from collapsing Blue weight
  let gSum = 0;
  let bSum = 0;
  let sampleCnt = 0;
  const step = Math.max(1, Math.floor(total / 8000));
  for (let i = 0; i < total; i += step) {
    const p = i * 4;
    gSum += rgba[p + 1];
    bSum += rgba[p + 2];
    sampleCnt++;
  }
  const gMean = sampleCnt > 0 ? gSum / sampleCnt : 128;
  const bMean = sampleCnt > 0 ? bSum / sampleCnt : 128;
  const blueGain = Math.max(0.75, Math.min(1.45, gMean / Math.max(16, bMean)));

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const bAdj = Math.min(255, rgba[p + 2] * blueGain);
    out[i] = 0.08 * rgba[p] + 0.62 * rgba[p + 1] + 0.30 * bAdj;
  }
  return out;
}

export interface ChannelSelectionResult {
  signal: Float32Array;
  selectedChannel: ResolvedRidgeChannel;
  scores: Record<ResolvedRidgeChannel, number>;
}

/**
 * Evaluates Green+Blue, pure Green (hemoglobin/redness suppression), and pure Blue
 * (superficial epidermis ridges) inside the central fingertip ROI by combining
 * Structure-Tensor Orientation Coherence x Bandpass Ridge SNR minus channel-specific
 * specular clipping penalty (plus a mild JPEG 4:2:0 noise guard on pure Blue).
 * In inkpadMode (paper/ink), extracts neutral luminance directly.
 */
export function selectOptimalRidgeChannel(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mode: RidgeChannelMode = 'auto',
  inkpadMode = false,
): ChannelSelectionResult {
  if (inkpadMode) {
    return {
      signal: extractSkinRidgeChannel(rgba, width, height, 'gb', true),
      selectedChannel: 'gb',
      scores: { gb: 1, green: 0, blue: 0 },
    };
  }
  if (mode !== 'auto') {
    const signal = extractSkinRidgeChannel(rgba, width, height, mode, false);
    return {
      signal,
      selectedChannel: mode,
      scores: { gb: 0, green: 0, blue: 0, [mode]: 1 },
    };
  }

  const roiX0 = Math.max(4, Math.floor(width * 0.25));
  const roiX1 = Math.min(width - 5, Math.ceil(width * 0.75));
  const roiY0 = Math.max(4, Math.floor(height * 0.25));
  const roiY1 = Math.min(height - 5, Math.ceil(height * 0.75));

  // Normalize Blue gain relative to Green inside ROI for the combined GB candidate
  let gSum = 0;
  let bSum = 0;
  let meanCnt = 0;
  const meanStep = Math.max(2, Math.round(Math.min(width, height) / 100));
  for (let y = roiY0; y <= roiY1; y += meanStep) {
    const row = y * width;
    for (let x = roiX0; x <= roiX1; x += meanStep) {
      const p = (row + x) * 4;
      gSum += rgba[p + 1];
      bSum += rgba[p + 2];
      meanCnt++;
    }
  }
  const blueGain = Math.max(
    0.75,
    Math.min(1.45, (gSum / Math.max(1, meanCnt)) / Math.max(16, bSum / Math.max(1, meanCnt))),
  );

  const scoreChannel = (ch: ResolvedRidgeChannel): number => {
    const sampleAt = (x: number, y: number): number => {
      const p = (y * width + x) * 4;
      if (ch === 'green') return rgba[p + 1];
      if (ch === 'blue') return rgba[p + 2];
      return 0.08 * rgba[p] + 0.62 * rgba[p + 1] + 0.30 * Math.min(255, rgba[p + 2] * blueGain);
    };

    const isChanClipped = (x: number, y: number): boolean => {
      const p = (y * width + x) * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const minC = r <= g ? (r <= b ? r : b) : g <= b ? g : b;
      if (minC >= 242) return true;
      if (ch === 'green') return g >= 248;
      if (ch === 'blue') return b >= 248;
      return g >= 248 && b >= 248;
    };

    // Evaluate over 4x4 sub-blocks inside ROI so Orientation Coherence rejects isotropic JPEG 4:2:0 noise
    const gridN = 4;
    const cellW = Math.max(8, Math.floor((roiX1 - roiX0) / gridN));
    const cellH = Math.max(8, Math.floor((roiY1 - roiY0) / gridN));
    const step = Math.max(1, Math.round(Math.min(cellW, cellH) / 14));

    let blockScoreSum = 0;
    let blockCount = 0;
    let totalClipped = 0;
    let totalSamples = 0;

    for (let gy = 0; gy < gridN; gy++) {
      const by0 = roiY0 + gy * cellH;
      const by1 = Math.min(roiY1, by0 + cellH);
      for (let gx = 0; gx < gridN; gx++) {
        const bx0 = roiX0 + gx * cellW;
        const bx1 = Math.min(roiX1, bx0 + cellW);

        let jxx = 0;
        let jyy = 0;
        let jxy = 0;
        let ridgeEnergy = 0;
        let noiseEnergy = 0;
        let cnt = 0;

        for (let y = by0; y <= by1; y += step) {
          for (let x = bx0; x <= bx1; x += step) {
            totalSamples++;
            if (isChanClipped(x, y)) {
              totalClipped++;
              continue;
            }
            const c = sampleAt(x, y);
            const l = sampleAt(x - 1, y);
            const r = sampleAt(x + 1, y);
            const u = sampleAt(x, y - 1);
            const d = sampleAt(x, y + 1);

            const dx = (r - l) * 0.5;
            const dy = (d - u) * 0.5;
            jxx += dx * dx;
            jyy += dy * dy;
            jxy += dx * dy;

            const s1 = (l + r + u + d) * 0.25;
            const s3 =
              (sampleAt(x - 3, y) +
                sampleAt(x + 3, y) +
                sampleAt(x, y - 3) +
                sampleAt(x, y + 3)) *
              0.25;

            const noiseDiff = c - s1;
            const ridgeDiff = s1 - s3;
            noiseEnergy += noiseDiff * noiseDiff;
            ridgeEnergy += ridgeDiff * ridgeDiff;
            cnt++;
          }
        }

        if (cnt < 6) continue;
        const trace = jxx + jyy;
        const diff = jxx - jyy;
        const coh = Math.sqrt(diff * diff + 4 * jxy * jxy) / (trace + 1e-6);
        const ridgeRms = Math.sqrt(ridgeEnergy / cnt);
        const noiseRms = Math.sqrt(noiseEnergy / cnt);
        const snr = ridgeRms / (noiseRms + 1.15);

        // Coherent parallel ridges get full weight; isotropic chroma/sensor noise (low coh) is crushed
        blockScoreSum += snr * (0.18 + 0.82 * coh * coh);
        blockCount++;
      }
    }

    if (blockCount === 0 || totalSamples === 0) return 0;
    const meanBlockScore = blockScoreSum / blockCount;
    const clipFrac = totalClipped / totalSamples;
    // Slight stability bonus for GB (lowest shot noise) and mild JPEG 4:2:0 guard on pure Blue
    const channelFactor = ch === 'gb' ? 1.04 : ch === 'blue' ? 0.94 : 1.0;
    return meanBlockScore * Math.max(0.12, 1 - clipFrac * 1.45) * channelFactor;
  };

  const scores: Record<ResolvedRidgeChannel, number> = {
    gb: scoreChannel('gb'),
    green: scoreChannel('green'),
    blue: scoreChannel('blue'),
  };

  let selectedChannel: ResolvedRidgeChannel = 'gb';
  if (scores.green > scores[selectedChannel]) selectedChannel = 'green';
  if (scores.blue > scores[selectedChannel]) selectedChannel = 'blue';

  return {
    signal: extractSkinRidgeChannel(rgba, width, height, selectedChannel, false),
    selectedChannel,
    scores,
  };
}

export interface CreaseSuppressionResult {
  cleanedNorm: Float32Array;
  creaseMask: Float32Array;
  creaseRatio: number;
}

/**
 * Detects and attenuates deep aging wrinkles / longitudinal creases (both isolated and parallel)
 * before Gabor orientation estimation & filtering.
 *
 * Uses a dual-criterion, scale-relative detector calibrated explicitly for box-blur
 * kernel DIAMETER (`D = 2*r + 1`) vs. papillary ridge wavelength `λ` (1 ridge crest ≈ 0.5 λ,
 * 1 full ridge+valley cycle = 1.0 λ):
 * - `periodRadius = round(0.56 * λ)` gives diameter `~1.12 λ + 1`: symmetric periodic papillary
 *   ridges (even tightly spaced fine center ridges) average close to 0 and have positive-pixel
 *   fill fraction `<= 0.52`, so real ridges are never flattened.
 * - Broad dark aging creases — whether isolated OR closely spaced parallel longitudinal creases —
 *   sustain both strong negative luminance (positive `norm` trench > 0.42) AND broader dark-fill
 *   width (`localDarkFrac > 0.58` or `wideBlur > 0.46`).
 */
export function suppressDeepCreases(
  norm: Float32Array,
  width: number,
  height: number,
  estimatedRidgePeriodPx?: number,
  wideNorm?: Float32Array,
): CreaseSuppressionResult {
  const total = width * height;
  const minDim = Math.min(width, height);
  const period =
    typeof estimatedRidgePeriodPx === 'number' && Number.isFinite(estimatedRidgePeriodPx)
      ? Math.max(4.5, Math.min(14, estimatedRidgePeriodPx))
      : Math.max(5.0, Math.min(10.5, minDim * 0.015));

  // Detect wide dark aging creases on wideNorm (when supplied) so 10-14px trenches
  // do not self-cancel inside narrow illumination windows, while symmetric periodic ridges
  // still average to ~0 across 1 full ridge period.
  const detectSrc = wideNorm ?? norm;

  // Kernel diameter D = 2 * periodRadius + 1 ≈ 1.12 * λ + 1 (cancels periodic ridges, retains wide trenches)
  const periodRadius = Math.max(3, Math.min(8, Math.round(period * 0.56)));
  // Wider kernel diameter D ≈ 1.8 * λ + 1 catches very broad parallel dehydration trenches
  const wideRadius = Math.max(periodRadius + 1, Math.min(11, Math.round(period * 0.90)));

  const periodBlur = boxBlurFloat(detectSrc, width, height, periodRadius);
  const wideBlur = boxBlurFloat(detectSrc, width, height, wideRadius);

  // Local dark-fill fraction inside 1 ridge cycle: symmetric ridges fill <= 0.50, wide creases fill > 0.56
  const posMap = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    posMap[i] = detectSrc[i] > 0.35 ? 1 : 0;
  }
  const localDarkFrac = boxBlurFloat(posMap, width, height, periodRadius);

  const rawMask = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const v = detectSrc[i];
    const trench = Math.max(periodBlur[i], wideBlur[i]);
    const darkFrac = localDarkFrac[i];

    // Criterion A: sustained dark trench + wider than a genuine papillary ridge crest (works on parallel creases)
    const isBroadTrench =
      trench > 0.42 && v > 0.72 && (darkFrac > 0.56 || wideBlur[i] > 0.44);
    // Criterion B: extreme sharp deep crack outlier
    const isDeepSpike = v > 2.2 && trench > 0.25;

    if (isBroadTrench || isDeepSpike) {
      const trenchScore = isBroadTrench
        ? Math.max(0, (trench - 0.36) / 0.52) * Math.min(1, Math.max(0.55, (darkFrac - 0.40) / 0.35))
        : 0;
      const spikeScore = isDeepSpike ? Math.max(0, (v - 2.05) / 0.75) : 0;
      rawMask[i] = Math.min(1, Math.max(trenchScore, spikeScore));
    }
  }

  const maskSpread = Math.max(1, Math.min(2, Math.round(period * 0.28)));
  const creaseMask = boxBlurFloat(rawMask, width, height, maskSpread);
  const normPeriodBlur = wideNorm ? boxBlurFloat(norm, width, height, periodRadius) : periodBlur;
  const normWideBlur = wideNorm ? boxBlurFloat(norm, width, height, wideRadius) : wideBlur;
  const cleanedNorm = new Float32Array(total);
  let creaseCount = 0;

  for (let i = 0; i < total; i++) {
    const m = creaseMask[i];
    const v = norm[i];
    if (m > 0.35) creaseCount++;
    if (m <= 0.02) {
      cleanedNorm[i] = v;
    } else {
      // Subtract only the low-frequency crease trench baseline so perpendicular fine ridges survive intact
      const trenchBaseline = Math.max(0, normPeriodBlur[i], normWideBlur[i]);
      const detrenched = v - trenchBaseline * Math.min(0.98, m * 1.25);
      const softClamped = Math.max(-2.0, Math.min(1.35, detrenched));
      const blend = Math.min(1, m * 0.92);
      cleanedNorm[i] = v * (1 - blend) + softClamped * blend;
    }
  }

  return {
    cleanedNorm,
    creaseMask,
    creaseRatio: total > 0 ? creaseCount / total : 0,
  };
}

/**
 * Sanitizes and clamps a FingertipMask (e.g. returned from Gemini Vision or auto-detector).
 */
export function normalizeFingertipMask(mask?: Partial<FingertipMask> | null): FingertipMask {
  const cx = typeof mask?.cx === 'number' && Number.isFinite(mask.cx) ? mask.cx : 0.5;
  const cy = typeof mask?.cy === 'number' && Number.isFinite(mask.cy) ? mask.cy : 0.5;
  const rx = typeof mask?.rx === 'number' && Number.isFinite(mask.rx) ? mask.rx : 0.34;
  const ry = typeof mask?.ry === 'number' && Number.isFinite(mask.ry) ? mask.ry : 0.40;
  const angleDeg =
    typeof mask?.angleDeg === 'number' && Number.isFinite(mask.angleDeg) ? mask.angleDeg : 0;

  return {
    cx: Math.max(0.18, Math.min(0.82, cx)),
    cy: Math.max(0.18, Math.min(0.82, cy)),
    rx: Math.max(0.10, Math.min(0.49, rx)),
    ry: Math.max(0.12, Math.min(0.49, ry)),
    angleDeg: Math.max(-45, Math.min(45, angleDeg)),
  };
}

/**
 * Computes a weak secondary YCbCr skin-tone prior [0..1].
 * NOTE: Never used as the sole background separator (warm brown wood also sits near YCbCr skin),
 * and intentionally preserves bright/flash-lit skin (Y up to 253) so well-lit fingertips are never
 * discarded as non-skin.
 */
function computeSkinLikelihood(r: number, g: number, b: number): number {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  if (y < 26) return 0;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

  // Classic Chai & Ngan YCbCr skin region with gentle soft shoulders
  const cbDist = cb < 77 ? 77 - cb : cb > 127 ? cb - 127 : 0;
  const crDist = cr < 133 ? 133 - cr : cr > 177 ? cr - 177 : 0;
  const dist = Math.hypot(cbDist, crDist);

  // Bright flash-lit skin (Y > 236) naturally desaturates toward white while staying warm/neutral
  if (y > 236) {
    if (y > 253) return 0.35;
    if (r >= b - 4 && dist <= 22) {
      return Math.max(0.45, 1 - dist / 24);
    }
    return dist > 20 ? 0 : Math.max(0, 0.7 * (1 - dist / 20));
  }

  if (dist > 15) return 0;
  return Math.max(0, 1 - dist / 15);
}

/**
 * Exact O(N) separable morphological box erosion on a binary mask (0 or 1).
 * Clamps out-of-frame borders to the edge pixel value so a finger extending off
 * the bottom edge of the frame is NOT eroded at the image border — only true
 * transitions to 0 (background) inside the image erode inward.
 */
function erodeBinaryMask(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  const r = Math.max(0, Math.floor(radius));
  if (r <= 0) return new Uint8Array(mask);

  const total = width * height;
  const horiz = new Uint8Array(total);
  const out = new Uint8Array(total);

  // Horizontal pass: pixel survives iff all samples in [x-r, x+r] are 1
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let zeros = 0;
    for (let dx = -r; dx <= r; dx++) {
      const sx = dx < 0 ? 0 : dx >= width ? width - 1 : dx;
      if (mask[row + sx] === 0) zeros++;
    }
    horiz[row] = zeros === 0 ? 1 : 0;
    for (let x = 1; x < width; x++) {
      const remX = x - r - 1 < 0 ? 0 : x - r - 1;
      const addX = x + r >= width ? width - 1 : x + r;
      if (mask[row + remX] === 0) zeros--;
      if (mask[row + addX] === 0) zeros++;
      horiz[row + x] = zeros === 0 ? 1 : 0;
    }
  }

  // Vertical pass: pixel survives iff all samples in [y-r, y+r] are 1
  for (let x = 0; x < width; x++) {
    let zeros = 0;
    for (let dy = -r; dy <= r; dy++) {
      const sy = dy < 0 ? 0 : dy >= height ? height - 1 : dy;
      if (horiz[sy * width + x] === 0) zeros++;
    }
    out[x] = zeros === 0 ? 1 : 0;
    for (let y = 1; y < height; y++) {
      const remY = y - r - 1 < 0 ? 0 : y - r - 1;
      const addY = y + r >= height ? height - 1 : y + r;
      if (horiz[remY * width + x] === 0) zeros--;
      if (horiz[addY * width + x] === 0) zeros++;
      out[y * width + x] = zeros === 0 ? 1 : 0;
    }
  }

  return out;
}

interface FingerContourSegmentation {
  /** Full connected finger mask (1 inside finger, 0 on exterior background) for clean localMean */
  fingerInterior: Uint8Array;
  /** Upper fingertip pad mask eroded inward by 4-5% of finger width (hard 0 on rim & background) */
  erodedInterior: Uint8Array;
  /** Smooth 6-8px inward feather strictly inside erodedInterior (0 everywhere outside) */
  erodedSoftWeight: Float32Array;
  /** Smooth [0..1] fingertip pad silhouette for Prüf-Bereiche overlay & honest pad-only metrics */
  silhouetteMask: Float32Array;
  /** Estimated upper-third fingertip pad ellipse (excludes middle phalanx) */
  padEllipse: FingertipMask;
  /** Median upper-third finger width in pixels */
  fingerWidthPx: number;
  /** Principal longitudinal axis tilt in degrees clockwise from upright */
  fingerAxisDeg: number;
  /** Applied inward erosion radius in pixels */
  erodeRadiusPx: number;
}

/**
 * Texture-, sharpness-, and border-contrast-based fingertip foreground segmentation:
 * 1. Separates the in-focus finger cleanly from warm brown wood, furniture, beige walls, white paper,
 *    and black nitrile gloves (YCbCr skin color is strictly a weak secondary tie-breaker).
 * 2. Preserves bright/flash-lit fingertip zones (Y > 242) inside the connected finger silhouette.
 * 3. Extracts only the largest central connected finger component (rejects pens, desk edges, clutter).
 * 4. Measures longitudinal axis angle, top fingertip apex, and upper-third width W, then caps the
 *    auto fingertip pad downward at ~1.32*W below the apex so the middle phalanx is excluded.
 * 5. Erodes the valid silhouette inward by 4.5% of W (min 6..10 px) with 6..8 px inward feathering
 *    so curved finger outer contours NEVER produce black outline strokes.
 *
 * Returns `null` for full-frame ridge crops without a distinct exterior background.
 */
function computeErodedFingerContourMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  signal: Float32Array,
  hasExplicitMask = false,
): FingerContourSegmentation | null {
  const total = width * height;
  const minDim = Math.min(width, height);

  // 1. High-frequency papillary texture & sharpness map (distinguishes sharp ridges from smooth wood/walls)
  const texMeanR = Math.max(4, Math.min(9, Math.round(minDim * 0.015)));
  const texWinR = Math.max(6, Math.min(14, Math.round(minDim * 0.028)));
  const texLocalMean = boxBlurFloat(signal, width, height, texMeanR);
  const hpSq = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const d = signal[i] - texLocalMean[i];
    hpSq[i] = d * d;
  }
  const localHfVar = boxBlurFloat(hpSq, width, height, texWinR);
  const hfStd = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    hfStd[i] = Math.sqrt(Math.max(0, localHfVar[i]));
  }

  // 2. Sample border zones (top-left, top-center, top-right, left-mid, right-mid) to build
  //    multi-swatch background appearance (handles mixed wood + paper backgrounds cleanly)
  //    and detect full-frame macro crops where ridges already cover the entire frame.
  const marginX = Math.max(6, Math.round(width * 0.07));
  const marginY = Math.max(6, Math.round(height * 0.07));
  const borderZones: Array<{ x0: number; x1: number; y0: number; y1: number }> = [
    { x0: 0, x1: Math.round(width * 0.28), y0: 0, y1: marginY * 2 }, // top-left
    { x0: Math.round(width * 0.72), x1: width, y0: 0, y1: marginY * 2 }, // top-right
    { x0: 0, x1: marginX, y0: Math.round(height * 0.22), y1: Math.round(height * 0.72) }, // left-mid
    { x0: width - marginX, x1: width, y0: Math.round(height * 0.22), y1: Math.round(height * 0.72) }, // right-mid
    { x0: Math.round(width * 0.32), x1: Math.round(width * 0.68), y0: 0, y1: marginY }, // top-center
  ];

  interface ColorSwatch {
    r: number;
    g: number;
    b: number;
    y: number;
    hf: number;
  }
  const bgSwatches: ColorSwatch[] = [];
  let borderTotal = 0;
  let borderTextured = 0;

  for (const z of borderZones) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumY = 0;
    let sumHf = 0;
    let cnt = 0;
    for (let y = z.y0; y < z.y1; y += 2) {
      const row = y * width;
      for (let x = z.x0; x < z.x1; x += 2) {
        const idx = row + x;
        const p = idx * 4;
        const r = rgba[p];
        const g = rgba[p + 1];
        const b = rgba[p + 2];
        const hf = hfStd[idx];
        borderTotal++;
        if (hf >= 3.2) borderTextured++;
        sumR += r;
        sumG += g;
        sumB += b;
        sumY += 0.299 * r + 0.587 * g + 0.114 * b;
        sumHf += hf;
        cnt++;
      }
    }
    if (cnt > 0) {
      const meanHf = sumHf / cnt;
      // Only treat low-texture border zones as background swatches (so a finger touching top-center isn't added)
      if (meanHf < 3.6) {
        bgSwatches.push({
          r: sumR / cnt,
          g: sumG / cnt,
          b: sumB / cnt,
          y: sumY / cnt,
          hf: meanHf,
        });
      }
    }
  }

  // If >= 60% of border samples carry strong papillary ridge texture and there are < 2 quiet background swatches,
  // this is a full-frame close-up ridge crop (no exterior background to mask).
  if (borderTotal > 0 && borderTextured / borderTotal >= 0.6 && bgSwatches.length < 2) {
    return null;
  }
  if (bgSwatches.length === 0) {
    return null;
  }

  // Helper: color distance to nearest background swatch
  const minBgDist = (r: number, g: number, b: number): number => {
    let best = 999;
    for (let k = 0; k < bgSwatches.length; k++) {
      const s = bgSwatches[k];
      const dr = r - s.r;
      const dg = g - s.g;
      const db = b - s.b;
      const d = Math.sqrt(dr * dr + dg * dg + db * db);
      if (d < best) best = d;
    }
    return best;
  };

  // 3. Estimate central fingertip core appearance from in-focus textured ridge pixels (not borders)
  let coreSumR = 0;
  let coreSumG = 0;
  let coreSumB = 0;
  let coreWeightSum = 0;
  let texturedCorePixels = 0;

  const cX0 = Math.floor(width * 0.15);
  const cX1 = Math.ceil(width * 0.85);
  const cY0 = Math.floor(height * 0.10);
  const cY1 = Math.ceil(height * 0.90);

  for (let y = cY0; y < cY1; y += 2) {
    const ny = (y / height - 0.5) * 2;
    const row = y * width;
    for (let x = cX0; x < cX1; x += 2) {
      const nx = (x / width - 0.5) * 2;
      const idx = row + x;
      const hf = hfStd[idx];
      if (hf < 2.2) continue;
      const p = idx * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const dBg = minBgDist(r, g, b);
      // Exclude border-matching textured noise; favor pixels clearly distinct from background or strongly ridged
      if (dBg < 14 && hf < 4.5) continue;
      const centerW = Math.exp(-(nx * nx + ny * ny) * 0.7);
      const w = Math.min(2.5, hf / 4.0) * centerW * (dBg >= 20 ? 1.4 : 0.7);
      coreSumR += r * w;
      coreSumG += g * w;
      coreSumB += b * w;
      coreWeightSum += w;
      texturedCorePixels++;
    }
  }

  if (coreWeightSum < 8 || texturedCorePixels < 18) {
    return null;
  }

  const coreR = coreSumR / coreWeightSum;
  const coreG = coreSumG / coreWeightSum;
  const coreB = coreSumB / coreWeightSum;
  const coreBgSep = minBgDist(coreR, coreG, coreB);

  let borderQuietCount = 0;
  for (let x = 0; x < width; x += 2) {
    if (hfStd[x] < 2.4) borderQuietCount++;
    if (hfStd[(height - 1) * width + x] < 2.4) borderQuietCount++;
  }
  for (let y = 0; y < height; y += 2) {
    if (hfStd[y * width] < 2.4) borderQuietCount++;
    if (hfStd[y * width + (width - 1)] < 2.4) borderQuietCount++;
  }
  const perimSamples = Math.ceil(width / 2) * 2 + Math.ceil(height / 2) * 2;
  const bgQuietFrac = borderQuietCount / Math.max(1, perimSamples);

  if (coreBgSep < 14 && bgQuietFrac < 0.25) {
    return null;
  }

  // 4. Compute per-pixel foreground finger score combining:
  //    (a) High-frequency papillary ridge texture/sharpness (primary cue)
  //    (b) Luminance-tolerant appearance similarity to fingertip core vs background swatches
  //    (c) Weak secondary YCbCr skin prior ONLY when distinct from background (never flags brown wood!)
  const coreY = 0.299 * coreR + 0.587 * coreG + 0.114 * coreB;
  const coreCb = 128 - 0.168736 * coreR - 0.331264 * coreG + 0.5 * coreB;
  const coreCr = 128 + 0.5 * coreR - 0.418688 * coreG - 0.081312 * coreB;

  const fgScore = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const hf = hfStd[i];
    const dBg = minBgDist(r, g, b);

    // Texture cue [0..1]: smooth wood grain / blurred furniture / blank paper stay near 0.
    // When finger and background clearly differ in color (coreBgSep >= 22), gate texture by
    // background separation so the 5x5 high-frequency halo right OUTSIDE the finger silhouette
    // can never dilate the finger mask outward into the background!
    const rawTexCue = Math.max(0, Math.min(1, (hf - 1.8) / 4.2));
    const texBgGate =
      coreBgSep >= 22 ? Math.max(0, Math.min(1, (dBg - 12) / 14)) : 1;
    const texCue = rawTexCue * texBgGate;

    // Appearance similarity to fingertip core (weighted heavier on chroma so bright Y>242 or shaded sides stay close)
    const yVal = 0.299 * r + 0.587 * g + 0.114 * b;
    const cbVal = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const crVal = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    const dCoreChroma = Math.hypot(cbVal - coreCb, crVal - coreCr);
    const dCoreLuma = Math.abs(yVal - coreY);
    // Allow bright flash-lit fingertip (yVal > 235) to stay close to core as long as distinct from background
    const effLumaDist = yVal > 235 && dBg > 28 ? dCoreLuma * 0.22 : dCoreLuma * 0.48;
    const dCore = Math.hypot(dCoreChroma * 1.65, effLumaDist);

    let appCue = 0;
    if (dBg >= 16) {
      const bgSepNorm = Math.min(1, (dBg - 14) / Math.max(22, Math.min(55, coreBgSep * 0.72)));
      const coreMatchNorm = Math.max(0, Math.min(1, 1 - Math.max(0, dCore - 18) / 52));
      appCue = bgSepNorm * (0.38 + 0.62 * coreMatchNorm);
      // Strong luminance/color contrast with dark background (e.g. black gloves)
      if (dBg >= 55 && dCore <= 62) {
        appCue = Math.max(appCue, 0.85);
      }
    }

    // Weak secondary YCbCr skin prior: ONLY helps when already clearly separated from background or textured
    const weakSkin =
      dBg >= 24 || texCue >= 0.35 ? computeSkinLikelihood(r, g, b) * 0.14 : 0;

    // Combine: sharp ridge texture alone OR clear core-matching foreground silhouette
    const combined = Math.max(texCue * (dBg >= 12 ? 0.96 : 0.72), appCue) + weakSkin;
    fgScore[i] = Math.min(1, combined);
  }

  // Smooth fgScore gently (small 1-2px radius) to bridge thin internal ridge valleys without bleeding past silhouette edge
  const smoothFg = boxBlurFloat(
    fgScore,
    width,
    height,
    Math.max(1, Math.min(2, Math.round(minDim * 0.004))),
  );

  // 5. 4-connected BFS from outer image border pixels where smoothFg < 0.50 (or raw pixel clearly background)
  //    Guarantees interior glare patches (Y > 242) and deep dark aging creases inside the finger
  //    are NEVER marked as exterior background!
  const exteriorBg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (idx: number) => {
    if (exteriorBg[idx] === 0 && (smoothFg[idx] < 0.50 || (coreBgSep >= 22 && fgScore[idx] < 0.25))) {
      exteriorBg[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    trySeed(x);
    trySeed((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    trySeed(y * width);
    trySeed(y * width + (width - 1));
  }

  while (head < tail) {
    const curr = queue[head++];
    const cx = curr % width;
    const cy = Math.floor(curr / width);
    if (cx > 0) trySeed(curr - 1);
    if (cx + 1 < width) trySeed(curr + 1);
    if (cy > 0) trySeed(curr - width);
    if (cy + 1 < height) trySeed(curr + width);
  }

  const bgFrac = tail / Math.max(1, total);
  if (bgFrac < 0.03) {
    return null;
  }

  // 6. Connected-component analysis on foreground (`exteriorBg === 0`):
  //    Keep ONLY the largest central finger component (discards isolated pens, desk objects, paper edges)
  const compId = new Int32Array(total).fill(-1);
  let bestComp = -1;
  let bestCompScore = 0;
  let compCount = 0;

  for (let i = 0; i < total; i++) {
    if (exteriorBg[i] === 1 || compId[i] !== -1) continue;
    const cid = compCount++;
    let cHead = 0;
    let cTail = 0;
    queue[cTail++] = i;
    compId[i] = cid;
    let sumX = 0;
    let sumY = 0;
    let texHits = 0;

    while (cHead < cTail) {
      const curr = queue[cHead++];
      const x = curr % width;
      const y = Math.floor(curr / width);
      sumX += x;
      sumY += y;
      if (hfStd[curr] >= 2.2) texHits++;
      if (x > 0 && exteriorBg[curr - 1] === 0 && compId[curr - 1] === -1) {
        compId[curr - 1] = cid;
        queue[cTail++] = curr - 1;
      }
      if (x + 1 < width && exteriorBg[curr + 1] === 0 && compId[curr + 1] === -1) {
        compId[curr + 1] = cid;
        queue[cTail++] = curr + 1;
      }
      if (y > 0 && exteriorBg[curr - width] === 0 && compId[curr - width] === -1) {
        compId[curr - width] = cid;
        queue[cTail++] = curr - width;
      }
      if (y + 1 < height && exteriorBg[curr + width] === 0 && compId[curr + width] === -1) {
        compId[curr + width] = cid;
        queue[cTail++] = curr + width;
      }
    }

    if (cTail < Math.max(120, Math.floor(total * 0.015))) continue;
    const cxNorm = sumX / cTail / width - 0.5;
    const cyNorm = sumY / cTail / height - 0.5;
    const centerFactor = Math.exp(-(cxNorm * cxNorm + cyNorm * cyNorm) * 2.4);
    const texFrac = texHits / cTail;
    const score = cTail * centerFactor * (0.25 + texFrac * 2.0);
    if (score > bestCompScore) {
      bestCompScore = score;
      bestComp = cid;
    }
  }

  if (bestComp < 0) {
    return null;
  }

  const fingerInterior = new Uint8Array(total);
  let area = 0;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < total; i++) {
    if (compId[i] === bestComp) {
      fingerInterior[i] = 1;
      area++;
      sumX += i % width;
      sumY += Math.floor(i / width);
    }
  }
  if (area < Math.max(120, Math.floor(total * 0.02))) {
    return null;
  }

  // 7. Compute finger longitudinal axis angle, top fingertip apex, and upper-third width W
  const meanX = sumX / area;
  const meanY = sumY / area;
  let mu20 = 0;
  let mu02 = 0;
  let mu11 = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const dy = y - meanY;
    for (let x = 0; x < width; x++) {
      if (fingerInterior[row + x] !== 1) continue;
      const dx = x - meanX;
      mu20 += dx * dx;
      mu02 += dy * dy;
      mu11 += dx * dy;
    }
  }
  mu20 /= area;
  mu02 /= area;
  mu11 /= area;

  const majorAngleRad = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);
  let ux = Math.cos(majorAngleRad);
  let uy = Math.sin(majorAngleRad);
  if (uy > 0) {
    ux = -ux;
    uy = -uy;
  }
  const eigenDiff = Math.sqrt((mu20 - mu02) * (mu20 - mu02) + 4 * mu11 * mu11);
  const lambda1 = (mu20 + mu02 + eigenDiff) * 0.5;
  const lambda2 = Math.max(1, (mu20 + mu02 - eigenDiff) * 0.5);
  let fingerAxisDeg = (Math.atan2(ux, -uy) * 180) / Math.PI;
  if (lambda1 / lambda2 < 1.15) {
    fingerAxisDeg = Math.max(-25, Math.min(25, fingerAxisDeg * 0.4));
    const clampedRad = (fingerAxisDeg * Math.PI) / 180;
    ux = Math.sin(clampedRad);
    uy = -Math.cos(clampedRad);
  }
  const vx = -uy;
  const vy = ux;

  let sMin = Infinity;
  let sMax = -Infinity;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const dy = y - meanY;
    for (let x = 0; x < width; x++) {
      if (fingerInterior[row + x] !== 1) continue;
      const dx = x - meanX;
      const s = dx * ux + dy * uy;
      if (s < sMin) sMin = s;
      if (s > sMax) sMax = s;
    }
  }
  const fingerLengthPx = Math.max(1, sMax - sMin);

  // Measure finger width W across perpendicular slices in the upper third below apex
  const numBins = 24;
  const binTMin = new Float32Array(numBins).fill(Infinity);
  const binTMax = new Float32Array(numBins).fill(-Infinity);
  const binCount = new Uint32Array(numBins);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    const dy = y - meanY;
    for (let x = 0; x < width; x++) {
      if (fingerInterior[row + x] !== 1) continue;
      const dx = x - meanX;
      const s = dx * ux + dy * uy;
      const t = dx * vx + dy * vy;
      const bin = Math.min(numBins - 1, Math.max(0, Math.floor(((sMax - s) / fingerLengthPx) * numBins)));
      if (t < binTMin[bin]) binTMin[bin] = t;
      if (t > binTMax[bin]) binTMax[bin] = t;
      binCount[bin]++;
    }
  }

  const upperWidths: number[] = [];
  for (let b = 2; b <= Math.min(numBins - 1, 11); b++) {
    if (binCount[b] >= 6 && binTMax[b] > binTMin[b]) {
      upperWidths.push(binTMax[b] - binTMin[b] + 1);
    }
  }
  if (upperWidths.length === 0) {
    for (let b = 0; b < numBins; b++) {
      if (binCount[b] >= 6 && binTMax[b] > binTMin[b]) {
        upperWidths.push(binTMax[b] - binTMin[b] + 1);
      }
    }
  }
  upperWidths.sort((a, b) => a - b);
  const fingerWidthPx =
    upperWidths.length > 0
      ? upperWidths[Math.floor(upperWidths.length * 0.55)]
      : Math.round(minDim * 0.45);

  // A genuine fingertip pad spans at least 18% of the frame's smaller dimension;
  // narrow isolated strips (e.g. a single crease on a full-frame macro crop) are NOT a finger silhouette.
  if (fingerWidthPx < minDim * 0.18) {
    return null;
  }

  // 8. Upper fingertip pad restriction (Paket 1.2):
  //    Cap downward extent strictly to ~1.32 * W below top apex so the middle phalanx / lower finger stem
  //    is excluded from auto fingertip mask, ridge output, and Prüf-Bereiche!
  const maxPadLengthPx = fingerWidthPx * 1.32;
  const trimLowerPhalanx = !hasExplicitMask && fingerLengthPx > fingerWidthPx * 1.42;
  const padCutoffS = sMax - maxPadLengthPx;
  const padFadeBandPx = Math.max(8, Math.round(fingerWidthPx * 0.1));

  const padInterior = new Uint8Array(total);
  const padBottomWeight = new Float32Array(total);
  let padArea = 0;
  let padSumX = 0;
  let padSumY = 0;
  let padSMin = Infinity;
  let padSMax = -Infinity;
  let padTMin = Infinity;
  let padTMax = -Infinity;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    const dy = y - meanY;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      if (fingerInterior[idx] !== 1) continue;
      const dx = x - meanX;
      const s = dx * ux + dy * uy;
      if (trimLowerPhalanx && s < padCutoffS) {
        continue;
      }
      padInterior[idx] = 1;
      if (trimLowerPhalanx && s < padCutoffS + padFadeBandPx) {
        const u = Math.max(0, Math.min(1, (s - padCutoffS) / padFadeBandPx));
        padBottomWeight[idx] = u * u * (3 - 2 * u);
      } else {
        padBottomWeight[idx] = 1;
      }
      padArea++;
      padSumX += x;
      padSumY += y;
      const t = dx * vx + dy * vy;
      if (s < padSMin) padSMin = s;
      if (s > padSMax) padSMax = s;
      if (t < padTMin) padTMin = t;
      if (t > padTMax) padTMax = t;
    }
  }

  const rawPadCy = padArea >= 80 ? padSumY / padArea / height : meanY / height;
  const trimStrandedAtTopEdge =
    trimLowerPhalanx &&
    rawPadCy < 0.26 &&
    meanY / height > 0.34;
  const useTrimmedPad = padArea >= 80 && !trimStrandedAtTopEdge;
  const effectivePad = useTrimmedPad ? padInterior : fingerInterior;

  // Build oriented fingertip pad ellipse directly from the upper pad (never slides into middle phalanx)
  const padCx = useTrimmedPad ? padSumX / padArea / width : meanX / width;
  const padCy = useTrimmedPad ? rawPadCy : meanY / height;
  const padSpanS = useTrimmedPad ? Math.max(12, padSMax - padSMin) : fingerLengthPx;
  const padSpanT = useTrimmedPad ? Math.max(12, padTMax - padTMin) : fingerWidthPx;
  const clampedTiltDeg = Math.max(-42, Math.min(42, fingerAxisDeg));
  const padEllipse = normalizeFingertipMask({
    cx: padCx,
    cy: padCy,
    rx: Math.max(0.12, Math.min(0.46, (padSpanT * 0.50) / width)),
    ry: Math.max(0.14, Math.min(0.47, (padSpanS * 0.50) / height)),
    angleDeg: clampedTiltDeg,
  });

  // 9. Strict outer contour erosion (Paket 1.3):
  //    Erode valid silhouette inward by 4.5% of finger width (min 6 px at small sizes, 10 px at >=768 px)
  //    so bright-skin/dark-background OR skin/wood rims NEVER produce black contour lines.
  const minErode = Math.max(6, Math.min(10, Math.round(minDim * 0.013)));
  const erodeRadiusPx = Math.max(
    minErode,
    Math.min(36, Math.round(fingerWidthPx * 0.045)),
  );

  const erodedFull = erodeBinaryMask(fingerInterior, width, height, erodeRadiusPx);
  let surviving = 0;
  for (let i = 0; i < total; i++) {
    if (erodedFull[i] === 1 && effectivePad[i] === 1) surviving++;
  }
  const erodedBase =
    surviving >= Math.max(64, Math.floor(padArea * 0.22))
      ? erodedFull
      : erodeBinaryMask(fingerInterior, width, height, Math.max(4, Math.floor(erodeRadiusPx * 0.55)));

  const finalEroded = new Uint8Array(total);
  const erodedFloat = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const inside = erodedBase[i] === 1 && effectivePad[i] === 1 ? 1 : 0;
    finalEroded[i] = inside;
    erodedFloat[i] = inside;
  }

  // Soft 6-8px inward feather strictly inside finalEroded (0 everywhere finalEroded === 0)
  const featherRadius = Math.max(4, Math.min(8, Math.round(minDim * 0.011)));
  const blurredEroded = boxBlurFloat(erodedFloat, width, height, featherRadius);
  const erodedSoftWeight = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    if (finalEroded[i] !== 1) {
      erodedSoftWeight[i] = 0;
      continue;
    }
    const ramp = Math.max(0, Math.min(1, (blurredEroded[i] - 0.45) / 0.55));
    const smooth = ramp * ramp * (3 - 2 * ramp);
    const botW = useTrimmedPad ? padBottomWeight[i] : 1;
    erodedSoftWeight[i] = smooth * botW;
  }

  // Clean smooth fingertip pad silhouette for Prüf-Bereiche overlay & metrics (zero background blocks)
  const padFloat = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    padFloat[i] = effectivePad[i] === 1 ? (useTrimmedPad ? padBottomWeight[i] : 1) : 0;
  }
  const blurredPad = boxBlurFloat(padFloat, width, height, Math.max(2, Math.min(5, Math.round(minDim * 0.006))));
  const silhouetteMask = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    silhouetteMask[i] = effectivePad[i] === 1 ? Math.max(0, Math.min(1, blurredPad[i])) : 0;
  }

  return {
    fingerInterior,
    erodedInterior: finalEroded,
    erodedSoftWeight,
    silhouetteMask,
    padEllipse,
    fingerWidthPx,
    fingerAxisDeg: clampedTiltDeg,
    erodeRadiusPx,
  };
}

/**
 * Estimates the fingertip pad ellipse automatically from the real photograph.
 * When texture/focus fingertip segmentation succeeded, directly returns the upper fingertip pad
 * ellipse (excluding lower/middle phalanx and background tables/pens). Falls back to block-wise
 * ridge coherence for inkpad cards and full-frame macro crops.
 */
function estimateAutoFingertipMask(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  gridCols: number;
  gridRows: number;
  blockStep: number;
  blockCoherence: Float32Array;
  blockRidgeEnergy: Float32Array;
  inkpadMode?: boolean;
  fingerContour?: FingerContourSegmentation | null;
}): FingertipMask {
  const {
    rgba,
    width,
    height,
    gridCols,
    gridRows,
    blockStep,
    blockCoherence,
    blockRidgeEnergy,
    inkpadMode = false,
    fingerContour = null,
  } = params;

  if (!inkpadMode && fingerContour) {
    return fingerContour.padEllipse;
  }

  // Fallback for inkpad scans and full-frame close-up ridge crops
  const weights = new Float32Array(gridCols * gridRows);
  let maxEnergy = 0;
  for (let i = 0; i < blockRidgeEnergy.length; i++) {
    if (blockRidgeEnergy[i] > maxEnergy) maxEnergy = blockRidgeEnergy[i];
  }
  const energyFloor = Math.max(0.08, maxEnergy * 0.08);

  let totalWeight = 0;
  for (let gy = 0; gy < gridRows; gy++) {
    const py = Math.min(height - 1, Math.round((gy + 0.5) * blockStep));
    const ny = (py / height - 0.5) * 2;
    for (let gx = 0; gx < gridCols; gx++) {
      const px = Math.min(width - 1, Math.round((gx + 0.5) * blockStep));
      const nx = (px / width - 0.5) * 2;
      const gi = gy * gridCols + gx;

      const coh = blockCoherence[gi];
      const eng = blockRidgeEnergy[gi];
      if (coh < 0.24 || eng < energyFloor) continue;

      const r2 = nx * nx + ny * ny;
      const centerPrior = Math.exp(-r2 * 1.15);

      let skinWeight = 1.0;
      if (!inkpadMode) {
        const p = (py * width + px) * 4;
        const skin = computeSkinLikelihood(rgba[p], rgba[p + 1], rgba[p + 2]);
        skinWeight = 0.72 + 0.28 * skin;
      }

      const w = coh * Math.min(1.5, Math.sqrt(eng / Math.max(0.1, maxEnergy))) * centerPrior * skinWeight;
      weights[gi] = w;
      totalWeight += w;
    }
  }

  if (totalWeight < 0.5) {
    return normalizeFingertipMask(null);
  }

  let meanX = 0;
  let meanY = 0;
  for (let gy = 0; gy < gridRows; gy++) {
    const py = (gy + 0.5) * blockStep / height;
    for (let gx = 0; gx < gridCols; gx++) {
      const w = weights[gy * gridCols + gx];
      if (w <= 0) continue;
      const px = (gx + 0.5) * blockStep / width;
      meanX += px * w;
      meanY += py * w;
    }
  }
  meanX /= totalWeight;
  meanY /= totalWeight;

  let covXX = 0;
  let covYY = 0;
  let covXY = 0;
  for (let gy = 0; gy < gridRows; gy++) {
    const py = (gy + 0.5) * blockStep / height - meanY;
    for (let gx = 0; gx < gridCols; gx++) {
      const w = weights[gy * gridCols + gx];
      if (w <= 0) continue;
      const px = (gx + 0.5) * blockStep / width - meanX;
      covXX += px * px * w;
      covYY += py * py * w;
      covXY += px * py * w;
    }
  }
  covXX /= totalWeight;
  covYY /= totalWeight;
  covXY /= totalWeight;

  const aspect = width / Math.max(1, height);
  const aXX = covXX * aspect * aspect;
  const aYY = covYY;
  const aXY = covXY * aspect;

  const trace = aXX + aYY;
  const detTerm = Math.sqrt(Math.max(0, (aXX - aYY) * (aXX - aYY) + 4 * aXY * aXY));
  const lambda1 = Math.max(0.002, (trace + detTerm) * 0.5);
  const lambda2 = Math.max(0.002, (trace - detTerm) * 0.5);

  const majorAngleRad = 0.5 * Math.atan2(2 * aXY, aXX - aYY);
  let tiltDeg = ((majorAngleRad * 180) / Math.PI) - 90;
  while (tiltDeg > 90) tiltDeg -= 180;
  while (tiltDeg < -90) tiltDeg += 180;
  if (Math.abs(tiltDeg) > 40) {
    tiltDeg = Math.max(-35, Math.min(35, tiltDeg * 0.5));
  }

  const ry = Math.sqrt(lambda1) * 2.05;
  const rx = (Math.sqrt(lambda2) * 2.05) / aspect;

  return normalizeFingertipMask({
    cx: meanX,
    cy: meanY,
    rx: Math.max(0.14, Math.min(0.45, rx)),
    ry: Math.max(0.18, Math.min(0.46, ry)),
    angleDeg: tiltDeg,
  });
}

/**
 * Estimates dominant papillary ridge wavelength (in pixels) inside valid ridge blocks
 * by sampling 1D profiles perpendicular to the local ridge orientation and finding
 * the strongest autocorrelation lag in [3.5 .. 16] pixels.
 */
/**
 * Estimates the dominant papillary ridge wavelength (pixels per ridge-to-ridge cycle)
 * by sampling 1D profiles perpendicular to the local ridge orientation, strictly excluding
 * crease-heavy and glare-clipped blocks, and taking the coherence-weighted median of
 * valid per-block fundamental autocorrelation peaks.
 */
function estimateRidgeWavelength(params: {
  norm: Float32Array;
  width: number;
  height: number;
  gridCols: number;
  gridRows: number;
  blockStep: number;
  blockAngle: Float32Array;
  blockCoherence: Float32Array;
  mask: FingertipMask;
  creaseMask?: Float32Array;
  clippedMask?: Uint8Array;
  maxLagOverride?: number;
}): number {
  const {
    norm,
    width,
    height,
    gridCols,
    gridRows,
    blockStep,
    blockAngle,
    blockCoherence,
    mask,
    creaseMask,
    clippedMask,
    maxLagOverride,
  } = params;

  const minLag = 4;
  const defaultMaxLag = Math.min(16, Math.max(10, Math.round(Math.min(width, height) * 0.025)));
  const maxLag =
    typeof maxLagOverride === 'number' && Number.isFinite(maxLagOverride)
      ? Math.max(minLag + 2, Math.min(16, Math.round(maxLagOverride)))
      : defaultMaxLag;
  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const halfSpan = 14;
  const profLen = halfSpan * 2 + 1;
  const prof = new Float32Array(profLen);
  const corrs = new Float64Array(maxLag + 1);

  const blockEstimates: Array<{ lag: number; weight: number }> = [];

  for (let gy = 1; gy < gridRows - 1; gy++) {
    const by = Math.round((gy + 0.5) * blockStep);
    const y0 = gy * blockStep;
    const y1 = Math.min(height, y0 + blockStep);
    for (let gx = 1; gx < gridCols - 1; gx++) {
      const bx = Math.round((gx + 0.5) * blockStep);
      const gi = gy * gridCols + gx;
      const coh = blockCoherence[gi];
      if (coh < 0.34) continue;

      // Only sample inside fingertip mask
      const dx = bx / width - mask.cx;
      const dy = by / height - mask.cy;
      const rxLoc = (dx * cosA + dy * sinA) / mask.rx;
      const ryLoc = (-dx * sinA + dy * cosA) / mask.ry;
      if (rxLoc * rxLoc + ryLoc * ryLoc > 0.85) continue;

      // Exclude blocks dominated by aging creases or specular glare
      if (creaseMask || clippedMask) {
        const x0 = gx * blockStep;
        const x1 = Math.min(width, x0 + blockStep);
        let sampleTotal = 0;
        let creaseHits = 0;
        let clipHits = 0;
        for (let py = y0; py < y1; py += 2) {
          const row = py * width;
          for (let px = x0; px < x1; px += 2) {
            const pIdx = row + px;
            sampleTotal++;
            if (creaseMask && creaseMask[pIdx] > 0.35) creaseHits++;
            if (clippedMask && clippedMask[pIdx] === 1) clipHits++;
          }
        }
        if (sampleTotal > 0) {
          if (creaseHits / sampleTotal >= 0.20 || clipHits / sampleTotal >= 0.20) {
            continue;
          }
        }
      }

      // Normal vector perpendicular to ridge direction
      const theta = blockAngle[gi];
      const nx = Math.cos(theta);
      const ny = Math.sin(theta);

      let mean = 0;
      for (let s = -halfSpan; s <= halfSpan; s++) {
        let acc = 0;
        let cnt = 0;
        for (let t = -2; t <= 2; t++) {
          const sx = Math.round(bx + s * nx - t * ny);
          const sy = Math.round(by + s * ny + t * nx);
          if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
            acc += norm[sy * width + sx];
            cnt++;
          }
        }
        const v = cnt > 0 ? acc / cnt : 0;
        prof[s + halfSpan] = v;
        mean += v;
      }
      mean /= profLen;
      for (let k = 0; k < profLen; k++) prof[k] -= mean;

      let energy0 = 0;
      for (let k = 0; k < profLen; k++) energy0 += prof[k] * prof[k];
      if (energy0 < 0.5) continue;

      corrs.fill(0);
      for (let lag = minLag; lag <= maxLag; lag++) {
        let dot = 0;
        const count = profLen - lag;
        for (let k = 0; k < count; k++) {
          dot += prof[k] * prof[k + lag];
        }
        // Normalize per overlap length so shorter lags are not unfairly biased by profLen - lag
        corrs[lag] = dot > 0 ? (dot / (energy0 * (count / profLen))) : 0;
      }

      // Find strongest local autocorrelation peak for this block (preferring fundamental over 2x harmonic)
      let blockBestLag = -1;
      let blockBestScore = 0;
      for (let lag = minLag; lag <= maxLag; lag++) {
        const c = corrs[lag];
        if (c <= 0.14) continue;
        const left = lag > minLag ? corrs[lag - 1] : c - 0.001;
        const right = lag < maxLag ? corrs[lag + 1] : c - 0.001;
        if (c >= left && c >= right) {
          const harmonicPenalty = lag > 12 ? 0.85 : 1.0;
          const score = c * harmonicPenalty;
          if (score > blockBestScore) {
            blockBestScore = score;
            blockBestLag = lag;
          }
        }
      }

      if (blockBestLag < minLag) continue;

      // Sub-harmonic check: if half-lag also has a strong local peak, prefer the fundamental ridge period
      const halfLag = Math.round(blockBestLag / 2);
      if (
        halfLag >= minLag &&
        halfLag < blockBestLag - 1 &&
        corrs[halfLag] >= corrs[blockBestLag] * 0.72
      ) {
        blockBestLag = halfLag;
        blockBestScore = corrs[halfLag];
      }

      // 3-point parabolic sub-pixel refinement around local peak
      let refinedLag = blockBestLag;
      if (blockBestLag > minLag && blockBestLag < maxLag) {
        const cL = corrs[blockBestLag - 1];
        const cC = corrs[blockBestLag];
        const cR = corrs[blockBestLag + 1];
        const denom = cL - 2 * cC + cR;
        if (Math.abs(denom) > 1e-6) {
          const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (cL - cR)) / denom));
          refinedLag = blockBestLag + delta;
        }
      }

      blockEstimates.push({
        lag: refinedLag,
        weight: coh * Math.max(0.15, blockBestScore),
      });
    }
  }

  if (blockEstimates.length < 3) {
    return Math.max(5.5, Math.min(11, Math.min(width, height) * 0.0115));
  }

  // Outlier-resistant weighted median across valid non-crease blocks
  blockEstimates.sort((a, b) => a.lag - b.lag);
  let totalWeight = 0;
  for (let i = 0; i < blockEstimates.length; i++) {
    totalWeight += blockEstimates[i].weight;
  }
  const halfWeight = totalWeight * 0.5;
  let accWeight = 0;
  let medianLag = blockEstimates[Math.floor(blockEstimates.length / 2)].lag;
  for (let i = 0; i < blockEstimates.length; i++) {
    accWeight += blockEstimates[i].weight;
    if (accWeight >= halfWeight) {
      medianLag = blockEstimates[i].lag;
      break;
    }
  }

  return Math.max(4.5, Math.min(14, Math.round(medianLag * 10) / 10));
}

/**
 * Builds a bank of 16 zero-mean, even-symmetric oriented 2D Gabor kernels.
 * Even symmetry (cosine phase = 0) guarantees ZERO spatial phase shift:
 * every extracted ridge peak sits on the EXACT original pixel!
 */
function buildGaborBank(wavelengthPx: number, numOrientations = 16): {
  halfSize: number;
  size: number;
  kernels: Float32Array[];
} {
  const sigmaV = Math.max(1.35, wavelengthPx * 0.39);
  const sigmaU = Math.max(2.0, wavelengthPx * 0.68);
  const halfSize = Math.max(4, Math.min(8, Math.round(wavelengthPx * 0.82)));
  const size = halfSize * 2 + 1;
  const freq = (2 * Math.PI) / wavelengthPx;
  const kernels: Float32Array[] = [];

  for (let o = 0; o < numOrientations; o++) {
    const theta = (o * Math.PI) / numOrientations; // normal angle perpendicular to ridge
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const k = new Float32Array(size * size);

    let mean = 0;
    let idx = 0;
    for (let dy = -halfSize; dy <= halfSize; dy++) {
      for (let dx = -halfSize; dx <= halfSize; dx++) {
        // v = perpendicular to ridge, u = along ridge tangent
        const v = dx * cosT + dy * sinT;
        const u = -dx * sinT + dy * cosT;
        const env = Math.exp(-(v * v) / (2 * sigmaV * sigmaV) - (u * u) / (2 * sigmaU * sigmaU));
        const val = env * Math.cos(freq * v);
        k[idx++] = val;
        mean += val;
      }
    }
    mean /= k.length;

    // Zero-DC normalization so flat/shaded regions produce exactly 0 response
    let posSum = 0;
    for (let i = 0; i < k.length; i++) {
      k[i] -= mean;
      if (k[i] > 0) posSum += k[i];
    }
    const scale = posSum > 1e-5 ? 1 / posSum : 1;
    for (let i = 0; i < k.length; i++) {
      k[i] *= scale;
    }

    kernels.push(k);
  }

  return { halfSize, size, kernels };
}

/**
 * Computes block-wise Structure Tensor orientation vectors, coherence, and ridge energy.
 */
function computeBlockStructureTensor(
  src: Float32Array,
  width: number,
  height: number,
  blockStep: number,
  gridCols: number,
  gridRows: number,
): {
  rawVx: Float32Array;
  rawVy: Float32Array;
  blockCoherence: Float32Array;
  blockRidgeEnergy: Float32Array;
  smoothCoh: Float32Array;
  blockAngle: Float32Array;
} {
  const gridTotal = gridCols * gridRows;
  const rawVx = new Float32Array(gridTotal);
  const rawVy = new Float32Array(gridTotal);
  const blockCoherence = new Float32Array(gridTotal);
  const blockRidgeEnergy = new Float32Array(gridTotal);

  for (let gy = 0; gy < gridRows; gy++) {
    const y0 = Math.max(1, gy * blockStep);
    const y1 = Math.min(height - 2, (gy + 1) * blockStep);
    for (let gx = 0; gx < gridCols; gx++) {
      const x0 = Math.max(1, gx * blockStep);
      const x1 = Math.min(width - 2, (gx + 1) * blockStep);

      let jxx = 0;
      let jyy = 0;
      let jxy = 0;
      let n = 0;

      for (let y = y0; y <= y1; y++) {
        const row = y * width;
        for (let x = x0; x <= x1; x++) {
          const idx = row + x;
          const dx =
            (-src[idx - width - 1] +
              src[idx - width + 1] -
              2 * src[idx - 1] +
              2 * src[idx + 1] -
              src[idx + width - 1] +
              src[idx + width + 1]) *
            0.25;
          const dy =
            (-src[idx - width - 1] -
              2 * src[idx - width] -
              src[idx - width + 1] +
              src[idx + width - 1] +
              2 * src[idx + width] +
              src[idx + width + 1]) *
            0.25;
          jxx += dx * dx;
          jyy += dy * dy;
          jxy += dx * dy;
          n++;
        }
      }

      if (n === 0) continue;
      const trace = jxx + jyy;
      const diff = jxx - jyy;
      const coh = Math.sqrt(diff * diff + 4 * jxy * jxy) / (trace + 1e-6);
      const gi = gy * gridCols + gx;

      blockCoherence[gi] = coh;
      blockRidgeEnergy[gi] = trace / n;
      rawVx[gi] = diff;
      rawVy[gi] = 2 * jxy;
    }
  }

  const smoothVx = boxBlurFloat(rawVx, gridCols, gridRows, 2);
  const smoothVy = boxBlurFloat(rawVy, gridCols, gridRows, 2);
  const smoothCoh = boxBlurFloat(blockCoherence, gridCols, gridRows, 1);

  const blockAngle = new Float32Array(gridTotal);
  for (let i = 0; i < gridTotal; i++) {
    let theta = 0.5 * Math.atan2(smoothVy[i], smoothVx[i]);
    if (theta < 0) theta += Math.PI;
    blockAngle[i] = theta;
  }

  return { rawVx, rawVy, blockCoherence, blockRidgeEnergy, smoothCoh, blockAngle };
}

/**
 * Computes the complete pixel-exact 1:1 forensic Gabor ridge field for an image.
 * Cached by callers so live slider updates (contrast/brightness/edgeSoftness) run in < 5ms.
 */
interface InternalRidgeFieldComputation {
  field: CachedRidgeField;
  rawRidgeNorm: Float32Array;
  blockStep: number;
  gridCols: number;
  gridRows: number;
  blockVx: Float32Array;
  blockVy: Float32Array;
}

export interface PreGaborRidgeComponents {
  width: number;
  height: number;
  rawRidgeNorm: Float32Array;
  preGaborConf: Float32Array;
  glareMask: Uint8Array;
  creaseMask: Float32Array;
  orientVx: Float32Array;
  orientVy: Float32Array;
  mask: FingertipMask;
  selectedChannel: ResolvedRidgeChannel;
  ridgeWavelengthPx: number;
  blockStep: number;
  gridCols: number;
  gridRows: number;
  singleField: CachedRidgeField;
}

/** 4-connected components of a binary grid, each as a list of cell indices */
function gridComponents(cells: Uint8Array, cols: number, rows: number): number[][] {
  const seen = new Uint8Array(cells.length);
  const components: number[][] = [];
  for (let start = 0; start < cells.length; start++) {
    if (!cells[start] || seen[start]) continue;
    const component = [start];
    seen[start] = 1;
    for (let head = 0; head < component.length; head++) {
      const i = component[head];
      const x = i % cols;
      for (const j of [x > 0 ? i - 1 : -1, x < cols - 1 ? i + 1 : -1, i - cols, i + cols]) {
        if (j < 0 || j >= cells.length || !cells[j] || seen[j]) continue;
        seen[j] = 1;
        component.push(j);
      }
    }
    components.push(component);
  }
  return components;
}

/** Sets every cell that cannot be reached from the grid border without crossing `cells` */
function fillGridHoles(cells: Uint8Array, cols: number, rows: number): Uint8Array {
  const open = cells.map((v) => (v ? 0 : 1));
  const filled = new Uint8Array(cells.length).fill(1);
  for (const component of gridComponents(open, cols, rows)) {
    const outside = component.some((i) => {
      const x = i % cols;
      return x === 0 || x === cols - 1 || i < cols || i >= cells.length - cols;
    });
    if (outside) for (const i of component) filled[i] = 0;
  }
  return filled;
}

function dilateGrid(cells: Uint8Array, cols: number, rows: number, radius: number): Uint8Array {
  const blurred = boxBlurFloat(Float32Array.from(cells), cols, rows, radius);
  return Uint8Array.from(blurred, (v) => (v > 1e-4 ? 1 : 0));
}

/**
 * Finds the ink print on a photographed ink-pad card: the largest compact patch of dark,
 * colourless ink on bright paper. Table, printed headers and handwriting stay outside.
 * Returns null when there is no such patch.
 */
export function findInkPrint(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): {
  silhouette: Float32Array;
  mask: FingertipMask;
  paperRgb: [number, number, number];
  /** Grey ink with paper showing between the lines, which no photo of skin looks like */
  unmistakable: boolean;
} | null {
  const step = Math.max(1, Math.round(Math.max(width, height) / 256));
  const cols = Math.floor(width / step);
  const rows = Math.floor(height / step);
  const cells = cols * rows;
  const luma = new Float32Array(cells);
  const chroma = new Float32Array(cells);
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      // The centre pixel rather than an average, which would grey out fine ink lines
      const p = ((gy * step + (step >> 1)) * width + gx * step + (step >> 1)) * 4;
      const i = gy * cols + gx;
      luma[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      chroma[i] =
        Math.max(rgba[p], rgba[p + 1], rgba[p + 2]) - Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
    }
  }

  const bright = Float32Array.from(luma).sort()[Math.floor(cells * 0.95)];
  const paper = Uint8Array.from(luma, (v, i) => (v > bright * 0.72 && chroma[i] < 45 ? 1 : 0));
  const sheet = gridComponents(paper, cols, rows).sort((a, b) => b.length - a.length)[0];
  if (!sheet || sheet.length < cells * 0.15) return null;
  const card = new Uint8Array(cells);
  for (const i of sheet) card[i] = 1;
  const cardArea = fillGridHoles(card, cols, rows);

  const paperLuma = sheet.reduce((sum, i) => sum + luma[i], 0) / sheet.length;
  const ink = Uint8Array.from(luma, (v, i) =>
    cardArea[i] && v < paperLuma * 0.68 && chroma[i] < 55 ? 1 : 0,
  );
  // Bridges the bright gaps between ridge lines
  const radius = Math.max(2, Math.round(Math.max(cols, rows) * 0.012));
  let best: number[] | null = null;
  let bestInk = 0;
  for (const component of gridComponents(dilateGrid(ink, cols, rows, radius), cols, rows)) {
    let inkCells = 0;
    let x0 = cols;
    let x1 = 0;
    let y0 = rows;
    let y1 = 0;
    for (const i of component) {
      inkCells += ink[i];
      x0 = Math.min(x0, i % cols);
      x1 = Math.max(x1, i % cols);
      y0 = Math.min(y0, Math.floor(i / cols));
      y1 = Math.max(y1, Math.floor(i / cols));
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const compact = Math.max(w, h) / Math.min(w, h) < 2.5 && component.length > w * h * 0.45;
    if (compact && inkCells > bestInk) {
      best = component;
      bestInk = inkCells;
    }
  }
  if (!best || best.length < cells * 0.015) return null;

  const blob = new Uint8Array(cells);
  for (const i of best) blob[i] = 1;
  const print = fillGridHoles(blob, cols, rows);
  const silhouette = new Float32Array(width * height);
  let x0 = width;
  let x1 = 0;
  let y0 = height;
  let y1 = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const gx = Math.min(cols - 1, Math.floor(x / step));
      const gy = Math.min(rows - 1, Math.floor(y / step));
      if (!print[gy * cols + gx]) continue;
      silhouette[y * width + x] = 1;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }

  let printCells = 0;
  let gapCells = 0;
  let inkCells = 0;
  let inkChroma = 0;
  for (const i of best) {
    printCells++;
    if (ink[i]) {
      inkCells++;
      inkChroma += chroma[i];
    } else if (luma[i] > paperLuma * 0.82 && chroma[i] < 45) {
      gapCells++;
    }
  }

  const sum: [number, number, number] = [0, 0, 0];
  for (const i of sheet) {
    const p = (Math.floor(i / cols) * step * width + (i % cols) * step) * 4;
    for (let c = 0; c < 3; c++) sum[c] += rgba[p + c];
  }
  return {
    silhouette,
    // Wide enough to enclose the corners of the print's bounding box
    mask: normalizeFingertipMask({
      cx: (x0 + x1) / 2 / width,
      cy: (y0 + y1) / 2 / height,
      rx: ((x1 - x0) / 2 / width) * 1.3,
      ry: ((y1 - y0) / 2 / height) * 1.3,
      angleDeg: 0,
    }),
    paperRgb: [sum[0] / sheet.length, sum[1] / sheet.length, sum[2] / sheet.length],
    unmistakable: gapCells > printCells * 0.12 && inkChroma < inkCells * 30,
  };
}

function computeForensicRidgeFieldInternal(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  explicitMask?: Partial<FingertipMask> | null;
  channelMode?: RidgeChannelMode;
  suppressCreases?: boolean;
  /** Dedicated paper/ink profile for photographed ink-pad cards (disables skin/crease/white-paper glare heuristics) */
  inkpadMode?: boolean;
}): InternalRidgeFieldComputation {
  const {
    width,
    height,
    explicitMask,
    channelMode = 'auto',
  } = params;
  // Ink-pad card: everything around the print becomes blank paper before ridge analysis.
  // A clear card is recognised even when the Tuschpad profile was not switched on.
  const found = findInkPrint(params.rgba, width, height);
  const inkPrint = found && (params.inkpadMode || found.unmistakable) ? found : null;
  const inkpadMode = Boolean(params.inkpadMode) || inkPrint !== null;
  let rgba = params.rgba;
  if (inkPrint) {
    rgba = new Uint8ClampedArray(params.rgba);
    for (let i = 0; i < width * height; i++) {
      if (inkPrint.silhouette[i] === 0) rgba.set(inkPrint.paperRgb, i * 4);
    }
  }
  const suppressCreases = inkpadMode ? false : (params.suppressCreases ?? true);
  const total = width * height;

  // 1. Adaptive RGB skin-ridge channel (or neutral luminance in inkpadMode)
  const { signal, selectedChannel } = selectOptimalRidgeChannel(
    rgba,
    width,
    height,
    channelMode,
    inkpadMode,
  );

  // 1b. Channel-aware specular highlight clipping mask:
  // - In inkpadMode: clean white paper (#FFFFFF) is NOT specular glare!
  // - In skinMode: flag only true blown-out white glare (minRGB >= 247 or channel saturation >= 250),
  //   NEVER discarding bright well-lit fingertips (Y ~ 242..246) that still carry real papillary ridges!
  const clippedMask = new Uint8Array(total);
  if (!inkpadMode) {
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const minC = r <= g ? (r <= b ? r : b) : g <= b ? g : b;
      const chanClipped =
        selectedChannel === 'green'
          ? g >= 250
          : selectedChannel === 'blue'
            ? b >= 250
            : g >= 250 && b >= 250;
      if (minC >= 247 || chanClipped) {
        clippedMask[i] = 1;
      }
    }
  }

  // 1c. Early texture/focus-based fingertip silhouette detection, upper-pad cropping & 4.5% inward erosion:
  //     Masks out warm brown wood, furniture, pens, middle phalanx, and dark backgrounds BEFORE
  //     localMean/highPass so curved finger outer contours NEVER ring into black outline strokes.
  const fingerContour = !inkpadMode
    ? computeErodedFingerContourMask(rgba, width, height, signal, Boolean(explicitMask))
    : null;

  // 2. Local illumination flattening & local contrast normalization
  //    (skin-masked normalized convolution when an exterior background is present)
  const meanRadius = Math.max(5, Math.min(14, Math.round(Math.min(width, height) * 0.015)));
  const varRadius = Math.max(8, Math.min(20, Math.round(meanRadius * 1.7)));

  let localMean: Float32Array;
  const highPass = new Float32Array(total);
  const sqBuf = new Float32Array(total);
  let localVar: Float32Array;

  if (fingerContour) {
    const interiorW = new Float32Array(total);
    const weightedSig = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const w = fingerContour.fingerInterior[i];
      interiorW[i] = w;
      weightedSig[i] = signal[i] * w;
    }
    const meanNum = boxBlurFloat(weightedSig, width, height, meanRadius);
    const meanDen = boxBlurFloat(interiorW, width, height, meanRadius);
    localMean = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      if (fingerContour.fingerInterior[i] === 0) {
        localMean[i] = signal[i];
        highPass[i] = 0;
        sqBuf[i] = 0;
      } else {
        const bg = meanDen[i] > 0.05 ? meanNum[i] / meanDen[i] : signal[i];
        localMean[i] = bg;
        const d = bg - signal[i];
        highPass[i] = d;
        sqBuf[i] = d * d;
      }
    }
    const varNum = boxBlurFloat(sqBuf, width, height, varRadius);
    const varDen = boxBlurFloat(interiorW, width, height, varRadius);
    localVar = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      localVar[i] =
        fingerContour.fingerInterior[i] === 1 && varDen[i] > 0.05
          ? varNum[i] / varDen[i]
          : 0;
    }
  } else {
    localMean = boxBlurFloat(signal, width, height, meanRadius);
    for (let i = 0; i < total; i++) {
      // Dark ridges/furrows are darker than surrounding local mean -> positive highPass
      const d = localMean[i] - signal[i];
      highPass[i] = d;
      sqBuf[i] = d * d;
    }
    localVar = boxBlurFloat(sqBuf, width, height, varRadius);
  }

  const rawNorm = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    if (fingerContour && fingerContour.erodedInterior[i] === 0) {
      rawNorm[i] = 0;
      continue;
    }
    const std = Math.sqrt(Math.max(0, localVar[i]));
    // Soft noise floor (+ 2.2) keeps flat skin/background quiet while lifting real faint ridges
    const val = highPass[i] / (std + 2.2);
    const clamped = Math.max(-3.0, Math.min(3.0, val));
    rawNorm[i] = fingerContour ? clamped * fingerContour.erodedSoftWeight[i] : clamped;
  }

  // 3. Initial Structure Tensor strictly on rawNorm (pre-Gabor) for mask detection & preliminary period
  const blockStep = Math.max(8, Math.min(16, Math.round(Math.min(width, height) * 0.018)));
  const gridCols = Math.max(4, Math.floor(width / blockStep));
  const gridRows = Math.max(4, Math.floor(height / blockStep));
  const rawTensor = computeBlockStructureTensor(
    rawNorm,
    width,
    height,
    blockStep,
    gridCols,
    gridRows,
  );

  // 4. Determine effective fingertip pad mask (Gemini Vision mask OR upper fingertip pad detector)
  const mask = explicitMask
    ? normalizeFingertipMask(explicitMask)
    : inkPrint
      ? inkPrint.mask
      : estimateAutoFingertipMask({
        rgba,
        width,
        height,
        gridCols,
        gridRows,
        blockStep,
        blockCoherence: rawTensor.smoothCoh,
        blockRidgeEnergy: rawTensor.blockRidgeEnergy,
        inkpadMode,
        fingerContour,
      });

  // 4b. Preliminary ridge period estimate (bounded maxLag so wide parallel creases cannot inflate λ)
  const initialRidgePeriodPx = estimateRidgeWavelength({
    norm: rawNorm,
    width,
    height,
    gridCols,
    gridRows,
    blockStep,
    blockAngle: rawTensor.blockAngle,
    blockCoherence: rawTensor.smoothCoh,
    mask,
    clippedMask,
    maxLagOverride: Math.min(12, Math.max(8, Math.round(Math.min(width, height) * 0.032))),
  });

  // 5. Pre-Gabor deep crease detection & suppression (disabled in inkpadMode) BEFORE confidence & Gabor:
  //    Uses a wide illumination baseline so 10-14px aging creases do not self-cancel in narrow localMean,
  //    then recomputes localMean via crease-masked normalized convolution so parallel creases produce
  //    zero false ringing shoulders on surrounding flat skin while preserving fine perpendicular ridges.
  let norm: Float32Array<ArrayBufferLike> = rawNorm;
  let creaseMask: Float32Array<ArrayBufferLike> = new Float32Array(total);
  let preTensor = rawTensor;
  let gaborTensor = rawTensor;
  let ridgeWavelengthPx = initialRidgePeriodPx;

  if (suppressCreases) {
    const wideMeanRadius = Math.max(12, Math.min(28, Math.round(Math.min(width, height) * 0.048)));
    const wideVarRadius = Math.max(14, Math.min(34, Math.round(wideMeanRadius * 1.35)));
    const wideHighPass = new Float32Array(total);
    const wideSqBuf = new Float32Array(total);
    let wideLocalVar: Float32Array;

    if (fingerContour) {
      const interiorW = new Float32Array(total);
      const weightedSig = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        const w = fingerContour.fingerInterior[i];
        interiorW[i] = w;
        weightedSig[i] = signal[i] * w;
      }
      const wideMeanNum = boxBlurFloat(weightedSig, width, height, wideMeanRadius);
      const wideMeanDen = boxBlurFloat(interiorW, width, height, wideMeanRadius);
      for (let i = 0; i < total; i++) {
        if (fingerContour.erodedInterior[i] === 0) {
          wideHighPass[i] = 0;
          wideSqBuf[i] = 0;
        } else {
          const wbg = wideMeanDen[i] > 0.05 ? wideMeanNum[i] / wideMeanDen[i] : signal[i];
          const wd = wbg - signal[i];
          wideHighPass[i] = wd;
          wideSqBuf[i] = wd * wd;
        }
      }
      const wVarNum = boxBlurFloat(wideSqBuf, width, height, wideVarRadius);
      const wVarDen = boxBlurFloat(interiorW, width, height, wideVarRadius);
      wideLocalVar = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        wideLocalVar[i] =
          fingerContour.erodedInterior[i] === 1 && wVarDen[i] > 0.05
            ? wVarNum[i] / wVarDen[i]
            : 0;
      }
    } else {
      const wideLocalMean = boxBlurFloat(signal, width, height, wideMeanRadius);
      for (let i = 0; i < total; i++) {
        const wd = wideLocalMean[i] - signal[i];
        wideHighPass[i] = wd;
        wideSqBuf[i] = wd * wd;
      }
      wideLocalVar = boxBlurFloat(wideSqBuf, width, height, wideVarRadius);
    }

    const wideNorm = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      if (fingerContour && fingerContour.erodedInterior[i] === 0) {
        wideNorm[i] = 0;
        continue;
      }
      const wStd = Math.sqrt(Math.max(0, wideLocalVar[i]));
      wideNorm[i] = Math.max(-3.0, Math.min(3.0, wideHighPass[i] / (wStd + 2.5)));
    }

    const creaseRes = suppressDeepCreases(rawNorm, width, height, initialRidgePeriodPx, wideNorm);
    creaseMask = creaseRes.creaseMask;

    if (creaseRes.creaseRatio > 0.005) {
      // Crease-masked normalized convolution prevents dark aging trenches (including their cosine toes)
      // from pulling down localMean on adjacent skin (eliminating false parallel ringing shoulders).
      const creaseHalo = boxBlurFloat(creaseMask, width, height, 2);
      const skinW = new Float32Array(total);
      const weightedSig = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        if (fingerContour && fingerContour.fingerInterior[i] === 0) {
          skinW[i] = 0;
          weightedSig[i] = 0;
          continue;
        }
        const mEff = Math.max(creaseMask[i], creaseHalo[i] * 1.45);
        const w = Math.max(0.02, 1 - Math.min(1, mEff * 2.2) * 0.98);
        skinW[i] = w;
        weightedSig[i] = signal[i] * w;
      }
      const blurNum = boxBlurFloat(weightedSig, width, height, meanRadius);
      const blurDen = boxBlurFloat(skinW, width, height, meanRadius);
      const cleanHp = new Float32Array(total);
      const cleanSq = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        if (fingerContour && fingerContour.fingerInterior[i] === 0) {
          cleanHp[i] = 0;
          cleanSq[i] = 0;
          continue;
        }
        const bg = blurDen[i] > 0.04 ? blurNum[i] / blurDen[i] : localMean[i];
        const d = bg - signal[i];
        cleanHp[i] = d;
        // Weight variance away from deep crease cores so adjacent faint ridges keep natural scale
        cleanSq[i] = d * d * skinW[i];
      }
      const cleanVarNum = boxBlurFloat(cleanSq, width, height, varRadius);
      const cleanVarDen = boxBlurFloat(skinW, width, height, varRadius);
      const cleanRaw = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        if (fingerContour && fingerContour.erodedInterior[i] === 0) {
          cleanRaw[i] = 0;
          continue;
        }
        const vEst = cleanVarDen[i] > 0.04 ? cleanVarNum[i] / cleanVarDen[i] : localVar[i];
        const std = Math.sqrt(Math.max(0, vEst));
        cleanRaw[i] = Math.max(-3.0, Math.min(3.0, cleanHp[i] / (std + 2.2)));
      }
      const cleanPeriodRadius = Math.max(3, Math.min(8, Math.round(initialRidgePeriodPx * 0.56)));
      const cleanWideRadius = Math.max(
        cleanPeriodRadius + 1,
        Math.min(11, Math.round(initialRidgePeriodPx * 0.9)),
      );
      const cleanPeriodBlur = boxBlurFloat(cleanRaw, width, height, cleanPeriodRadius);
      const cleanWideBlur = boxBlurFloat(cleanRaw, width, height, cleanWideRadius);
      const detrenchedNorm = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        if (fingerContour && fingerContour.erodedInterior[i] === 0) {
          detrenchedNorm[i] = 0;
          continue;
        }
        const m = creaseMask[i];
        const v = cleanRaw[i];
        if (m <= 0.02) {
          detrenchedNorm[i] = fingerContour ? v * fingerContour.erodedSoftWeight[i] : v;
        } else {
          const trenchBaseline = Math.max(0, cleanPeriodBlur[i], cleanWideBlur[i]);
          const detrenched = v - trenchBaseline * Math.min(1.0, m * 1.35);
          const softClamped = Math.max(-1.8, Math.min(1.25, detrenched));
          const blend = Math.min(1, m * 0.95);
          const mixed = v * (1 - blend) + softClamped * blend;
          detrenchedNorm[i] = fingerContour ? mixed * fingerContour.erodedSoftWeight[i] : mixed;
        }
      }
      norm = detrenchedNorm;
    } else {
      if (fingerContour) {
        const maskedClean = new Float32Array(total);
        for (let i = 0; i < total; i++) {
          maskedClean[i] =
            fingerContour.erodedInterior[i] === 1
              ? creaseRes.cleanedNorm[i] * fingerContour.erodedSoftWeight[i]
              : 0;
        }
        norm = maskedClean;
      } else {
        norm = creaseRes.cleanedNorm;
      }
    }

    // Re-evaluate pre-Gabor Structure Tensor on crease-cleaned signal so parallel trenches don't fake ridge energy
    const cleanTensor = computeBlockStructureTensor(
      norm,
      width,
      height,
      blockStep,
      gridCols,
      gridRows,
    );
    preTensor = cleanTensor;
    gaborTensor = cleanTensor;
    ridgeWavelengthPx = estimateRidgeWavelength({
      norm,
      width,
      height,
      gridCols,
      gridRows,
      blockStep,
      blockAngle: cleanTensor.blockAngle,
      blockCoherence: cleanTensor.smoothCoh,
      mask,
      creaseMask,
      clippedMask,
    });
  } else {
    ridgeWavelengthPx = estimateRidgeWavelength({
      norm: rawNorm,
      width,
      height,
      gridCols,
      gridRows,
      blockStep,
      blockAngle: rawTensor.blockAngle,
      blockCoherence: rawTensor.smoothCoh,
      mask,
      clippedMask,
    });
  }

  // 5a. Precompute per-block crease density and bidirectional ridge oscillation (skin mode)
  //     Real papillary ridges alternate dark furrows (+) and bright crests (-) within every block,
  //     whereas isolated or parallel aging creases on smooth skin are strictly one-sided dark trenches.
  const gridTotal = gridCols * gridRows;
  const blockCreaseFrac = new Float32Array(gridTotal);
  const blockOscFactor = new Float32Array(gridTotal).fill(1);
  if (suppressCreases) {
    for (let gy = 0; gy < gridRows; gy++) {
      const y0 = gy * blockStep;
      const y1 = Math.min(height, y0 + blockStep);
      for (let gx = 0; gx < gridCols; gx++) {
        const x0 = gx * blockStep;
        const x1 = Math.min(width, x0 + blockStep);
        let cnt = 0;
        let hits = 0;
        let posHits = 0;
        let negHits = 0;
        for (let py = y0; py < y1; py++) {
          const row = py * width;
          for (let px = x0; px < x1; px++) {
            const idx = row + px;
            cnt++;
            if (creaseMask[idx] > 0.35) hits++;
            const nv = norm[idx];
            if (nv > 0.26) posHits++;
            else if (nv < -0.26) negHits++;
          }
        }
        const gi = gy * gridCols + gx;
        blockCreaseFrac[gi] = cnt > 0 ? hits / cnt : 0;
        if (cnt > 0) {
          const minSideFrac = Math.min(posHits, negHits) / cnt;
          blockOscFactor[gi] = Math.max(0.05, Math.min(1, minSideFrac / 0.22));
        }
      }
    }
  }

  // 5b. Compute soft per-pixel skin mask ONLY for real finger photos (skipped in inkpadMode)
  let skinMask: Float32Array | null = null;
  if (!inkpadMode) {
    let centerSkinSum = 0;
    let centerSkinCount = 0;
    const scX0 = Math.max(0, Math.floor((mask.cx - mask.rx * 0.45) * width));
    const scX1 = Math.min(width - 1, Math.ceil((mask.cx + mask.rx * 0.45) * width));
    const scY0 = Math.max(0, Math.floor((mask.cy - mask.ry * 0.45) * height));
    const scY1 = Math.min(height - 1, Math.ceil((mask.cy + mask.ry * 0.45) * height));
    for (let y = scY0; y <= scY1; y += 3) {
      for (let x = scX0; x <= scX1; x += 3) {
        const p = (y * width + x) * 4;
        centerSkinSum += computeSkinLikelihood(rgba[p], rgba[p + 1], rgba[p + 2]);
        centerSkinCount++;
      }
    }
    const isSkinPhoto = centerSkinCount > 0 && centerSkinSum / centerSkinCount > 0.34;
    if (isSkinPhoto) {
      const rawSkin = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        const p = i * 4;
        rawSkin[i] = computeSkinLikelihood(rgba[p], rgba[p + 1], rgba[p + 2]);
      }
      skinMask = boxBlurFloat(
        rawSkin,
        width,
        height,
        Math.max(4, Math.round(Math.min(width, height) * 0.008)),
      );
    }
  }

  // 6. Oriented 2D Gabor filtering strictly inside the padded fingertip mask
  //    while computing pixel confidence strictly from PRE-GABOR, crease-guarded ridge evidence!
  const numOrientations = 16;
  const { halfSize, size, kernels } = buildGaborBank(ridgeWavelengthPx, numOrientations);

  const response = new Float32Array(total);
  const confidence = new Float32Array(total);

  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  let maskPixels = 0;
  let coherentMaskPixels = 0;
  let clippedMaskPixels = 0;
  let creaseMaskPixels = 0;
  let readableMaskPixels = 0;
  const countedMask = new Uint8Array(total);

  // Track per-block readable, crease & clipped counters inside mask for connected-core BFS
  const blockMaskPx = new Uint32Array(gridTotal);
  const blockReadPx = new Uint32Array(gridTotal);
  const blockClipPx = new Uint32Array(gridTotal);
  const blockCreasePx = new Uint32Array(gridTotal);

  // Compute slightly padded bounding box around fingertip ellipse
  const maxR = Math.max(mask.rx, mask.ry) * 1.12;
  const yStart = Math.max(halfSize, Math.floor((mask.cy - maxR) * height));
  const yEnd = Math.min(height - 1 - halfSize, Math.ceil((mask.cy + maxR) * height));
  const xStart = Math.max(halfSize, Math.floor((mask.cx - maxR) * width));
  const xEnd = Math.min(width - 1 - halfSize, Math.ceil((mask.cx + maxR) * width));

  for (let y = yStart; y <= yEnd; y++) {
    const gy = Math.min(gridRows - 1, Math.max(0, Math.floor(y / blockStep)));
    const ny = y / height - mask.cy;
    const rowOffset = y * width;

    for (let x = xStart; x <= xEnd; x++) {
      const nx = x / width - mask.cx;
      const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
      const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
      const dist2 = rxLoc * rxLoc + ryLoc * ryLoc;
      if (dist2 > 1.14) continue;

      const idx = rowOffset + x;
      const gx = Math.min(gridCols - 1, Math.max(0, Math.floor(x / blockStep)));
      const gi = gy * gridCols + gx;
      const isClipped = clippedMask[idx] === 1;
      const inSilhouette = fingerContour
        ? fingerContour.silhouetteMask[idx] >= 0.35
        : !inkPrint || inkPrint.silhouette[idx] === 1;

      if (dist2 <= 1.0 && inSilhouette && isClipped) {
        countedMask[idx] = 1;
        maskPixels++;
        clippedMaskPixels++;
        blockMaskPx[gi]++;
        blockClipPx[gi]++;
        // Never invent ridges inside specularly blown-out glare regions
        confidence[idx] = 0;
        response[idx] = 0;
        continue;
      }

      // Hard-zero response & confidence on exterior background, middle phalanx, and eroded finger silhouette rim
      if (fingerContour && fingerContour.erodedInterior[idx] === 0) {
        confidence[idx] = 0;
        response[idx] = 0;
        continue;
      }
      if (inkPrint && inkPrint.silhouette[idx] === 0) {
        confidence[idx] = 0;
        response[idx] = 0;
        continue;
      }

      let skinWeight = 1;
      if (fingerContour) {
        skinWeight = fingerContour.erodedSoftWeight[idx];
        if (skinWeight <= 0.02) {
          confidence[idx] = 0;
          response[idx] = 0;
          continue;
        }
      } else if (skinMask) {
        const s = skinMask[idx];
        if (s < 0.16) continue;
        skinWeight = s < 0.55 ? (s - 0.16) / 0.39 : 1;
      }

      // Pre-Gabor, crease-cleaned ridge evidence for honest authenticity confidence
      const preCoh = preTensor.smoothCoh[gi];
      const preEng = preTensor.blockRidgeEnergy[gi];

      // Quantize local normal angle from crease-cleaned tensor into 16 zero-phase Gabor kernels
      const theta = gaborTensor.blockAngle[gi];
      const orientIdx = Math.round((theta / Math.PI) * numOrientations) % numOrientations;
      const kernel = kernels[orientIdx];

      let sum = 0;
      let kIdx = 0;
      for (let ky = -halfSize; ky <= halfSize; ky++) {
        const srcRow = (y + ky) * width + x - halfSize;
        for (let kx = 0; kx < size; kx++) {
          sum += norm[srcRow + kx] * kernel[kIdx++];
        }
      }

      // 94% oriented zero-phase Gabor + 6% raw normalized signal keeps lines silky-smooth
      // while preserving exact minutiae junctions at 1:1 original pixel coordinates
      response[idx] = sum * 0.94 + norm[idx] * 0.06;

      // Local pre-Gabor ridge confidence with strict pre-Gabor crease damping:
      // Pixels on deep/parallel aging creases are strictly capped below READABLE_CONFIDENCE_THRESHOLD
      // so creases render Amber (never Green) and can never inflate readablePercent / largestCorePercent.
      const engFactor = Math.min(1, preEng / 0.16);
      const cohFactor = Math.max(0, Math.min(1, (preCoh - 0.18) / 0.34));
      const oscFactor = blockOscFactor[gi];
      const isCreasePixel = creaseMask[idx] > 0.35;
      const isCreaseHeavyBlock = blockCreaseFrac[gi] >= 0.32;

      let confVal = isClipped
        ? 0
        : Math.min(1, engFactor * (0.2 + 0.8 * cohFactor) * skinWeight * oscFactor);

      if (isCreasePixel) {
        const damp = Math.max(0.22, 1 - creaseMask[idx] * 0.78);
        confVal = Math.min(confVal * damp, READABLE_CONFIDENCE_THRESHOLD - 0.06);
      } else if (isCreaseHeavyBlock && preEng < 0.14) {
        confVal = Math.min(confVal * 0.72, READABLE_CONFIDENCE_THRESHOLD - 0.04);
      }

      confidence[idx] = confVal;

      if (dist2 <= 1.0 && inSilhouette) {
        countedMask[idx] = 1;
        maskPixels++;
        blockMaskPx[gi]++;
        if (isCreasePixel) {
          creaseMaskPixels++;
          blockCreasePx[gi]++;
        }
        if (!isCreasePixel && preCoh >= 0.25 && preEng >= 0.05) {
          coherentMaskPixels++;
        }
        if (!isCreasePixel && confVal >= READABLE_CONFIDENCE_THRESHOLD) {
          readableMaskPixels++;
          blockReadPx[gi]++;
        }
      }
    }
  }

  // 7. Largest contiguous readable core via 4-connected BFS on fingertip blocks
  //    (excludes scattered edge islands AND crease-dominated blocks from inflating authenticity)
  const blockReadable = new Uint8Array(gridTotal);
  let totalMaskBlocks = 0;
  for (let gi = 0; gi < gridTotal; gi++) {
    if (blockMaskPx[gi] < 6) continue;
    totalMaskBlocks++;
    const readFrac = blockReadPx[gi] / blockMaskPx[gi];
    const clipFrac = blockClipPx[gi] / blockMaskPx[gi];
    const creaseFrac = blockCreasePx[gi] / blockMaskPx[gi];
    if (readFrac >= 0.45 && clipFrac < 0.35 && creaseFrac < 0.38) {
      blockReadable[gi] = 1;
    }
  }

  const visited = new Uint8Array(gridTotal);
  const queue = new Int32Array(gridTotal);
  let largestClusterBlocks = 0;
  for (let gi = 0; gi < gridTotal; gi++) {
    if (blockReadable[gi] !== 1 || visited[gi] === 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = gi;
    visited[gi] = 1;
    let clusterSize = 0;
    while (head < tail) {
      const curr = queue[head++];
      clusterSize++;
      const cx = curr % gridCols;
      const cy = Math.floor(curr / gridCols);
      const neighbors = [
        cx > 0 ? curr - 1 : -1,
        cx + 1 < gridCols ? curr + 1 : -1,
        cy > 0 ? curr - gridCols : -1,
        cy + 1 < gridRows ? curr + gridCols : -1,
      ];
      for (let k = 0; k < 4; k++) {
        const nb = neighbors[k];
        if (nb >= 0 && blockReadable[nb] === 1 && visited[nb] === 0) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }
    if (clusterSize > largestClusterBlocks) {
      largestClusterBlocks = clusterSize;
    }
  }

  const denom = Math.max(1, maskPixels);
  const ridgeCoverage = coherentMaskPixels / denom;
  const readablePercent = Math.round((readableMaskPixels / denom) * 100);
  const largestCorePercent = Math.round(
    (largestClusterBlocks / Math.max(1, totalMaskBlocks)) * 100,
  );
  const clippedPercent = Math.round((clippedMaskPixels / denom) * 100);
  const creasePercent = Math.round((creaseMaskPixels / denom) * 100);

  let aiHallucinationRisk: AiHallucinationRisk = 'low';
  if (readablePercent < 25 || largestCorePercent < 15 || clippedPercent >= 10) {
    aiHallucinationRisk = 'high';
  } else if (
    readablePercent < 50 ||
    largestCorePercent < 30 ||
    clippedPercent >= 4 ||
    (!inkpadMode && creasePercent >= 16)
  ) {
    aiHallucinationRisk = 'medium';
  }

  const roundedWavelength = Math.round(ridgeWavelengthPx * 10) / 10;

  const diagnostics: ForensicDiagnostics = {
    readablePercent,
    largestCorePercent,
    clippedPercent,
    creasePercent,
    ridgeWavelengthPx: roundedWavelength,
    selectedChannel,
    captureProfile: inkpadMode ? 'inkpad' : 'skin',
    aiHallucinationRisk,
  };

  const field: CachedRidgeField = {
    width,
    height,
    response,
    confidence,
    clippedMask,
    creaseMask,
    mask,
    ridgeWavelengthPx: roundedWavelength,
    ridgeCoverage,
    diagnostics,
    ...(fingerContour
      ? {
          silhouetteMask: fingerContour.silhouetteMask,
          countedMask,
          fingerWidthPx: fingerContour.fingerWidthPx,
          fingerAxisDeg: fingerContour.fingerAxisDeg,
        }
      : inkPrint
        ? { silhouetteMask: inkPrint.silhouette, countedMask }
        : {}),
  };

  return {
    field,
    rawRidgeNorm: norm instanceof Float32Array ? norm : new Float32Array(norm),
    blockStep,
    gridCols,
    gridRows,
    blockVx: gaborTensor.rawVx,
    blockVy: gaborTensor.rawVy,
  };
}

/**
 * Computes the complete pixel-exact 1:1 forensic Gabor ridge field for an image.
 * Cached by callers so live slider updates (contrast/brightness/edgeSoftness) run in < 5ms.
 */
export function computeForensicRidgeField(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  explicitMask?: Partial<FingertipMask> | null;
  channelMode?: RidgeChannelMode;
  suppressCreases?: boolean;
  inkpadMode?: boolean;
}): CachedRidgeField {
  return computeForensicRidgeFieldInternal(params).field;
}

/**
 * Extracts all pre-Gabor ridge components (illumination-normalized ridge signal,
 * pre-Gabor confidence, glare mask, crease mask, per-pixel doubled-angle orientation
 * vector field) plus the single-frame CachedRidgeField in one unified pass for
 * deterministic multi-view ridge-field fusion.
 */
export function extractPreGaborRidgeComponents(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  explicitMask?: Partial<FingertipMask> | null;
  channelMode?: RidgeChannelMode;
  suppressCreases?: boolean;
  inkpadMode?: boolean;
}): PreGaborRidgeComponents {
  const internal = computeForensicRidgeFieldInternal(params);
  const { field, rawRidgeNorm, blockStep, gridCols, gridRows, blockVx, blockVy } = internal;
  const { width, height } = field;
  const total = width * height;

  // Upsample smoothed block doubled-angle orientation vector onto pixel grid so it warps cleanly
  const smoothBlockVx = boxBlurFloat(blockVx, gridCols, gridRows, 2);
  const smoothBlockVy = boxBlurFloat(blockVy, gridCols, gridRows, 2);
  const orientVx = new Float32Array(total);
  const orientVy = new Float32Array(total);

  for (let y = 0; y < height; y++) {
    const gy = Math.min(gridRows - 1, Math.max(0, Math.floor(y / blockStep)));
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const gx = Math.min(gridCols - 1, Math.max(0, Math.floor(x / blockStep)));
      const gi = gy * gridCols + gx;
      const vx = smoothBlockVx[gi];
      const vy = smoothBlockVy[gi];
      const mag = Math.hypot(vx, vy);
      if (mag > 1e-6) {
        orientVx[row + x] = vx / mag;
        orientVy[row + x] = vy / mag;
      }
    }
  }

  return {
    width,
    height,
    rawRidgeNorm,
    preGaborConf: field.confidence,
    glareMask: field.clippedMask,
    creaseMask: field.creaseMask,
    orientVx,
    orientVy,
    mask: field.mask,
    selectedChannel: field.diagnostics.selectedChannel,
    ridgeWavelengthPx: field.ridgeWavelengthPx,
    blockStep,
    gridCols,
    gridRows,
    singleField: field,
  };
}

/**
 * Runs ONE final zero-phase 16-angle oriented Gabor pass over a deterministically fused
 * normalized ridge field, strictly preserving pre-Gabor fused confidence and leaving
 * residual blind zones (`residualUnreadableMask === 1`) at zero response & zero confidence.
 */
export function finalizeRidgeFieldFromFusedNorm(params: {
  fusedNorm: Float32Array;
  fusedPreGaborConfidence: Float32Array;
  fusedOrientVx: Float32Array;
  fusedOrientVy: Float32Array;
  residualUnreadableMask: Uint8Array;
  fusedCreaseMask: Float32Array;
  width: number;
  height: number;
  mask: FingertipMask;
  selectedChannel: ResolvedRidgeChannel;
  fallbackWavelengthPx: number;
  inkpadMode?: boolean;
  silhouetteMask?: Float32Array;
  /** Pixels the single-frame diagnostics counted; keeps fused percentages comparable */
  countedMask?: Uint8Array;
  fingerWidthPx?: number;
  fingerAxisDeg?: number;
}): CachedRidgeField {
  const {
    fusedNorm,
    fusedPreGaborConfidence,
    fusedOrientVx,
    fusedOrientVy,
    residualUnreadableMask,
    fusedCreaseMask,
    width,
    height,
    mask,
    selectedChannel,
    fallbackWavelengthPx,
    inkpadMode = false,
    silhouetteMask,
    countedMask,
    fingerWidthPx,
    fingerAxisDeg,
  } = params;

  const total = width * height;
  const blockStep = Math.max(8, Math.min(16, Math.round(Math.min(width, height) * 0.018)));
  const gridCols = Math.max(4, Math.floor(width / blockStep));
  const gridRows = Math.max(4, Math.floor(height / blockStep));
  const gridTotal = gridCols * gridRows;

  // Smooth fused doubled-angle orientation field gently across neighborhoods
  const smoothRadius = Math.max(3, Math.min(10, Math.round(blockStep * 0.7)));
  const smoothVx = boxBlurFloat(fusedOrientVx, width, height, smoothRadius);
  const smoothVy = boxBlurFloat(fusedOrientVy, width, height, smoothRadius);

  // Also compute block tensor on fusedNorm to refine wavelength and fallback orientation if vector sum is tiny
  const fusedTensor = computeBlockStructureTensor(
    fusedNorm,
    width,
    height,
    blockStep,
    gridCols,
    gridRows,
  );

  const estimatedLambda = estimateRidgeWavelength({
    norm: fusedNorm,
    width,
    height,
    gridCols,
    gridRows,
    blockStep,
    blockAngle: fusedTensor.blockAngle,
    blockCoherence: fusedTensor.smoothCoh,
    mask,
    creaseMask: fusedCreaseMask,
    clippedMask: residualUnreadableMask,
  });
  const ridgeWavelengthPx =
    Number.isFinite(estimatedLambda) && estimatedLambda >= 4.5 && estimatedLambda <= 14
      ? Math.round(((estimatedLambda + fallbackWavelengthPx) * 0.5) * 10) / 10
      : fallbackWavelengthPx;

  const numOrientations = 16;
  const { halfSize, size, kernels } = buildGaborBank(ridgeWavelengthPx, numOrientations);

  const response = new Float32Array(total);
  const confidence = new Float32Array(total);
  const clippedMask = new Uint8Array(residualUnreadableMask);

  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  let maskPixels = 0;
  let coherentMaskPixels = 0;
  let clippedMaskPixels = 0;
  let creaseMaskPixels = 0;
  let readableMaskPixels = 0;

  const blockMaskPx = new Uint32Array(gridTotal);
  const blockReadPx = new Uint32Array(gridTotal);
  const blockClipPx = new Uint32Array(gridTotal);
  const blockCreasePx = new Uint32Array(gridTotal);

  const maxR = Math.max(mask.rx, mask.ry) * 1.12;
  const yStart = Math.max(halfSize, Math.floor((mask.cy - maxR) * height));
  const yEnd = Math.min(height - 1 - halfSize, Math.ceil((mask.cy + maxR) * height));
  const xStart = Math.max(halfSize, Math.floor((mask.cx - maxR) * width));
  const xEnd = Math.min(width - 1 - halfSize, Math.ceil((mask.cx + maxR) * width));

  for (let y = yStart; y <= yEnd; y++) {
    const gy = Math.min(gridRows - 1, Math.max(0, Math.floor(y / blockStep)));
    const ny = y / height - mask.cy;
    const rowOffset = y * width;

    for (let x = xStart; x <= xEnd; x++) {
      const nx = x / width - mask.cx;
      const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
      const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
      const dist2 = rxLoc * rxLoc + ryLoc * ryLoc;
      if (dist2 > 1.14) continue;

      const idx = rowOffset + x;
      const silWeight = silhouetteMask ? silhouetteMask[idx] : 1.0;
      if (silWeight <= 0.04) {
        response[idx] = 0;
        confidence[idx] = 0;
        continue;
      }
      const inSilhouette = dist2 <= 1.0 && silWeight > 0.25;
      const gx = Math.min(gridCols - 1, Math.max(0, Math.floor(x / blockStep)));
      const gi = gy * gridCols + gx;

      if (countedMask && countedMask[idx] === 0 && residualUnreadableMask[idx] === 1) {
        clippedMask[idx] = 0;
        continue;
      }

      if (residualUnreadableMask[idx] === 1) {
        response[idx] = 0;
        confidence[idx] = 0;
        if (inSilhouette) {
          maskPixels++;
          clippedMaskPixels++;
          blockMaskPx[gi]++;
          blockClipPx[gi]++;
        }
        continue;
      }

      const vx = smoothVx[idx];
      const vy = smoothVy[idx];
      let theta =
        vx * vx + vy * vy > 1e-6 ? 0.5 * Math.atan2(vy, vx) : fusedTensor.blockAngle[gi];
      if (theta < 0) theta += Math.PI;
      const orientIdx = Math.round((theta / Math.PI) * numOrientations) % numOrientations;
      const kernel = kernels[orientIdx];

      let sum = 0;
      let kIdx = 0;
      for (let ky = -halfSize; ky <= halfSize; ky++) {
        const srcRow = (y + ky) * width + x - halfSize;
        for (let kx = 0; kx < size; kx++) {
          sum += fusedNorm[srcRow + kx] * kernel[kIdx++];
        }
      }

      response[idx] = (sum * 0.94 + fusedNorm[idx] * 0.06) * silWeight;

      // Strictly preserve pre-Gabor fused confidence (never inflated by Gabor output!)
      const isCreasePixel = fusedCreaseMask[idx] > 0.35;
      let confVal = Math.max(0, Math.min(1, fusedPreGaborConfidence[idx])) * silWeight;
      if (isCreasePixel) {
        confVal = Math.min(confVal, READABLE_CONFIDENCE_THRESHOLD - 0.06);
      }
      confidence[idx] = confVal;

      if (inSilhouette) {
        maskPixels++;
        blockMaskPx[gi]++;
        if (isCreasePixel) {
          creaseMaskPixels++;
          blockCreasePx[gi]++;
        }
        if (!isCreasePixel && confVal >= 0.22) {
          coherentMaskPixels++;
        }
        if (!isCreasePixel && confVal >= READABLE_CONFIDENCE_THRESHOLD) {
          readableMaskPixels++;
          blockReadPx[gi]++;
        }
      }
    }
  }

  // Largest contiguous readable core via 4-connected BFS on fingertip blocks
  const blockReadable = new Uint8Array(gridTotal);
  let totalMaskBlocks = 0;
  for (let gi = 0; gi < gridTotal; gi++) {
    if (blockMaskPx[gi] < 6) continue;
    totalMaskBlocks++;
    const readFrac = blockReadPx[gi] / blockMaskPx[gi];
    const clipFrac = blockClipPx[gi] / blockMaskPx[gi];
    const creaseFrac = blockCreasePx[gi] / blockMaskPx[gi];
    if (readFrac >= 0.45 && clipFrac < 0.35 && creaseFrac < 0.38) {
      blockReadable[gi] = 1;
    }
  }

  const visited = new Uint8Array(gridTotal);
  const queue = new Int32Array(gridTotal);
  let largestClusterBlocks = 0;
  for (let gi = 0; gi < gridTotal; gi++) {
    if (blockReadable[gi] !== 1 || visited[gi] === 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = gi;
    visited[gi] = 1;
    let clusterSize = 0;
    while (head < tail) {
      const curr = queue[head++];
      clusterSize++;
      const cx = curr % gridCols;
      const cy = Math.floor(curr / gridCols);
      const neighbors = [
        cx > 0 ? curr - 1 : -1,
        cx + 1 < gridCols ? curr + 1 : -1,
        cy > 0 ? curr - gridCols : -1,
        cy + 1 < gridRows ? curr + gridCols : -1,
      ];
      for (let k = 0; k < 4; k++) {
        const nb = neighbors[k];
        if (nb >= 0 && blockReadable[nb] === 1 && visited[nb] === 0) {
          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }
    if (clusterSize > largestClusterBlocks) {
      largestClusterBlocks = clusterSize;
    }
  }

  const denom = Math.max(1, maskPixels);
  const ridgeCoverage = coherentMaskPixels / denom;
  const readablePercent = Math.round((readableMaskPixels / denom) * 100);
  const largestCorePercent = Math.round(
    (largestClusterBlocks / Math.max(1, totalMaskBlocks)) * 100,
  );
  const clippedPercent = Math.round((clippedMaskPixels / denom) * 100);
  const creasePercent = Math.round((creaseMaskPixels / denom) * 100);

  let aiHallucinationRisk: AiHallucinationRisk = 'low';
  if (readablePercent < 25 || largestCorePercent < 15 || clippedPercent >= 10) {
    aiHallucinationRisk = 'high';
  } else if (
    readablePercent < 50 ||
    largestCorePercent < 30 ||
    clippedPercent >= 4 ||
    (!inkpadMode && creasePercent >= 16)
  ) {
    aiHallucinationRisk = 'medium';
  }

  const diagnostics: ForensicDiagnostics = {
    readablePercent,
    largestCorePercent,
    clippedPercent,
    creasePercent,
    ridgeWavelengthPx,
    selectedChannel,
    captureProfile: inkpadMode ? 'inkpad' : 'skin',
    aiHallucinationRisk,
  };

  return {
    width,
    height,
    response,
    confidence,
    clippedMask,
    creaseMask: fusedCreaseMask,
    mask,
    ridgeWavelengthPx,
    ridgeCoverage,
    diagnostics,
    silhouetteMask,
    countedMask,
    fingerWidthPx,
    fingerAxisDeg,
  };
}

/**
 * Renders a 1:1 RGBA authenticity confidence overlay aligned with the photo:
 * - Strictly clipped to the detected fingertip pad silhouette with smooth feathered edges
 *   (zero green/red blocks on wooden tables, pens, or background!)
 * - Emerald Green: verified coherent papillary ridges
 * - Warm Amber: borderline or deep-crease damped zones (aging creases are NEVER green)
 * - Crimson Red: blown-out specular glare or empty unreadable skin (no real ridge data)
 */
export function renderConfidenceOverlayRgba(field: CachedRidgeField): Uint8ClampedArray {
  const { width, height, confidence, clippedMask, creaseMask, mask, silhouetteMask } = field;
  const out = new Uint8ClampedArray(width * height * 4);
  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  for (let y = 0; y < height; y++) {
    const ny = y / height - mask.cy;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const nx = x / width - mask.cx;
      const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
      const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
      const dist2 = rxLoc * rxLoc + ryLoc * ryLoc;
      if (dist2 > 1.0) continue;

      const idx = row + x;
      const silWeight = silhouetteMask ? silhouetteMask[idx] : 1.0;
      if (silWeight <= 0.04) continue;

      // Smooth outer ellipse feather (0.90..1.00) combined with fingertip silhouette weight
      const dist = Math.sqrt(dist2);
      const ellipseFeather =
        dist <= 0.9 ? 1.0 : Math.max(0, Math.min(1, (1.0 - dist) / 0.1));
      const smoothEdge = silWeight * ellipseFeather;
      if (smoothEdge <= 0.04) continue;

      const p = idx * 4;
      const conf = confidence[idx];
      const clipped = clippedMask[idx] === 1;
      const crease = creaseMask[idx];

      if (clipped || conf < 0.14) {
        // Red: specular glare or missing ridge detail
        out[p] = 220;
        out[p + 1] = 38;
        out[p + 2] = 38;
        out[p + 3] = Math.round((clipped ? 160 : 120) * smoothEdge);
      } else if (crease > 0.35 || conf < READABLE_CONFIDENCE_THRESHOLD) {
        // Amber: deep/parallel aging crease damped or weak contrast zone
        out[p] = 217;
        out[p + 1] = 119;
        out[p + 2] = 6;
        out[p + 3] = Math.round(115 * smoothEdge);
      } else {
        // Emerald Green: verified coherent papillary ridges
        out[p] = 22;
        out[p + 1] = 163;
        out[p + 2] = 74;
        out[p + 3] = Math.round(105 * smoothEdge);
      }
    }
  }

  return out;
}

export interface FineTuneThresholdParams {
  threshold: number;
  gain: number;
  cosA: number;
  sinA: number;
  fadeStart: number;
  fadeEnd: number;
  fadeSpan: number;
}

/**
 * Shared slider-to-threshold mapping used consistently by native alpha rendering,
 * high-resolution supersampled exports (PNG/JPG), and sub-pixel SVG vectorization.
 */
export function computeFineTuneThresholdParams(
  fineTune: FineTuneSettings,
  mask: FingertipMask,
): FineTuneThresholdParams {
  // Map intuitive sliders:
  // contrast (15..95, default 55): visibly controls ridge line thickness & ink strength
  //   (low = fine delicate lines, high = bold dense black ridges)
  // brightness (15..90, default 52): visibly controls valley openness & background cleanliness
  //   (higher = wider pure-white gaps, lower = reveals faintest ridge detail)
  // edgeSoftness (0..80, default 18): outer fingertip oval feather width
  const contrastNorm = fineTune.contrast / 100;
  const brightnessNorm = fineTune.brightness / 100;
  const edgeSoftFactor = Math.max(0.06, fineTune.edgeSoftness / 100);

  const contrastDelta = contrastNorm - 0.55;
  const brightnessDelta = brightnessNorm - 0.52;

  // At default (55/52), threshold is +0.04 and gain is 532 -> balanced crisp engraving lines.
  const threshold = 0.04 + brightnessDelta * 1.55 - contrastDelta * 1.05;
  const gain = 130 + contrastNorm * 730;

  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  // Feather zone starts inward from 1.0 based on edgeSoftness
  const fadeStart = Math.max(0.45, 0.94 - edgeSoftFactor * 0.52);
  const fadeEnd = 1.02;
  const fadeSpan = Math.max(0.06, fadeEnd - fadeStart);

  return { threshold, gain, cosA, sinA, fadeStart, fadeEnd, fadeSpan };
}

/**
 * Renders the crisp anti-aliased alpha mask [0..255] from a precomputed forensic ridge field
 * and the user's live FineTuneSettings sliders. Runs in < 5ms for instant slider feedback.
 */
export function renderAlphaFromRidgeField(
  field: CachedRidgeField,
  fineTune: FineTuneSettings,
): Uint8ClampedArray {
  const { width, height, response, confidence, mask } = field;
  const total = width * height;
  const alpha = new Uint8ClampedArray(total);
  const { threshold, gain, cosA, sinA, fadeStart, fadeEnd, fadeSpan } =
    computeFineTuneThresholdParams(fineTune, mask);

  for (let y = 0; y < height; y++) {
    const ny = y / height - mask.cy;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const conf = confidence[idx];
      if (conf <= 0.05) continue;

      const nx = x / width - mask.cx;
      const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
      const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
      const dist = Math.sqrt(rxLoc * rxLoc + ryLoc * ryLoc);
      if (dist >= fadeEnd) continue;

      let maskWeight = 1;
      if (dist > fadeStart) {
        const t = Math.max(0, Math.min(1, (fadeEnd - dist) / fadeSpan));
        maskWeight = t * t * (3 - 2 * t);
      }

      const delta = response[idx] - threshold;
      if (delta <= 0) continue;

      // Confidence weighting cleanly removes isolated pores & edge background remnants
      const confWeight = conf < 0.3 ? conf / 0.3 : 1;
      const raw = Math.min(1, (delta * gain * maskWeight * confWeight) / 255);
      // Smooth S-curve sharpening eliminates muddy mid-gray fringes while staying anti-aliased
      const crisp = raw * raw * (3 - 2 * raw);
      let a = Math.round(crisp * 255);
      if (a < 26) {
        a = 0;
      } else if (a > 232) {
        a = 255;
      }
      alpha[idx] = a;
    }
  }

  // Fast 3x3 morphological despeckle pass: clears isolated 1-2px noise dots without touching real ridges
  const cleaned = new Uint8ClampedArray(alpha);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      if (alpha[idx] === 0) continue;
      let neighbors = 0;
      if (alpha[idx - width - 1] > 40) neighbors++;
      if (alpha[idx - width] > 40) neighbors++;
      if (alpha[idx - width + 1] > 40) neighbors++;
      if (alpha[idx - 1] > 40) neighbors++;
      if (alpha[idx + 1] > 40) neighbors++;
      if (alpha[idx + width - 1] > 40) neighbors++;
      if (alpha[idx + width] > 40) neighbors++;
      if (alpha[idx + width + 1] > 40) neighbors++;
      if (neighbors <= 1) {
        cleaned[idx] = 0;
      }
    }
  }

  return cleaned;
}

export interface HighResAlphaResult {
  width: number;
  height: number;
  alpha: Uint8ClampedArray;
}

/**
 * Supersamples the continuous floating-point Gabor ridge field (via bilinear interpolation)
 * to high print/engraving resolution (default 2400px on the longest edge) BEFORE applying
 * thresholding and S-curve sharpening.
 *
 * This eliminates pixel staircasing completely and yields silky-smooth curved papillary
 * ridge edges ready for 300 DPI printing, jewelry engraving, and large enlargements.
 */
export function renderHighResAlphaFromRidgeField(
  field: CachedRidgeField,
  fineTune: FineTuneSettings,
  targetLongEdgePx = 2400,
  precomputedNativeAlpha?: Uint8ClampedArray,
): HighResAlphaResult {
  const { width: srcW, height: srcH, response, confidence, mask } = field;
  const nativeLongEdge = Math.max(srcW, srcH);

  if (nativeLongEdge >= targetLongEdgePx) {
    return {
      width: srcW,
      height: srcH,
      alpha: precomputedNativeAlpha ?? renderAlphaFromRidgeField(field, fineTune),
    };
  }

  const scale = targetLongEdgePx / nativeLongEdge;
  const outW = Math.max(srcW, Math.round(srcW * scale));
  const outH = Math.max(srcH, Math.round(srcH * scale));
  const alpha = new Uint8ClampedArray(outW * outH);

  const nativeAlpha = precomputedNativeAlpha ?? renderAlphaFromRidgeField(field, fineTune);
  // Build fast 1-pixel dilated native support mask so despeckled noise dots stay zeroed
  // and empty background regions are skipped in O(1)
  const support = new Uint8Array(srcW * srcH);
  for (let y = 0; y < srcH; y++) {
    const row = y * srcW;
    for (let x = 0; x < srcW; x++) {
      if (nativeAlpha[row + x] === 0) continue;
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y + 1 < srcH ? y + 1 : srcH - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < srcW ? x + 1 : srcW - 1;
      for (let yy = y0; yy <= y1; yy++) {
        const r = yy * srcW;
        for (let xx = x0; xx <= x1; xx++) {
          support[r + xx] = 1;
        }
      }
    }
  }

  const { threshold, gain, cosA, sinA, fadeStart, fadeEnd, fadeSpan } =
    computeFineTuneThresholdParams(fineTune, mask);

  const invOutW = 1 / outW;
  const invOutH = 1 / outH;
  const xRatio = srcW / outW;
  const yRatio = srcH / outH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  // Tight bounding box around fingertip oval skips non-finger regions
  const maxR = Math.max(mask.rx, mask.ry) * 1.08;
  const oyStart = Math.max(0, Math.floor((mask.cy - maxR) * outH));
  const oyEnd = Math.min(outH - 1, Math.ceil((mask.cy + maxR) * outH));
  const oxStart = Math.max(0, Math.floor((mask.cx - maxR) * outW));
  const oxEnd = Math.min(outW - 1, Math.ceil((mask.cx + maxR) * outW));

  for (let oy = oyStart; oy <= oyEnd; oy++) {
    const fy = (oy + 0.5) * yRatio - 0.5;
    const y0 = fy < 0 ? 0 : fy > maxSrcY ? maxSrcY : Math.floor(fy);
    const y1 = y0 < maxSrcY ? y0 + 1 : maxSrcY;
    const wy = fy < 0 ? 0 : fy > maxSrcY ? 0 : fy - y0;
    const wy0 = 1 - wy;

    const srcRow0 = y0 * srcW;
    const srcRow1 = y1 * srcW;
    const dstRow = oy * outW;
    const ny = (oy + 0.5) * invOutH - mask.cy;

    for (let ox = oxStart; ox <= oxEnd; ox++) {
      const fx = (ox + 0.5) * xRatio - 0.5;
      const x0 = fx < 0 ? 0 : fx > maxSrcX ? maxSrcX : Math.floor(fx);
      const x1 = x0 < maxSrcX ? x0 + 1 : maxSrcX;

      const i00 = srcRow0 + x0;
      const i10 = srcRow0 + x1;
      const i01 = srcRow1 + x0;
      const i11 = srcRow1 + x1;

      if ((support[i00] | support[i10] | support[i01] | support[i11]) === 0) continue;

      const nx = (ox + 0.5) * invOutW - mask.cx;
      const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
      const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
      const dist2 = rxLoc * rxLoc + ryLoc * ryLoc;
      if (dist2 >= fadeEnd * fadeEnd) continue;

      const wx = fx < 0 ? 0 : fx > maxSrcX ? 0 : fx - x0;
      const wx0 = 1 - wx;

      const w00 = wx0 * wy0;
      const w10 = wx * wy0;
      const w01 = wx0 * wy;
      const w11 = wx * wy;

      const conf =
        confidence[i00] * w00 +
        confidence[i10] * w10 +
        confidence[i01] * w01 +
        confidence[i11] * w11;
      if (conf <= 0.05) continue;

      const resp =
        response[i00] * w00 +
        response[i10] * w10 +
        response[i01] * w01 +
        response[i11] * w11;

      const delta = resp - threshold;
      if (delta <= 0) continue;

      const dist = Math.sqrt(dist2);
      let maskWeight = 1;
      if (dist > fadeStart) {
        const t = Math.max(0, Math.min(1, (fadeEnd - dist) / fadeSpan));
        maskWeight = t * t * (3 - 2 * t);
      }

      const confWeight = conf < 0.3 ? conf / 0.3 : 1;
      const raw = Math.min(1, (delta * gain * maskWeight * confWeight) / 255);
      // Sharper S-curve at high resolution yields razor-sharp anti-aliased engraving curves
      const s1 = raw * raw * (3 - 2 * raw);
      const crisp = s1 * s1 * (3 - 2 * s1);
      let a = Math.round(crisp * 255);
      if (a < 20) {
        a = 0;
      } else if (a > 236) {
        a = 255;
      }
      alpha[dstRow + ox] = a;
    }
  }

  return { width: outW, height: outH, alpha };
}

export interface SilhouetteAlignmentResult {
  status: PostMaskAlignmentStatus;
  /** Intersection over Union [0..1] of centered, aspect-preserving 64x64 binary silhouettes */
  iou: number;
  /** Relative aspect-ratio difference [0..1] between AI ink silhouette and original fingertip */
  aspectRatioDiff: number;
}

export interface AiConfidencePostMaskResult {
  rgba: Uint8ClampedArray;
  /** Number of dark AI pixels erased because the original photo lacked ridge evidence there */
  erasedPixels: number;
  totalMaskedPixels: number;
  /** Silhouette alignment verification status ('mismatch_warning' skips blind mask shifting) */
  alignmentStatus: PostMaskAlignmentStatus;
  alignmentIou: number;
  aspectRatioDiff: number;
  /** Subtle semi-transparent diagnostic overlay highlighting zones protected/erased by post-masking */
  erasedOverlayRgba?: Uint8ClampedArray;
}

/**
 * Verifies geometric silhouette consistency between an AI-generated ink print and the
 * original fingertip mask on centered, aspect-preserving 64x64 binary grids before applying
 * spatial post-masking. Rejects shifted, rotated, cropped, or squashed AI outputs so a
 * confidence mask is never blindly mapped onto mismatched geometry.
 */
export function evaluateSilhouetteAlignment(params: {
  aiRgba: Uint8ClampedArray;
  aiWidth: number;
  aiHeight: number;
  aiBounds: { x: number; y: number; width: number; height: number };
  field: CachedRidgeField;
  fieldBounds: { x: number; y: number; width: number; height: number };
}): SilhouetteAlignmentResult {
  const { aiRgba, aiWidth, aiHeight, aiBounds, field, fieldBounds } = params;
  const aiAspect = aiBounds.width / Math.max(1, aiBounds.height);
  const fieldAspect = fieldBounds.width / Math.max(1, fieldBounds.height);
  const aspectRatioDiff =
    Math.abs(aiAspect - fieldAspect) / Math.max(0.001, Math.max(aiAspect, fieldAspect));

  const gridSize = 64;
  const gridTotal = gridSize * gridSize;
  const aiRaw = new Uint8Array(gridTotal);
  const fieldGrid = new Uint8Array(gridTotal);

  const aiCx = aiBounds.x + aiBounds.width * 0.5;
  const aiCy = aiBounds.y + aiBounds.height * 0.5;
  const aiSpan = Math.max(1, aiBounds.width, aiBounds.height);
  const aiStep = aiSpan / gridSize;

  const fieldCx = fieldBounds.x + fieldBounds.width * 0.5;
  const fieldCy = fieldBounds.y + fieldBounds.height * 0.5;
  const fieldSpan = Math.max(1, fieldBounds.width, fieldBounds.height);
  const fieldStep = fieldSpan / gridSize;

  const { width: fW, height: fH, mask } = field;
  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  for (let gy = 0; gy < gridSize; gy++) {
    const uY = gy + 0.5 - gridSize * 0.5;
    const baseAy = aiCy + uY * aiStep;
    const baseFy = fieldCy + uY * fieldStep;
    const gRow = gy * gridSize;

    for (let gx = 0; gx < gridSize; gx++) {
      const uX = gx + 0.5 - gridSize * 0.5;
      const baseAx = aiCx + uX * aiStep;
      const baseFx = fieldCx + uX * fieldStep;

      // Sample 3x3 sub-points per AI cell so dark papillary ridges register cleanly across white valleys
      let hasInk = false;
      for (let sy = -1; sy <= 1 && !hasInk; sy++) {
        const py = Math.round(baseAy + sy * aiStep * 0.34);
        if (py < 0 || py >= aiHeight) continue;
        const rowOffset = py * aiWidth;
        for (let sx = -1; sx <= 1; sx++) {
          const px = Math.round(baseAx + sx * aiStep * 0.34);
          if (px < 0 || px >= aiWidth) continue;
          const p = (rowOffset + px) * 4;
          const luma = 0.299 * aiRgba[p] + 0.587 * aiRgba[p + 1] + 0.114 * aiRgba[p + 2];
          if (luma < 228) {
            hasInk = true;
            break;
          }
        }
      }
      if (hasInk) aiRaw[gRow + gx] = 1;

      if (baseFx >= 0 && baseFx < fW && baseFy >= 0 && baseFy < fH) {
        const nx = baseFx / fW - mask.cx;
        const ny = baseFy / fH - mask.cy;
        const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
        const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
        if (rxLoc * rxLoc + ryLoc * ryLoc <= 1.0) {
          fieldGrid[gRow + gx] = 1;
        }
      }
    }
  }

  // 1-cell morphological closing (dilate -> erode) on 64x64 AI grid fills thin inter-ridge valleys
  // without expanding the outer fingerprint silhouette contour.
  const aiDilated = new Uint8Array(gridTotal);
  for (let y = 0; y < gridSize; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(gridSize - 1, y + 1);
    for (let x = 0; x < gridSize; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(gridSize - 1, x + 1);
      let any = 0;
      for (let ny = y0; ny <= y1 && !any; ny++) {
        const r = ny * gridSize;
        for (let nx = x0; nx <= x1; nx++) {
          if (aiRaw[r + nx] === 1) {
            any = 1;
            break;
          }
        }
      }
      aiDilated[y * gridSize + x] = any;
    }
  }

  const aiClosed = new Uint8Array(gridTotal);
  for (let y = 0; y < gridSize; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(gridSize - 1, y + 1);
    for (let x = 0; x < gridSize; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(gridSize - 1, x + 1);
      let all = 1;
      for (let ny = y0; ny <= y1 && all; ny++) {
        const r = ny * gridSize;
        for (let nx = x0; nx <= x1; nx++) {
          if (aiDilated[r + nx] === 0) {
            all = 0;
            break;
          }
        }
      }
      aiClosed[y * gridSize + x] = all;
    }
  }

  let intersection = 0;
  let union = 0;
  for (let i = 0; i < gridTotal; i++) {
    const a = aiClosed[i] === 1;
    const b = fieldGrid[i] === 1;
    if (a && b) intersection++;
    if (a || b) union++;
  }

  const iou = union > 0 ? intersection / union : 0;
  const status: PostMaskAlignmentStatus =
    iou < AI_SILHOUETTE_MIN_IOU || aspectRatioDiff > AI_SILHOUETTE_MAX_ASPECT_DIFF
      ? 'mismatch_warning'
      : 'ok';

  return {
    status,
    iou: Math.round(iou * 1000) / 1000,
    aspectRatioDiff: Math.round(aspectRatioDiff * 1000) / 1000,
  };
}

/**
 * Hard mathematical Post-Masking for generative AI ink prints:
 * 1. Verifies 64x64 silhouette IoU & aspect ratio whenever bounds are supplied so shifted/distorted
 *    AI silhouettes trigger `mismatch_warning` instead of blind mask displacement.
 * 2. Enforces strict pre-Gabor readability threshold (`AI_POST_MASK_STRICT_MIN_CONFIDENCE = 0.28`)
 *    aligned with the Prüf-Karte so uncertain zones and ALL glare pixels (`clippedMask === 1`)
 *    are wiped cleanly to pure `#FFFFFF` (0.0 weight on glare — zero ghosting).
 * 3. Uses a resolution-scaled feather radius (`Math.max(2, round(maxDim * 0.0025))`) and returns
 *    an optional diagnostic overlay showing the exact protected zones for Office inspection.
 */
export function applyConfidenceMaskToAiInkRgba(params: {
  aiRgba: Uint8ClampedArray;
  aiWidth: number;
  aiHeight: number;
  field: CachedRidgeField;
  minConfidence?: number;
  /** Optional bounding box of the fingertip ink inside aiRgba (maps proportionally to fieldBounds) */
  aiBounds?: { x: number; y: number; width: number; height: number };
  /** Optional bounding box of the fingertip ellipse inside field */
  fieldBounds?: { x: number; y: number; width: number; height: number };
  /** Explicitly enable/disable silhouette alignment guard (defaults to true when both bounds are provided) */
  checkSilhouetteAlignment?: boolean;
}): AiConfidencePostMaskResult {
  const {
    aiRgba,
    aiWidth,
    aiHeight,
    field,
    minConfidence = AI_POST_MASK_STRICT_MIN_CONFIDENCE,
    aiBounds,
    fieldBounds,
    checkSilhouetteAlignment = Boolean(aiBounds && fieldBounds),
  } = params;
  const { width: fW, height: fH, confidence, clippedMask, mask } = field;
  const fTotal = fW * fH;

  const srcBox = aiBounds ?? { x: 0, y: 0, width: aiWidth, height: aiHeight };
  const dstBox = fieldBounds ?? { x: 0, y: 0, width: fW, height: fH };

  let alignmentStatus: PostMaskAlignmentStatus = 'ok';
  let alignmentIou = 1;
  let aspectRatioDiff = 0;

  if (checkSilhouetteAlignment) {
    const alignment = evaluateSilhouetteAlignment({
      aiRgba,
      aiWidth,
      aiHeight,
      aiBounds: srcBox,
      field,
      fieldBounds: dstBox,
    });
    alignmentStatus = alignment.status;
    alignmentIou = alignment.iou;
    aspectRatioDiff = alignment.aspectRatioDiff;
    if (alignment.status === 'mismatch_warning') {
      return {
        rgba: new Uint8ClampedArray(aiRgba),
        erasedPixels: 0,
        totalMaskedPixels: 0,
        alignmentStatus: 'mismatch_warning',
        alignmentIou: alignment.iou,
        aspectRatioDiff: alignment.aspectRatioDiff,
      };
    }
  }

  // Build soft validity map at field resolution using strict readability cutoff
  const rawValid = new Float32Array(fTotal);
  const inEllipseMask = new Uint8Array(fTotal);
  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const rampSpan = 0.10;

  for (let y = 0; y < fH; y++) {
    const ny = y / fH - mask.cy;
    const row = y * fW;
    for (let x = 0; x < fW; x++) {
      const nx = x / fW - mask.cx;
      const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
      const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
      const d2 = rxLoc * rxLoc + ryLoc * ryLoc;
      if (d2 > 1.08) continue;

      const idx = row + x;
      if (d2 <= 1.0) inEllipseMask[idx] = 1;
      if (clippedMask[idx] === 1) {
        rawValid[idx] = 0;
        continue;
      }
      const conf = confidence[idx];
      if (conf < minConfidence) {
        rawValid[idx] = 0;
      } else if (conf >= minConfidence + rampSpan) {
        rawValid[idx] = 1;
      } else {
        rawValid[idx] = (conf - minConfidence) / rampSpan;
      }
    }
  }

  // Resolution-scaled feather (~3-4px on 1200-1600px images) while forcing clipped glare strictly to 0 (#FFFFFF)
  const fieldFeatherRadius = Math.max(2, Math.round(Math.max(fW, fH) * 0.0025));
  const feathered = boxBlurFloat(rawValid, fW, fH, fieldFeatherRadius);
  for (let i = 0; i < fTotal; i++) {
    if (clippedMask[i] === 1) {
      feathered[i] = 0;
    }
  }

  const out = new Uint8ClampedArray(aiRgba);
  const erasedOverlayRgba = new Uint8ClampedArray(aiWidth * aiHeight * 4);
  let erasedPixels = 0;
  let totalMaskedPixels = 0;

  const xScale = dstBox.width / Math.max(1, srcBox.width);
  const yScale = dstBox.height / Math.max(1, srcBox.height);
  const maxFx = fW - 1;
  const maxFy = fH - 1;

  for (let y = 0; y < aiHeight; y++) {
    const fyRaw = dstBox.y + (y - srcBox.y + 0.5) * yScale - 0.5;
    const dstRow = y * aiWidth;

    for (let x = 0; x < aiWidth; x++) {
      const fxRaw = dstBox.x + (x - srcBox.x + 0.5) * xScale - 0.5;
      let keep = 0;
      let inEllipse = false;
      let isGlare = false;

      if (fxRaw >= 0 && fxRaw <= maxFx && fyRaw >= 0 && fyRaw <= maxFy) {
        const x0 = Math.floor(fxRaw);
        const y0 = Math.floor(fyRaw);
        const x1 = Math.min(maxFx, x0 + 1);
        const y1 = Math.min(maxFy, y0 + 1);
        const wx = fxRaw - x0;
        const wy = fyRaw - y0;
        const wx0 = 1 - wx;
        const wy0 = 1 - wy;
        const fRow0 = y0 * fW;
        const fRow1 = y1 * fW;

        const nearIdx = Math.round(fyRaw) * fW + Math.round(fxRaw);
        inEllipse = inEllipseMask[nearIdx] === 1;
        isGlare = clippedMask[nearIdx] === 1;

        if (isGlare) {
          keep = 0;
        } else {
          keep =
            feathered[fRow0 + x0] * wx0 * wy0 +
            feathered[fRow0 + x1] * wx * wy0 +
            feathered[fRow1 + x0] * wx0 * wy +
            feathered[fRow1 + x1] * wx * wy;
        }
      }

      if (keep >= 0.995) continue;

      const p = (dstRow + x) * 4;
      const r = out[p];
      const g = out[p + 1];
      const b = out[p + 2];
      const origLuma = 0.299 * r + 0.587 * g + 0.114 * b;

      if (keep < 0.25) {
        totalMaskedPixels++;
        if (origLuma < 210) erasedPixels++;
      }

      // Blend smoothly toward pure paper white #FFFFFF (keep===0 yields exact 255,255,255)
      out[p] = Math.round(255 - (255 - r) * keep);
      out[p + 1] = Math.round(255 - (255 - g) * keep);
      out[p + 2] = Math.round(255 - (255 - b) * keep);
      out[p + 3] = 255;

      // Mark protected/erased regions inside the fingertip ellipse for optional Office visual overlay
      if (inEllipse && keep < 0.72) {
        const strength = Math.min(1, (0.72 - keep) / 0.72);
        if (isGlare) {
          erasedOverlayRgba[p] = 220;
          erasedOverlayRgba[p + 1] = 38;
          erasedOverlayRgba[p + 2] = 38;
          erasedOverlayRgba[p + 3] = Math.round(118 * strength);
        } else {
          erasedOverlayRgba[p] = 217;
          erasedOverlayRgba[p + 1] = 119;
          erasedOverlayRgba[p + 2] = 6;
          erasedOverlayRgba[p + 3] = Math.round(96 * strength);
        }
      }
    }
  }

  return {
    rgba: out,
    erasedPixels,
    totalMaskedPixels,
    alignmentStatus,
    alignmentIou,
    aspectRatioDiff,
    erasedOverlayRgba,
  };
}

/**
 * Convenience all-in-one forensic extraction helper (used by unit tests & one-shot callers).
 */
export function extractForensicRidges(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  fineTune: FineTuneSettings;
  explicitMask?: Partial<FingertipMask> | null;
  inkpadMode?: boolean;
}): ForensicExtractionResult {
  const inkpadMode = params.inkpadMode ?? params.fineTune.captureProfile === 'inkpad';
  const field = computeForensicRidgeField({
    rgba: params.rgba,
    width: params.width,
    height: params.height,
    explicitMask: params.explicitMask,
    channelMode: params.fineTune.channelMode ?? 'auto',
    suppressCreases: params.fineTune.suppressCreases ?? true,
    inkpadMode,
  });
  const alpha = renderAlphaFromRidgeField(field, params.fineTune);
  return {
    width: field.width,
    height: field.height,
    alpha,
    mask: field.mask,
    ridgeWavelengthPx: field.ridgeWavelengthPx,
    ridgeCoverage: field.ridgeCoverage,
    diagnostics: field.diagnostics,
  };
}
