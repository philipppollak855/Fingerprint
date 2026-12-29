/**
 * Pure multi-frame burst alignment, highlight-masking stacking, and
 * anti-glare exposure compensation target helpers for difficult / elderly skin.
 */

export interface ExposureTargetInput {
  seniorSkinMode: boolean;
  /** Optional explicit user EV override (null/undefined uses mode default: -0.7 EV in Senior mode, 0 EV otherwise) */
  userEvOffset?: number | null;
  capMin?: number;
  capMax?: number;
  capStep?: number;
  /** Optional camera exposureMode capability/setting; W3C Image Capture applies exposureCompensation only in continuous or single-shot mode */
  exposureModes?: string[];
}

/**
 * Checks whether exposureCompensation is supported under the W3C Image Capture API:
 * requires continuous or single-shot exposureMode (never manual-only).
 */
export function isExposureCompensationCompatible(exposureModes?: string[]): boolean {
  if (!exposureModes || exposureModes.length === 0) return true;
  return exposureModes.includes('continuous') || exposureModes.includes('single-shot');
}

/**
 * Computes a hardware-clamped exposureCompensation value (in EV).
 * Defaults to a gentler -0.7 EV in Senior mode (avoiding dark-noise clipping on bright scenes
 * while still giving headroom against dark-glove glare; camera live loop steps further down if glare persists).
 * Returns null if the camera track does not expose finite min/max EV bounds or is manual-only.
 */
export function computeExposureCompensationTarget(input: ExposureTargetInput): number | null {
  const { seniorSkinMode, userEvOffset, capMin, capMax, capStep, exposureModes } = input;
  if (!isExposureCompensationCompatible(exposureModes)) {
    return null;
  }
  if (
    typeof capMin !== 'number' ||
    typeof capMax !== 'number' ||
    !Number.isFinite(capMin) ||
    !Number.isFinite(capMax) ||
    capMax <= capMin
  ) {
    return null;
  }

  const desired =
    typeof userEvOffset === 'number' && Number.isFinite(userEvOffset)
      ? userEvOffset
      : seniorSkinMode
        ? -0.7
        : 0;

  let clamped = Math.max(capMin, Math.min(capMax, desired));
  if (typeof capStep === 'number' && Number.isFinite(capStep) && capStep > 0) {
    const steps = Math.round((clamped - capMin) / capStep);
    clamped = Math.max(capMin, Math.min(capMax, capMin + steps * capStep));
  }
  return Math.round(clamped * 100) / 100;
}

export interface AdaptiveEvStepInput {
  /** Last applied rounded EV value (e.g. -0.7, -1.0) */
  currentEv: number;
  /** Target negative floor in EV (default -1.3) */
  targetFloor?: number;
  capMin?: number;
  capMax?: number;
  capStep?: number;
  /** Camera exposureMode capability/setting; W3C Image Capture requires continuous or single-shot */
  exposureModes?: string[];
  /** Minimum downward EV delta per glare step (default 0.3) */
  minStepDelta?: number;
}

export interface AdaptiveEvStepResult {
  /** Next hardware-valid quantized EV value, or null when already at limit / unsupported */
  nextEv: number | null;
  /** True when no further downward step is permitted without overshooting targetFloor or capMin */
  reachedLimit: boolean;
}

/**
 * Computes the next downward adaptive EV step when specular glare persists in Senior mode.
 * - Clamps `targetFloor` (default -1.3 EV) strictly within `[capMin, capMax]`.
 * - Steps downward from the last applied rounded EV by `Math.max(minStepDelta, capStep)`.
 * - Snaps cleanly to hardware `capStep` multiples WITHOUT overshooting below `minAllowed`
 *   (e.g. step=0.5 stops cleanly at -1.0 instead of jumping past -1.3 to -1.5; step=1.0 steps
 *   once cleanly or stops without stalling in a retry loop).
 */
export function computeNextAdaptiveEv(input: AdaptiveEvStepInput): AdaptiveEvStepResult {
  const {
    currentEv,
    targetFloor = -1.3,
    capMin,
    capMax,
    capStep,
    exposureModes,
    minStepDelta = 0.3,
  } = input;

  if (!isExposureCompensationCompatible(exposureModes)) {
    return { nextEv: null, reachedLimit: true };
  }
  if (
    typeof currentEv !== 'number' ||
    !Number.isFinite(currentEv) ||
    typeof capMin !== 'number' ||
    typeof capMax !== 'number' ||
    !Number.isFinite(capMin) ||
    !Number.isFinite(capMax) ||
    capMax <= capMin
  ) {
    return { nextEv: null, reachedLimit: true };
  }

  const minAllowed = Math.max(capMin, Math.min(capMax, targetFloor));
  const eps = 1e-5;
  if (currentEv <= minAllowed + eps) {
    return { nextEv: null, reachedLimit: true };
  }

  if (typeof capStep === 'number' && Number.isFinite(capStep) && capStep > 0) {
    const stepDelta = Math.max(minStepDelta, capStep);
    const rawTarget = Math.max(minAllowed, currentEv - stepDelta);
    const minAllowedK = Math.ceil((minAllowed - capMin - eps) / capStep);
    const currentK = Math.round((currentEv - capMin) / capStep);
    const desiredK = Math.floor((rawTarget - capMin + eps) / capStep);
    const nextK = Math.max(minAllowedK, Math.min(currentK - 1, desiredK));

    if (nextK >= currentK) {
      return { nextEv: null, reachedLimit: true };
    }

    const nextVal = Math.max(capMin, Math.min(capMax, capMin + nextK * capStep));
    const roundedNext = Math.round(nextVal * 100) / 100;
    if (roundedNext >= currentEv - 0.005 || roundedNext < minAllowed - 0.005) {
      return { nextEv: null, reachedLimit: true };
    }

    const canStepAgain = nextK - 1 >= minAllowedK;
    return { nextEv: roundedNext, reachedLimit: !canStepAgain };
  }

  // Continuous (no discrete step reported)
  const nextVal = Math.max(minAllowed, currentEv - minStepDelta);
  const roundedNext = Math.round(nextVal * 100) / 100;
  if (roundedNext >= currentEv - 0.005) {
    return { nextEv: null, reachedLimit: true };
  }
  return {
    nextEv: roundedNext,
    reachedLimit: roundedNext <= minAllowed + 0.005,
  };
}

/**
 * Channel-aware specular glare test.
 * True specular glare on skin is neutral bright white (all three channels washed out: min(R,G,B) >= threshold - 6)
 * OR direct saturation of the primary ridge-bearing Green channel (G >= threshold).
 * Warm reddish elderly skin (e.g. R=253, G=160, B=150) is NOT treated as glare because Green/Blue stay clean.
 */
export function isSpecularGlarePixel(
  r: number,
  g: number,
  b: number,
  threshold = 248,
): boolean {
  const minC = r <= g ? (r <= b ? r : b) : g <= b ? g : b;
  return minC >= threshold - 6 || g >= threshold;
}

export interface FrameShift {
  dx: number;
  dy: number;
}

export interface MultiFrameStackResult {
  rgba: Uint8ClampedArray;
  usedFrames: number;
  rejectedFrames: number;
  referenceIndex: number;
  shifts: FrameShift[];
  residualSads: number[];
  glareMaskedPixels: number;
}

export interface MultiFrameStackOptions {
  /** Maximum hand-tremor translation search radius in pixels (default 10) */
  maxShiftPx?: number;
  /** Specular highlight threshold (default 248; checked via channel-aware white/Green saturation) */
  highlightThreshold?: number;
}

/**
 * Scores a burst frame as alignment reference using central-ROI Green-channel sharpness
 * (gradient energy) penalized by specular glare ratio so a blurry frame is never picked over a sharp one.
 */
function scoreReferenceFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
): number {
  const x0 = Math.max(2, Math.floor(width * 0.25));
  const x1 = Math.min(width - 2, Math.ceil(width * 0.75));
  const y0 = Math.max(2, Math.floor(height * 0.25));
  const y1 = Math.min(height - 2, Math.ceil(height * 0.75));

  let gradSum = 0;
  let greenSum = 0;
  let cleanCount = 0;
  let clipped = 0;
  let total = 0;

  for (let y = y0; y < y1; y += 2) {
    const row = y * width;
    for (let x = x0; x < x1; x += 2) {
      total++;
      const p = (row + x) * 4;
      if (isSpecularGlarePixel(rgba[p], rgba[p + 1], rgba[p + 2], threshold)) {
        clipped++;
        continue;
      }
      // Central difference on Green channel (primary papillary ridge carrier)
      const gx = rgba[p + 5] - rgba[p - 3];
      const gy = rgba[((y + 1) * width + x) * 4 + 1] - rgba[((y - 1) * width + x) * 4 + 1];
      gradSum += Math.abs(gx) + Math.abs(gy);
      greenSum += rgba[p + 1];
      cleanCount++;
    }
  }

  if (total === 0 || cleanCount === 0) return 0;
  const meanGreen = Math.max(24, greenSum / cleanCount);
  // Exposure-normalized sharpness so a brighter AE-drifted frame does not look artificially sharper
  const normalizedGrad = (gradSum / cleanCount) / meanGreen;
  const clipRatio = clipped / total;
  // Strong sharpness preference while heavily penalizing large specular washouts
  return normalizedGrad * Math.max(0.08, 1 - clipRatio * 2.4);
}

/**
 * Computes a lightweight burst-consensus weight (0..1) for each frame using a 10x10
 * central-ROI grid of exposure-normalized cell means and standard deviations.
 * Prevents a single shaken/alien high-contrast frame from stealing the alignment reference.
 */
function computeBurstConsensusWeights(
  frames: Uint8ClampedArray[],
  width: number,
  height: number,
  threshold: number,
): number[] {
  const n = frames.length;
  if (n < 3) return frames.map(() => 1);

  const grid = 10;
  const x0 = Math.floor(width * 0.22);
  const x1 = Math.ceil(width * 0.78);
  const y0 = Math.floor(height * 0.22);
  const y1 = Math.ceil(height * 0.78);
  const cellW = Math.max(2, (x1 - x0) / grid);
  const cellH = Math.max(2, (y1 - y0) / grid);

  const summaries = frames.map((rgba) => {
    const means = new Float32Array(grid * grid);
    const stds = new Float32Array(grid * grid);
    let roiSum = 0;
    let roiCnt = 0;

    for (let gy = 0; gy < grid; gy++) {
      const cy0 = Math.floor(y0 + gy * cellH);
      const cy1 = Math.min(height, Math.ceil(y0 + (gy + 1) * cellH));
      for (let gx = 0; gx < grid; gx++) {
        const cx0 = Math.floor(x0 + gx * cellW);
        const cx1 = Math.min(width, Math.ceil(x0 + (gx + 1) * cellW));
        let sum = 0;
        let sq = 0;
        let cnt = 0;
        for (let y = cy0; y < cy1; y += 2) {
          const row = y * width;
          for (let x = cx0; x < cx1; x += 2) {
            const p = (row + x) * 4;
            if (isSpecularGlarePixel(rgba[p], rgba[p + 1], rgba[p + 2], threshold)) continue;
            const g = rgba[p + 1];
            sum += g;
            sq += g * g;
            cnt++;
          }
        }
        const idx = gy * grid + gx;
        if (cnt > 0) {
          const m = sum / cnt;
          means[idx] = m;
          stds[idx] = Math.sqrt(Math.max(0, sq / cnt - m * m));
          roiSum += m;
          roiCnt++;
        } else {
          means[idx] = -1;
          stds[idx] = 0;
        }
      }
    }

    const roiMean = Math.max(24, roiCnt > 0 ? roiSum / roiCnt : 128);
    for (let i = 0; i < means.length; i++) {
      if (means[i] >= 0) {
        means[i] = (means[i] / roiMean) * 128;
        stds[i] = (stds[i] / roiMean) * 128;
      }
    }
    return { means, stds };
  });

  const pairDist = (aIdx: number, bIdx: number): number => {
    const a = summaries[aIdx];
    const b = summaries[bIdx];
    let best = Number.POSITIVE_INFINITY;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        let sum = 0;
        let cnt = 0;
        for (let gy = 1; gy < grid - 1; gy++) {
          for (let gx = 1; gx < grid - 1; gx++) {
            const ai = gy * grid + gx;
            const bi = (gy + dy) * grid + (gx + dx);
            if (a.means[ai] < 0 || b.means[bi] < 0) continue;
            sum +=
              Math.abs(a.means[ai] - b.means[bi]) + Math.abs(a.stds[ai] - b.stds[bi]) * 1.4;
            cnt++;
          }
        }
        if (cnt > 0) {
          const d = sum / cnt;
          if (d < best) best = d;
        }
      }
    }
    return Number.isFinite(best) ? best : 100;
  };

  return frames.map((_, i) => {
    const dists: number[] = [];
    for (let j = 0; j < n; j++) {
      if (i !== j) dists.push(pairDist(i, j));
    }
    dists.sort((a, b) => a - b);
    const medianDist = dists[Math.floor(dists.length / 2)] ?? 0;
    // Smooth consensus penalty: frames close to the majority stay ~1.0; alien outliers drop sharply
    return 1 / (1 + (medianDist / 14) ** 3);
  });
}

/**
 * Estimates integer translation (dx, dy) aligning `moving` onto `ref` using
 * coarse-to-fine SAD on the Green channel inside the central fingertip crop,
 * plus per-frame ROI gain compensation so small AE shifts don't bias alignment.
 * A positive shift (dx, dy) means `moving[y + dy, x + dx] ≈ ref[y, x]`.
 */
function estimateTranslationShift(
  ref: Uint8ClampedArray,
  moving: Uint8ClampedArray,
  width: number,
  height: number,
  maxShift: number,
  highlightThreshold: number,
  gain: number,
): { dx: number; dy: number; residualSad: number } {
  const margin = maxShift + 2;
  const roiX0 = Math.max(margin, Math.floor(width * 0.22));
  const roiX1 = Math.min(width - margin, Math.ceil(width * 0.78));
  const roiY0 = Math.max(margin, Math.floor(height * 0.22));
  const roiY1 = Math.min(height - margin, Math.ceil(height * 0.78));

  if (roiX1 <= roiX0 + 8 || roiY1 <= roiY0 + 8) {
    return { dx: 0, dy: 0, residualSad: 0 };
  }

  const evalSad = (dx: number, dy: number, step: number): number => {
    let sum = 0;
    let count = 0;
    for (let y = roiY0; y < roiY1; y += step) {
      const refRow = y * width;
      const movRow = (y + dy) * width;
      for (let x = roiX0; x < roiX1; x += step) {
        const rp = (refRow + x) * 4;
        const mp = (movRow + x + dx) * 4;
        if (
          isSpecularGlarePixel(ref[rp], ref[rp + 1], ref[rp + 2], highlightThreshold) ||
          isSpecularGlarePixel(moving[mp], moving[mp + 1], moving[mp + 2], highlightThreshold)
        ) {
          continue;
        }
        sum += Math.abs(ref[rp + 1] - moving[mp + 1] * gain);
        count++;
      }
    }
    return count >= 16 ? sum / count : Number.POSITIVE_INFINITY;
  };

  let bestDx = 0;
  let bestDy = 0;
  let bestScore = evalSad(0, 0, 2);

  const coarseStep = maxShift >= 4 ? 2 : 1;
  for (let dy = -maxShift; dy <= maxShift; dy += coarseStep) {
    for (let dx = -maxShift; dx <= maxShift; dx += coarseStep) {
      if (dx === 0 && dy === 0) continue;
      const score = evalSad(dx, dy, 2);
      if (score < bestScore) {
        bestScore = score;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  const fineStartX = Math.max(-maxShift, bestDx - 2);
  const fineEndX = Math.min(maxShift, bestDx + 2);
  const fineStartY = Math.max(-maxShift, bestDy - 2);
  const fineEndY = Math.min(maxShift, bestDy + 2);
  bestScore = evalSad(bestDx, bestDy, 1);

  for (let dy = fineStartY; dy <= fineEndY; dy++) {
    for (let dx = fineStartX; dx <= fineEndX; dx++) {
      const score = evalSad(dx, dy, 1);
      if (score < bestScore) {
        bestScore = score;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  return {
    dx: bestDx,
    dy: bestDy,
    residualSad: Number.isFinite(bestScore) ? bestScore : 999,
  };
}

/**
 * Computes mean Green brightness of non-glare pixels in the central ROI
 * for inter-frame AE gain equalization.
 */
function computeRoiMeanGreen(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  highlightThreshold: number,
): number {
  const x0 = Math.floor(width * 0.25);
  const x1 = Math.ceil(width * 0.75);
  const y0 = Math.floor(height * 0.25);
  const y1 = Math.ceil(height * 0.75);
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 2) {
    const row = y * width;
    for (let x = x0; x < x1; x += 2) {
      const p = (row + x) * 4;
      if (isSpecularGlarePixel(rgba[p], rgba[p + 1], rgba[p + 2], highlightThreshold)) continue;
      sum += rgba[p + 1];
      count++;
    }
  }
  return count > 0 ? sum / count : 128;
}

/**
 * Builds a 3x3 feathered validity weight map (0 = specular glare, 1 = clean skin)
 * so glare boundaries blend smoothly without creating hard step edges for Gabor filters.
 */
function buildFeatheredCleanWeightMap(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  highlightThreshold: number,
): Float32Array {
  const total = width * height;
  const raw = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    raw[i] = isSpecularGlarePixel(rgba[p], rgba[p + 1], rgba[p + 2], highlightThreshold) ? 0 : 1;
  }

  const feathered = new Float32Array(total);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x;
      // Keep specular pixels strictly at 0 weight so glare never leaks into the average
      if (raw[idx] === 0) {
        feathered[idx] = 0;
        continue;
      }
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      let sum = 0;
      let cnt = 0;
      for (let ny = y0; ny <= y1; ny++) {
        const nRow = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          sum += raw[nRow + nx];
          cnt++;
        }
      }
      feathered[idx] = cnt > 0 ? sum / cnt : 1;
    }
  }
  return feathered;
}

/**
 * Aligns a burst of rapid camera frames, equalizes inter-frame exposure drift,
 * rejects shaken/rotated outlier frames via residual SAD, feathers specular glare masks,
 * and averages the aligned samples to suppress ISO sensor noise and rescue faint ridges.
 */
export function stackAlignedFrames(
  frames: Uint8ClampedArray[],
  width: number,
  height: number,
  options?: MultiFrameStackOptions,
): MultiFrameStackResult {
  const expectedLen = width * height * 4;
  const validFrames = frames.filter((f) => f && f.length >= expectedLen);

  if (validFrames.length === 0) {
    return {
      rgba: new Uint8ClampedArray(expectedLen),
      usedFrames: 0,
      rejectedFrames: 0,
      referenceIndex: 0,
      shifts: [],
      residualSads: [],
      glareMaskedPixels: 0,
    };
  }

  if (validFrames.length === 1) {
    return {
      rgba: new Uint8ClampedArray(validFrames[0]),
      usedFrames: 1,
      rejectedFrames: 0,
      referenceIndex: 0,
      shifts: [{ dx: 0, dy: 0 }],
      residualSads: [0],
      glareMaskedPixels: 0,
    };
  }

  const maxShiftPx = Math.max(
    0,
    Math.min(Math.floor(Math.min(width, height) * 0.12), options?.maxShiftPx ?? 10),
  );
  const highlightThreshold = options?.highlightThreshold ?? 248;

  // Choose the sharpest, cleanest frame within the agreeing majority of the burst
  const consensusWeights = computeBurstConsensusWeights(
    validFrames,
    width,
    height,
    highlightThreshold,
  );
  let referenceIndex = 0;
  let bestRefScore = -1;
  for (let i = 0; i < validFrames.length; i++) {
    const score =
      scoreReferenceFrame(validFrames[i], width, height, highlightThreshold) *
      consensusWeights[i];
    if (score > bestRefScore) {
      bestRefScore = score;
      referenceIndex = i;
    }
  }

  const ref = validFrames[referenceIndex];
  const frameMeanGs = validFrames.map((frame) =>
    Math.max(20, computeRoiMeanGreen(frame, width, height, highlightThreshold)),
  );
  const refMeanG = frameMeanGs[referenceIndex];
  const alignGains = validFrames.map((_, idx) =>
    idx === referenceIndex ? 1 : Math.max(0.78, Math.min(1.28, refMeanG / frameMeanGs[idx])),
  );

  const alignmentResults = validFrames.map((frame, idx) =>
    idx === referenceIndex
      ? { dx: 0, dy: 0, residualSad: 0 }
      : estimateTranslationShift(
          ref,
          frame,
          width,
          height,
          maxShiftPx,
          highlightThreshold,
          alignGains[idx],
        ),
  );

  const shifts: FrameShift[] = alignmentResults.map((r) => ({ dx: r.dx, dy: r.dy }));
  const residualSads: number[] = alignmentResults.map((r) => Math.round(r.residualSad * 100) / 100);

  // Reject shaken / rotated / blurred outlier frames whose residual SAD greatly exceeds burst median
  const nonRefSads = residualSads
    .filter((_, idx) => idx !== referenceIndex)
    .slice()
    .sort((a, b) => a - b);
  const medianSad =
    nonRefSads.length > 0 ? nonRefSads[Math.floor(nonRefSads.length / 2)] : 0;
  const outlierLimit = Math.max(16, medianSad * 1.65);

  const acceptedIndices: number[] = [];
  for (let i = 0; i < validFrames.length; i++) {
    if (i === referenceIndex || residualSads[i] <= outlierLimit) {
      acceptedIndices.push(i);
    }
  }
  const rejectedFrames = validFrames.length - acceptedIndices.length;

  // Equalize final output brightness toward the median ROI exposure of accepted frames
  const acceptedMeans = acceptedIndices.map((idx) => frameMeanGs[idx]).sort((a, b) => a - b);
  const targetMeanG = acceptedMeans[Math.floor(acceptedMeans.length / 2)] ?? refMeanG;
  const frameGains = validFrames.map((_, idx) =>
    Math.max(0.78, Math.min(1.28, targetMeanG / frameMeanGs[idx])),
  );

  // Precompute feathered glare weight maps for accepted frames
  const weightMaps = new Map<number, Float32Array>();
  for (const idx of acceptedIndices) {
    weightMaps.set(
      idx,
      buildFeatheredCleanWeightMap(validFrames[idx], width, height, highlightThreshold),
    );
  }

  const out = new Uint8ClampedArray(expectedLen);
  let glareMaskedPixels = 0;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let weightSum = 0;
      let clippedSeen = 0;

      // Fallback if every frame is specularly clipped at this coordinate: keep darkest sample
      let minLuma = 999;
      let fbR = 0;
      let fbG = 0;
      let fbB = 0;

      for (let k = 0; k < acceptedIndices.length; k++) {
        const f = acceptedIndices[k];
        const sx = x + shifts[f].dx;
        const sy = y + shifts[f].dy;
        if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;

        const sIdx = sy * width + sx;
        const sp = sIdx * 4;
        const frame = validFrames[f];
        const gain = frameGains[f];
        const r = Math.max(0, Math.min(255, frame[sp] * gain));
        const g = Math.max(0, Math.min(255, frame[sp + 1] * gain));
        const b = Math.max(0, Math.min(255, frame[sp + 2] * gain));
        const w = weightMaps.get(f)![sIdx];

        if (w <= 0.001) {
          clippedSeen++;
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          if (luma < minLuma) {
            minLuma = luma;
            fbR = Math.round(r);
            fbG = Math.round(g);
            fbB = Math.round(b);
          }
          continue;
        }

        rSum += r * w;
        gSum += g * w;
        bSum += b * w;
        weightSum += w;
      }

      const dp = (rowOffset + x) * 4;
      if (weightSum > 0.05) {
        if (clippedSeen > 0) glareMaskedPixels++;
        out[dp] = Math.round(rSum / weightSum);
        out[dp + 1] = Math.round(gSum / weightSum);
        out[dp + 2] = Math.round(bSum / weightSum);
      } else {
        out[dp] = fbR;
        out[dp + 1] = fbG;
        out[dp + 2] = fbB;
      }
      out[dp + 3] = 255;
    }
  }

  return {
    rgba: out,
    usedFrames: acceptedIndices.length,
    rejectedFrames,
    referenceIndex,
    shifts,
    residualSads,
    glareMaskedPixels,
  };
}
