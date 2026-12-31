import type {
  FusedSourceContribution,
  FusionMemberStatus,
  RidgeChannelMode,
  SeriesRole,
} from '../types';
import {
  extractPreGaborRidgeComponents,
  finalizeRidgeFieldFromFusedNorm,
  READABLE_CONFIDENCE_THRESHOLD,
  type CachedRidgeField,
  type FingertipMask,
  type PreGaborRidgeComponents,
} from './fingerprintExtractor';
import {
  computeLocalTrust,
  ELASTIC_MIN_NCC,
  ELASTIC_MIN_PATCHES,
  elasticRegister,
  type AffinePrior,
  type ElasticWarp,
  type RidgeSignal,
} from './elasticRegistration';
import { extractMinutiae, matchMinutiae, type Minutia } from './minutiaeMatching';
import {
  connectedExtension,
  cropPlane,
  extendMap,
  fingertipShape,
  padPlane,
  type CanvasRect,
  type PixelMap,
} from './mosaicCanvas';
import type { ManualAlignment, PointPair } from '../types';

/**
 * Deterministic Multi-View Ridge-Field Fusion (AbdruckAtelier)
 * ----------------------------------------------------------------------------
 * Combines 2..4 multi-angle / optional 90°-LED fingerprint frames strictly in
 * the illumination-normalized ridge field (NEVER via generative AI blending).
 *
 * Pure TypeScript with ZERO DOM dependencies — fully testable in Node.js and
 * structured with an optional `FrameAligner` hook so a future OpenCV.js / ONNX
 * keypoint aligner can drop in without altering callers or fusion math.
 */

export interface FusionInputFrame {
  photoId: string;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  seriesRole?: SeriesRole;
  seriesIndex?: number;
  angleDeltaDeg?: number;
  torchUsed?: boolean;
  excludedByUser?: boolean;
  /** Fuse this frame even when it fails the alignment quality gate */
  forceIncluded?: boolean;
}

export interface FrameAlignmentTransform {
  /** Rotation in degrees mapping anchor coords -> moving coords (positive = moving rotated CW) */
  angleDeg: number;
  /** Scale factor applied to moving coordinates */
  scale: number;
  /** Translation in anchor pixels (moving shifted by tx, ty in anchor space) */
  tx: number;
  ty: number;
  /** Global masked normalized cross-correlation after polarity check */
  ncc: number;
  /** Fraction [0..1] of anchor fingertip mask covered by moving frame */
  overlapRatio: number;
  /** True when inverted oblique lighting required flipping ridge sign (-rawRidgeNorm) */
  polarityInverted: boolean;
}

/**
 * Optional pluggable registration backend (e.g. future OpenCV.js ORB/ECC or
 * ONNX SuperPoint+LightGlue) that replaces only the global alignment search
 * while keeping polarity verification, quality gating, and ridge-field fusion intact.
 */
export interface FrameAligner {
  align(params: {
    anchor: PreGaborRidgeComponents;
    moving: PreGaborRidgeComponents;
    movingMeta: FusionInputFrame;
  }): FrameAlignmentTransform;
}

export interface FusionMemberReport extends FusedSourceContribution {
  seriesRole?: SeriesRole;
  seriesIndex?: number;
  torchUsed?: boolean;
  angleDeltaDeg?: number;
  estimatedRotationDeg: number;
  estimatedScale: number;
  estimatedTx: number;
  estimatedTy: number;
  overlapRatio: number;
  singleReadablePercent: number;
  singleClippedPercent: number;
  /** True when the frame was registered with the non-rigid warp */
  elasticWarp?: boolean;
}

export interface FusedSeriesResult {
  width: number;
  height: number;
  /** Final fused CachedRidgeField (1 single Gabor pass over fused normalized ridge field) */
  field: CachedRidgeField;
  /** Pre-Gabor fused confidence [0..1], strictly 0 in residual blind zones */
  preGaborConfidence: Float32Array;
  /** 1 = glare-clipped or unreadable across ALL aligned frames */
  residualUnreadableMask: Uint8Array;
  /** Per-pixel winning source index in `members` (or 255 for residual unreadable / outside mask) */
  sourceOwnerMap: Uint8Array;
  /** Photo ID chosen as geometric anchor */
  anchorPhotoId: string;
  /** Best single-frame readablePercent before fusion */
  bestSingleReadablePercent: number;
  /** Photo ID of the single frame with the highest individual readablePercent */
  bestSinglePhotoId: string;
  /** CachedRidgeField of the single best frame (for Einzelbestbild vs Fusioniert switch) */
  bestSingleField: CachedRidgeField;
  /** Fused readablePercent from final diagnostics */
  fusedReadablePercent: number;
  /** Readable percent gain (fused - bestSingle); guaranteed >= 0 */
  readableGainPercent: number;
  /** Residual glare/unreadable percentage inside fingertip mask */
  residualClippedPercent: number;
  /** True when all extra angles failed alignment or fusion scored lower than the best single frame */
  fusionFallbackUsed: boolean;
  /** Number of additional non-anchor frames successfully aligned and fused */
  fusedAdditionalCount: number;
  /** Per-frame alignment, polarity, status, and pixel contribution report */
  members: FusionMemberReport[];
  /** Where the anchor photo lies, present when other frames enlarged the canvas around it */
  anchorFrame?: CanvasRect;
}

/** Room around the anchor photo for frames that reach beyond it, per side */
const CANVAS_PADDING = 0.35;

export interface FuseSeriesOptions {
  onProgress?: (progress: FusionProgress) => void;
  explicitMask?: Partial<FingertipMask> | null;
  channelMode?: RidgeChannelMode;
  suppressCreases?: boolean;
  inkpadMode?: boolean;
  /** Maximum working edge length in pixels (default 768) */
  maxWorkingDim?: number;
  /** Optional custom aligner hook for future OpenCV.js / ONNX keypoint backends */
  aligner?: FrameAligner;
  /** Point pairs marked by the user, keyed by the moving photo; they pin the anchor image */
  manualAnchors?: Record<string, ManualAlignment>;
}

/** How one fusion attempt is run; used to compare anchor images */
interface AnchorAttempt {
  anchorIdx?: number;
  /** Elastic match only, without the slow wide search and chaining */
  quick?: boolean;
  extracted: Map<number, PreGaborRidgeComponents>;
}

/**
 * Takes the aliasing out of a downscaled photo. Browsers shrink photos without a proper
 * pre-filter, which was enough to make neighbouring angles of one finger stop matching.
 */
export function antialiasRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength = 0.3,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const row = width * 4;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      for (let c = 0; c < 3; c++) {
        const i = y * row + x * 4 + c;
        const neighbours = (rgba[i - 4] + rgba[i + 4] + rgba[i - row] + rgba[i + row]) / 4;
        out[i] = rgba[i] * (1 - strength) + neighbours * strength;
      }
    }
  }
  return out;
}

/** Other anchor images that get tried when the preferred one connects too few frames */
const MAX_ALTERNATIVE_ANCHORS = 4;

export const ALIGNMENT_MIN_NCC = 0.22;
export const ALIGNMENT_MIN_OVERLAP = 0.40;
/** Below this NCC the narrow search may have locked onto a wrong offset, so further searches run */
const ALIGNMENT_CONFIDENT_NCC = 0.45;
const WIDE_SEARCH_SCALES = [0.65, 0.72, 0.8, 0.9, 1.0, 1.12, 1.25, 1.4, 1.55];
export const LOCAL_PATCH_MIN_NCC = 0.25;
export const LOCAL_PATCH_MAX_SHIFT_PX = 6;
/** A forced frame still needs at least this much evidence that its transform is real */
const FORCE_MIN_NCC = 0.15;
/** Marked points closer than this (working pixels) give no reliable rotation or scale */
const MIN_POINT_DISTANCE = 12;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Where fitRgbaToCanvas puts the source */
function fitPlacement(srcW: number, srcH: number, dstW: number, dstH: number) {
  const scale = Math.min(dstW / srcW, dstH / srcH);
  const w = Math.max(1, Math.min(dstW, Math.round(srcW * scale)));
  const h = Math.max(1, Math.min(dstH, Math.round(srcH * scale)));
  return { w, h, offX: Math.floor((dstW - w) / 2), offY: Math.floor((dstH - h) / 2) };
}

/**
 * Similarity transform (anchor -> moving, in working pixels) through two marked point pairs;
 * null when the two points of a pair are too close to define a direction
 */
export function twoPointPrior(
  { anchorPoints, movingPoints }: Pick<ManualAlignment, 'anchorPoints' | 'movingPoints'>,
  anchor: { width: number; height: number },
  moving: { width: number; height: number },
  width: number,
  height: number,
): AffinePrior | null {
  const toCanvas = (points: PointPair, source: { width: number; height: number }) => {
    const { w, h, offX, offY } = fitPlacement(source.width, source.height, width, height);
    return points.map(([x, y]) => [offX + x * w, offY + y * h]);
  };
  const [a1, a2] = toCanvas(anchorPoints, anchor);
  const [m1, m2] = toCanvas(movingPoints, moving);
  const ux = a2[0] - a1[0];
  const uy = a2[1] - a1[1];
  const vx = m2[0] - m1[0];
  const vy = m2[1] - m1[1];
  if (Math.hypot(ux, uy) < MIN_POINT_DISTANCE || Math.hypot(vx, vy) < MIN_POINT_DISTANCE) return null;
  const a = (ux * vx + uy * vy) / (ux * ux + uy * uy);
  const c = (ux * vy - uy * vx) / (ux * ux + uy * uy);
  return { a, b: -c, c, d: a, tx: m1[0] - a * a1[0] + c * a1[1], ty: m1[1] - c * a1[0] - a * a1[1] };
}

/**
 * Aspect-preserving resize onto a dstW×dstH canvas; the remainder is filled with the
 * source's mean border color so it reads as background.
 */
export function fitRgbaToCanvas(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  const { w, h, offX, offY } = fitPlacement(srcW, srcH, dstW, dstH);
  const resized = resizeRgbaBilinear(src, srcW, srcH, w, h);
  if (w === dstW && h === dstH) return resized;

  const sum = [0, 0, 0];
  let count = 0;
  for (let y = 0; y < h; y++) {
    const step = y === 0 || y === h - 1 ? 1 : Math.max(1, w - 1);
    for (let x = 0; x < w; x += step) {
      const p = (y * w + x) * 4;
      sum[0] += resized[p];
      sum[1] += resized[p + 1];
      sum[2] += resized[p + 2];
      count++;
    }
  }
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let p = 0; p < out.length; p += 4) {
    out[p] = sum[0] / count;
    out[p + 1] = sum[1] / count;
    out[p + 2] = sum[2] / count;
    out[p + 3] = 255;
  }
  for (let y = 0; y < h; y++) {
    out.set(resized.subarray(y * w * 4, (y + 1) * w * 4), ((y + offY) * dstW + offX) * 4);
  }
  return out;
}

/**
 * Pure bilinear RGBA resampler (DOM-free) used to normalize heterogeneous frame sizes
 * to the common working resolution before pre-Gabor ridge extraction.
 */
function resizeRgbaBilinear(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) {
    return src;
  }
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = (y + 0.5) * scaleY - 0.5;
    const y0 = clamp(Math.floor(sy), 0, srcH - 1);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = clamp(sy - y0, 0, 1);
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;

    for (let x = 0; x < dstW; x++) {
      const sx = (x + 0.5) * scaleX - 0.5;
      const x0 = clamp(Math.floor(sx), 0, srcW - 1);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = clamp(sx - x0, 0, 1);

      const p00 = (row0 + x0) * 4;
      const p10 = (row0 + x1) * 4;
      const p01 = (row1 + x0) * 4;
      const p11 = (row1 + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const dst = (y * dstW + x) * 4;
      out[dst] = Math.round(src[p00] * w00 + src[p10] * w10 + src[p01] * w01 + src[p11] * w11);
      out[dst + 1] = Math.round(
        src[p00 + 1] * w00 + src[p10 + 1] * w10 + src[p01 + 1] * w01 + src[p11 + 1] * w11,
      );
      out[dst + 2] = Math.round(
        src[p00 + 2] * w00 + src[p10 + 2] * w10 + src[p01 + 2] * w01 + src[p11 + 2] * w11,
      );
      out[dst + 3] = 255;
    }
  }
  return out;
}

function buildMaskAndMaskedSignal(comp: PreGaborRidgeComponents): {
  insideMask: Uint8Array;
  maskedSignal: Float32Array;
  validMask: Uint8Array;
  maskPixelCount: number;
} {
  const { width, height, mask, rawRidgeNorm, glareMask, creaseMask } = comp;
  const total = width * height;
  const insideMask = new Uint8Array(total);
  const maskedSignal = new Float32Array(total);
  const validMask = new Uint8Array(total);

  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  let maskPixelCount = 0;

  for (let y = 0; y < height; y++) {
    const ny = y / height - mask.cy;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const nx = x / width - mask.cx;
      const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
      const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
      const idx = row + x;
      const isGlare = glareMask[idx] === 1;
      const creaseAtten = 1 - 0.7 * clamp(creaseMask[idx], 0, 1);

      if (rxLoc * rxLoc + ryLoc * ryLoc <= 1.0) {
        insideMask[idx] = 1;
        maskPixelCount++;
      }
      if (!isGlare) {
        maskedSignal[idx] = rawRidgeNorm[idx] * creaseAtten;
        validMask[idx] = 1;
      }
    }
  }

  return { insideMask, maskedSignal, validMask, maskPixelCount };
}

function sampleFloatBilinear(
  buf: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= width - 1 || y0 >= height - 1) {
    const cx = clamp(Math.round(x), 0, width - 1);
    const cy = clamp(Math.round(y), 0, height - 1);
    return buf[cy * width + cx];
  }
  const fx = x - x0;
  const fy = y - y0;
  const row0 = y0 * width;
  const row1 = row0 + width;
  const v00 = buf[row0 + x0];
  const v10 = buf[row0 + x0 + 1];
  const v01 = buf[row1 + x0];
  const v11 = buf[row1 + x0 + 1];
  return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
}

function evaluateGlobalTransformNcc(params: {
  anchorSig: Float32Array;
  anchorValid: Uint8Array;
  anchorPointsX: Float32Array;
  anchorPointsY: Float32Array;
  anchorPointsIdx: Int32Array;
  movingSig: Float32Array;
  movingValid: Uint8Array;
  width: number;
  height: number;
  angleDeg: number;
  scale: number;
  tx: number;
  ty: number;
}): { signedNcc: number; overlapRatio: number; sampleCount: number } {
  const {
    anchorSig,
    anchorValid,
    anchorPointsX,
    anchorPointsY,
    anchorPointsIdx,
    movingSig,
    movingValid,
    width,
    height,
    angleDeg,
    scale,
    tx,
    ty,
  } = params;

  const cx = width * 0.5;
  const cy = height * 0.5;
  const rad = (angleDeg * Math.PI) / 180;
  const invScale = 1 / Math.max(0.35, scale);
  const cosR = Math.cos(rad) * invScale;
  const sinR = Math.sin(rad) * invScale;

  const nPts = anchorPointsIdx.length;
  let inBounds = 0;
  let sumA = 0;
  let sumB = 0;
  let sumAA = 0;
  let sumBB = 0;
  let sumAB = 0;
  let cnt = 0;

  for (let i = 0; i < nPts; i++) {
    const dx = anchorPointsX[i] - cx - tx;
    const dy = anchorPointsY[i] - cy - ty;
    const mx = cx + dx * cosR + dy * sinR;
    const my = cy - dx * sinR + dy * cosR;

    if (mx < 1 || my < 1 || mx >= width - 2 || my >= height - 2) continue;
    inBounds++;

    const aIdx = anchorPointsIdx[i];
    if (anchorValid[aIdx] !== 1) continue;

    const mxi = Math.round(mx);
    const myi = Math.round(my);
    if (movingValid[myi * width + mxi] !== 1) continue;

    const a = anchorSig[aIdx];
    const b = sampleFloatBilinear(movingSig, width, height, mx, my);
    sumA += a;
    sumB += b;
    sumAA += a * a;
    sumBB += b * b;
    sumAB += a * b;
    cnt++;
  }

  const overlapRatio = nPts > 0 ? inBounds / nPts : 0;
  if (cnt < Math.max(24, nPts * 0.12)) {
    return { signedNcc: 0, overlapRatio, sampleCount: cnt };
  }

  const meanA = sumA / cnt;
  const meanB = sumB / cnt;
  const varA = sumAA / cnt - meanA * meanA;
  const varB = sumBB / cnt - meanB * meanB;
  const denom = Math.sqrt(Math.max(1e-8, varA * varB));
  const cov = sumAB / cnt - meanA * meanB;
  const signedNcc = clamp(cov / denom, -1, 1);

  return { signedNcc, overlapRatio, sampleCount: cnt };
}

function buildSamplePoints(
  insideMask: Uint8Array,
  width: number,
  height: number,
  stride: number,
): { xs: Float32Array; ys: Float32Array; idxs: Int32Array } {
  const xsList: number[] = [];
  const ysList: number[] = [];
  const idxList: number[] = [];

  for (let y = 2; y < height - 2; y += stride) {
    const row = y * width;
    for (let x = 2; x < width - 2; x += stride) {
      const idx = row + x;
      if (insideMask[idx] === 1) {
        xsList.push(x);
        ysList.push(y);
        idxList.push(idx);
      }
    }
  }

  return {
    xs: Float32Array.from(xsList),
    ys: Float32Array.from(ysList),
    idxs: Int32Array.from(idxList),
  };
}

function normalizeAngle180(deg: number): number {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

interface GeometricSeed {
  angleDeg: number;
  scale: number;
  useCentroidShift: boolean;
}

/**
 * Computes closed-form translation (tx, ty) in anchor pixel space so that the anchor
 * fingertip centroid maps directly onto the moving fingertip centroid at (angleDeg, scale).
 */
function computeCentroidSeedTranslation(params: {
  anchorCxPx: number;
  anchorCyPx: number;
  movingCxPx: number;
  movingCyPx: number;
  imgCx: number;
  imgCy: number;
  angleDeg: number;
  scale: number;
}): { tx: number; ty: number } {
  const { anchorCxPx, anchorCyPx, movingCxPx, movingCyPx, imgCx, imgCy, angleDeg, scale } = params;
  const rad = (angleDeg * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const mdx = movingCxPx - imgCx;
  const mdy = movingCyPx - imgCy;
  const tx = anchorCxPx - imgCx - scale * (mdx * cosR - mdy * sinR);
  const ty = anchorCyPx - imgCy - scale * (mdx * sinR + mdy * cosR);
  return { tx, ty };
}

function buildCandidateGeometricSeeds(
  anchor: PreGaborRidgeComponents,
  moving: PreGaborRidgeComponents,
  meta: FusionInputFrame,
): GeometricSeed[] {
  const seeds: GeometricSeed[] = [];
  const pushUnique = (angleDeg: number, scale: number, useCentroidShift: boolean) => {
    const normAng = normalizeAngle180(angleDeg);
    const clampedScale = clamp(scale, 0.45, 2.2);
    if (
      !seeds.some(
        (s) =>
          Math.abs(normalizeAngle180(s.angleDeg - normAng)) < 10 &&
          Math.abs(s.scale - clampedScale) < 0.08 &&
          s.useCentroidShift === useCentroidShift,
      )
    ) {
      seeds.push({ angleDeg: normAng, scale: clampedScale, useCentroidShift });
    }
  };

  // Geometric pre-alignment seed from Paket 1 fingertip segmentation (axis + upper-third width + centroid)
  const anchorWidth =
    anchor.singleField.fingerWidthPx ?? Math.max(16, anchor.mask.rx * 2 * anchor.width);
  const movingWidth =
    moving.singleField.fingerWidthPx ?? Math.max(16, moving.mask.rx * 2 * moving.width);
  const anchorAxis = anchor.singleField.fingerAxisDeg ?? anchor.mask.angleDeg;
  const movingAxis = moving.singleField.fingerAxisDeg ?? moving.mask.angleDeg;
  const geoScale = clamp(anchorWidth / Math.max(16, movingWidth), 0.48, 2.05);
  const geoAngle = normalizeAngle180(anchorAxis - movingAxis);

  const hasMeaningfulGeoShift =
    Math.abs(geoAngle) >= 5 ||
    Math.abs(geoScale - 1.0) >= 0.06 ||
    Math.hypot(
      (anchor.mask.cx - moving.mask.cx) * anchor.width,
      (anchor.mask.cy - moving.mask.cy) * anchor.height,
    ) >= 6;

  if (hasMeaningfulGeoShift) {
    pushUnique(geoAngle, geoScale, true);
    // Also test geoAngle without centroid shift in case mask center was cropped at frame edge
    pushUnique(geoAngle, geoScale, false);
  }

  if (meta.seriesRole === 'torch_rot90' || meta.torchUsed) {
    if (typeof meta.angleDeltaDeg === 'number' && Number.isFinite(meta.angleDeltaDeg)) {
      pushUnique(meta.angleDeltaDeg, geoScale, true);
      pushUnique(-meta.angleDeltaDeg, geoScale, true);
    }
    pushUnique(90, geoScale, true);
    pushUnique(-90, geoScale, true);
    pushUnique(90, 1.0, false);
    pushUnique(-90, 1.0, false);
    pushUnique(180, 1.0, false);
    pushUnique(0, 1.0, false);
  } else {
    pushUnique(0, 1.0, false);
    if (Math.abs(geoScale - 1.0) >= 0.08) {
      pushUnique(0, geoScale, true);
    }
  }

  return seeds;
}

function evaluateOrientationFieldScore(params: {
  anchorVx: Float32Array;
  anchorVy: Float32Array;
  anchorValid: Uint8Array;
  anchorPointsX: Float32Array;
  anchorPointsY: Float32Array;
  anchorPointsIdx: Int32Array;
  movingVx: Float32Array;
  movingVy: Float32Array;
  movingValid: Uint8Array;
  width: number;
  height: number;
  angleDeg: number;
  scale?: number;
  tx: number;
  ty: number;
}): { score: number; overlapRatio: number } {
  const {
    anchorVx,
    anchorVy,
    anchorValid,
    anchorPointsX,
    anchorPointsY,
    anchorPointsIdx,
    movingVx,
    movingVy,
    movingValid,
    width,
    height,
    angleDeg,
    scale = 1.0,
    tx,
    ty,
  } = params;

  const cx = width * 0.5;
  const cy = height * 0.5;
  const rad = (angleDeg * Math.PI) / 180;
  const invScale = 1 / Math.max(0.35, scale);
  const cosR = Math.cos(rad) * invScale;
  const sinR = Math.sin(rad) * invScale;
  const cos2R = Math.cos(2 * rad);
  const sin2R = Math.sin(2 * rad);

  const nPts = anchorPointsIdx.length;
  let inBounds = 0;
  let dotSum = 0;
  let magSum = 0;
  let cnt = 0;

  for (let i = 0; i < nPts; i++) {
    const dx = anchorPointsX[i] - cx - tx;
    const dy = anchorPointsY[i] - cy - ty;
    const mx = cx + dx * cosR + dy * sinR;
    const my = cy - dx * sinR + dy * cosR;

    if (mx < 1 || my < 1 || mx >= width - 2 || my >= height - 2) continue;
    inBounds++;

    const aIdx = anchorPointsIdx[i];
    if (anchorValid[aIdx] !== 1) continue;

    const mxi = Math.round(mx);
    const myi = Math.round(my);
    const mIdx = myi * width + mxi;
    if (movingValid[mIdx] !== 1) continue;

    const aVx = anchorVx[aIdx];
    const aVy = anchorVy[aIdx];
    const mVx = movingVx[mIdx];
    const mVy = movingVy[mIdx];
    const aMag = Math.hypot(aVx, aVy);
    const mMag = Math.hypot(mVx, mVy);
    if (aMag < 1e-4 || mMag < 1e-4) continue;

    // Rotate moving orientation vector into anchor frame: θ_a = θ_m + rad -> 2θ_a = 2θ_m + 2rad
    const rmVx = mVx * cos2R - mVy * sin2R;
    const rmVy = mVx * sin2R + mVy * cos2R;
    const w = Math.min(aMag, mMag);
    dotSum += ((aVx * rmVx + aVy * rmVy) / (aMag * mMag)) * w;
    magSum += w;
    cnt++;
  }

  const overlapRatio = nPts > 0 ? inBounds / nPts : 0;
  if (cnt < Math.max(20, nPts * 0.1) || magSum <= 1e-6) {
    return { score: -1, overlapRatio };
  }
  return { score: dotSum / magSum, overlapRatio };
}

/**
 * Scores signed NCC with preference for POSITIVE ridge phase alignment on upright ambient frames
 * (`base`, `tilt_left`, `tilt_right`) to avoid half-period phase flips, while allowing full
 * polarity inversion on 90°-LED (`torch_rot90`) frames.
 */
function scoreSignedNcc(signedNcc: number, allowEasyPolarityFlip: boolean): number {
  if (allowEasyPolarityFlip) {
    return Math.abs(signedNcc);
  }
  if (signedNcc >= 0) {
    return signedNcc;
  }
  // Penalize negative phase on ambient frames unless negative correlation is overwhelmingly stronger
  return Math.max(0, -signedNcc - 0.16);
}

/**
 * Default deterministic coarse-to-fine global ridge-field aligner.
 * Uses geometric pre-alignment (detected fingertip centroid, longitudinal axis, and pad width)
 * as the seed for Stage 1 orientation-field search (handling large 30°+ rotations & 1.5× scale
 * differences cleanly), followed by Nyquist-safe masked `rawRidgeNorm` NCC scan and fine refinement.
 */
function alignMovingFrameGlobal(params: {
  anchor: PreGaborRidgeComponents;
  anchorPrepared: ReturnType<typeof buildMaskAndMaskedSignal>;
  moving: PreGaborRidgeComponents;
  movingPrepared: ReturnType<typeof buildMaskAndMaskedSignal>;
  movingMeta: FusionInputFrame;
  /** Full-range translation + scale + rotation search for independently taken photos */
  wide?: boolean;
}): FrameAlignmentTransform {
  const { anchor, anchorPrepared, moving, movingPrepared, movingMeta, wide = false } = params;
  const { width, height } = anchor;
  const minDim = Math.min(width, height);
  const imgCx = width * 0.5;
  const imgCy = height * 0.5;
  const anchorCxPx = anchor.mask.cx * width;
  const anchorCyPx = anchor.mask.cy * height;
  const movingCxPx = moving.mask.cx * width;
  const movingCyPx = moving.mask.cy * height;
  const allowEasyPolarityFlip =
    movingMeta.seriesRole === 'torch_rot90' || Boolean(movingMeta.torchUsed);

  const orientStride = Math.max(3, Math.round(minDim / 34));
  const coarseStride = Math.max(2, Math.round(minDim / 48));
  const fineStride = Math.max(1, Math.round(minDim / 110));
  const orientPts = buildSamplePoints(anchorPrepared.insideMask, width, height, orientStride);
  const coarsePts = buildSamplePoints(anchorPrepared.insideMask, width, height, coarseStride);
  const finePts = buildSamplePoints(anchorPrepared.insideMask, width, height, fineStride);

  const geoSeeds = buildCandidateGeometricSeeds(anchor, moving, movingMeta);
  const maxLocalShift = Math.max(10, Math.round(minDim * 0.14));
  const orientShiftStep = Math.max(3, Math.round(maxLocalShift / 5));

  // Stage 1a: Alias-free orientation-field coarse scan around each geometric seed
  interface CoarseHypothesis {
    angleDeg: number;
    scale: number;
    tx: number;
    ty: number;
    score: number;
  }
  const hypotheses: CoarseHypothesis[] = [];

  if (wide) {
    const rotationCenters = allowEasyPolarityFlip ? [0, 90, -90, 180] : [0];
    const wideShift = Math.round(minDim * 0.3);
    const wideStep = Math.max(4, Math.round(minDim * 0.05));
    for (const center of rotationCenters) {
      for (let dAngle = -48; dAngle <= 48; dAngle += 6) {
        const ang = center + dAngle;
        for (const scale of WIDE_SEARCH_SCALES) {
          const baseT = computeCentroidSeedTranslation({
            anchorCxPx,
            anchorCyPx,
            movingCxPx,
            movingCyPx,
            imgCx,
            imgCy,
            angleDeg: ang,
            scale,
          });
          let cellBest: CoarseHypothesis | null = null;
          for (let dy = -wideShift; dy <= wideShift; dy += wideStep) {
            for (let dx = -wideShift; dx <= wideShift; dx += wideStep) {
              const tx = baseT.tx + dx;
              const ty = baseT.ty + dy;
              const ev = evaluateOrientationFieldScore({
                anchorVx: anchor.orientVx,
                anchorVy: anchor.orientVy,
                anchorValid: anchorPrepared.validMask,
                anchorPointsX: orientPts.xs,
                anchorPointsY: orientPts.ys,
                anchorPointsIdx: orientPts.idxs,
                movingVx: moving.orientVx,
                movingVy: moving.orientVy,
                movingValid: movingPrepared.validMask,
                width,
                height,
                angleDeg: ang,
                scale,
                tx,
                ty,
              });
              if (ev.overlapRatio >= ALIGNMENT_MIN_OVERLAP && (!cellBest || ev.score > cellBest.score)) {
                cellBest = { angleDeg: ang, scale, tx, ty, score: ev.score };
              }
            }
          }
          if (cellBest) hypotheses.push(cellBest);
        }
      }
    }
  }

  for (const seed of wide ? [] : geoSeeds) {
    let seedBest: CoarseHypothesis | null = null;
    const halfSweep = geoSeeds.length > 2 ? 15 : 18;
    const scaleProbeFactors =
      Math.abs(seed.scale - 1.0) >= 0.08 ? [0.92, 1.0, 1.08] : [1.0];

    for (const scFactor of scaleProbeFactors) {
      const testScale = clamp(seed.scale * scFactor, 0.45, 2.2);
      for (let dAngle = -halfSweep; dAngle <= halfSweep; dAngle += 3) {
        const ang = seed.angleDeg + dAngle;
        const baseT = seed.useCentroidShift
          ? computeCentroidSeedTranslation({
              anchorCxPx,
              anchorCyPx,
              movingCxPx,
              movingCyPx,
              imgCx,
              imgCy,
              angleDeg: ang,
              scale: testScale,
            })
          : { tx: 0, ty: 0 };

        for (let dy = -maxLocalShift; dy <= maxLocalShift; dy += orientShiftStep) {
          for (let dx = -maxLocalShift; dx <= maxLocalShift; dx += orientShiftStep) {
            const tx = baseT.tx + dx;
            const ty = baseT.ty + dy;
            const ev = evaluateOrientationFieldScore({
              anchorVx: anchor.orientVx,
              anchorVy: anchor.orientVy,
              anchorValid: anchorPrepared.validMask,
              anchorPointsX: orientPts.xs,
              anchorPointsY: orientPts.ys,
              anchorPointsIdx: orientPts.idxs,
              movingVx: moving.orientVx,
              movingVy: moving.orientVy,
              movingValid: movingPrepared.validMask,
              width,
              height,
              angleDeg: ang,
              scale: testScale,
              tx,
              ty,
            });
            if (ev.overlapRatio >= ALIGNMENT_MIN_OVERLAP && (!seedBest || ev.score > seedBest.score)) {
              seedBest = { angleDeg: ang, scale: testScale, tx, ty, score: ev.score };
            }
          }
        }
      }
    }
    if (seedBest) {
      hypotheses.push(seedBest);
    }
    const seedCenterT = seed.useCentroidShift
      ? computeCentroidSeedTranslation({
          anchorCxPx,
          anchorCyPx,
          movingCxPx,
          movingCyPx,
          imgCx,
          imgCy,
          angleDeg: seed.angleDeg,
          scale: seed.scale,
        })
      : { tx: 0, ty: 0 };
    hypotheses.push({
      angleDeg: seed.angleDeg,
      scale: seed.scale,
      tx: seedCenterT.tx,
      ty: seedCenterT.ty,
      score: 0,
    });
  }

  hypotheses.sort((a, b) => b.score - a.score);
  const topHypotheses: CoarseHypothesis[] = [];
  for (const h of hypotheses) {
    const duplicate = topHypotheses.some(
      (ex) =>
        Math.abs(ex.angleDeg - h.angleDeg) < 6 &&
        Math.abs(ex.scale - h.scale) < 0.06 &&
        Math.hypot(ex.tx - h.tx, ex.ty - h.ty) < 4,
    );
    if (!duplicate) {
      topHypotheses.push(h);
      if (topHypotheses.length >= (wide ? 16 : 5)) break;
    }
  }

  let bestAngle = topHypotheses[0]?.angleDeg ?? geoSeeds[0]?.angleDeg ?? 0;
  let bestScale = topHypotheses[0]?.scale ?? geoSeeds[0]?.scale ?? 1.0;
  let bestTx = topHypotheses[0]?.tx ?? 0;
  let bestTy = topHypotheses[0]?.ty ?? 0;
  let bestObjScore = -1;
  let bestSignedNcc = 0;
  let bestOverlap = 0;

  // Stage 1b: Nyquist-safe 2px masked rawRidgeNorm NCC scan around each top hypothesis
  const nyquistStep = Math.max(
    2,
    Math.min(3, Math.floor((anchor.singleField.ridgeWavelengthPx || 7) * 0.3)),
  );
  const localSpan = Math.max(6, orientShiftStep + 2);
  const hypScaleFactors = wide ? [0.94, 0.97, 1.0, 1.03, 1.06] : [1.0];
  for (const hyp of topHypotheses) {
    for (const hypFactor of hypScaleFactors) {
    const hypScale = hyp.scale * hypFactor;
      for (let da = -6; da <= 6; da += 2) {
        const ang = hyp.angleDeg + da;
        for (let dy = -localSpan; dy <= localSpan; dy += nyquistStep) {
          for (let dx = -localSpan; dx <= localSpan; dx += nyquistStep) {
            const tx = hyp.tx + dx;
            const ty = hyp.ty + dy;
            const ev = evaluateGlobalTransformNcc({
              anchorSig: anchorPrepared.maskedSignal,
              anchorValid: anchorPrepared.validMask,
              anchorPointsX: coarsePts.xs,
              anchorPointsY: coarsePts.ys,
              anchorPointsIdx: coarsePts.idxs,
              movingSig: movingPrepared.maskedSignal,
              movingValid: movingPrepared.validMask,
              width,
              height,
              angleDeg: ang,
              scale: hypScale,
              tx,
              ty,
            });
            const obj = scoreSignedNcc(ev.signedNcc, allowEasyPolarityFlip);
            if (ev.overlapRatio >= ALIGNMENT_MIN_OVERLAP && obj > bestObjScore) {
              bestObjScore = obj;
              bestSignedNcc = ev.signedNcc;
              bestAngle = ang;
              bestScale = hypScale;
              bestTx = tx;
              bestTy = ty;
              bestOverlap = ev.overlapRatio;
            }
          }
        }
      }
    }
  }

  // Stage 2: Scale sweep [0.88..1.12] relative to bestScale (adjusting centroid offset cleanly)
  const scaleFactors = [0.88, 0.92, 0.96, 1.0, 1.04, 1.08, 1.12];
  const baseScaleForSweep = bestScale;
  const baseTxForSweep = bestTx;
  const baseTyForSweep = bestTy;
  for (const factor of scaleFactors) {
    const sc = clamp(baseScaleForSweep * factor, 0.45, 2.2);
    if (Math.abs(sc - bestScale) < 1e-4) continue;
    // Keep anchor centroid mapped to same moving point as scale changes
    const prevT = computeCentroidSeedTranslation({
      anchorCxPx,
      anchorCyPx,
      movingCxPx,
      movingCyPx,
      imgCx,
      imgCy,
      angleDeg: bestAngle,
      scale: baseScaleForSweep,
    });
    const nextT = computeCentroidSeedTranslation({
      anchorCxPx,
      anchorCyPx,
      movingCxPx,
      movingCyPx,
      imgCx,
      imgCy,
      angleDeg: bestAngle,
      scale: sc,
    });
    const adjTx = baseTxForSweep + (nextT.tx - prevT.tx);
    const adjTy = baseTyForSweep + (nextT.ty - prevT.ty);
    const ev = evaluateGlobalTransformNcc({
      anchorSig: anchorPrepared.maskedSignal,
      anchorValid: anchorPrepared.validMask,
      anchorPointsX: coarsePts.xs,
      anchorPointsY: coarsePts.ys,
      anchorPointsIdx: coarsePts.idxs,
      movingSig: movingPrepared.maskedSignal,
      movingValid: movingPrepared.validMask,
      width,
      height,
      angleDeg: bestAngle,
      scale: sc,
      tx: adjTx,
      ty: adjTy,
    });
    const obj = scoreSignedNcc(ev.signedNcc, allowEasyPolarityFlip);
    if (ev.overlapRatio >= ALIGNMENT_MIN_OVERLAP && obj > bestObjScore) {
      bestObjScore = obj;
      bestSignedNcc = ev.signedNcc;
      bestScale = sc;
      bestTx = adjTx;
      bestTy = adjTy;
      bestOverlap = ev.overlapRatio;
    }
  }

  // Stage 3: Fine coordinate refinement (±2° step 0.5°, scale ±0.03 step 0.015, tx/ty ±4px step 1px)
  const evalFine = (ang: number, sc: number, tx: number, ty: number) =>
    evaluateGlobalTransformNcc({
      anchorSig: anchorPrepared.maskedSignal,
      anchorValid: anchorPrepared.validMask,
      anchorPointsX: finePts.xs,
      anchorPointsY: finePts.ys,
      anchorPointsIdx: finePts.idxs,
      movingSig: movingPrepared.maskedSignal,
      movingValid: movingPrepared.validMask,
      width,
      height,
      angleDeg: ang,
      scale: sc,
      tx,
      ty,
    });

  // Re-evaluate starting point on fine grid
  const startFine = evalFine(bestAngle, bestScale, bestTx, bestTy);
  bestObjScore = scoreSignedNcc(startFine.signedNcc, allowEasyPolarityFlip);
  bestSignedNcc = startFine.signedNcc;
  bestOverlap = startFine.overlapRatio;

  for (let round = 0; round < 2; round++) {
    // Refine tx/ty
    const txCenter = bestTx;
    const tyCenter = bestTy;
    const tSpan = round === 0 ? 4 : 2;
    for (let dy = -tSpan; dy <= tSpan; dy++) {
      for (let dx = -tSpan; dx <= tSpan; dx++) {
        const ev = evalFine(bestAngle, bestScale, txCenter + dx, tyCenter + dy);
        const obj = scoreSignedNcc(ev.signedNcc, allowEasyPolarityFlip);
        if (ev.overlapRatio >= ALIGNMENT_MIN_OVERLAP && obj > bestObjScore) {
          bestObjScore = obj;
          bestSignedNcc = ev.signedNcc;
          bestTx = txCenter + dx;
          bestTy = tyCenter + dy;
          bestOverlap = ev.overlapRatio;
        }
      }
    }

    // Refine angle (±2° in 0.5° steps)
    const angCenter = bestAngle;
    for (let da = -2; da <= 2.001; da += 0.5) {
      const ev = evalFine(angCenter + da, bestScale, bestTx, bestTy);
      const obj = scoreSignedNcc(ev.signedNcc, allowEasyPolarityFlip);
      if (ev.overlapRatio >= ALIGNMENT_MIN_OVERLAP && obj > bestObjScore) {
        bestObjScore = obj;
        bestSignedNcc = ev.signedNcc;
        bestAngle = angCenter + da;
        bestOverlap = ev.overlapRatio;
      }
    }

    // Refine scale (±0.03 in 0.015 steps)
    const scCenter = bestScale;
    for (let ds = -0.03; ds <= 0.031; ds += 0.015) {
      const sc = clamp(scCenter + ds, 0.45, 2.2);
      const ev = evalFine(bestAngle, sc, bestTx, bestTy);
      const obj = scoreSignedNcc(ev.signedNcc, allowEasyPolarityFlip);
      if (ev.overlapRatio >= ALIGNMENT_MIN_OVERLAP && obj > bestObjScore) {
        bestObjScore = obj;
        bestSignedNcc = ev.signedNcc;
        bestScale = sc;
        bestOverlap = ev.overlapRatio;
      }
    }
  }

  return {
    angleDeg: Math.round(bestAngle * 10) / 10,
    scale: Math.round(bestScale * 1000) / 1000,
    tx: Math.round(bestTx * 10) / 10,
    ty: Math.round(bestTy * 10) / 10,
    ncc: allowEasyPolarityFlip ? Math.abs(bestSignedNcc) : Math.max(0, bestSignedNcc),
    overlapRatio: bestOverlap,
    polarityInverted: allowEasyPolarityFlip
      ? bestSignedNcc < -0.15
      : bestSignedNcc < -0.32,
  };
}

interface WarpedFrameBuffers {
  norm: Float32Array;
  conf: Float32Array;
  glare: Uint8Array;
  crease: Float32Array;
  orientVx: Float32Array;
  orientVy: Float32Array;
  inBounds: Uint8Array;
}

function warpMovingComponents(params: {
  moving: PreGaborRidgeComponents;
  width: number;
  height: number;
  angleDeg: number;
  scale: number;
  tx: number;
  ty: number;
  polaritySign: 1 | -1;
  localDx?: Float32Array;
  localDy?: Float32Array;
  /** Non-rigid mapping that replaces the global transform */
  elastic?: PixelMap;
  /** Size of the elastic mapping when it differs from the frame */
  output?: { width: number; height: number };
}): WarpedFrameBuffers {
  const { moving, width, height, angleDeg, scale, tx, ty, polaritySign, localDx, localDy, elastic } =
    params;
  const outWidth = params.output?.width ?? width;
  const outHeight = params.output?.height ?? height;
  const total = outWidth * outHeight;
  const norm = new Float32Array(total);
  const conf = new Float32Array(total);
  const glare = new Uint8Array(total);
  const crease = new Float32Array(total);
  const orientVx = new Float32Array(total);
  const orientVy = new Float32Array(total);
  const inBounds = new Uint8Array(total);

  const cx = width * 0.5;
  const cy = height * 0.5;
  const rad = (angleDeg * Math.PI) / 180;
  const invScale = 1 / Math.max(0.35, scale);
  const cosR = Math.cos(rad) * invScale;
  const sinR = Math.sin(rad) * invScale;

  // Doubled-angle rotation for ridge orientation vectors: θ_anchor = θ_moving + rad
  const cos2R = Math.cos(2 * rad);
  const sin2R = Math.sin(2 * rad);

  for (let y = 0; y < outHeight; y++) {
    const row = y * outWidth;
    for (let x = 0; x < outWidth; x++) {
      const idx = row + x;
      const lx = localDx ? localDx[idx] : 0;
      const ly = localDy ? localDy[idx] : 0;
      const dx = x - cx - tx + lx;
      const dy = y - cy - ty + ly;
      const mx = elastic ? elastic.mapX[idx] : cx + dx * cosR + dy * sinR;
      const my = elastic ? elastic.mapY[idx] : cy - dx * sinR + dy * cosR;

      if (mx < 0 || my < 0 || mx >= width - 1 || my >= height - 1) {
        glare[idx] = 1;
        continue;
      }

      inBounds[idx] = 1;
      const mxi = Math.round(mx);
      const myi = Math.round(my);
      const nearestIdx = myi * width + mxi;

      // Conservative 4-neighbor glare dilation prevents white glare edges bleeding into ridge fusion
      const x0 = Math.floor(mx);
      const y0 = Math.floor(my);
      const p00 = y0 * width + x0;
      const isGlare =
        moving.glareMask[nearestIdx] === 1 ||
        moving.glareMask[p00] === 1 ||
        moving.glareMask[p00 + 1] === 1 ||
        moving.glareMask[p00 + width] === 1 ||
        moving.glareMask[p00 + width + 1] === 1;

      if (isGlare) {
        glare[idx] = 1;
        continue;
      }

      norm[idx] = sampleFloatBilinear(moving.rawRidgeNorm, width, height, mx, my) * polaritySign;
      conf[idx] = sampleFloatBilinear(moving.preGaborConf, width, height, mx, my);
      crease[idx] = sampleFloatBilinear(moving.creaseMask, width, height, mx, my);

      const mvx = sampleFloatBilinear(moving.orientVx, width, height, mx, my);
      const mvy = sampleFloatBilinear(moving.orientVy, width, height, mx, my);
      const c2 = elastic ? Math.cos(2 * elastic.rotation[idx]) : cos2R;
      const s2 = elastic ? -Math.sin(2 * elastic.rotation[idx]) : sin2R;
      orientVx[idx] = mvx * c2 - mvy * s2;
      orientVy[idx] = mvx * s2 + mvy * c2;
    }
  }

  return { norm, conf, glare, crease, orientVx, orientVy, inBounds };
}

/**
 * Evaluates signed dot product & masked NCC between anchor and globally warped moving frame
 * over overlapping glare-free pixels inside the anchor mask.
 */
function measureWarpedMetrics(params: {
  anchor: PreGaborRidgeComponents;
  anchorInside: Uint8Array;
  warped: WarpedFrameBuffers;
}): { weightedDot: number; maskedNcc: number; overlapRatio: number } {
  const { anchor, anchorInside, warped } = params;
  const total = anchor.width * anchor.height;

  let maskPx = 0;
  let overlapPx = 0;
  let sumW = 0;
  let dotNum = 0;
  let sumA = 0;
  let sumB = 0;
  let sumAA = 0;
  let sumBB = 0;
  let sumAB = 0;
  let cnt = 0;

  for (let i = 0; i < total; i++) {
    if (anchorInside[i] !== 1) continue;
    maskPx++;
    if (warped.inBounds[i] === 1) overlapPx++;

    if (anchor.glareMask[i] === 1 || warped.glare[i] === 1) continue;
    const wA = 1 - 0.7 * clamp(anchor.creaseMask[i], 0, 1);
    const wB = 1 - 0.7 * clamp(warped.crease[i], 0, 1);
    const w = wA * wB;
    if (w <= 0.05) continue;

    const a = anchor.rawRidgeNorm[i];
    const b = warped.norm[i];
    sumW += w;
    dotNum += w * a * b;
    sumA += a;
    sumB += b;
    sumAA += a * a;
    sumBB += b * b;
    sumAB += a * b;
    cnt++;
  }

  const overlapRatio = maskPx > 0 ? overlapPx / maskPx : 0;
  if (cnt < 24 || sumW <= 1e-4) {
    return { weightedDot: 0, maskedNcc: 0, overlapRatio };
  }

  const meanA = sumA / cnt;
  const meanB = sumB / cnt;
  const varA = sumAA / cnt - meanA * meanA;
  const varB = sumBB / cnt - meanB * meanB;
  const denom = Math.sqrt(Math.max(1e-8, varA * varB));
  const maskedNcc = clamp((sumAB / cnt - meanA * meanB) / denom, -1, 1);
  const weightedDot = dotNum / sumW;

  return { weightedDot, maskedNcc, overlapRatio };
}

/**
 * Computes a gentle 5×5 local non-rigid displacement field (max ±6px) to compensate
 * for mild cylindrical curvature across tilted finger views. Only patches with
 * NCC >= 0.25 and clear improvement over zero shift are accepted.
 */
function computeLocalPatchWarpField(params: {
  anchor: PreGaborRidgeComponents;
  warped: WarpedFrameBuffers;
}): { dx: Float32Array; dy: Float32Array; anyAccepted: boolean } {
  const { anchor, warped } = params;
  const { width, height, mask } = anchor;
  const gridN = 5;
  const gridDx = new Float32Array(gridN * gridN);
  const gridDy = new Float32Array(gridN * gridN);

  const bx0 = Math.max(8, Math.floor((mask.cx - mask.rx) * width));
  const bx1 = Math.min(width - 9, Math.ceil((mask.cx + mask.rx) * width));
  const by0 = Math.max(8, Math.floor((mask.cy - mask.ry) * height));
  const by1 = Math.min(height - 9, Math.ceil((mask.cy + mask.ry) * height));
  const boxW = Math.max(20, bx1 - bx0);
  const boxH = Math.max(20, by1 - by0);
  const patchHalf = Math.max(10, Math.min(20, Math.round(Math.min(boxW, boxH) / 7)));

  const evalPatchNcc = (cx: number, cy: number, sdx: number, sdy: number): number => {
    let sumA = 0;
    let sumB = 0;
    let sumAA = 0;
    let sumBB = 0;
    let sumAB = 0;
    let cnt = 0;
    for (let py = cy - patchHalf; py <= cy + patchHalf; py += 2) {
      const wy = py + sdy;
      if (py < 0 || py >= height || wy < 0 || wy >= height) continue;
      const aRow = py * width;
      const wRow = wy * width;
      for (let px = cx - patchHalf; px <= cx + patchHalf; px += 2) {
        const wx = px + sdx;
        if (px < 0 || px >= width || wx < 0 || wx >= width) continue;
        const aIdx = aRow + px;
        const wIdx = wRow + wx;
        if (anchor.glareMask[aIdx] === 1 || warped.glare[wIdx] === 1) continue;
        const a = anchor.rawRidgeNorm[aIdx];
        const b = warped.norm[wIdx];
        sumA += a;
        sumB += b;
        sumAA += a * a;
        sumBB += b * b;
        sumAB += a * b;
        cnt++;
      }
    }
    if (cnt < 18) return -1;
    const meanA = sumA / cnt;
    const meanB = sumB / cnt;
    const varA = sumAA / cnt - meanA * meanA;
    const varB = sumBB / cnt - meanB * meanB;
    if (varA < 1e-4 || varB < 1e-4) return -1;
    return clamp((sumAB / cnt - meanA * meanB) / Math.sqrt(varA * varB), -1, 1);
  };

  let anyAccepted = false;

  for (let gy = 0; gy < gridN; gy++) {
    const cy = Math.round(by0 + ((gy + 0.5) / gridN) * boxH);
    for (let gx = 0; gx < gridN; gx++) {
      const cx = Math.round(bx0 + ((gx + 0.5) / gridN) * boxW);
      const baseNcc = evalPatchNcc(cx, cy, 0, 0);
      let bestNcc = baseNcc;
      let bestDx = 0;
      let bestDy = 0;

      // Coarse step 2 within [-6, +6]
      for (let dy = -LOCAL_PATCH_MAX_SHIFT_PX; dy <= LOCAL_PATCH_MAX_SHIFT_PX; dy += 2) {
        for (let dx = -LOCAL_PATCH_MAX_SHIFT_PX; dx <= LOCAL_PATCH_MAX_SHIFT_PX; dx += 2) {
          if (dx === 0 && dy === 0) continue;
          const ncc = evalPatchNcc(cx, cy, dx, dy);
          if (ncc > bestNcc) {
            bestNcc = ncc;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }

      // Fine step 1 around best coarse shift
      const cDx = bestDx;
      const cDy = bestDy;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const ndx = clamp(cDx + dx, -LOCAL_PATCH_MAX_SHIFT_PX, LOCAL_PATCH_MAX_SHIFT_PX);
          const ndy = clamp(cDy + dy, -LOCAL_PATCH_MAX_SHIFT_PX, LOCAL_PATCH_MAX_SHIFT_PX);
          const ncc = evalPatchNcc(cx, cy, ndx, ndy);
          if (ncc > bestNcc) {
            bestNcc = ncc;
            bestDx = ndx;
            bestDy = ndy;
          }
        }
      }

      if (bestNcc >= LOCAL_PATCH_MIN_NCC && bestNcc > baseNcc + 0.035) {
        gridDx[gy * gridN + gx] = bestDx;
        gridDy[gy * gridN + gx] = bestDy;
        anyAccepted = true;
      }
    }
  }

  const dxField = new Float32Array(width * height);
  const dyField = new Float32Array(width * height);
  if (!anyAccepted) {
    return { dx: dxField, dy: dyField, anyAccepted: false };
  }

  // Smooth the 5×5 control grid lightly to keep displacement continuous
  const smoothDx = new Float32Array(gridN * gridN);
  const smoothDy = new Float32Array(gridN * gridN);
  for (let gy = 0; gy < gridN; gy++) {
    for (let gx = 0; gx < gridN; gx++) {
      let sx = 0;
      let sy = 0;
      let wSum = 0;
      for (let oy = -1; oy <= 1; oy++) {
        const ny = gy + oy;
        if (ny < 0 || ny >= gridN) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const nx = gx + ox;
          if (nx < 0 || nx >= gridN) continue;
          const w = ox === 0 && oy === 0 ? 4 : 1;
          sx += gridDx[ny * gridN + nx] * w;
          sy += gridDy[ny * gridN + nx] * w;
          wSum += w;
        }
      }
      smoothDx[gy * gridN + gx] = clamp(sx / wSum, -LOCAL_PATCH_MAX_SHIFT_PX, LOCAL_PATCH_MAX_SHIFT_PX);
      smoothDy[gy * gridN + gx] = clamp(sy / wSum, -LOCAL_PATCH_MAX_SHIFT_PX, LOCAL_PATCH_MAX_SHIFT_PX);
    }
  }

  // Bilinearly interpolate across full image coordinates
  for (let y = 0; y < height; y++) {
    const gyf = clamp(((y - by0) / boxH) * gridN - 0.5, 0, gridN - 1);
    const y0 = Math.floor(gyf);
    const y1 = Math.min(gridN - 1, y0 + 1);
    const fy = gyf - y0;
    const row = y * width;

    for (let x = 0; x < width; x++) {
      const gxf = clamp(((x - bx0) / boxW) * gridN - 0.5, 0, gridN - 1);
      const x0 = Math.floor(gxf);
      const x1 = Math.min(gridN - 1, x0 + 1);
      const fx = gxf - x0;

      const i00 = y0 * gridN + x0;
      const i10 = y0 * gridN + x1;
      const i01 = y1 * gridN + x0;
      const i11 = y1 * gridN + x1;

      dxField[row + x] =
        (smoothDx[i00] * (1 - fx) + smoothDx[i10] * fx) * (1 - fy) +
        (smoothDx[i01] * (1 - fx) + smoothDx[i11] * fx) * fy;
      dyField[row + x] =
        (smoothDy[i00] * (1 - fx) + smoothDy[i10] * fx) * (1 - fy) +
        (smoothDy[i01] * (1 - fx) + smoothDy[i11] * fx) * fy;
    }
  }

  return { dx: dxField, dy: dyField, anyAccepted: true };
}

/**
 * Deterministically fuses 1..N captured views of the same fingertip strictly in
 * the pre-Gabor normalized ridge field and executes ONE final zero-phase Gabor pass.
 */
/** Longest chain of frames between a registered frame and the anchor */
const MAX_CHAIN_HOPS = 4;
/** Readability points the merged print may trail the best single frame: the merge path alone costs one */
export const FUSION_READABLE_TOLERANCE = 2;

const ZERO_PRIOR: AffinePrior = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

export function affineMap(p: AffinePrior, width: number, height: number): PixelMap {
  const mapX = new Float32Array(width * height);
  const mapY = new Float32Array(width * height);
  const rotation = new Float32Array(width * height).fill(Math.atan2(p.c - p.b, p.a + p.d));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      mapX[y * width + x] = p.a * x + p.b * y + p.tx;
      mapY[y * width + x] = p.c * x + p.d * y + p.ty;
    }
  }
  return { mapX, mapY, rotation };
}

/** Chains anchor -> via with via -> target; `first` is continued affinely where it is undefined */
export function composeMaps(
  first: PixelMap,
  second: PixelMap,
  width: number,
  height: number,
  secondWidth = width,
  secondHeight = height,
): PixelMap {
  const mapX = new Float32Array(width * height).fill(-1);
  const mapY = new Float32Array(width * height).fill(-1);
  const rotation = new Float32Array(width * height);
  const whole = extendMap(first, width, height, 0, 0, width, height);
  for (let i = 0; i < width * height; i++) {
    const x = Math.round(whole.mapX[i]);
    const y = Math.round(whole.mapY[i]);
    if (x < 0 || y < 0 || x >= secondWidth || y >= secondHeight) continue;
    const k = y * secondWidth + x;
    if (second.mapX[k] < 0 || second.mapY[k] < 0) continue;
    mapX[i] = second.mapX[k] + whole.mapX[i] - x;
    mapY[i] = second.mapY[k] + whole.mapY[i] - y;
    rotation[i] = whole.rotation[i] + second.rotation[k];
  }
  return { mapX, mapY, rotation };
}

function ridgeCorrelation(a: RidgeSignal, b: RidgeSignal): { ncc: number; pixels: number } {
  let n = 0;
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  let sab = 0;
  for (let i = 0; i < a.norm.length; i++) {
    if (a.valid[i] !== 1 || b.valid[i] !== 1) continue;
    const u = a.norm[i];
    const v = b.norm[i];
    n++;
    sa += u;
    sb += v;
    saa += u * u;
    sbb += v * v;
    sab += u * v;
  }
  const energy = (saa - (sa * sa) / n) * (sbb - (sb * sb) / n);
  return { ncc: n > 0 && energy > 1e-9 ? (sab - (sa * sb) / n) / Math.sqrt(energy) : 0, pixels: n };
}

export interface FusionProgress {
  currentFrame: number;
  totalFrames: number;
  phase: 'prepare' | 'align' | 'chain' | 'fuse';
  label: string;
}

export function fuseFingerprintSeries(
  frames: FusionInputFrame[],
  options: FuseSeriesOptions = {},
): FusedSeriesResult {
  const extracted = new Map<number, PreGaborRidgeComponents>();
  // Marked points refer to one anchor image, so no other one may be chosen
  const active = (photoId: string) => frames.some((f) => f.photoId === photoId && !f.excludedByUser);
  const marked = Object.entries(options.manualAnchors ?? {}).find(
    ([movingId, m]) => active(movingId) && active(m.anchorPhotoId),
  );
  if (marked) {
    const anchorIdx = frames.findIndex((f) => f.photoId === marked[1].anchorPhotoId);
    return fuseAroundAnchor(frames, options, { anchorIdx, extracted });
  }
  const first = fuseAroundAnchor(frames, options, { extracted });
  const others = frames.flatMap((f, idx) =>
    f.excludedByUser || f.seriesRole === 'torch_rot90' || f.photoId === first.anchorPhotoId
      ? []
      : [idx],
  );
  const extraFrames = frames.filter((f) => !f.excludedByUser).length - 1;
  // Counted by status: a readability fallback reports no additions although views connected
  const connections = (r: FusedSeriesResult) =>
    r.members.filter((m) => m.status === 'aligned').length;
  if (extraFrames < 2 || connections(first) * 2 >= extraFrames || options.aligner) {
    return first;
  }

  const readable = (idx: number) => extracted.get(idx)!.singleField.diagnostics.readablePercent;
  // A caller's mask belongs to the preferred anchor only
  const alternative: FuseSeriesOptions = { ...options, explicitMask: null, onProgress: undefined };
  let best: { idx: number; connected: number } | null = null;
  // An image far less readable than the preferred one makes no useful anchor
  const candidates = others
    .filter((idx) => readable(idx) >= first.bestSingleReadablePercent * 0.5)
    .sort((a, b) => readable(b) - readable(a))
    .slice(0, MAX_ALTERNATIVE_ANCHORS);
  for (const [n, idx] of candidates.entries()) {
    options.onProgress?.({
      phase: 'align',
      currentFrame: n,
      totalFrames: candidates.length,
      label: `Besseres Ankerbild wird gesucht (${n + 1} von ${candidates.length})…`,
    });
    const attempt = fuseAroundAnchor(frames, alternative, { anchorIdx: idx, quick: true, extracted });
    // Candidates come best first, so a tie keeps the more readable image
    if (connections(attempt) > (best?.connected ?? connections(first))) {
      best = { idx, connected: connections(attempt) };
    }
  }
  if (!best) return first;
  const second = fuseAroundAnchor(frames, { ...options, explicitMask: null }, {
    anchorIdx: best.idx,
    extracted,
  });
  const lostFusion = second.fusionFallbackUsed && !first.fusionFallbackUsed;
  return !lostFusion && connections(second) > connections(first) ? second : first;
}

const UNALIGNED: FrameAlignmentTransform = {
  angleDeg: 0,
  scale: 1,
  tx: 0,
  ty: 0,
  ncc: 0,
  overlapRatio: 1,
  polarityInverted: false,
};

/** The rigid transform whose mapping is the given similarity; inverse of rigidPrior */
function transformOfPrior(
  p: AffinePrior,
  width: number,
  height: number,
): FrameAlignmentTransform {
  const n = p.a * p.a + p.b * p.b;
  const u = width * 0.5 - p.tx;
  const v = height * 0.5 - p.ty;
  return {
    ...UNALIGNED,
    angleDeg: (Math.atan2(p.b, p.a) * 180) / Math.PI,
    scale: 1 / Math.sqrt(n),
    tx: (p.a * u - p.b * v) / n - width * 0.5,
    ty: (p.b * u + p.a * v) / n - height * 0.5,
  };
}

function fuseAroundAnchor(
  frames: FusionInputFrame[],
  options: FuseSeriesOptions,
  attempt: AnchorAttempt,
): FusedSeriesResult {
  if (frames.length === 0) {
    throw new Error('Mindestens ein Bild ist für die Fusion erforderlich.');
  }

  const maxWorkingDim = options.maxWorkingDim ?? 768;
  const activeIndices: number[] = [];
  for (let i = 0; i < frames.length; i++) {
    if (!frames[i].excludedByUser) {
      activeIndices.push(i);
    }
  }
  if (activeIndices.length === 0) {
    // Safeguard: never crash if all frames were toggled off; keep first frame active
    activeIndices.push(0);
  }

  // Step 1 & 2: Extract pre-Gabor components per active frame at its own aspect ratio
  const workingSize = (f: FusionInputFrame) => {
    const scale = Math.min(1, maxWorkingDim / Math.max(f.width, f.height));
    return {
      width: Math.max(64, Math.round(f.width * scale)),
      height: Math.max(64, Math.round(f.height * scale)),
    };
  };
  const extract = (
    f: FusionInputFrame,
    size: { width: number; height: number },
    explicitMask?: Partial<FingertipMask> | null,
  ) =>
    extractPreGaborRidgeComponents({
      rgba: fitRgbaToCanvas(f.rgba, f.width, f.height, size.width, size.height),
      ...size,
      explicitMask,
      channelMode: options.channelMode ?? 'auto',
      suppressCreases: options.suppressCreases ?? true,
      inkpadMode: options.inkpadMode ?? false,
    });
  const report = (phase: FusionProgress['phase'], currentFrame: number, label: string) =>
    options.onProgress?.({ phase, currentFrame, totalFrames: activeIndices.length, label });
  // Unmasked extractions, shared between attempts
  const extractedByIndex = new Map(attempt.extracted);
  for (const idx of activeIndices) {
    if (extractedByIndex.has(idx)) continue;
    report('prepare', 0, `Bild ${extractedByIndex.size + 1} von ${activeIndices.length} wird gelesen…`);
    extractedByIndex.set(idx, extract(frames[idx], workingSize(frames[idx])));
    attempt.extracted.set(idx, extractedByIndex.get(idx)!);
  }

  // Step 3: Select geometric anchor & identify best single frame.
  // Anchor = highest readablePercent (tie-break: largestCorePercent; upright `base` tie-break
  // capped strictly at +3% so a clearly sharper/more readable frame is NEVER overridden).
  const uprightCandidates = activeIndices.filter((idx) => frames[idx].seriesRole !== 'torch_rot90');
  const anchorCandidates = uprightCandidates.length > 0 ? uprightCandidates : activeIndices;

  let anchorIdx = anchorCandidates[0];
  let bestAnchorScore = -Infinity;

  for (const idx of anchorCandidates) {
    const d = extractedByIndex.get(idx)!.singleField.diagnostics;
    const anchorScore =
      d.readablePercent +
      0.12 * d.largestCorePercent -
      0.25 * d.clippedPercent +
      (frames[idx].seriesRole === 'base' ? 2.5 : 0);

    if (anchorScore > bestAnchorScore) {
      bestAnchorScore = anchorScore;
      anchorIdx = idx;
    }
  }

  anchorIdx = attempt.anchorIdx ?? anchorIdx;

  // The caller's mask describes the anchor image only; other frames keep their own segmentation
  const { width: workW, height: workH } = workingSize(frames[anchorIdx]);
  const total = workW * workH;
  if (options.explicitMask) {
    extractedByIndex.set(
      anchorIdx,
      extract(frames[anchorIdx], { width: workW, height: workH }, options.explicitMask),
    );
  }

  let bestSingleIdx = activeIndices[0];
  let bestSingleReadablePercent = -1;
  let bestSingleCorePercent = -1;
  for (const idx of activeIndices) {
    const d = extractedByIndex.get(idx)!.singleField.diagnostics;
    if (
      d.readablePercent > bestSingleReadablePercent ||
      (d.readablePercent === bestSingleReadablePercent && d.largestCorePercent > bestSingleCorePercent)
    ) {
      bestSingleReadablePercent = d.readablePercent;
      bestSingleCorePercent = d.largestCorePercent;
      bestSingleIdx = idx;
    }
  }

  const anchorComp = extractedByIndex.get(anchorIdx)!;
  const bestSingleComp = extractedByIndex.get(bestSingleIdx)!;
  const anchorPrepared = buildMaskAndMaskedSignal(anchorComp);

  // Single-frame fast path: zero unnecessary warp, exact single-frame ridge field
  if (activeIndices.length === 1) {
    const singleResidual = new Uint8Array(total);
    const sourceOwnerMap = new Uint8Array(total).fill(255);
    for (let i = 0; i < total; i++) {
      if (anchorPrepared.insideMask[i] !== 1) continue;
      if (anchorComp.glareMask[i] === 1 || anchorComp.preGaborConf[i] <= 1e-4) {
        singleResidual[i] = 1;
        sourceOwnerMap[i] = 255;
      } else {
        sourceOwnerMap[i] = anchorIdx;
      }
    }

    const members: FusionMemberReport[] = frames.map((f, idx) => {
      const isAnchor = idx === anchorIdx;
      const comp = extractedByIndex.get(idx);
      return {
        photoId: f.photoId,
        seriesRole: f.seriesRole,
        seriesIndex: f.seriesIndex,
        torchUsed: f.torchUsed,
        angleDeltaDeg: f.angleDeltaDeg,
        status: isAnchor ? 'anchor' : 'excluded_user',
        alignmentNcc: isAnchor ? 1 : 0,
        polarityInverted: false,
        contributedAreaPercent: isAnchor ? 100 : 0,
        estimatedRotationDeg: 0,
        estimatedScale: 1,
        estimatedTx: 0,
        estimatedTy: 0,
        overlapRatio: isAnchor ? 1 : 0,
        singleReadablePercent: comp?.singleField.diagnostics.readablePercent ?? 0,
        singleClippedPercent: comp?.singleField.diagnostics.clippedPercent ?? 0,
      };
    });

    return {
      width: workW,
      height: workH,
      field: anchorComp.singleField,
      preGaborConfidence: anchorComp.preGaborConf,
      residualUnreadableMask: singleResidual,
      sourceOwnerMap,
      anchorPhotoId: frames[anchorIdx].photoId,
      bestSingleReadablePercent: anchorComp.singleField.diagnostics.readablePercent,
      bestSinglePhotoId: frames[anchorIdx].photoId,
      bestSingleField: anchorComp.singleField,
      fusedReadablePercent: anchorComp.singleField.diagnostics.readablePercent,
      readableGainPercent: 0,
      residualClippedPercent: anchorComp.singleField.diagnostics.clippedPercent,
      fusionFallbackUsed: false,
      fusedAdditionalCount: 0,
      members,
    };
  }

  // Step 4: Register each active non-anchor frame onto the anchor's masked normalized ridge field
  interface AlignedSource {
    frameIndex: number;
    alignWeight: number;
    norm: Float32Array;
    conf: Float32Array;
    glare: Uint8Array;
    crease: Float32Array;
    orientVx: Float32Array;
    orientVy: Float32Array;
    /** Fingertip pixels of this frame on the canvas */
    shape: Uint8Array;
  }

  const memberReports: FusionMemberReport[] = frames.map((f, idx) => {
    const comp = extractedByIndex.get(idx);
    return {
      photoId: f.photoId,
      seriesRole: f.seriesRole,
      seriesIndex: f.seriesIndex,
      torchUsed: f.torchUsed,
      angleDeltaDeg: f.angleDeltaDeg,
      status:
        idx === anchorIdx
          ? 'anchor'
          : f.excludedByUser
            ? 'excluded_user'
            : ('excluded_alignment' as FusionMemberStatus),
      alignmentNcc: idx === anchorIdx ? 1 : 0,
      polarityInverted: false,
      contributedAreaPercent: 0,
      estimatedRotationDeg: 0,
      estimatedScale: 1,
      estimatedTx: 0,
      estimatedTy: 0,
      overlapRatio: idx === anchorIdx ? 1 : 0,
      singleReadablePercent: comp?.singleField.diagnostics.readablePercent ?? 0,
      singleClippedPercent: comp?.singleField.diagnostics.clippedPercent ?? 0,
    };
  });

  const registerFrame = (
    movingComp: PreGaborRidgeComponents,
    movingMeta: FusionInputFrame,
    globalTransform: FrameAlignmentTransform,
  ) => {
    // Warp with +1 sign first to execute the hard polarity check strictly on overlapping pixels
    const rawWarped = warpMovingComponents({
      moving: movingComp,
      width: workW,
      height: workH,
      angleDeg: globalTransform.angleDeg,
      scale: globalTransform.scale,
      tx: globalTransform.tx,
      ty: globalTransform.ty,
      polaritySign: 1,
    });
    const posMetrics = measureWarpedMetrics({
      anchor: anchorComp,
      anchorInside: anchorPrepared.insideMask,
      warped: rawWarped,
    });

    // Hard polarity check: prioritize positive NCC on upright ambient frames;
    // allow polarity flip easily on 90°-LED frames or only on overwhelming negative margin.
    const isLedFrame = movingMeta.seriesRole === 'torch_rot90' || Boolean(movingMeta.torchUsed);
    let polarityInverted = false;
    let workingWarped = rawWarped;
    let finalNcc = posMetrics.maskedNcc;
    let overlapRatio = posMetrics.overlapRatio;

    const shouldInvertPolarity = isLedFrame
      ? posMetrics.weightedDot < -0.15 ||
        (-posMetrics.maskedNcc > posMetrics.maskedNcc + 0.08 && posMetrics.weightedDot < -0.04)
      : posMetrics.weightedDot < -0.22 && -posMetrics.maskedNcc > posMetrics.maskedNcc + 0.16;

    if (shouldInvertPolarity) {
      polarityInverted = true;
      for (let i = 0; i < total; i++) {
        rawWarped.norm[i] = -rawWarped.norm[i];
      }
      finalNcc = -posMetrics.maskedNcc;
    }

    // Gentle local 5×5 patch warp if global match is promising
    if (finalNcc >= ALIGNMENT_MIN_NCC * 0.75 && overlapRatio >= ALIGNMENT_MIN_OVERLAP) {
      const localWarp = computeLocalPatchWarpField({
        anchor: anchorComp,
        warped: workingWarped,
      });
      if (localWarp.anyAccepted) {
        const refinedWarped = warpMovingComponents({
          moving: movingComp,
          width: workW,
          height: workH,
          angleDeg: globalTransform.angleDeg,
          scale: globalTransform.scale,
          tx: globalTransform.tx,
          ty: globalTransform.ty,
          polaritySign: polarityInverted ? -1 : 1,
          localDx: localWarp.dx,
          localDy: localWarp.dy,
        });
        const refinedMetrics = measureWarpedMetrics({
          anchor: anchorComp,
          anchorInside: anchorPrepared.insideMask,
          warped: refinedWarped,
        });
        if (refinedMetrics.maskedNcc >= finalNcc) {
          workingWarped = refinedWarped;
          finalNcc = refinedMetrics.maskedNcc;
          overlapRatio = refinedMetrics.overlapRatio;
        }
      }
    }

    return { globalTransform, warped: workingWarped, finalNcc, overlapRatio, polarityInverted };
  };

  const ridgeSignal = (
    norm: Float32Array,
    conf: Float32Array,
    glare: Uint8Array,
    sign: 1 | -1 = 1,
  ): RidgeSignal => {
    const signed = new Float32Array(norm.length);
    const valid = new Uint8Array(norm.length);
    for (let i = 0; i < norm.length; i++) {
      if (glare[i] === 1 || conf[i] <= 1e-4 || norm[i] === 0) continue;
      signed[i] = norm[i] * sign;
      valid[i] = 1;
    }
    return { norm: signed, valid };
  };
  const anchorSignal = ridgeSignal(anchorComp.rawRidgeNorm, anchorComp.preGaborConf, anchorComp.glareMask);

  // Sources are collected on a padded canvas; only the pixels that get used survive the final crop
  const padding = options.aligner || attempt.quick ? 0 : CANVAS_PADDING;
  const anchorRect: CanvasRect = {
    x: Math.round(workW * padding),
    y: Math.round(workH * padding),
    width: workW,
    height: workH,
  };
  const canvasW = workW + 2 * anchorRect.x;
  const canvasH = workH + 2 * anchorRect.y;
  const canvasTotal = canvasW * canvasH;
  const onCanvasPlane = <T extends Float32Array | Uint8Array>(plane: T, fill = 0) =>
    padPlane(plane, anchorRect, canvasW, canvasH, fill);
  const canvasSignal: RidgeSignal = {
    norm: onCanvasPlane(anchorSignal.norm),
    valid: onCanvasPlane(anchorSignal.valid),
  };
  const canvasGlare = onCanvasPlane(anchorComp.glareMask);
  const anchorShape = onCanvasPlane(fingertipShape(anchorComp));
  const alignedSources: AlignedSource[] = [
    {
      frameIndex: anchorIdx,
      alignWeight: 1.0,
      norm: onCanvasPlane(anchorComp.rawRidgeNorm),
      conf: onCanvasPlane(anchorComp.preGaborConf),
      glare: onCanvasPlane(anchorComp.glareMask, 1),
      crease: onCanvasPlane(anchorComp.creaseMask),
      orientVx: onCanvasPlane(anchorComp.orientVx),
      orientVy: onCanvasPlane(anchorComp.orientVy),
      shape: anchorShape,
    },
  ];

  /** A frame placed on the whole canvas through a canvas-sized map */
  const warpToCanvas = (comp: PreGaborRidgeComponents, map: PixelMap, sign: 1 | -1) => {
    const warped = warpMovingComponents({
      moving: comp,
      width: workW,
      height: workH,
      angleDeg: 0,
      scale: 1,
      tx: 0,
      ty: 0,
      polaritySign: sign,
      elastic: map,
      output: { width: canvasW, height: canvasH },
    });
    const ownShape = fingertipShape(comp);
    const shape = new Uint8Array(canvasTotal);
    for (let i = 0; i < canvasTotal; i++) {
      if (warped.inBounds[i] !== 1) continue;
      shape[i] = ownShape[Math.round(map.mapY[i]) * workW + Math.round(map.mapX[i])];
    }
    return { ...warped, shape };
  };

  /** Shift that puts the two fingertip centres on top of each other */
  const centroidPrior = (
    movingComp: PreGaborRidgeComponents,
    reference: PreGaborRidgeComponents = anchorComp,
  ): AffinePrior => ({
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    tx: movingComp.mask.cx * movingComp.width - reference.mask.cx * workW,
    ty: movingComp.mask.cy * movingComp.height - reference.mask.cy * workH,
  });
  /** Same anchor -> moving mapping that warpMovingComponents applies */
  const rigidPrior = (t: FrameAlignmentTransform): AffinePrior => {
    const rad = (t.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad) / Math.max(0.35, t.scale);
    const sin = Math.sin(rad) / Math.max(0.35, t.scale);
    const px = workW * 0.5 + t.tx;
    const py = workH * 0.5 + t.ty;
    return {
      a: cos,
      b: sin,
      c: -sin,
      d: cos,
      tx: workW * 0.5 - cos * px - sin * py,
      ty: workH * 0.5 + sin * px - cos * py,
    };
  };

  const runElastic = (
    movingComp: PreGaborRidgeComponents,
    prior: AffinePrior,
    polarityInverted: boolean,
    reference: { signal: RidgeSignal; ridgePeriodPx: number } = {
      signal: anchorSignal,
      ridgePeriodPx: anchorComp.ridgeWavelengthPx,
    },
  ) => {
    // The elastic search works on the anchor canvas
    const onCanvas = warpMovingComponents({
      moving: movingComp,
      width: workW,
      height: workH,
      angleDeg: 0,
      scale: 1,
      tx: 0,
      ty: 0,
      polaritySign: polarityInverted ? -1 : 1,
    });
    const warp = elasticRegister({
      anchor: reference.signal,
      moving: ridgeSignal(onCanvas.norm, onCanvas.conf, onCanvas.glare),
      width: workW,
      height: workH,
      ridgePeriodPx: reference.ridgePeriodPx,
      prior,
    });
    return warp ? { warp, polarityInverted } : null;
  };

  const minutiaeCache = new Map<PreGaborRidgeComponents, Minutia[]>();
  const minutiaeOf = (comp: PreGaborRidgeComponents): Minutia[] => {
    let found = minutiaeCache.get(comp);
    if (!found) {
      found = extractMinutiae({
        signal: ridgeSignal(comp.rawRidgeNorm, comp.preGaborConf, comp.glareMask),
        width: comp.width,
        height: comp.height,
        ridgePeriodPx: comp.ridgeWavelengthPx,
      });
      minutiaeCache.set(comp, found);
    }
    return found;
  };
  /** Starting positions from matching ridge endings and bifurcations, independent of the masks */
  const minutiaePriors = (movingComp: PreGaborRidgeComponents, reference = anchorComp) =>
    matchMinutiae({
      anchor: minutiaeOf(reference),
      moving: minutiaeOf(movingComp),
      ridgePeriodPx: reference.ridgeWavelengthPx,
      movingRidgePeriodPx: movingComp.ridgeWavelengthPx,
    }).map((h) => h.prior);

  let forcedFrameUsed = false;
  const addAlignedSource = (
    idx: number,
    warped: ReturnType<typeof warpToCanvas>,
    finalNcc: number,
    reference: RidgeSignal = canvasSignal,
  ) => {
    // Only locally agreeing ridges may contribute, which prevents doubled lines
    const trust = computeLocalTrust({
      anchor: reference,
      warped: ridgeSignal(warped.norm, warped.conf, warped.glare),
      width: canvasW,
      height: canvasH,
      ridgePeriodPx: anchorComp.ridgeWavelengthPx,
      anchorGlare: canvasGlare,
    });
    for (let i = 0; i < canvasTotal; i++) warped.conf[i] *= trust[i];

    memberReports[idx].status = 'aligned';
    const alignWeight = clamp((finalNcc - 0.15) / 0.55, 0.25, 1.0);
    alignedSources.push({
      frameIndex: idx,
      alignWeight,
      norm: warped.norm,
      conf: warped.conf,
      glare: warped.glare,
      crease: warped.crease,
      orientVx: warped.orientVx,
      orientVy: warped.orientVy,
      shape: warped.shape,
    });
  };
  interface Bridge {
    comp: PreGaborRidgeComponents;
    sign: 1 | -1;
    map: PixelMap;
    /** All its ridges on the anchor canvas, including those it may not contribute itself */
    signal: RidgeSignal;
  }
  const chainable: Bridge[] = [];

  for (const idx of activeIndices) {
    if (idx === anchorIdx) continue;
    const position = activeIndices.indexOf(idx) + 1;
    report('align', position - 1, `Bild ${position} von ${activeIndices.length} wird ausgerichtet…`);
    const movingMeta = frames[idx];
    let movingComp = extractedByIndex.get(idx)!;
    if (movingComp.width !== workW || movingComp.height !== workH) {
      movingComp = extract(movingMeta, { width: workW, height: workH });
    }
    const movingPrepared = buildMaskAndMaskedSignal(movingComp);
    const alignParams = {
      anchor: anchorComp,
      anchorPrepared,
      moving: movingComp,
      movingPrepared,
      movingMeta,
    };

    const marked = options.manualAnchors?.[movingMeta.photoId];
    const manualPrior =
      marked && marked.anchorPhotoId === frames[anchorIdx].photoId
        ? twoPointPrior(marked, frames[anchorIdx], movingMeta, workW, workH)
        : null;
    let result = registerFrame(
      movingComp,
      movingMeta,
      manualPrior
        ? transformOfPrior(manualPrior, workW, workH)
        : options.aligner
          ? options.aligner.align({ anchor: anchorComp, moving: movingComp, movingMeta })
          : attempt.quick
            ? UNALIGNED
            : alignMovingFrameGlobal(alignParams),
    );
    const isWeak = () =>
      result.finalNcc < ALIGNMENT_CONFIDENT_NCC || result.overlapRatio < ALIGNMENT_MIN_OVERLAP;
    let elastic = null as ReturnType<typeof runElastic>;
    const tryElastic = (prior: AffinePrior) => {
      const candidate = runElastic(movingComp, prior, result.polarityInverted);
      if (!candidate) return;
      const better =
        !elastic ||
        (candidate.warp.accepted && !elastic.warp.accepted) ||
        (candidate.warp.accepted === elastic.warp.accepted &&
          candidate.warp.matchedPatches > elastic.warp.matchedPatches);
      if (better) elastic = candidate;
    };
    if (manualPrior) {
      // The user's points replace every blind search
      tryElastic(manualPrior);
    } else if (isWeak() && !options.aligner) {
      tryElastic(centroidPrior(movingComp));
      // Background in the mask can put the centres far off while the finger barely moved
      if (!elastic?.warp.accepted) tryElastic(ZERO_PRIOR);
      if (!elastic?.warp.accepted) {
        for (const prior of minutiaePriors(movingComp)) {
          tryElastic(prior);
          if (elastic?.warp.accepted) break;
        }
      }
      // The wide search is slow, so it only runs when the elastic match found nothing
      if (!elastic?.warp.accepted && !attempt.quick) {
        const wide = registerFrame(
          movingComp,
          movingMeta,
          alignMovingFrameGlobal({ ...alignParams, wide: true }),
        );
        if (wide.finalNcc > result.finalNcc && wide.overlapRatio >= ALIGNMENT_MIN_OVERLAP) {
          result = wide;
        }
        // Without any rigid evidence the wide transform is no usable starting point
        if (isWeak() && result.finalNcc >= FORCE_MIN_NCC) tryElastic(rigidPrior(result.globalTransform));
      }
    }
    const rigidPassed =
      result.finalNcc >= ALIGNMENT_MIN_NCC && result.overlapRatio >= ALIGNMENT_MIN_OVERLAP;
    const useElastic = Boolean(
      elastic?.warp.accepted && (!rigidPassed || elastic.warp.ncc > result.finalNcc),
    );

    const { globalTransform, overlapRatio, polarityInverted } = result;
    let { warped, finalNcc } = result;
    if (elastic && useElastic) {
      warped = warpMovingComponents({
        moving: movingComp,
        width: workW,
        height: workH,
        angleDeg: 0,
        scale: 1,
        tx: 0,
        ty: 0,
        polaritySign: elastic.polarityInverted ? -1 : 1,
        elastic: elastic.warp,
      });
      finalNcc = elastic.warp.ncc;
    }

    const memberReport = memberReports[idx];
    memberReport.alignmentNcc = Math.round(finalNcc * 1000) / 1000;
    memberReport.polarityInverted = polarityInverted;
    memberReport.estimatedRotationDeg = globalTransform.angleDeg;
    memberReport.estimatedScale = globalTransform.scale;
    memberReport.estimatedTx = globalTransform.tx;
    memberReport.estimatedTy = globalTransform.ty;
    memberReport.overlapRatio = Math.round(overlapRatio * 1000) / 1000;
    memberReport.elasticWarp = useElastic;

    // Alignment Quality Gate (the user may override it per frame, within limits)
    if (!rigidPassed && !useElastic) {
      if (!movingMeta.forceIncluded || finalNcc < FORCE_MIN_NCC) {
        memberReport.status = 'excluded_alignment';
        continue;
      }
      forcedFrameUsed = true;
    }

    // Taken before local trust thins the confidence out
    const sign = (useElastic ? elastic!.polarityInverted : polarityInverted) ? -1 : 1;
    const map = extendMap(
      useElastic ? elastic!.warp : affineMap(rigidPrior(globalTransform), workW, workH),
      workW,
      workH,
      anchorRect.x,
      anchorRect.y,
      canvasW,
      canvasH,
    );
    const placed = warpToCanvas(movingComp, map, sign);
    // Inside the anchor photo the registered pixels stand as they were measured
    for (const key of ['norm', 'conf', 'glare', 'crease', 'orientVx', 'orientVy'] as const) {
      for (let y = 0; y < workH; y++) {
        placed[key].set(
          warped[key].subarray(y * workW, (y + 1) * workW),
          (anchorRect.y + y) * canvasW + anchorRect.x,
        );
      }
    }
    const bridgeSignal = ridgeSignal(placed.norm, placed.conf.slice(), placed.glare);
    addAlignedSource(idx, placed, finalNcc);
    // Only frames that passed on their own may serve as a stepping stone
    if (rigidPassed || useElastic) {
      chainable.push({ comp: movingComp, sign, map, signal: bridgeSignal });
    }
  }

  // Frames sharing too little area with the anchor are matched breadth-first against frames
  // already placed, so a chain of overlapping views adds up to one print
  const minPixels = ELASTIC_MIN_PATCHES * (2 * anchorComp.ridgeWavelengthPx) ** 2;
  let bridges = options.aligner || attempt.quick ? [] : chainable;
  for (let hop = 2; hop <= MAX_CHAIN_HOPS && bridges.length > 0; hop++) {
    const nextBridges: Bridge[] = [];
    for (const idx of activeIndices) {
      const memberReport = memberReports[idx];
      if (idx === anchorIdx || memberReport.status !== 'excluded_alignment') continue;
      const position = activeIndices.indexOf(idx) + 1;
      report('chain', position - 1, `Bild ${position} wird über andere Bilder ausgerichtet…`);
      let movingComp = extractedByIndex.get(idx)!;
      if (movingComp.width !== workW || movingComp.height !== workH) {
        movingComp = extract(frames[idx], { width: workW, height: workH });
      }
      for (const via of bridges) {
        const reference = {
          signal: ridgeSignal(via.comp.rawRidgeNorm, via.comp.preGaborConf, via.comp.glareMask, via.sign),
          ridgePeriodPx: via.comp.ridgeWavelengthPx,
        };
        let step = runElastic(movingComp, centroidPrior(movingComp, via.comp), false, reference);
        if (!step?.warp.accepted) step = runElastic(movingComp, ZERO_PRIOR, false, reference);
      if (!step?.warp.accepted) {
        for (const prior of minutiaePriors(movingComp, via.comp)) {
          step = runElastic(movingComp, prior, false, reference);
          if (step?.warp.accepted) break;
        }
      }
        if (!step?.warp.accepted) continue;
        const measured = composeMaps(via.map, step.warp, canvasW, canvasH, workW, workH);
        const sign = step.polarityInverted ? -1 : 1;
        const checked = warpToCanvas(movingComp, measured, sign);
        const signal = ridgeSignal(checked.norm, checked.conf, checked.glare);
        if (!signal.valid.includes(1)) continue;
        const { ncc, pixels } = ridgeCorrelation(canvasSignal, signal);
        // Enough shared area lets the anchor confirm or veto the chain; otherwise only the
        // match to the bridge frame vouches for it, which then has to be a confident one
        const checkable = pixels >= minPixels / 3;
        if (checkable ? ncc < ELASTIC_MIN_NCC : step.warp.ncc < ALIGNMENT_CONFIDENT_NCC) continue;
        const finalNcc = checkable ? ncc : step.warp.ncc;
        memberReport.alignmentNcc = Math.round(finalNcc * 1000) / 1000;
        memberReport.polarityInverted = step.polarityInverted;
        memberReport.elasticWarp = true;
        // Beyond the anchor's own ridges the bridge frame is what local trust is judged by
        const trustReference: RidgeSignal = {
          norm: canvasSignal.norm.slice(),
          valid: canvasSignal.valid.slice(),
        };
        for (let i = 0; i < canvasTotal; i++) {
          if (trustReference.valid[i] === 1 || via.signal.valid[i] !== 1) continue;
          trustReference.norm[i] = via.signal.norm[i];
          trustReference.valid[i] = 1;
        }
        // Past the matched patches the placement continues affinely; local trust filters it
        const map = extendMap(measured, canvasW, canvasH, 0, 0, canvasW, canvasH);
        const placed = warpToCanvas(movingComp, map, sign);
        const bridgeSignal = ridgeSignal(placed.norm, placed.conf.slice(), placed.glare);
        addAlignedSource(idx, placed, finalNcc, trustReference);
        nextBridges.push({ comp: movingComp, sign, map, signal: bridgeSignal });
        break;
      }
    }
    bridges = nextBridges;
  }

  // Step 5: Confidence-weighted fusion per pixel
  report('fuse', activeIndices.length, 'Bilder werden zusammengerechnet…');
  const fusedNorm = new Float32Array(canvasTotal);
  const fusedConf = new Float32Array(canvasTotal);
  const fusedOrientVx = new Float32Array(canvasTotal);
  const fusedOrientVy = new Float32Array(canvasTotal);
  const fusedCreaseMask = new Float32Array(canvasTotal);
  const residualUnreadableMask = new Uint8Array(canvasTotal);
  const sourceOwnerMap = new Uint8Array(canvasTotal).fill(255);

  const ownedPixelCounts = new Uint32Array(frames.length);
  let totalOwnedMaskPixels = 0;

  const numSources = alignedSources.length;

  for (let i = 0; i < canvasTotal; i++) {
    let sumW = 0;
    let normAcc = 0;
    let vxAcc = 0;
    let vyAcc = 0;
    let confWeightedAcc = 0;
    let maxWeightedConf = 0;
    let creaseAcc = 0;
    let bestW = -1;
    let bestFrameIdx = 255;

    for (let s = 0; s < numSources; s++) {
      const src = alignedSources[s];
      if (src.glare[i] === 1) continue;
      const c = src.conf[i];
      if (c <= 1e-4) continue;
      const creaseWeight = src.crease[i] > 0.35 ? 0.15 : 1.0;
      const w = src.alignWeight * c * creaseWeight;
      if (w <= 1e-5) continue;

      sumW += w;
      normAcc += w * src.norm[i];
      vxAcc += w * src.orientVx[i];
      vyAcc += w * src.orientVy[i];
      confWeightedAcc += w * c;
      creaseAcc += w * src.crease[i];

      const effConf = c * src.alignWeight;
      if (effConf > maxWeightedConf) {
        maxWeightedConf = effConf;
      }
      if (w > bestW) {
        bestW = w;
        bestFrameIdx = src.frameIndex;
      }
    }

    if (sumW <= 1e-4) {
      fusedNorm[i] = 0;
      fusedConf[i] = 0;
      fusedOrientVx[i] = 0;
      fusedOrientVy[i] = 0;
      fusedCreaseMask[i] = 0;
      residualUnreadableMask[i] = 1;
      sourceOwnerMap[i] = 255;
    } else {
      fusedNorm[i] = normAcc / sumW;
      fusedOrientVx[i] = vxAcc / sumW;
      fusedOrientVy[i] = vyAcc / sumW;
      const avgConf = confWeightedAcc / sumW;
      fusedConf[i] = Math.min(1, maxWeightedConf * 0.7 + avgConf * 0.3);
      fusedCreaseMask[i] = creaseAcc / sumW;
      residualUnreadableMask[i] = 0;
      sourceOwnerMap[i] = bestFrameIdx;
    }
  }

  // The canvas grows only by trusted ridges of other fingertips that join the anchor's
  const candidate = new Uint8Array(canvasTotal);
  for (let s = 1; s < numSources; s++) {
    const src = alignedSources[s];
    for (let i = 0; i < canvasTotal; i++) {
      if (src.shape[i] === 1 && src.conf[i] > 0 && fusedConf[i] >= READABLE_CONFIDENCE_THRESHOLD) {
        candidate[i] = 1;
      }
    }
  }
  const extension = connectedExtension(anchorShape, candidate, canvasW);
  const extendedPx = extension.reduce((sum, v) => sum + v, 0);
  // Slivers along the anchor's outline are no reason to change the picture
  const extended = extendedPx >= (4 * anchorComp.ridgeWavelengthPx) ** 2;
  if (!extended) extension.fill(0);

  const ownedInside = onCanvasPlane(anchorPrepared.insideMask);
  for (let i = 0; i < canvasTotal; i++) {
    const owner = sourceOwnerMap[i];
    if ((ownedInside[i] === 1 || extension[i] === 1) && owner < frames.length) {
      ownedPixelCounts[owner]++;
      totalOwnedMaskPixels++;
    }
  }

  for (let i = 0; i < frames.length; i++) {
    memberReports[i].contributedAreaPercent =
      totalOwnedMaskPixels > 0
        ? Math.round((ownedPixelCounts[i] / totalOwnedMaskPixels) * 100)
        : 0;
  }

  const fusedAdditionalCount = Math.max(0, alignedSources.length - 1);

  const buildBestSingleFallback = (): FusedSeriesResult => {
    const bestPrepared = buildMaskAndMaskedSignal(bestSingleComp);
    const fbTotal = bestSingleComp.width * bestSingleComp.height;
    const fbResidual = new Uint8Array(fbTotal);
    const fbOwnerMap = new Uint8Array(fbTotal).fill(255);
    for (let i = 0; i < fbTotal; i++) {
      if (bestPrepared.insideMask[i] !== 1) continue;
      if (bestSingleComp.glareMask[i] === 1 || bestSingleComp.preGaborConf[i] <= 1e-4) {
        fbResidual[i] = 1;
        fbOwnerMap[i] = 255;
      } else {
        fbOwnerMap[i] = bestSingleIdx;
      }
    }
    const fallbackMembers: FusionMemberReport[] = memberReports.map((m, idx) => ({
      ...m,
      contributedAreaPercent: idx === bestSingleIdx ? 100 : 0,
    }));
    const bestReadable = bestSingleComp.singleField.diagnostics.readablePercent;
    return {
      width: bestSingleComp.width,
      height: bestSingleComp.height,
      field: bestSingleComp.singleField,
      preGaborConfidence: bestSingleComp.preGaborConf,
      residualUnreadableMask: fbResidual,
      sourceOwnerMap: fbOwnerMap,
      anchorPhotoId: frames[bestSingleIdx].photoId,
      bestSingleReadablePercent: bestReadable,
      bestSinglePhotoId: frames[bestSingleIdx].photoId,
      bestSingleField: bestSingleComp.singleField,
      fusedReadablePercent: bestReadable,
      readableGainPercent: 0,
      residualClippedPercent: bestSingleComp.singleField.diagnostics.clippedPercent,
      fusionFallbackUsed: true,
      fusedAdditionalCount: 0,
      members: fallbackMembers,
    };
  };

  // Hard Non-Degradation Law #1: If NO additional angle passed alignment, return bestSingle 1:1 unmodified!
  if (fusedAdditionalCount === 0) {
    return buildBestSingleFallback();
  }

  // Step 6: ONE single Gabor pass on the fused normalized ridge field
  let rect = anchorRect;
  let outputMask: FingertipMask = anchorComp.mask;
  let silhouette = anchorComp.singleField.silhouetteMask;
  let counted = anchorComp.singleField.countedMask;
  if (extended) {
    const anchorSil = silhouette ? onCanvasPlane(silhouette) : null;
    const anchorCounted = counted ? onCanvasPlane(counted) : null;
    const canvasSil = new Float32Array(canvasTotal);
    const canvasCounted = new Uint8Array(canvasTotal);
    let minX = canvasW;
    let minY = canvasH;
    let maxX = 0;
    let maxY = 0;
    for (let i = 0; i < canvasTotal; i++) {
      if (anchorShape[i] !== 1 && extension[i] !== 1) continue;
      canvasSil[i] = extension[i] === 1 ? 1 : (anchorSil?.[i] ?? 1);
      canvasCounted[i] = extension[i] === 1 ? 1 : (anchorCounted?.[i] ?? 1);
      minX = Math.min(minX, i % canvasW);
      maxX = Math.max(maxX, i % canvasW);
      minY = Math.min(minY, Math.floor(i / canvasW));
      maxY = Math.max(maxY, Math.floor(i / canvasW));
    }
    // Margin for the Gabor kernel; the anchor photo always stays complete
    const margin = 24;
    const left = Math.max(0, Math.min(anchorRect.x, minX - margin));
    const top = Math.max(0, Math.min(anchorRect.y, minY - margin));
    const right = Math.min(canvasW, Math.max(anchorRect.x + workW, maxX + margin + 1));
    const bottom = Math.min(canvasH, Math.max(anchorRect.y + workH, maxY + margin + 1));
    rect = { x: left, y: top, width: right - left, height: bottom - top };
    silhouette = cropPlane(canvasSil, canvasW, rect);
    counted = cropPlane(canvasCounted, canvasW, rect);
    // Wide enough to enclose everything, so the silhouette alone outlines the print
    outputMask = {
      ...anchorComp.mask,
      cx: ((minX + maxX) / 2 - left) / rect.width,
      cy: ((minY + maxY) / 2 - top) / rect.height,
      rx: ((maxX - minX) / 2 / rect.width) * 1.6,
      ry: ((maxY - minY) / 2 / rect.height) * 1.6,
      angleDeg: 0,
    };
  }
  const crop = <T extends Float32Array | Uint8Array>(plane: T) => cropPlane(plane, canvasW, rect);
  const outputConf = crop(fusedConf);
  const outputResidual = crop(residualUnreadableMask);
  const outputOwner = crop(sourceOwnerMap);
  const fusedField = finalizeRidgeFieldFromFusedNorm({
    fusedNorm: crop(fusedNorm),
    fusedPreGaborConfidence: outputConf,
    fusedOrientVx: crop(fusedOrientVx),
    fusedOrientVy: crop(fusedOrientVy),
    residualUnreadableMask: outputResidual,
    fusedCreaseMask: crop(fusedCreaseMask),
    width: rect.width,
    height: rect.height,
    mask: outputMask,
    selectedChannel: anchorComp.selectedChannel,
    fallbackWavelengthPx: anchorComp.ridgeWavelengthPx,
    inkpadMode: options.inkpadMode ?? false,
    silhouetteMask: silhouette,
    countedMask: counted,
    fingerWidthPx: anchorComp.singleField.fingerWidthPx,
    fingerAxisDeg: anchorComp.singleField.fingerAxisDeg,
  });
  // The photo keeps its own mask; the enlarged one only describes the canvas
  if (extended) fusedField.sourceMask = anchorComp.mask;

  const fusedReadablePercent = fusedField.diagnostics.readablePercent;

  // Hard Non-Degradation Law #2: a merge measurably worse than the best single frame is discarded
  if (fusedReadablePercent < bestSingleReadablePercent - FUSION_READABLE_TOLERANCE && !forcedFrameUsed) {
    return buildBestSingleFallback();
  }

  const readableGainPercent = Math.max(0, fusedReadablePercent - bestSingleReadablePercent);

  return {
    width: rect.width,
    height: rect.height,
    field: fusedField,
    preGaborConfidence: outputConf,
    residualUnreadableMask: outputResidual,
    sourceOwnerMap: outputOwner,
    anchorFrame: extended
      ? { x: anchorRect.x - rect.x, y: anchorRect.y - rect.y, width: workW, height: workH }
      : undefined,
    anchorPhotoId: frames[anchorIdx].photoId,
    bestSingleReadablePercent,
    bestSinglePhotoId: frames[bestSingleIdx].photoId,
    bestSingleField: bestSingleComp.singleField,
    fusedReadablePercent,
    readableGainPercent,
    residualClippedPercent: fusedField.diagnostics.clippedPercent,
    fusionFallbackUsed: false,
    fusedAdditionalCount,
    members: memberReports,
  };
}

/**
 * Distinct calm palette for the Office "Quellen-Karte" overlay showing which
 * angle contributed each fingertip zone, while highlighting residual blind zones in crimson red.
 */
export const SOURCE_OWNER_PALETTE: ReadonlyArray<[number, number, number]> = [
  [58, 125, 96],   // Index 0 (Basis): Atelier Sage
  [52, 130, 198],  // Index 1 (Links): Calm Slate Blue
  [147, 94, 186],  // Index 2 (Rechts): Muted Plum
  [204, 146, 48],  // Index 3 (Licht 90°): Warm Ochre Gold
  [45, 152, 160],  // Fallback 4+: Teal
];

export function renderSourceOwnerOverlayRgba(fused: FusedSeriesResult): Uint8ClampedArray {
  const { width, height, sourceOwnerMap, residualUnreadableMask, field } = fused;
  const { mask } = field;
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
      if (rxLoc * rxLoc + ryLoc * ryLoc > 1.0) continue;

      const idx = row + x;
      if (field.sourceMask && field.silhouetteMask![idx] <= 0.04) continue;
      const p = idx * 4;
      const owner = sourceOwnerMap[idx];

      if (residualUnreadableMask[idx] === 1 || owner === 255) {
        out[p] = 220;
        out[p + 1] = 38;
        out[p + 2] = 38;
        out[p + 3] = 155;
      } else {
        const rgb = SOURCE_OWNER_PALETTE[owner % SOURCE_OWNER_PALETTE.length];
        out[p] = rgb[0];
        out[p + 1] = rgb[1];
        out[p + 2] = rgb[2];
        out[p + 3] = 115;
      }
    }
  }

  return out;
}
