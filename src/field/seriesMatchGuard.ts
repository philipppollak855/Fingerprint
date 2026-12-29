import type { SeriesRole } from './types';

/**
 * Pure, DOM-free Live Series Match Guard & Instant Post-Shutter Compatibility Check
 * ---------------------------------------------------------------------------------
 * Ensures every angle captured in a guided multi-angle hard-case series (AbdruckMobil)
 * matches Shot 1's fingertip scale, position, and orientation tightly enough to fuse
 * reliably in the office — replacing any murky photo ghost overlay with a crisp dashed
 * contour outline and blocking incompatible frames before they enter the series.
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
  /** Principal longitudinal finger axis in degrees (-90..90; 0 = upright vertical) */
  axisAngleDeg: number;
  /** 28–36 ordered perimeter points in normalized [0..1] coordinates for crisp dashed SVG overlay */
  contourPoints: SeriesContourPoint[];
  /** Fraction of frame area occupied by the detected fingertip pad */
  areaFraction: number;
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

export interface SeriesShotCompatibilityResult {
  compatible: boolean;
  quickNcc: number;
  overlapRatio: number;
  scaleRatio: number;
  centerDelta: number;
  axisDeltaDeg: number;
  reason:
    | 'ok'
    | 'not_sharp'
    | 'geometry_mismatch'
    | 'low_overlap'
    | 'low_correlation';
  feedbackText: string | null;
}

export const SERIES_REJECT_FEEDBACK =
  'Abstand oder Lage wichen zu stark ab – bitte diesen Winkel kurz wiederholen.';

export const SERIES_SCALE_MIN = 0.85;
export const SERIES_SCALE_MAX = 1.18;
export const SERIES_CENTER_DELTA_MAX = 0.12;
export const SERIES_AXIS_DELTA_TILT_MAX_DEG = 15;
export const SERIES_AXIS_DELTA_ROT90_MAX_DEG = 18;

export const POST_SHUTTER_MIN_OVERLAP = 0.45;
export const POST_SHUTTER_MIN_NCC = 0.2;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Smallest absolute angular difference between two undirected axes (mod 180°).
 * Result is always in [0..90].
 */
export function angularAxisDiffDeg(aDeg: number, bDeg: number): number {
  let d = ((aDeg - bDeg) % 180 + 180) % 180;
  if (d > 90) d = 180 - d;
  return Math.abs(d);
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

/**
 * Extracts a fast, background-agnostic binary silhouette mask for the fingertip pad
 * using border RGB contrast + local ridge/gradient texture energy + central component BFS.
 */
function segmentFingertipPadMask(wf: WorkingFrame): {
  mask: Uint8Array;
  area: number;
  cx: number;
  cy: number;
  axisAngleDeg: number;
  widthPx: number;
} {
  const { width, height, r, g, b, gray } = wf;
  const total = width * height;

  // 1. Sample 3 border swatches (top, left, right margins) to characterize background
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

  // Measure background color spread to calibrate adaptive threshold
  const bgDists: number[] = [];
  for (let i = 0; i < bgR.length; i++) {
    bgDists.push(
      Math.hypot(bgR[i] - medR, bgG[i] - medG, bgB[i] - medB),
    );
  }
  const bgSpread = Math.max(10, medianOf(bgDists) * 1.9);

  // 2. Compute local high-frequency texture (ridge/gradient energy)
  const tex = new Float32Array(total);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const gx = gray[idx + 1] - gray[idx - 1];
      const gy = gray[idx + width] - gray[idx - width];
      const lap = Math.abs(
        4 * gray[idx] - gray[idx - 1] - gray[idx + 1] - gray[idx - width] - gray[idx + width],
      );
      tex[idx] = Math.hypot(gx, gy) * 0.5 + lap * 0.35;
    }
  }

  // Smooth texture over 5x5 neighborhood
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

  // Background median texture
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

      // Gentle center bias prevents corner artifacts while still allowing shifted fingers to be measured!
      const radial = nx * nx + ny * ny;
      const centerBias = radial < 1.8 ? 1.0 : Math.max(0.25, 1.0 - (radial - 1.8) * 0.45);

      const combined = (colorScore * 0.68 + texScore * 0.44 + colorScore * texScore * 0.25) * centerBias;
      scores[idx] = combined;
      if (combined > maxScore) maxScore = combined;
    }
  }

  const thresh = Math.max(0.24, Math.min(0.46, maxScore * 0.36));
  for (let i = 0; i < total; i++) {
    if (scores[i] >= thresh) fg[i] = 1;
  }

  // 4. Keep largest connected component near the central 70% region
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
      const cx = curr % width;
      const cy = Math.floor(curr / width);
      sumX += cx;
      sumY += cy;

      if (cx > 0 && fg[curr - 1] === 1 && visited[curr - 1] === 0) {
        visited[curr - 1] = 1;
        queue[tail++] = curr - 1;
      }
      if (cx + 1 < width && fg[curr + 1] === 1 && visited[curr + 1] === 0) {
        visited[curr + 1] = 1;
        queue[tail++] = curr + 1;
      }
      if (cy > 0 && fg[curr - width] === 1 && visited[curr - width] === 0) {
        visited[curr - width] = 1;
        queue[tail++] = curr - width;
      }
      if (cy + 1 < height && fg[curr + width] === 1 && visited[curr + width] === 0) {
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
    return {
      mask,
      area: 0,
      cx: width * 0.5,
      cy: height * 0.5,
      axisAngleDeg: 0,
      widthPx: 0,
    };
  }

  for (let i = 0; i < bestPixels.length; i++) {
    mask[bestPixels[i]] = 1;
  }

  // 5. Compute raw moments for principal longitudinal axis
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

  // Principal axis angle in image coords (rad from +X)
  const majorRad = 0.5 * Math.atan2(2 * mxy, mxx - myy);
  // Ensure longitudinal vector points roughly "upward" (negative Y) if near vertical,
  // or consistent direction for horizontal fingers
  let ux = Math.cos(majorRad);
  let uy = Math.sin(majorRad);
  if (uy > 0.25 || (Math.abs(uy) <= 0.25 && ux < 0)) {
    ux = -ux;
    uy = -uy;
  }
  // Perpendicular vector (across finger width)
  const vx = -uy;
  const vy = ux;

  // Project pixels onto longitudinal (along) and transverse (across) axes
  let minAlong = Infinity;
  let maxAlong = -Infinity;
  const alongArr = new Float32Array(bestPixels.length);
  const acrossArr = new Float32Array(bestPixels.length);

  for (let i = 0; i < bestPixels.length; i++) {
    const idx = bestPixels[i];
    const dx = (idx % width) - rawCx;
    const dy = Math.floor(idx / width) - rawCy;
    // Distance from apex along the finger (increasing downward away from apex)
    const along = -(dx * ux + dy * uy);
    const across = dx * vx + dy * vy;
    alongArr[i] = along;
    acrossArr[i] = across;
    if (along < minAlong) minAlong = along;
    if (along > maxAlong) maxAlong = along;
  }

  const spanAlong = Math.max(1, maxAlong - minAlong);
  // Estimate upper-pad width W in the slice [15%..55%] from the apex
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

  // Convert axis angle so 0° = upright vertical (pointing straight up: ux=0, uy=-1)
  // Positive degrees = tilted clockwise (top leans right), range [-90..90]
  let axisAngleDeg = (Math.atan2(ux, -uy) * 180) / Math.PI;
  if (axisAngleDeg > 90) axisAngleDeg -= 180;
  if (axisAngleDeg < -90) axisAngleDeg += 180;

  return {
    mask,
    area: padCount,
    cx,
    cy,
    axisAngleDeg,
    widthPx,
  };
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

  // Fill any rare zero-radius rays via neighbor average
  for (let i = 0; i < numPoints; i++) {
    if (radii[i] <= 0.5) {
      const prev = radii[(i - 1 + numPoints) % numPoints];
      const next = radii[(i + 1) % numPoints];
      radii[i] = Math.max(2, (prev + next) * 0.5);
    }
  }

  // Light 3-tap circular smoothing for a clean, calm dashed contour line
  const points: SeriesContourPoint[] = [];
  for (let i = 0; i < numPoints; i++) {
    const prev = radii[(i - 1 + numPoints) % numPoints];
    const curr = radii[i];
    const next = radii[(i + 1) % numPoints];
    const smoothR = prev * 0.25 + curr * 0.5 + next * 0.25;
    const theta = (i / numPoints) * Math.PI * 2;
    const nx = clamp((cx + Math.cos(theta) * smoothR) / width, 0.01, 0.99);
    const ny = clamp((cy + Math.sin(theta) * smoothR) / height, 0.01, 0.99);
    points.push({
      x: Math.round(nx * 1000) / 1000,
      y: Math.round(ny * 1000) / 1000,
    });
  }
  return points;
}

/**
 * Extracts normalized reference geometry & 32-point perimeter contour from an RGBA frame.
 * Runs fast (< 8 ms on mobile) on downsampled 96x120 coordinates.
 */
export function extractSeriesReferenceGeometry(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  medianLagPx = 0,
): SeriesReferenceGeometry {
  if (!rgba || rgba.length < width * height * 4 || width < 16 || height < 16) {
    return {
      fingerWidthNorm: 0,
      medianLagPx: 0,
      centerX: 0.5,
      centerY: 0.5,
      axisAngleDeg: 0,
      contourPoints: [],
      areaFraction: 0,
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
    areaFraction >= 0.045 &&
    areaFraction <= 0.82 &&
    fingerWidthNorm >= 0.14 &&
    fingerWidthNorm <= 0.94;

  const contourPoints = valid
    ? traceNormalizedContour(seg.mask, wf.width, wf.height, seg.cx, seg.cy, 32)
    : [];

  return {
    fingerWidthNorm: Math.round(fingerWidthNorm * 1000) / 1000,
    medianLagPx: Number.isFinite(medianLagPx) && medianLagPx > 0 ? Math.round(medianLagPx * 10) / 10 : 0,
    centerX: Math.round(centerX * 1000) / 1000,
    centerY: Math.round(centerY * 1000) / 1000,
    axisAngleDeg: Math.round(seg.axisAngleDeg * 10) / 10,
    contourPoints,
    areaFraction: Math.round(areaFraction * 1000) / 1000,
    valid,
  };
}

/**
 * Evaluates live geometric compatibility of the current preview frame against Shot 1's
 * reference geometry for a given series role.
 */
export function evaluateSeriesFrameMatch(
  ref: SeriesReferenceGeometry,
  live: SeriesReferenceGeometry,
  role: SeriesRole,
): SeriesFrameMatchResult {
  if (!ref.valid) {
    return {
      matchOk: true,
      scaleRatio: 1,
      centerDelta: 0,
      axisDeltaDeg: 0,
      blocker: null,
      hint: null,
    };
  }

  if (!live.valid) {
    return {
      matchOk: false,
      scaleRatio: 0,
      centerDelta: 1,
      axisDeltaDeg: 90,
      blocker: 'off_center_for_series',
      hint: 'Kuppe in die Kontur legen',
    };
  }

  const widthRatio = live.fingerWidthNorm / Math.max(0.05, ref.fingerWidthNorm);
  const hasLagPair = ref.medianLagPx >= 3.0 && live.medianLagPx >= 3.0;
  const lagRatio = hasLagPair ? live.medianLagPx / ref.medianLagPx : widthRatio;
  const scaleRatio = Math.round((hasLagPair ? widthRatio * 0.7 + lagRatio * 0.3 : widthRatio) * 1000) / 1000;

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
      hint: 'Etwas weiter weg halten',
    };
  }

  if (scaleRatio < SERIES_SCALE_MIN) {
    return {
      matchOk: false,
      scaleRatio,
      centerDelta,
      axisDeltaDeg,
      blocker: 'too_far_for_series',
      hint: 'Etwas näher an die Kuppe',
    };
  }

  if (centerDelta > SERIES_CENTER_DELTA_MAX) {
    return {
      matchOk: false,
      scaleRatio,
      centerDelta,
      axisDeltaDeg,
      blocker: 'off_center_for_series',
      hint: 'Kuppe in die Kontur legen',
    };
  }

  if (axisDeltaDeg > maxAxisDeg) {
    return {
      matchOk: false,
      scaleRatio,
      centerDelta,
      axisDeltaDeg,
      blocker: 'rotated_for_series',
      hint: role === 'torch_rot90' ? 'Handy quer (90°) drehen' : 'Finger gerade halten',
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
  steadyOk: boolean;
  autoTriggerEnabled: boolean;
  manualVisualMode?: boolean;
}

/**
 * Resolves the SINGLE calm German instruction line shown directly under the camera oval,
 * strictly following the 7-level priority order so the user never has to decipher multiple badges.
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
      return 'Etwas weiter weg halten';
    }
    if (params.matchResult.blocker === 'too_far_for_series') {
      return 'Etwas näher an die Kuppe';
    }

    // 4. Position / Rotation match (active series)
    if (params.matchResult.blocker === 'off_center_for_series') {
      return 'Kuppe in die Kontur legen';
    }
    if (params.matchResult.blocker === 'rotated_for_series') {
      return params.role === 'torch_rot90'
        ? 'Handy quer (90°) drehen'
        : 'Finger gerade halten';
    }
  }

  // 5. Tilt / Turn angle
  if (params.isSeriesStep && !params.angleInTarget) {
    if (params.role === 'tilt_left') {
      return 'Handy leicht nach links kippen';
    }
    if (params.role === 'tilt_right') {
      return 'Handy leicht nach rechts kippen';
    }
    if (params.role === 'torch_rot90') {
      return 'Handy um 90° drehen';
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

/**
 * Computes a fast zero-mean high-pass ridge signal (gray - 5x5 local mean) so lighting angle
 * shifts between series shots do not distort NCC correlation.
 */
function buildFastHighPass(gray: Float32Array, width: number, height: number): Float32Array {
  const total = width * height;
  const out = new Float32Array(total);
  const rad = 2;
  for (let y = rad; y < height - rad; y++) {
    const row = y * width;
    for (let x = rad; x < width - rad; x++) {
      let sum = 0;
      for (let dy = -rad; dy <= rad; dy++) {
        const sRow = (y + dy) * width;
        for (let dx = -rad; dx <= rad; dx++) {
          sum += gray[sRow + x + dx];
        }
      }
      out[row + x] = gray[row + x] - sum / 25;
    }
  }
  return out;
}

function evaluateQuickNccAtTransform(params: {
  baseHp: Float32Array;
  baseMask: Uint8Array;
  candHp: Float32Array;
  candMask: Uint8Array;
  w: number;
  h: number;
  baseCx: number;
  baseCy: number;
  candCx: number;
  candCy: number;
  angleDeg: number;
  invScale: number;
  shiftX: number;
  shiftY: number;
}): { ncc: number; overlapRatio: number } {
  const {
    baseHp,
    baseMask,
    candHp,
    candMask,
    w,
    h,
    baseCx,
    baseCy,
    candCx,
    candCy,
    angleDeg,
    invScale,
    shiftX,
    shiftY,
  } = params;

  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad) * invScale;
  const sinA = Math.sin(rad) * invScale;

  let baseCount = 0;
  let overlapCount = 0;
  let sumA = 0;
  let sumB = 0;
  let sumAA = 0;
  let sumBB = 0;
  let sumAB = 0;

  // Stride 2 for blazing speed (< 1 ms per candidate transform)
  for (let y = 2; y < h - 2; y += 2) {
    const row = y * w;
    const dy = y - baseCy;
    for (let x = 2; x < w - 2; x += 2) {
      const idx = row + x;
      if (baseMask[idx] !== 1) continue;
      baseCount++;

      const dx = x - baseCx;
      const sx = candCx + dx * cosA - dy * sinA + shiftX;
      const sy = candCy + dx * sinA + dy * cosA + shiftY;
      const ix = Math.round(sx);
      const iy = Math.round(sy);
      if (ix < 2 || ix >= w - 2 || iy < 2 || iy >= h - 2) continue;

      const cIdx = iy * w + ix;
      if (candMask[cIdx] !== 1) continue;

      overlapCount++;
      const a = baseHp[idx];
      const b = candHp[cIdx];
      sumA += a;
      sumB += b;
      sumAA += a * a;
      sumBB += b * b;
      sumAB += a * b;
    }
  }

  const overlapRatio = baseCount > 0 ? overlapCount / baseCount : 0;
  if (overlapCount < 18) {
    return { ncc: 0, overlapRatio };
  }

  const meanA = sumA / overlapCount;
  const meanB = sumB / overlapCount;
  const varA = Math.max(0, sumAA - overlapCount * meanA * meanA);
  const varB = Math.max(0, sumBB - overlapCount * meanB * meanB);
  const denom = Math.sqrt(varA * varB);
  const ncc = denom > 1e-4 ? (sumAB - overlapCount * meanA * meanB) / denom : 0;

  return { ncc, overlapRatio };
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
  baseMedianLagPx?: number;
  candidateMedianLagPx?: number;
}

/**
 * Instant Post-Shutter Compatibility Check (< 150 ms on mobile, typically 10–25 ms).
 * Runs right after capturing a series step shot (2/3/4) before accepting it into the series.
 * Rejects unsharp, mis-scaled, heavily shifted, or non-correlating frames immediately so
 * they never silently degrade office fusion.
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
    baseMedianLagPx = 0,
    candidateMedianLagPx = 0,
  } = params;

  if (!sharpnessOk) {
    return {
      compatible: false,
      quickNcc: 0,
      overlapRatio: 0,
      scaleRatio: 1,
      centerDelta: 0,
      axisDeltaDeg: 0,
      reason: 'not_sharp',
      feedbackText: SERIES_REJECT_FEEDBACK,
    };
  }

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

  // Hard geometry safety bounds (slightly wider than live auto-trigger gate to avoid false rejects on manual shutter)
  const postMaxAxis = role === 'torch_rot90' ? 24 : 20;
  const geometryWithinBounds =
    baseGeo.valid &&
    candGeo.valid &&
    match.scaleRatio >= 0.78 &&
    match.scaleRatio <= 1.28 &&
    match.centerDelta <= 0.18 &&
    match.axisDeltaDeg <= postMaxAxis;

  if (!geometryWithinBounds) {
    return {
      compatible: false,
      quickNcc: 0,
      overlapRatio: 0,
      scaleRatio: match.scaleRatio,
      centerDelta: match.centerDelta,
      axisDeltaDeg: match.axisDeltaDeg,
      reason: 'geometry_mismatch',
      feedbackText: SERIES_REJECT_FEEDBACK,
    };
  }

  // Downsample both to compact 128×160 working grid for fast pre-aligned NCC check
  const baseWf = downsampleRgbaToWorking(baseRgba, baseWidth, baseHeight, 128, 160);
  const candWf = downsampleRgbaToWorking(
    candidateRgba,
    candidateWidth,
    candidateHeight,
    baseWf.width,
    baseWf.height,
  );
  const baseSeg = segmentFingertipPadMask(baseWf);
  const candSeg = segmentFingertipPadMask(candWf);

  const baseHp = buildFastHighPass(baseWf.gray, baseWf.width, baseWf.height);
  const candHp = buildFastHighPass(candWf.gray, candWf.width, candWf.height);

  // Erode both silhouette masks inward by 4 px on the 128x160 working grid so the high-contrast
  // outer skin-to-background boundary (inside the 5x5 high-pass window) can NEVER cause a false
  // positive NCC correlation between two different fingers of the same oval shape!
  const erodeMask = (src: Uint8Array, w: number, h: number, radius: number): Uint8Array => {
    const out = new Uint8Array(w * h);
    for (let y = radius; y < h - radius; y++) {
      const row = y * w;
      for (let x = radius; x < w - radius; x++) {
        if (src[row + x] !== 1) continue;
        let allInside = true;
        for (let dy = -radius; dy <= radius && allInside; dy++) {
          const sRow = (y + dy) * w;
          for (let dx = -radius; dx <= radius; dx++) {
            if (src[sRow + x + dx] !== 1) {
              allInside = false;
              break;
            }
          }
        }
        if (allInside) out[row + x] = 1;
      }
    }
    return out;
  };
  const baseInteriorMask = erodeMask(baseSeg.mask, baseWf.width, baseWf.height, 4);
  const candInteriorMask = erodeMask(candSeg.mask, candWf.width, candWf.height, 4);

  // Geometric pre-alignment seed: maps base pixel -> candidate pixel
  // Moving pixel has axisAngleDeg; rotating by (candAxis - baseAxis) maps base vector into cand frame
  const seedScale = clamp(
    candSeg.widthPx / Math.max(1, baseSeg.widthPx),
    0.72,
    1.38,
  );
  const seedAngles: number[] =
    role === 'torch_rot90'
      ? [candSeg.axisAngleDeg - baseSeg.axisAngleDeg, 90, -90]
      : [candSeg.axisAngleDeg - baseSeg.axisAngleDeg, 0];

  let bestScore = -Infinity;
  let bestNcc = 0;
  let bestOverlap = 0;

  const angleOffsets = [-6, -3, 0, 3, 6];
  const scaleFactors = [0.95, 1.0, 1.05];
  const shifts = [-4, 0, 4];

  for (const baseSeedAngle of seedAngles) {
    for (const dAng of angleOffsets) {
      const ang = baseSeedAngle + dAng;
      for (const sf of scaleFactors) {
        const invScale = seedScale * sf;
        for (const sy of shifts) {
          for (const sx of shifts) {
            const res = evaluateQuickNccAtTransform({
              baseHp,
              baseMask: baseInteriorMask,
              candHp,
              candMask: candInteriorMask,
              w: baseWf.width,
              h: baseWf.height,
              baseCx: baseSeg.cx,
              baseCy: baseSeg.cy,
              candCx: candSeg.cx,
              candCy: candSeg.cy,
              angleDeg: ang,
              invScale,
              shiftX: sx,
              shiftY: sy,
            });
            // Ambient steps prefer positive ridge correlation; torch_rot90 allows lighting polarity inversion
            const effectiveNcc = role === 'torch_rot90' ? Math.abs(res.ncc) : res.ncc;
            const score = effectiveNcc * Math.min(1, res.overlapRatio / 0.55);
            if (score > bestScore) {
              bestScore = score;
              bestNcc = effectiveNcc;
              bestOverlap = res.overlapRatio;
            }
          }
        }
      }
    }
  }

  const roundedNcc = Math.round(bestNcc * 1000) / 1000;
  const roundedOverlap = Math.round(bestOverlap * 1000) / 1000;

  if (bestOverlap < POST_SHUTTER_MIN_OVERLAP) {
    return {
      compatible: false,
      quickNcc: roundedNcc,
      overlapRatio: roundedOverlap,
      scaleRatio: match.scaleRatio,
      centerDelta: match.centerDelta,
      axisDeltaDeg: match.axisDeltaDeg,
      reason: 'low_overlap',
      feedbackText: SERIES_REJECT_FEEDBACK,
    };
  }

  if (bestNcc < POST_SHUTTER_MIN_NCC) {
    return {
      compatible: false,
      quickNcc: roundedNcc,
      overlapRatio: roundedOverlap,
      scaleRatio: match.scaleRatio,
      centerDelta: match.centerDelta,
      axisDeltaDeg: match.axisDeltaDeg,
      reason: 'low_correlation',
      feedbackText: SERIES_REJECT_FEEDBACK,
    };
  }

  return {
    compatible: true,
    quickNcc: roundedNcc,
    overlapRatio: roundedOverlap,
    scaleRatio: match.scaleRatio,
    centerDelta: match.centerDelta,
    axisDeltaDeg: match.axisDeltaDeg,
    reason: 'ok',
    feedbackText: null,
  };
}
