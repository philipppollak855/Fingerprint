import type { FineTuneSettings } from '../types';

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
}

export interface CachedRidgeField {
  width: number;
  height: number;
  /** Continuous Gabor-enhanced ridge response (positive = ridge, negative = valley) */
  response: Float32Array;
  /** Per-pixel local ridge coherence confidence [0..1] */
  confidence: Float32Array;
  /** Effective fingertip mask */
  mask: FingertipMask;
  /** Estimated ridge wavelength in pixels */
  ridgeWavelengthPx: number;
  /** Overall ridge coverage inside fingertip mask */
  ridgeCoverage: number;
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
): Float32Array {
  const total = width * height;
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    out[i] = 0.08 * rgba[p] + 0.62 * rgba[p + 1] + 0.30 * rgba[p + 2];
  }
  return out;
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
 * Computes soft skin-likeness score [0..1] per pixel using YCbCr skin locus.
 * Works across fair, medium, and deeper skin tones while rejecting white paper,
 * bright monitors, and grayish/neutral/cool backgrounds.
 */
function computeSkinLikelihood(r: number, g: number, b: number): number {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  if (y < 32 || y > 242) return 0;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

  // Classic Chai & Ngan YCbCr skin region with gentle soft shoulders
  const cbDist = cb < 77 ? 77 - cb : cb > 127 ? cb - 127 : 0;
  const crDist = cr < 133 ? 133 - cr : cr > 177 ? cr - 177 : 0;
  const dist = Math.hypot(cbDist, crDist);
  if (dist > 14) return 0;
  return Math.max(0, 1 - dist / 14);
}

/**
 * Estimates the fingertip pad ellipse automatically from the real photograph using
 * block-wise ridge coherence, ridge periodicity, skin chroma, and center-prior.
 * Works for both real finger photos (masking out tables, papers, monitors) and ink prints.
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
}): FingertipMask {
  const { rgba, width, height, gridCols, gridRows, blockStep, blockCoherence, blockRidgeEnergy } =
    params;

  // Measure whether the center of the image is a skin-tone finger photo or a neutral ink-on-paper print
  let centerSkinSum = 0;
  let centerSampleCount = 0;
  const cX0 = Math.floor(width * 0.35);
  const cX1 = Math.floor(width * 0.65);
  const cY0 = Math.floor(height * 0.3);
  const cY1 = Math.floor(height * 0.7);
  for (let y = cY0; y < cY1; y += 3) {
    for (let x = cX0; x < cX1; x += 3) {
      const p = (y * width + x) * 4;
      centerSkinSum += computeSkinLikelihood(rgba[p], rgba[p + 1], rgba[p + 2]);
      centerSampleCount++;
    }
  }
  const isSkinPhoto = centerSampleCount > 0 && centerSkinSum / centerSampleCount > 0.35;

  // Compute block weights combining coherent ridge structure + skin match (if skin photo) + gentle center prior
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

      // Soft center prior avoids corners/background clutter dominating the centroid
      const r2 = nx * nx + ny * ny;
      const centerPrior = Math.exp(-r2 * 1.15);

      let skinWeight = 1.0;
      if (isSkinPhoto) {
        const p = (py * width + px) * 4;
        const skin = computeSkinLikelihood(rgba[p], rgba[p + 1], rgba[p + 2]);
        // Strongly suppress non-skin background (wooden table, white paper, dark monitor)
        if (skin < 0.2) continue;
        skinWeight = 0.3 + 0.7 * skin;
      }

      const w = coh * Math.min(1.5, Math.sqrt(eng / Math.max(0.1, maxEnergy))) * centerPrior * skinWeight;
      weights[gi] = w;
      totalWeight += w;
    }
  }

  if (totalWeight < 0.5) {
    return normalizeFingertipMask(null);
  }

  // Weighted centroid & covariance for oriented fingertip ellipse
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

  // Eigen-decomposition of 2x2 covariance (in normalized coords adjusted for aspect ratio)
  const aspect = width / Math.max(1, height);
  const aXX = covXX * aspect * aspect;
  const aYY = covYY;
  const aXY = covXY * aspect;

  const trace = aXX + aYY;
  const detTerm = Math.sqrt(Math.max(0, (aXX - aYY) * (aXX - aYY) + 4 * aXY * aXY));
  const lambda1 = Math.max(0.002, (trace + detTerm) * 0.5);
  const lambda2 = Math.max(0.002, (trace - detTerm) * 0.5);

  // Principal axis angle of the major axis relative to vertical
  let majorAngleRad = 0.5 * Math.atan2(2 * aXY, aXX - aYY);
  // Convert to clockwise tilt from vertical (0° = upright finger)
  let tiltDeg = ((majorAngleRad * 180) / Math.PI) - 90;
  while (tiltDeg > 90) tiltDeg -= 180;
  while (tiltDeg < -90) tiltDeg += 180;
  if (Math.abs(tiltDeg) > 40) {
    // Keep upright if fingerprint cluster is roughly circular
    tiltDeg = Math.max(-35, Math.min(35, tiltDeg * 0.5));
  }

  // 2.05 * sigma covers ~92% of the fingertip pad cleanly without spilling onto background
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
}): number {
  const { norm, width, height, gridCols, gridRows, blockStep, blockAngle, blockCoherence, mask } =
    params;

  const minLag = 4;
  const maxLag = Math.min(18, Math.max(10, Math.round(Math.min(width, height) * 0.025)));
  const lagScores = new Float64Array(maxLag + 1);
  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const halfSpan = 14;
  const profLen = halfSpan * 2 + 1;
  const prof = new Float32Array(profLen);

  let usedBlocks = 0;

  for (let gy = 1; gy < gridRows - 1; gy++) {
    const by = Math.round((gy + 0.5) * blockStep);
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

      for (let lag = minLag; lag <= maxLag; lag++) {
        let dot = 0;
        const count = profLen - lag;
        for (let k = 0; k < count; k++) {
          dot += prof[k] * prof[k + lag];
        }
        // Positive autocorrelation at full ridge period, weighted by coherence
        if (dot > 0) {
          lagScores[lag] += (dot / energy0) * coh;
        }
      }
      usedBlocks++;
    }
  }

  if (usedBlocks < 3) {
    return Math.max(5.5, Math.min(11, Math.min(width, height) * 0.0115));
  }

  let bestLag = Math.max(5, Math.min(10, Math.round(Math.min(width, height) * 0.011)));
  let bestScore = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    // Require local peak or top score (favor primary period over 2x harmonic)
    const harmonicPenalty = lag > 12 ? 0.88 : 1.0;
    const score = lagScores[lag] * harmonicPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  return Math.max(4.5, Math.min(14, bestLag));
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
 * Computes the complete pixel-exact 1:1 forensic Gabor ridge field for an image.
 * Cached by callers so live slider updates (contrast/brightness/edgeSoftness) run in < 5ms.
 */
export function computeForensicRidgeField(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  explicitMask?: Partial<FingertipMask> | null;
}): CachedRidgeField {
  const { rgba, width, height, explicitMask } = params;
  const total = width * height;

  // 1. Skin-ridge channel (Green + Blue emphasized)
  const signal = extractSkinRidgeChannel(rgba, width, height);

  // 2. Local illumination flattening & local contrast normalization
  const meanRadius = Math.max(5, Math.min(14, Math.round(Math.min(width, height) * 0.015)));
  const localMean = boxBlurFloat(signal, width, height, meanRadius);

  const highPass = new Float32Array(total);
  const sqBuf = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    // Dark ridges/furrows are darker than surrounding local mean -> positive highPass
    const d = localMean[i] - signal[i];
    highPass[i] = d;
    sqBuf[i] = d * d;
  }

  const varRadius = Math.max(8, Math.min(20, Math.round(meanRadius * 1.7)));
  const localVar = boxBlurFloat(sqBuf, width, height, varRadius);
  const norm = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const std = Math.sqrt(Math.max(0, localVar[i]));
    // Soft noise floor (+ 2.2) keeps flat skin/background quiet while lifting real faint ridges
    const val = highPass[i] / (std + 2.2);
    norm[i] = Math.max(-3.0, Math.min(3.0, val));
  }

  // 3. Block-wise Structure Tensor orientation field on normalized wave
  const blockStep = Math.max(8, Math.min(16, Math.round(Math.min(width, height) * 0.018)));
  const gridCols = Math.max(4, Math.floor(width / blockStep));
  const gridRows = Math.max(4, Math.floor(height / blockStep));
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
            (-norm[idx - width - 1] +
              norm[idx - width + 1] -
              2 * norm[idx - 1] +
              2 * norm[idx + 1] -
              norm[idx + width - 1] +
              norm[idx + width + 1]) *
            0.25;
          const dy =
            (-norm[idx - width - 1] -
              2 * norm[idx - width] -
              norm[idx - width + 1] +
              norm[idx + width - 1] +
              2 * norm[idx + width] +
              norm[idx + width + 1]) *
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
      // Doubled-angle orientation vector weighted by coherence & energy
      rawVx[gi] = diff;
      rawVy[gi] = 2 * jxy;
    }
  }

  // Smooth the orientation field (3x3 Gaussian on doubled-angle vectors) for seamless ridge flow
  const smoothVx = boxBlurFloat(rawVx, gridCols, gridRows, 2);
  const smoothVy = boxBlurFloat(rawVy, gridCols, gridRows, 2);
  const smoothCoh = boxBlurFloat(blockCoherence, gridCols, gridRows, 1);

  const blockAngle = new Float32Array(gridTotal);
  for (let i = 0; i < gridTotal; i++) {
    let theta = 0.5 * Math.atan2(smoothVy[i], smoothVx[i]);
    if (theta < 0) theta += Math.PI;
    blockAngle[i] = theta;
  }

  // 4. Determine effective fingertip pad mask (Gemini Vision mask OR automatic skin+coherence detector)
  const mask = explicitMask
    ? normalizeFingertipMask(explicitMask)
    : estimateAutoFingertipMask({
        rgba,
        width,
        height,
        gridCols,
        gridRows,
        blockStep,
        blockCoherence: smoothCoh,
        blockRidgeEnergy,
      });

  // 5. Auto-estimate true ridge wavelength inside the fingertip pad
  const ridgeWavelengthPx = estimateRidgeWavelength({
    norm,
    width,
    height,
    gridCols,
    gridRows,
    blockStep,
    blockAngle,
    blockCoherence: smoothCoh,
    mask,
  });

  // 5b. Compute soft per-pixel skin mask for real finger photographs so any background
  // (wood table, paper, shadow) falling inside the oval corners is 100% cleanly removed.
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
  let skinMask: Float32Array | null = null;
  if (isSkinPhoto) {
    const rawSkin = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      rawSkin[i] = computeSkinLikelihood(rgba[p], rgba[p + 1], rgba[p + 2]);
    }
    skinMask = boxBlurFloat(rawSkin, width, height, Math.max(4, Math.round(Math.min(width, height) * 0.008)));
  }

  // 6. Oriented 2D Gabor filtering strictly inside the padded fingertip mask
  const numOrientations = 16;
  const { halfSize, size, kernels } = buildGaborBank(ridgeWavelengthPx, numOrientations);

  const response = new Float32Array(total);
  const confidence = new Float32Array(total);

  const rad = (mask.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  let maskPixels = 0;
  let coherentMaskPixels = 0;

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
      let skinWeight = 1;
      if (skinMask) {
        const s = skinMask[idx];
        if (s < 0.16) continue;
        skinWeight = s < 0.55 ? (s - 0.16) / 0.39 : 1;
      }

      const gx = Math.min(gridCols - 1, Math.max(0, Math.floor(x / blockStep)));
      const gi = gy * gridCols + gx;
      const coh = smoothCoh[gi];
      const eng = blockRidgeEnergy[gi];

      if (dist2 <= 1.0) {
        maskPixels++;
        if (coh >= 0.25 && eng >= 0.05) coherentMaskPixels++;
      }

      // Quantize local normal angle into 16 precomputed zero-phase Gabor kernels
      const theta = blockAngle[gi];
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

      // Local ridge confidence suppresses smooth non-ridge skin areas & background edges
      const engFactor = Math.min(1, eng / 0.16);
      const cohFactor = Math.max(0, Math.min(1, (coh - 0.18) / 0.34));
      confidence[idx] = Math.min(1, engFactor * (0.2 + 0.8 * cohFactor) * skinWeight);
    }
  }

  const ridgeCoverage = maskPixels > 0 ? coherentMaskPixels / maskPixels : 0;

  return {
    width,
    height,
    response,
    confidence,
    mask,
    ridgeWavelengthPx,
    ridgeCoverage,
  };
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

/**
 * Convenience all-in-one forensic extraction helper (used by unit tests & one-shot callers).
 */
export function extractForensicRidges(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  fineTune: FineTuneSettings;
  explicitMask?: Partial<FingertipMask> | null;
}): ForensicExtractionResult {
  const field = computeForensicRidgeField(params);
  const alpha = renderAlphaFromRidgeField(field, params.fineTune);
  return {
    width: field.width,
    height: field.height,
    alpha,
    mask: field.mask,
    ridgeWavelengthPx: field.ridgeWavelengthPx,
    ridgeCoverage: field.ridgeCoverage,
  };
}
