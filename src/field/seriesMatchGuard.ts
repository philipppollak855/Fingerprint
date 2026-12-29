import type { SeriesRole } from './types';

/**
 * Pure, DOM-free Live Series Match Guard, Relative View-Change Detector & Post-Shutter Sanity Check
 * -------------------------------------------------------------------------------------------------
 * 1. Extracts fingertip geometry, directed base->apex axis, illumination profile (L/R bias & glare
 *    centroid), and a guaranteed >= 24-point normalized target contour (with clean elliptical fallback).
 * 2. Evaluates realistic freehand parallax bounds (scale 0.72..1.38, center <= 0.22, axis <= 25°/28°)
 *    with specific single-cause German hints and zero false-negative blocking.
 * 3. Detects relative view changes caused by EITHER tilting/rotating the phone OR tilting/rotating
 *    the finger, while protecting against duplicate shots and co-rotated 90° phone+finger moves.
 * 4. Keeps post-shutter compatibility strictly non-destructive: manual shutter is ALWAYS accepted,
 *    and auto-shots are only rejected when genuinely unsharp or empty (no 128x160 Nyquist-broken NCC).
 */

export interface SeriesContourPoint {
  /** Normalized X coordinate in [0..1] */
  x: number;
  /** Normalized Y coordinate in [0..1] */
  y: number;
}

export interface SeriesReferenceGeometry {
  /** Fingertip pad width normalized to frame width [0..1] */
  fingerWidthNorm: number;
  /** Measured papillary ridge period in pixels (0 if unavailable) */
  medianLagPx: number;
  /** Normalized fingertip pad centroid X [0..1] */
  centerX: number;
  /** Normalized fingertip pad centroid Y [0..1] */
  centerY: number;
  /** Undirected longitudinal finger axis in degrees (-90..90; 0 = upright vertical) */
  axisAngleDeg: number;
  /** Directed vector angle from finger base to fingertip apex in [-180..+180] (0° = apex straight up) */
  directedAxisDeg: number;
  /** True when base-vs-apex polarity was determined unambiguously */
  directedAxisConfident: boolean;
  /** Mean luma right half minus left half relative to finger axis (inside eroded fingertip pad) */
  leftRightLumaBias: number;
  /** Normalized horizontal glare centroid [-0.5..+0.5] across fingertip width, or null if no glare */
  glareCenterX: number | null;
  /** 28–36 ordered perimeter points in normalized [0..1] coordinates (never empty — elliptical fallback guaranteed) */
  contourPoints: SeriesContourPoint[];
  /** True when contourPoints came from the fallback fingertip ellipse */
  usedFallbackContour: boolean;
  /** Fraction of frame area occupied by the detected fingertip pad */
  areaFraction: number;
  /** Mean high-frequency texture energy inside frame (used to detect completely empty frames) */
  meanTextureEnergy: number;
  /** True when a valid, well-bounded fingertip silhouette was extracted */
  valid: boolean;
}

export type SeriesMatchBlocker =
  | 'too_close_for_series'
  | 'too_far_for_series'
  | 'off_center_for_series'
  | 'rotated_for_series';

export interface SeriesFrameMatchResult {
  matchOk: boolean;
  scaleRatio: number;
  centerDelta: number;
  axisDeltaDeg: number;
  blocker: SeriesMatchBlocker | null;
  hint: string | null;
}

export interface RelativeViewChangeParams {
  role: SeriesRole;
  ref: SeriesReferenceGeometry | null;
  live: SeriesReferenceGeometry | null;
  gyroRollDeltaDeg: number;
  gyroYawDeltaDeg: number;
  gyroAvailable: boolean;
  /** Fraction [0..1] of Shot 1's initial glare cells that are currently glare-free */
  glareClearedRatio: number;
}

export interface RelativeViewChangeResult {
  viewChangeOk: boolean;
  /** Combined normalized progress [0..1] = max(gyroProgress, fingerShiftProgress) */
  viewChangeProgress: number;
  cameraTiltedOk: boolean;
  fingerTiltedOk: boolean;
  /** Visual finger rotation delta in degrees relative to Shot 1 (when measurable) */
  visualRotDeltaDeg: number | null;
  /** True in torch_rot90 if phone rotated ~90° but finger in image co-rotated (< 35° delta) */
  coRotatedWarning: boolean;
  hint: string | null;
}

export interface SeriesShotCompatibilityResult {
  compatible: boolean;
  scaleRatio: number;
  centerDelta: number;
  axisDeltaDeg: number;
  reason: 'ok' | 'not_sharp' | 'empty_frame';
  feedbackText: string | null;
  /** Optional non-blocking hint (e.g. when manual shutter was tapped with large scale shift) */
  warningHint: string | null;
}

export const SERIES_REJECT_FEEDBACK =
  'Aufnahme war unscharf oder leer – bitte Finger kurz ruhig im Oval halten.';

export const SERIES_SCALE_MIN = 0.72;
export const SERIES_SCALE_MAX = 1.38;
export const SERIES_CENTER_DELTA_MAX = 0.22;
export const SERIES_AXIS_DELTA_TILT_MAX_DEG = 25;
export const SERIES_AXIS_DELTA_ROT90_MAX_DEG = 28;

export const TILT_GYRO_MIN_ABS_DEG = 8;
export const TILT_GYRO_MAX_ABS_DEG = 24;
export const FINGER_TILT_MIN_GLARE_CLEARED = 0.25;
export const FINGER_TILT_MIN_LUMA_BIAS_DELTA = 6.5;
export const FINGER_TILT_MIN_GLARE_SHIFT_X = 0.08;

export const ROT90_MIN_ABS_DEG = 65;
export const ROT90_MAX_ABS_DEG = 115;
export const ROT90_COROTATION_MAX_DEG = 35;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Smallest absolute angular difference between two undirected axes (mod 180°).
 * Result is always in [0..90].
 */
export function angularAxisDiffDeg(aDeg: number, bDeg: number): number {
  let d = (((aDeg - bDeg) % 180) + 180) % 180;
  if (d > 90) d = 180 - d;
  return Math.abs(d);
}

/**
 * Shortest signed angular difference between two directed angles in [-180..+180].
 */
export function shortestDirectedAngleDiffDeg(aDeg: number, bDeg: number): number {
  if (!Number.isFinite(aDeg) || !Number.isFinite(bDeg)) return 0;
  let d = ((aDeg - bDeg + 540) % 360) - 180;
  if (d === -180) d = 180;
  return Math.round(d * 10) / 10;
}

/**
 * Generates a guaranteed clean, smooth fingertip ellipse contour in normalized [0..1] coords
 * so the target outline in the viewfinder is NEVER missing or invisible.
 */
export function buildFallbackEllipseContour(
  cx = 0.5,
  cy = 0.52,
  rx = 0.28,
  ry = 0.36,
  angleDeg = 0,
  numPoints = 32,
): SeriesContourPoint[] {
  const safeCx = clamp(Number.isFinite(cx) ? cx : 0.5, 0.22, 0.78);
  const safeCy = clamp(Number.isFinite(cy) ? cy : 0.52, 0.24, 0.78);
  const safeRx = clamp(Number.isFinite(rx) ? rx : 0.28, 0.16, 0.42);
  const safeRy = clamp(Number.isFinite(ry) ? ry : 0.36, 0.22, 0.44);
  const rad = ((Number.isFinite(angleDeg) ? angleDeg : 0) * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const pts: SeriesContourPoint[] = [];
  for (let i = 0; i < numPoints; i++) {
    const theta = (i / numPoints) * Math.PI * 2;
    const lx = Math.cos(theta) * safeRx;
    const ly = Math.sin(theta) * safeRy;
    const nx = clamp(safeCx + lx * cosA - ly * sinA, 0.04, 0.96);
    const ny = clamp(safeCy + lx * sinA + ly * cosA, 0.04, 0.96);
    pts.push({
      x: Math.round(nx * 1000) / 1000,
      y: Math.round(ny * 1000) / 1000,
    });
  }
  return pts;
}

interface WorkingFrame {
  width: number;
  height: number;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  gray: Float32Array;
}

function downsampleRgbaToWorking(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  maxW: number,
  maxH: number,
): WorkingFrame {
  const scale = Math.min(1, maxW / Math.max(1, srcW), maxH / Math.max(1, srcH));
  const width = Math.max(24, Math.round(srcW * scale));
  const height = Math.max(24, Math.round(srcH * scale));
  const total = width * height;
  const r = new Float32Array(total);
  const g = new Float32Array(total);
  const b = new Float32Array(total);
  const gray = new Float32Array(total);

  const stepX = srcW / width;
  const stepY = srcH / height;

  for (let y = 0; y < height; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y + 0.5) * stepY));
    const srcRow = sy * srcW;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x + 0.5) * stepX));
      const p = (srcRow + sx) * 4;
      const rv = rgba[p];
      const gv = rgba[p + 1];
      const bv = rgba[p + 2];
      const idx = dstRow + x;
      r[idx] = rv;
      g[idx] = gv;
      b[idx] = bv;
      gray[idx] = 0.299 * rv + 0.587 * gv + 0.114 * bv;
    }
  }

  return { width, height, r, g, b, gray };
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function erodeBinaryMask(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = radius; y < h - radius; y++) {
    const row = y * w;
    for (let x = radius; x < w - radius; x++) {
      if (src[row + x] !== 1) continue;
      let ok = true;
      for (let dy = -radius; dy <= radius && ok; dy++) {
        const sRow = (y + dy) * w;
        for (let dx = -radius; dx <= radius; dx++) {
          if (src[sRow + x + dx] !== 1) {
            ok = false;
            break;
          }
        }
      }
      if (ok) out[row + x] = 1;
    }
  }
  return out;
}

interface SegmentedPad {
  mask: Uint8Array;
  area: number;
  cx: number;
  cy: number;
  axisAngleDeg: number;
  directedAxisDeg: number;
  directedAxisConfident: boolean;
  widthPx: number;
  leftRightLumaBias: number;
  glareCenterX: number | null;
  meanTextureEnergy: number;
}

/**
 * Extracts a fast, background-agnostic binary silhouette mask for the fingertip pad
 * plus directed base->apex axis and eroded interior illumination profile (L/R bias & glare centroid).
 */
function segmentFingertipPadMask(wf: WorkingFrame): SegmentedPad {
  const { width, height, r, g, b, gray } = wf;
  const total = width * height;

  // 1. Sample border swatches (top, left, right margins) to characterize background
  const marginX = Math.max(3, Math.round(width * 0.08));
  const marginY = Math.max(3, Math.round(height * 0.08));
  const bgR: number[] = [];
  const bgG: number[] = [];
  const bgB: number[] = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (y < marginY || x < marginX || x >= width - marginX) {
        const idx = y * width + x;
        bgR.push(r[idx]);
        bgG.push(g[idx]);
        bgB.push(b[idx]);
      }
    }
  }
  const medR = medianOf(bgR);
  const medG = medianOf(bgG);
  const medB = medianOf(bgB);

  const bgDists: number[] = [];
  for (let i = 0; i < bgR.length; i++) {
    bgDists.push(Math.hypot(bgR[i] - medR, bgG[i] - medG, bgB[i] - medB));
  }
  const bgSpread = Math.max(10, medianOf(bgDists) * 1.9);

  // 2. Compute local high-frequency texture (ridge/gradient energy)
  const tex = new Float32Array(total);
  let texSumAll = 0;
  let texCountAll = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const gx = gray[idx + 1] - gray[idx - 1];
      const gy = gray[idx + width] - gray[idx - width];
      const lap = Math.abs(
        4 * gray[idx] - gray[idx - 1] - gray[idx + 1] - gray[idx - width] - gray[idx + width],
      );
      const tVal = Math.hypot(gx, gy) * 0.5 + lap * 0.35;
      tex[idx] = tVal;
      texSumAll += tVal;
      texCountAll++;
    }
  }
  const meanTextureEnergy = texCountAll > 0 ? texSumAll / texCountAll : 0;

  const smoothTex = new Float32Array(total);
  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      let sum = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const sRow = (y + dy) * width;
        for (let dx = -2; dx <= 2; dx++) {
          sum += tex[sRow + x + dx];
        }
      }
      smoothTex[row + x] = sum / 25;
    }
  }

  const bgTexSamples: number[] = [];
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      if (y < marginY + 2 || x < marginX + 2 || x >= width - marginX - 2) {
        bgTexSamples.push(smoothTex[y * width + x]);
      }
    }
  }
  const bgTexBase = medianOf(bgTexSamples);

  // 3. Foreground probability combining border contrast + texture excess + gentle center prior
  const fg = new Uint8Array(total);
  const scores = new Float32Array(total);
  let maxScore = 0;

  for (let y = 1; y < height - 1; y++) {
    const ny = (y / height - 0.5) / 0.48;
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const nx = (x / width - 0.5) / 0.48;
      const idx = row + x;
      const cDist = Math.hypot(r[idx] - medR, g[idx] - medG, b[idx] - medB);
      const colorScore = clamp((cDist - bgSpread * 0.65) / Math.max(18, bgSpread * 1.4), 0, 1);
      const texScore = clamp((smoothTex[idx] - bgTexBase * 1.15) / 14, 0, 1);

      const radial = nx * nx + ny * ny;
      const centerBias = radial < 1.8 ? 1.0 : Math.max(0.25, 1.0 - (radial - 1.8) * 0.45);

      const combined =
        (colorScore * 0.68 + texScore * 0.44 + colorScore * texScore * 0.25) * centerBias;
      scores[idx] = combined;
      if (combined > maxScore) maxScore = combined;
    }
  }

  const thresh = Math.max(0.24, Math.min(0.46, maxScore * 0.36));
  for (let i = 0; i < total; i++) {
    if (scores[i] >= thresh) fg[i] = 1;
  }

  // 4. Keep largest connected component near the central region
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let bestPixels: number[] = [];
  let bestScoreSum = -1;

  for (let i = 0; i < total; i++) {
    if (fg[i] !== 1 || visited[i] === 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;
    const comp: number[] = [];
    let sumX = 0;
    let sumY = 0;

    while (head < tail) {
      const curr = queue[head++];
      comp.push(curr);
      const px = curr % width;
      const py = Math.floor(curr / width);
      sumX += px;
      sumY += py;

      if (px > 0 && fg[curr - 1] === 1 && visited[curr - 1] === 0) {
        visited[curr - 1] = 1;
        queue[tail++] = curr - 1;
      }
      if (px + 1 < width && fg[curr + 1] === 1 && visited[curr + 1] === 0) {
        visited[curr + 1] = 1;
        queue[tail++] = curr + 1;
      }
      if (py > 0 && fg[curr - width] === 1 && visited[curr - width] === 0) {
        visited[curr - width] = 1;
        queue[tail++] = curr - width;
      }
      if (py + 1 < height && fg[curr + width] === 1 && visited[curr + width] === 0) {
        visited[curr + width] = 1;
        queue[tail++] = curr + width;
      }
    }

    if (comp.length < Math.max(16, Math.round(total * 0.02))) continue;
    const meanX = sumX / comp.length / width;
    const meanY = sumY / comp.length / height;
    const distFromCenter = Math.hypot(meanX - 0.5, meanY - 0.5);
    const weight = comp.length * Math.max(0.2, 1.15 - distFromCenter * 1.1);
    if (weight > bestScoreSum) {
      bestScoreSum = weight;
      bestPixels = comp;
    }
  }

  const mask = new Uint8Array(total);
  if (bestPixels.length === 0) {
    // Still compute fallback illumination bias in the central oval so finger tilt can be sensed
    const { leftRightLumaBias, glareCenterX } = computeInteriorIlluminationProfile(
      wf,
      null,
      width * 0.5,
      height * 0.5,
      0,
      -1,
      width * 0.52,
    );
    return {
      mask,
      area: 0,
      cx: width * 0.5,
      cy: height * 0.5,
      axisAngleDeg: 0,
      directedAxisDeg: 0,
      directedAxisConfident: false,
      widthPx: 0,
      leftRightLumaBias,
      glareCenterX,
      meanTextureEnergy,
    };
  }

  for (let i = 0; i < bestPixels.length; i++) {
    mask[bestPixels[i]] = 1;
  }

  // 5. Compute moments for principal longitudinal axis
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < bestPixels.length; i++) {
    const idx = bestPixels[i];
    sumX += idx % width;
    sumY += Math.floor(idx / width);
  }
  const rawCx = sumX / bestPixels.length;
  const rawCy = sumY / bestPixels.length;

  let mxx = 0;
  let myy = 0;
  let mxy = 0;
  for (let i = 0; i < bestPixels.length; i++) {
    const idx = bestPixels[i];
    const dx = (idx % width) - rawCx;
    const dy = Math.floor(idx / width) - rawCy;
    mxx += dx * dx;
    myy += dy * dy;
    mxy += dx * dy;
  }

  const majorRad = 0.5 * Math.atan2(2 * mxy, mxx - myy);
  let ux = Math.cos(majorRad);
  let uy = Math.sin(majorRad);
  if (uy > 0.25 || (Math.abs(uy) <= 0.25 && ux < 0)) {
    ux = -ux;
    uy = -uy;
  }
  let vx = -uy;
  let vy = ux;

  // Determine directed base->apex orientation by comparing the two longitudinal ends:
  // the finger base touches the image border more and/or is wider than the rounded apex.
  const projArr = new Float32Array(bestPixels.length);
  const acrossArr = new Float32Array(bestPixels.length);
  let minProj = Infinity;
  let maxProj = -Infinity;
  for (let i = 0; i < bestPixels.length; i++) {
    const idx = bestPixels[i];
    const dx = (idx % width) - rawCx;
    const dy = Math.floor(idx / width) - rawCy;
    const pVal = dx * ux + dy * uy;
    const aVal = dx * vx + dy * vy;
    projArr[i] = pVal;
    acrossArr[i] = aVal;
    if (pVal < minProj) minProj = pVal;
    if (pVal > maxProj) maxProj = pVal;
  }
  const spanProj = Math.max(1, maxProj - minProj);

  let posBorderHits = 0;
  let negBorderHits = 0;
  const posEndAcross: number[] = [];
  const negEndAcross: number[] = [];

  for (let i = 0; i < bestPixels.length; i++) {
    const idx = bestPixels[i];
    const px = idx % width;
    const py = Math.floor(idx / width);
    const rel = (projArr[i] - minProj) / spanProj; // 0 = neg end, 1 = pos end
    const nearBorder = px <= 2 || px >= width - 3 || py <= 2 || py >= height - 3;
    if (rel >= 0.82) {
      posEndAcross.push(acrossArr[i]);
      if (nearBorder) posBorderHits++;
    } else if (rel <= 0.18) {
      negEndAcross.push(acrossArr[i]);
      if (nearBorder) negBorderHits++;
    }
  }

  const measureSpan = (vals: number[]): number => {
    if (vals.length < 4) return 0;
    vals.sort((a, b) => a - b);
    const p10 = vals[Math.floor(vals.length * 0.1)];
    const p90 = vals[Math.floor(vals.length * 0.9)];
    return Math.max(0, p90 - p10);
  };
  const posWidth = measureSpan(posEndAcross);
  const negWidth = measureSpan(negEndAcross);

  let directedAxisConfident = false;
  // Positive end (ux, uy) is the apex if it has fewer border touches or is narrower than neg end
  if (Math.abs(negBorderHits - posBorderHits) >= 3) {
    directedAxisConfident = true;
    if (posBorderHits > negBorderHits) {
      ux = -ux;
      uy = -uy;
      vx = -uy;
      vy = ux;
    }
  } else if (posWidth > 1 && negWidth > 1) {
    const ratio = posWidth / negWidth;
    if (ratio <= 0.88) {
      directedAxisConfident = true;
    } else if (ratio >= 1.14) {
      directedAxisConfident = true;
      ux = -ux;
      uy = -uy;
      vx = -uy;
      vy = ux;
    }
  }

  // Recompute along (distance downward from apex) & across with finalized directed (ux, uy)
  let minAlong = Infinity;
  let maxAlong = -Infinity;
  const alongArr = new Float32Array(bestPixels.length);
  for (let i = 0; i < bestPixels.length; i++) {
    const idx = bestPixels[i];
    const dx = (idx % width) - rawCx;
    const dy = Math.floor(idx / width) - rawCy;
    const along = -(dx * ux + dy * uy);
    alongArr[i] = along;
    acrossArr[i] = dx * vx + dy * vy;
    if (along < minAlong) minAlong = along;
    if (along > maxAlong) maxAlong = along;
  }

  const spanAlong = Math.max(1, maxAlong - minAlong);
  const upperAcross: number[] = [];
  for (let i = 0; i < bestPixels.length; i++) {
    const rel = (alongArr[i] - minAlong) / spanAlong;
    if (rel >= 0.15 && rel <= 0.58) {
      upperAcross.push(acrossArr[i]);
    }
  }
  upperAcross.sort((a, b) => a - b);
  let widthPx = 0;
  if (upperAcross.length >= 6) {
    const p05 = upperAcross[Math.floor(upperAcross.length * 0.05)];
    const p95 = upperAcross[Math.floor(upperAcross.length * 0.95)];
    widthPx = Math.max(1, p95 - p05);
  } else {
    widthPx = Math.sqrt(bestPixels.length) * 0.85;
  }

  // Trim lower phalanx if finger extends beyond 1.32 × widthPx below apex
  const maxPadAlong = minAlong + widthPx * 1.32;
  let padSumX = 0;
  let padSumY = 0;
  let padCount = 0;
  if (maxAlong > maxPadAlong + 2) {
    mask.fill(0);
    for (let i = 0; i < bestPixels.length; i++) {
      if (alongArr[i] <= maxPadAlong) {
        const idx = bestPixels[i];
        mask[idx] = 1;
        padSumX += idx % width;
        padSumY += Math.floor(idx / width);
        padCount++;
      }
    }
  } else {
    padSumX = sumX;
    padSumY = sumY;
    padCount = bestPixels.length;
  }

  const cx = padCount > 0 ? padSumX / padCount : rawCx;
  const cy = padCount > 0 ? padSumY / padCount : rawCy;

  // Directed axis angle: 0° = apex straight up (ux=0, uy=-1), +90° = apex right, -90° = apex left, ±180° = down
  const directedAxisDeg = (Math.atan2(ux, -uy) * 180) / Math.PI;
  let axisAngleDeg = directedAxisDeg;
  if (axisAngleDeg > 90) axisAngleDeg -= 180;
  if (axisAngleDeg < -90) axisAngleDeg += 180;

  // Compact illumination profile inside inward-eroded fingertip pad
  const { leftRightLumaBias, glareCenterX } = computeInteriorIlluminationProfile(
    wf,
    mask,
    cx,
    cy,
    ux,
    uy,
    widthPx,
  );

  return {
    mask,
    area: padCount,
    cx,
    cy,
    axisAngleDeg,
    directedAxisDeg,
    directedAxisConfident,
    widthPx,
    leftRightLumaBias,
    glareCenterX,
    meanTextureEnergy,
  };
}

function computeInteriorIlluminationProfile(
  wf: WorkingFrame,
  mask: Uint8Array | null,
  cx: number,
  cy: number,
  ux: number,
  uy: number,
  widthPx: number,
): { leftRightLumaBias: number; glareCenterX: number | null } {
  const { width, height, r, g, b, gray } = wf;
  const vx = -uy;
  const vy = ux;
  const safeW = Math.max(8, widthPx);

  let interior: Uint8Array | null = null;
  if (mask) {
    const eroded3 = erodeBinaryMask(mask, width, height, 3);
    let count3 = 0;
    for (let i = 0; i < eroded3.length; i++) if (eroded3[i] === 1) count3++;
    interior = count3 >= 24 ? eroded3 : erodeBinaryMask(mask, width, height, 1);
  }

  let leftSum = 0;
  let leftCount = 0;
  let rightSum = 0;
  let rightCount = 0;
  let glareSumX = 0;
  let glareCount = 0;

  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      const idx = row + x;
      if (interior) {
        if (interior[idx] !== 1) continue;
      } else {
        const nx = (x - width * 0.5) / (width * 0.32);
        const ny = (y - height * 0.5) / (height * 0.36);
        if (nx * nx + ny * ny > 1) continue;
      }

      const dx = x - cx;
      const dy = y - cy;
      const across = dx * vx + dy * vy;
      const luma = gray[idx];
      if (across >= 0) {
        rightSum += luma;
        rightCount++;
      } else {
        leftSum += luma;
        leftCount++;
      }

      if (luma >= 236 || (r[idx] >= 244 && g[idx] >= 240 && b[idx] >= 238)) {
        glareSumX += clamp(across / safeW, -0.5, 0.5);
        glareCount++;
      }
    }
  }

  const leftMean = leftCount > 0 ? leftSum / leftCount : 0;
  const rightMean = rightCount > 0 ? rightSum / rightCount : 0;
  const leftRightLumaBias =
    leftCount >= 6 && rightCount >= 6
      ? Math.round((rightMean - leftMean) * 10) / 10
      : 0;
  const glareCenterX =
    glareCount >= 6 ? Math.round((glareSumX / glareCount) * 1000) / 1000 : null;

  return { leftRightLumaBias, glareCenterX };
}

/**
 * Samples 32 ordered perimeter points around the fingertip pad centroid in normalized [0..1] coords.
 */
function traceNormalizedContour(
  mask: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  numPoints = 32,
): SeriesContourPoint[] {
  const maxRad = Math.hypot(width, height) * 0.6;
  const radii = new Float32Array(numPoints);

  for (let i = 0; i < numPoints; i++) {
    const theta = (i / numPoints) * Math.PI * 2;
    const dx = Math.cos(theta);
    const dy = Math.sin(theta);
    let lastInside = 0;

    for (let r = 1; r <= maxRad; r += 0.8) {
      const px = Math.round(cx + dx * r);
      const py = Math.round(cy + dy * r);
      if (px < 0 || px >= width || py < 0 || py >= height) break;
      if (mask[py * width + px] === 1) {
        lastInside = r;
      }
    }
    radii[i] = lastInside;
  }

  for (let i = 0; i < numPoints; i++) {
    if (radii[i] <= 0.5) {
      const prev = radii[(i - 1 + numPoints) % numPoints];
      const next = radii[(i + 1) % numPoints];
      radii[i] = Math.max(2, (prev + next) * 0.5);
    }
  }

  const points: SeriesContourPoint[] = [];
  for (let i = 0; i < numPoints; i++) {
    const prev = radii[(i - 1 + numPoints) % numPoints];
    const curr = radii[i];
    const next = radii[(i + 1) % numPoints];
    const smoothR = prev * 0.25 + curr * 0.5 + next * 0.25;
    const theta = (i / numPoints) * Math.PI * 2;
    const nx = clamp((cx + Math.cos(theta) * smoothR) / width, 0.02, 0.98);
    const ny = clamp((cy + Math.sin(theta) * smoothR) / height, 0.02, 0.98);
    points.push({
      x: Math.round(nx * 1000) / 1000,
      y: Math.round(ny * 1000) / 1000,
    });
  }
  return points;
}

/**
 * Extracts normalized reference geometry, directed base->apex axis, illumination profile,
 * and a guaranteed 32-point perimeter contour (with elliptical fallback) from an RGBA frame.
 */
export function extractSeriesReferenceGeometry(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  medianLagPx = 0,
): SeriesReferenceGeometry {
  if (!rgba || rgba.length < width * height * 4 || width < 16 || height < 16) {
    return {
      fingerWidthNorm: 0.56,
      medianLagPx: 0,
      centerX: 0.5,
      centerY: 0.52,
      axisAngleDeg: 0,
      directedAxisDeg: 0,
      directedAxisConfident: false,
      leftRightLumaBias: 0,
      glareCenterX: null,
      contourPoints: buildFallbackEllipseContour(),
      usedFallbackContour: true,
      areaFraction: 0,
      meanTextureEnergy: 0,
      valid: false,
    };
  }

  const wf = downsampleRgbaToWorking(rgba, width, height, 96, 120);
  const seg = segmentFingertipPadMask(wf);
  const total = wf.width * wf.height;
  const areaFraction = seg.area / Math.max(1, total);
  const fingerWidthNorm = seg.widthPx / Math.max(1, wf.width);
  const centerX = seg.cx / Math.max(1, wf.width);
  const centerY = seg.cy / Math.max(1, wf.height);

  const valid =
    areaFraction >= 0.04 &&
    areaFraction <= 0.92 &&
    fingerWidthNorm >= 0.14 &&
    fingerWidthNorm <= 0.96;

  let contourPoints = valid
    ? traceNormalizedContour(seg.mask, wf.width, wf.height, seg.cx, seg.cy, 32)
    : [];
  let usedFallbackContour = false;

  let finalCenterX = valid ? centerX : 0.5;
  let finalCenterY = valid ? centerY : 0.52;

  // Verify contour bounding span is reasonable; otherwise synthesize clean fallback fingertip ellipse
  if (contourPoints.length >= 8) {
    let minX = 1;
    let maxX = 0;
    let minY = 1;
    let maxY = 0;
    for (const pt of contourPoints) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    if (spanX < 0.16 || spanY < 0.18 || (spanX > 0.92 && spanY > 0.92)) {
      finalCenterX = valid ? clamp(centerX, 0.28, 0.72) : 0.5;
      finalCenterY = valid ? clamp(centerY, 0.28, 0.72) : 0.52;
      contourPoints = buildFallbackEllipseContour(
        finalCenterX,
        finalCenterY,
        valid ? clamp(fingerWidthNorm * 0.5, 0.2, 0.36) : 0.28,
        valid ? clamp(fingerWidthNorm * 0.64, 0.26, 0.42) : 0.36,
        valid ? seg.axisAngleDeg : 0,
      );
      usedFallbackContour = true;
    }
  } else {
    finalCenterX = 0.5;
    finalCenterY = 0.52;
    contourPoints = buildFallbackEllipseContour(0.5, 0.52, 0.28, 0.36, 0);
    usedFallbackContour = true;
  }

  return {
    fingerWidthNorm: Math.round(fingerWidthNorm * 1000) / 1000,
    medianLagPx:
      Number.isFinite(medianLagPx) && medianLagPx > 0 ? Math.round(medianLagPx * 10) / 10 : 0,
    centerX: Math.round(finalCenterX * 1000) / 1000,
    centerY: Math.round(finalCenterY * 1000) / 1000,
    axisAngleDeg: Math.round(seg.axisAngleDeg * 10) / 10,
    directedAxisDeg: Math.round(seg.directedAxisDeg * 10) / 10,
    directedAxisConfident: seg.directedAxisConfident,
    leftRightLumaBias: seg.leftRightLumaBias,
    glareCenterX: seg.glareCenterX,
    contourPoints,
    usedFallbackContour,
    areaFraction: Math.round(areaFraction * 1000) / 1000,
    meanTextureEnergy: Math.round(seg.meanTextureEnergy * 100) / 100,
    valid,
  };
}

/**
 * Evaluates live geometric compatibility of the current preview frame against Shot 1's
 * reference geometry using realistic freehand parallax tolerances (0.72..1.38 scale,
 * <= 0.22 center delta, <= 25° tilt / 28° rot90 axis delta).
 * Never false-negative blocks when a live frame's silhouette is briefly uncertain.
 */
export function evaluateSeriesFrameMatch(
  ref: SeriesReferenceGeometry,
  live: SeriesReferenceGeometry,
  role: SeriesRole,
): SeriesFrameMatchResult {
  if (!ref.valid || !live.valid) {
    return {
      matchOk: true,
      scaleRatio: 1,
      centerDelta: 0,
      axisDeltaDeg: 0,
      blocker: null,
      hint: null,
    };
  }

  const widthRatio = live.fingerWidthNorm / Math.max(0.05, ref.fingerWidthNorm);
  const hasLagPair = ref.medianLagPx >= 3.0 && live.medianLagPx >= 3.0;
  const lagRatio = hasLagPair ? live.medianLagPx / ref.medianLagPx : widthRatio;
  const scaleRatio =
    Math.round((hasLagPair ? widthRatio * 0.7 + lagRatio * 0.3 : widthRatio) * 1000) / 1000;

  const centerDelta =
    Math.round(Math.hypot(live.centerX - ref.centerX, live.centerY - ref.centerY) * 1000) / 1000;

  const targetAxisDeg = role === 'torch_rot90' ? ref.axisAngleDeg + 90 : ref.axisAngleDeg;
  const axisDeltaDeg = Math.round(angularAxisDiffDeg(live.axisAngleDeg, targetAxisDeg) * 10) / 10;
  const maxAxisDeg =
    role === 'torch_rot90' ? SERIES_AXIS_DELTA_ROT90_MAX_DEG : SERIES_AXIS_DELTA_TILT_MAX_DEG;

  if (scaleRatio > SERIES_SCALE_MAX) {
    return {
      matchOk: false,
      scaleRatio,
      centerDelta,
      axisDeltaDeg,
      blocker: 'too_close_for_series',
      hint: 'Etwas weiter weg (Finger ist größer als in Bild 1)',
    };
  }

  if (scaleRatio < SERIES_SCALE_MIN) {
    return {
      matchOk: false,
      scaleRatio,
      centerDelta,
      axisDeltaDeg,
      blocker: 'too_far_for_series',
      hint: 'Etwas näher ran (Finger ist kleiner als in Bild 1)',
    };
  }

  if (centerDelta > SERIES_CENTER_DELTA_MAX) {
    return {
      matchOk: false,
      scaleRatio,
      centerDelta,
      axisDeltaDeg,
      blocker: 'off_center_for_series',
      hint: 'Finger wieder in den Ziel-Umriss schieben',
    };
  }

  if (axisDeltaDeg > maxAxisDeg) {
    return {
      matchOk: false,
      scaleRatio,
      centerDelta,
      axisDeltaDeg,
      blocker: 'rotated_for_series',
      hint:
        role === 'torch_rot90'
          ? 'Handy oder Finger ca. 90° in den Umriss drehen'
          : 'Finger wieder so ausrichten wie im Umriss',
    };
  }

  return {
    matchOk: true,
    scaleRatio,
    centerDelta,
    axisDeltaDeg,
    blocker: null,
    hint: null,
  };
}

/**
 * Combined relative view-change detector for hard-case series (Camera OR Finger movement):
 * - tilt_left / tilt_right: succeeds when EITHER phone roll hits ±8°..±24° OR the finger's
 *   lighting/glare profile shifts meaningfully relative to Shot 1 (glareCleared >= 25%,
 *   |ΔL/R luma bias| >= 6.5, or |ΔglareCenterX| >= 0.08). Guards against identical duplicates.
 * - torch_rot90: primary measurement is relative visual finger rotation in the image (65°..115°),
 *   so either turning the phone OR turning the finger works — while catching phone+finger co-rotation!
 */
export function evaluateRelativeViewChange(
  params: RelativeViewChangeParams,
): RelativeViewChangeResult {
  const { role, ref, live, gyroRollDeltaDeg, gyroYawDeltaDeg, gyroAvailable, glareClearedRatio } =
    params;

  if (role === 'base') {
    return {
      viewChangeOk: true,
      viewChangeProgress: 1,
      cameraTiltedOk: true,
      fingerTiltedOk: true,
      visualRotDeltaDeg: 0,
      coRotatedWarning: false,
      hint: null,
    };
  }

  if (role === 'tilt_left' || role === 'tilt_right') {
    const isLeft = role === 'tilt_left';
    const signedRoll = isLeft ? -gyroRollDeltaDeg : gyroRollDeltaDeg; // positive in desired direction
    const cameraTiltedOk =
      gyroAvailable &&
      signedRoll >= TILT_GYRO_MIN_ABS_DEG &&
      signedRoll <= TILT_GYRO_MAX_ABS_DEG;

    let gyroProgress = 0;
    if (gyroAvailable) {
      if (cameraTiltedOk) {
        gyroProgress = 1;
      } else if (signedRoll > 0 && signedRoll < TILT_GYRO_MIN_ABS_DEG) {
        gyroProgress = clamp(signedRoll / TILT_GYRO_MIN_ABS_DEG, 0, 0.95);
      } else if (signedRoll > TILT_GYRO_MAX_ABS_DEG) {
        gyroProgress = clamp(1 - (signedRoll - TILT_GYRO_MAX_ABS_DEG) / 20, 0.2, 0.9);
      }
    }

    const safeGlareCleared = clamp(
      Number.isFinite(glareClearedRatio) ? glareClearedRatio : 0,
      0,
      1,
    );
    const lumaBiasDelta =
      ref && live ? Math.abs(live.leftRightLumaBias - ref.leftRightLumaBias) : 0;
    const glareShiftX =
      ref &&
      live &&
      ref.glareCenterX !== null &&
      live.glareCenterX !== null
        ? Math.abs(live.glareCenterX - ref.glareCenterX)
        : 0;

    const fingerTiltedOk =
      safeGlareCleared >= FINGER_TILT_MIN_GLARE_CLEARED ||
      lumaBiasDelta >= FINGER_TILT_MIN_LUMA_BIAS_DELTA ||
      glareShiftX >= FINGER_TILT_MIN_GLARE_SHIFT_X;

    const fingerShiftProgress = clamp(
      Math.max(
        safeGlareCleared / FINGER_TILT_MIN_GLARE_CLEARED,
        lumaBiasDelta / FINGER_TILT_MIN_LUMA_BIAS_DELTA,
        glareShiftX / FINGER_TILT_MIN_GLARE_SHIFT_X,
      ),
      0,
      1,
    );

    const viewChangeOk = cameraTiltedOk || fingerTiltedOk;
    const viewChangeProgress = viewChangeOk
      ? 1
      : Math.round(Math.max(gyroProgress, fingerShiftProgress) * 1000) / 1000;

    return {
      viewChangeOk,
      viewChangeProgress,
      cameraTiltedOk,
      fingerTiltedOk,
      visualRotDeltaDeg: null,
      coRotatedWarning: false,
      hint: viewChangeOk
        ? null
        : isLeft
          ? 'Handy oder Finger leicht nach links kippen'
          : 'Handy oder Finger leicht nach rechts kippen',
    };
  }

  // role === 'torch_rot90': relative visual finger rotation in the image is primary
  const absYaw = Math.abs(gyroYawDeltaDeg);
  const gyroRotOk =
    gyroAvailable && absYaw >= ROT90_MIN_ABS_DEG && absYaw <= ROT90_MAX_ABS_DEG;
  const gyroProgress = gyroAvailable
    ? gyroRotOk
      ? 1
      : clamp(
          absYaw <= ROT90_MIN_ABS_DEG
            ? absYaw / ROT90_MIN_ABS_DEG
            : (180 - absYaw) / (180 - ROT90_MAX_ABS_DEG),
          0,
          0.95,
        )
    : 0;

  let visualRotDeltaDeg: number | null = null;
  let visualRotOk = false;
  let visualProgress = 0;

  if (ref?.valid && live?.valid) {
    if (ref.directedAxisConfident && live.directedAxisConfident) {
      const signed = shortestDirectedAngleDiffDeg(live.directedAxisDeg, ref.directedAxisDeg);
      const absVis = Math.abs(signed);
      visualRotDeltaDeg = Math.round(absVis * 10) / 10;
      visualRotOk = absVis >= ROT90_MIN_ABS_DEG && absVis <= ROT90_MAX_ABS_DEG;
      visualProgress = visualRotOk
        ? 1
        : clamp(
            absVis <= ROT90_MIN_ABS_DEG
              ? absVis / ROT90_MIN_ABS_DEG
              : (180 - absVis) / (180 - ROT90_MAX_ABS_DEG),
            0,
            0.95,
          );
    } else {
      const undirected = angularAxisDiffDeg(live.axisAngleDeg, ref.axisAngleDeg);
      visualRotDeltaDeg = Math.round(undirected * 10) / 10;
      visualRotOk = undirected >= ROT90_MIN_ABS_DEG;
      visualProgress = visualRotOk ? 1 : clamp(undirected / ROT90_MIN_ABS_DEG, 0, 0.95);
    }
  }

  // Co-rotation guard: phone rotated ~90° according to gyro, but finger in image stayed unchanged (< 35°)
  if (gyroRotOk && visualRotDeltaDeg !== null && visualRotDeltaDeg < ROT90_COROTATION_MAX_DEG) {
    return {
      viewChangeOk: false,
      viewChangeProgress: Math.round(Math.min(0.4, visualRotDeltaDeg / ROT90_MIN_ABS_DEG) * 1000) / 1000,
      cameraTiltedOk: false,
      fingerTiltedOk: false,
      visualRotDeltaDeg,
      coRotatedWarning: true,
      hint: 'Handy gegen den Finger um 90° drehen',
    };
  }

  // Visual finger rotation governs whenever measurable; gyro acts as fallback only if visual axis unavailable
  if (visualRotDeltaDeg !== null) {
    return {
      viewChangeOk: visualRotOk,
      viewChangeProgress: Math.round(visualProgress * 1000) / 1000,
      cameraTiltedOk: gyroRotOk,
      fingerTiltedOk: visualRotOk,
      visualRotDeltaDeg,
      coRotatedWarning: false,
      hint: visualRotOk ? null : 'Handy oder Finger ca. 90° in den Umriss drehen',
    };
  }

  return {
    viewChangeOk: gyroRotOk,
    viewChangeProgress: Math.round(gyroProgress * 1000) / 1000,
    cameraTiltedOk: gyroRotOk,
    fingerTiltedOk: false,
    visualRotDeltaDeg: null,
    coRotatedWarning: false,
    hint: gyroRotOk ? null : 'Handy oder Finger ca. 90° in den Umriss drehen',
  };
}

export interface SeriesGuidanceParams {
  isSeriesStep: boolean;
  role: SeriesRole | null;
  lightOk: boolean;
  glareDetected: boolean;
  tooDark: boolean;
  sharpnessOk: boolean;
  opticalFocusOk: boolean;
  matchResult: SeriesFrameMatchResult | null;
  angleInTarget: boolean;
  coRotatedWarning?: boolean;
  steadyOk: boolean;
  autoTriggerEnabled: boolean;
  manualVisualMode?: boolean;
}

/**
 * Resolves the SINGLE calm German instruction line shown directly under the camera oval,
 * strictly following the 7-level priority order with specific single-cause guidance.
 */
export function resolveSeriesGuidanceLine(params: SeriesGuidanceParams): string {
  // 1. Light / Glare blocker
  if (params.glareDetected) {
    return 'Glanz erkannt – Finger leicht drehen';
  }
  if (!params.lightOk) {
    return params.tooDark ? 'Zu dunkel – für mehr Licht sorgen' : 'Licht anpassen – zu hell';
  }

  // 2. Sharpness / Optical focus
  if (!params.opticalFocusOk || !params.sharpnessOk) {
    return 'Unscharf – Abstand kurz anpassen';
  }

  // 3. Distance / Scale match (active series)
  if (params.isSeriesStep && params.matchResult) {
    if (params.matchResult.blocker === 'too_close_for_series') {
      return params.matchResult.hint || 'Etwas weiter weg (Finger ist größer als in Bild 1)';
    }
    if (params.matchResult.blocker === 'too_far_for_series') {
      return params.matchResult.hint || 'Etwas näher ran (Finger ist kleiner als in Bild 1)';
    }

    // 4. Position / Rotation match (active series)
    if (params.matchResult.blocker === 'off_center_for_series') {
      return params.matchResult.hint || 'Finger wieder in den Ziel-Umriss schieben';
    }
    if (params.matchResult.blocker === 'rotated_for_series') {
      if (params.role === 'torch_rot90' && params.coRotatedWarning) {
        return 'Handy gegen den Finger um 90° drehen';
      }
      return (
        params.matchResult.hint ||
        (params.role === 'torch_rot90'
          ? 'Handy oder Finger ca. 90° in den Umriss drehen'
          : 'Finger wieder so ausrichten wie im Umriss')
      );
    }
  }

  // 5. Tilt / Turn angle (Camera OR Finger)
  if (params.isSeriesStep && !params.angleInTarget) {
    if (params.role === 'tilt_left') {
      return 'Handy oder Finger leicht nach links kippen';
    }
    if (params.role === 'tilt_right') {
      return 'Handy oder Finger leicht nach rechts kippen';
    }
    if (params.role === 'torch_rot90') {
      return params.coRotatedWarning
        ? 'Handy gegen den Finger um 90° drehen'
        : 'Handy oder Finger ca. 90° in den Umriss drehen';
    }
  }

  // 6. Stillness
  if (!params.steadyOk) {
    return 'Hand ruhig halten';
  }

  // 7. Ready
  if (params.manualVisualMode || !params.autoTriggerEnabled) {
    return 'Perfekt – jetzt auslösen';
  }
  return 'Perfekt – wird aufgenommen…';
}

export interface VerifySeriesShotParams {
  baseRgba: Uint8ClampedArray;
  baseWidth: number;
  baseHeight: number;
  candidateRgba: Uint8ClampedArray;
  candidateWidth: number;
  candidateHeight: number;
  baseGeometry?: SeriesReferenceGeometry;
  candidateGeometry?: SeriesReferenceGeometry;
  role: SeriesRole;
  sharpnessOk: boolean;
  opticalFocusOk?: boolean;
  manualTrigger?: boolean;
  baseMedianLagPx?: number;
  candidateMedianLagPx?: number;
}

/**
 * Non-destructive Post-Shutter Sanity Check for guided series steps (2–4).
 * - NEVER runs Nyquist-broken 128x160 high-pass ridge NCC!
 * - Manual shutter (`manualTrigger: true`) is ALWAYS accepted (optional non-blocking warningHint only).
 * - Auto-triggered shots are rejected ONLY when genuinely unusable: completely unsharp or empty frame.
 */
export function verifySeriesShotCompatibility(
  params: VerifySeriesShotParams,
): SeriesShotCompatibilityResult {
  const {
    baseRgba,
    baseWidth,
    baseHeight,
    candidateRgba,
    candidateWidth,
    candidateHeight,
    role,
    sharpnessOk,
    opticalFocusOk,
    manualTrigger = false,
    baseMedianLagPx = 0,
    candidateMedianLagPx = 0,
  } = params;

  const baseGeo =
    params.baseGeometry ??
    extractSeriesReferenceGeometry(baseRgba, baseWidth, baseHeight, baseMedianLagPx);
  const candGeo =
    params.candidateGeometry ??
    extractSeriesReferenceGeometry(
      candidateRgba,
      candidateWidth,
      candidateHeight,
      candidateMedianLagPx,
    );

  const match = evaluateSeriesFrameMatch(baseGeo, candGeo, role);
  const warningHint = !match.matchOk ? match.hint : null;

  // Manual shutter ALWAYS takes priority — never trap the field worker in a rejection loop!
  if (manualTrigger) {
    return {
      compatible: true,
      scaleRatio: match.scaleRatio,
      centerDelta: match.centerDelta,
      axisDeltaDeg: match.axisDeltaDeg,
      reason: 'ok',
      feedbackText: null,
      warningHint,
    };
  }

  // Reject auto-triggered shots ONLY if genuinely completely unsharp
  const completelyUnsharp =
    opticalFocusOk !== undefined ? !sharpnessOk && !opticalFocusOk : !sharpnessOk;
  if (completelyUnsharp) {
    return {
      compatible: false,
      scaleRatio: match.scaleRatio,
      centerDelta: match.centerDelta,
      axisDeltaDeg: match.axisDeltaDeg,
      reason: 'not_sharp',
      feedbackText: 'Aufnahme war unscharf – bitte kurz ruhig halten.',
      warningHint: null,
    };
  }

  // Reject auto-triggered shots ONLY if completely empty (no finger area AND flat/blank texture)
  const isEmptyFrame = candGeo.areaFraction < 0.02 && candGeo.meanTextureEnergy < 1.2;
  if (isEmptyFrame) {
    return {
      compatible: false,
      scaleRatio: match.scaleRatio,
      centerDelta: match.centerDelta,
      axisDeltaDeg: match.axisDeltaDeg,
      reason: 'empty_frame',
      feedbackText: 'Kein Finger im Oval erkannt – bitte Kuppe mittig halten.',
      warningHint: null,
    };
  }

  return {
    compatible: true,
    scaleRatio: match.scaleRatio,
    centerDelta: match.centerDelta,
    axisDeltaDeg: match.axisDeltaDeg,
    reason: 'ok',
    feedbackText: null,
    warningHint,
  };
}
