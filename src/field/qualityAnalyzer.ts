import type { TriggerSensitivity } from './types';
import { STILLNESS_CONFIG, type StillnessLevel } from './stillnessLevel';

export type LiveRingState = 'red' | 'yellow' | 'green';
export type CaptureQualityLevel = 'good' | 'fair' | 'poor';

export interface OvalQualityMetrics {
  state: LiveRingState;
  qualityLevel: CaptureQualityLevel;
  sharpnessOk: boolean;
  lightOk: boolean;
  steadyOk: boolean;
  backlightDetected: boolean;
  /** Fraction (0..1) of fingertip core blocks containing coherent periodic papillary ridges */
  ridgeCoverage: number;
  /** Normalized 0..100 genuine biometric ridge visibility score */
  sharpnessScore: number;
  /** Mean brightness 0..255 inside inner fingertip core */
  brightnessMean: number;
  /** Mean frame-to-frame luminance movement 0..255 inside inner core */
  motionDelta: number;
  /** Clear, non-technical 1-line German instruction */
  guidanceText: string;
  /** Honest human-readable quality verdict for review screen */
  qualityRatingText: string;
  /** Compact grayscale snapshot for next-frame motion comparison */
  lumaFrame: Float32Array;
}

/**
 * Fast separable box blur for subtracting curved-finger illumination ramps
 * so subtle real-skin papillary ridges (±2.4..10 gray levels) oscillate cleanly around 0.
 */
function computeFastLocalMean(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  const r = Math.max(2, Math.round(radius));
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

interface CandidateRidgeBlock {
  bx: number;
  by: number;
  theta: number;
  lag: number;
  strength: number;
}

/**
 * Biometric real-time fingerprint ridge verifier calibrated for real smartphone cameras.
 *
 * Strictly separates genuine human papillary ridges from non-fingerprint scenes
 * (textured plaster walls / Raufaser, room corners, toys, fabric, blurry skin, backlit
 * silhouettes, and high-ISO sensor noise) via 4 physical fingerprint invariants:
 * 1. Strong 1D structure-tensor anisotropy (parallel ridge coherence >= 0.38..0.42).
 * 2. Tangent-continuity persistence (elongated lines survive tangent averaging; stucco bumps cancel).
 * 3. True narrow-band spatial periodicity via normalized autocorrelation: deep anti-phase
 *    valley trough at lambda/2 followed by a strong in-phase recurrence peak at lambda (4..14px).
 * 4. Global fingertip pitch & orientation-flow consensus across the inner oval.
 */
export function analyzeOvalFrame(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  prevLuma: Float32Array | null;
  sensitivity: TriggerSensitivity;
  stillnessLevel?: StillnessLevel;
}): OvalQualityMetrics {
  const { rgba, width, height, prevLuma, sensitivity, stillnessLevel } = params;
  const total = width * height;
  const lumaFrame = new Float32Array(total);
  const skinRidge = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    lumaFrame[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    // Green+Blue channel preserves 2-3x stronger papillary ridges on human skin
    skinRidge[i] = 0.1 * r + 0.6 * g + 0.3 * b;
  }

  const cx = width * 0.5;
  const cy = height * 0.5;
  const coreRx = width * 0.23;
  const coreRy = height * 0.28;
  const outerRx = width * 0.45;
  const outerRy = height * 0.45;

  let coreCount = 0;
  let coreLumaSum = 0;
  let coreDarkPixels = 0;
  let coreBrightPixels = 0;
  let motionSum = 0;

  let outerCount = 0;
  let outerLumaSum = 0;

  const hasPrev = prevLuma !== null && prevLuma.length === total;

  for (let y = 2; y < height - 2; y++) {
    const dyCore = (y - cy) / coreRy;
    const dyCore2 = dyCore * dyCore;
    const dyOuter = (y - cy) / outerRy;
    const dyOuter2 = dyOuter * dyOuter;
    if (dyOuter2 > 1) continue;

    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      const dxCore = (x - cx) / coreRx;
      const inCore = dxCore * dxCore + dyCore2 <= 1;
      const idx = row + x;
      const c = lumaFrame[idx];

      if (inCore) {
        coreCount++;
        coreLumaSum += c;
        if (c < 52) coreDarkPixels++;
        if (c > 240) coreBrightPixels++;
        if (hasPrev && prevLuma) {
          motionSum += Math.abs(c - prevLuma[idx]);
        }
      } else {
        const dxOuter = (x - cx) / outerRx;
        if (dxOuter * dxOuter + dyOuter2 <= 1) {
          outerCount++;
          outerLumaSum += c;
        }
      }
    }
  }

  if (coreCount === 0) {
    return {
      state: 'red',
      qualityLevel: 'poor',
      sharpnessOk: false,
      lightOk: false,
      steadyOk: false,
      backlightDetected: false,
      ridgeCoverage: 0,
      sharpnessScore: 0,
      brightnessMean: 0,
      motionDelta: 0,
      guidanceText: 'Kein Fingerabdruck erkannt – Finger mittig ins Oval halten',
      qualityRatingText: 'Kein klarer Fingerabdruck erkannt – bitte nochmal aufnehmen',
      lumaFrame,
    };
  }

  const brightnessMean = coreLumaSum / coreCount;
  const coreDarkRatio = coreDarkPixels / coreCount;
  const coreBrightRatio = coreBrightPixels / coreCount;
  const outerMean = outerCount > 0 ? outerLumaSum / outerCount : brightnessMean;
  const motionDelta = hasPrev ? motionSum / coreCount : 0;

  const backlightDetected =
    (outerMean - brightnessMean >= 55 && brightnessMean < 105) ||
    (outerMean > 175 && coreDarkRatio > 0.35);

  const isTooDark = brightnessMean < 64 || coreDarkRatio > 0.45;
  const isTooBright = brightnessMean > 232 || coreBrightRatio > 0.5;
  const lightOk = !isTooDark && !isTooBright && !backlightDetected;

  // ---------------------------------------------------------------------------
  // Detrended Skin-Ridge High-Pass + Light Center-Weighted Denoise
  // ---------------------------------------------------------------------------
  const minDim = Math.min(width, height);
  const detrendRadius = Math.max(4, Math.min(9, Math.round(minDim * 0.026)));
  const localMean = computeFastLocalMean(skinRidge, width, height, detrendRadius);
  const rawHp = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    rawHp[i] = skinRidge[i] - localMean[i];
  }

  const hp = new Float32Array(total);
  const pad = Math.min(18, Math.max(10, Math.round(minDim * 0.06)));
  const xMin = Math.max(2, Math.floor(cx - coreRx) - pad);
  const xMax = Math.min(width - 3, Math.ceil(cx + coreRx) + pad);
  const yMin = Math.max(2, Math.floor(cy - coreRy) - pad);
  const yMax = Math.min(height - 3, Math.ceil(cy + coreRy) + pad);

  for (let y = yMin - 1; y <= yMax + 1; y++) {
    const row = y * width;
    for (let x = xMin - 1; x <= xMax + 1; x++) {
      const idx = row + x;
      hp[idx] =
        (0.5 * rawHp[idx - width - 1] +
          rawHp[idx - width] +
          0.5 * rawHp[idx - width + 1] +
          rawHp[idx - 1] +
          6 * rawHp[idx] +
          rawHp[idx + 1] +
          0.5 * rawHp[idx + width - 1] +
          rawHp[idx + width] +
          0.5 * rawHp[idx + width + 1]) /
        12;
    }
  }

  const gxBuf = new Float32Array(total);
  const gyBuf = new Float32Array(total);

  for (let y = yMin; y <= yMax; y++) {
    const row = y * width;
    for (let x = xMin; x <= xMax; x++) {
      const idx = row + x;
      const gx =
        -hp[idx - width - 1] +
        hp[idx - width + 1] -
        2 * hp[idx - 1] +
        2 * hp[idx + 1] -
        hp[idx + width - 1] +
        hp[idx + width + 1];
      const gy =
        -hp[idx - width - 1] -
        2 * hp[idx - width] -
        hp[idx - width + 1] +
        hp[idx + width - 1] +
        2 * hp[idx + width] +
        hp[idx + width + 1];
      gxBuf[idx] = gx * 0.25;
      gyBuf[idx] = gy * 0.25;
    }
  }

  const blockHalf = Math.max(5, Math.min(10, Math.round(minDim * 0.04)));
  const stride = Math.max(4, Math.round(blockHalf * 0.9));
  const halfSpan = Math.max(12, Math.min(17, Math.round(minDim * 0.06)));
  const profileLen = halfSpan * 2 + 1;
  const maxLag = Math.min(15, halfSpan - 1);
  // Wide tangent strip (7..13px along ridge): true elongated papillary ridges reinforce,
  // while isotropic Raufaser / stucco bumps cancel out sharply.
  const tangentHalf = Math.max(3, Math.min(6, Math.round(blockHalf * 0.65)));

  const coreStartX = Math.max(blockHalf + 2, Math.floor(cx - coreRx));
  const coreEndX = Math.min(width - blockHalf - 3, Math.ceil(cx + coreRx));
  const coreStartY = Math.max(blockHalf + 2, Math.floor(cy - coreRy));
  const coreEndY = Math.min(height - blockHalf - 3, Math.ceil(cy + coreRy));

  // Strict biometric thresholds: accept real subtle ±2.4 skin ridges while rejecting
  // textured plaster walls (Raufaser), room corners, toys, fabric, and ISO noise.
  const minBlockContrast = sensitivity === 'gentle' ? 0.9 : 1.05;
  const minGradEnergy = sensitivity === 'gentle' ? 0.6 : 0.85;
  const minBlockCoherence = sensitivity === 'gentle' ? 0.46 : 0.52;
  const minTangentPersistence = sensitivity === 'gentle' ? 0.44 : 0.5;
  const minPeriodicityScore = sensitivity === 'gentle' ? 0.92 : 1.05;

  let totalBlocks = 0;
  const candidates: CandidateRidgeBlock[] = [];
  const profile = new Float32Array(profileLen);
  const ac = new Float32Array(maxLag + 1);

  for (let by = coreStartY + blockHalf; by <= coreEndY - blockHalf; by += stride) {
    const dy = (by - cy) / coreRy;
    if (dy * dy > 1) continue;

    for (let bx = coreStartX + blockHalf; bx <= coreEndX - blockHalf; bx += stride) {
      const dx = (bx - cx) / coreRx;
      if (dx * dx + dy * dy > 1) continue;

      totalBlocks++;

      let jxx = 0;
      let jyy = 0;
      let jxy = 0;
      let lumaSum = 0;
      let hpSum = 0;
      let hpSqSum = 0;
      let n = 0;

      for (let y = by - blockHalf; y <= by + blockHalf; y++) {
        const row = y * width;
        for (let x = bx - blockHalf; x <= bx + blockHalf; x++) {
          const idx = row + x;
          lumaSum += lumaFrame[idx];
          const v = hp[idx];
          hpSum += v;
          hpSqSum += v * v;
          const gx = gxBuf[idx];
          const gy = gyBuf[idx];
          jxx += gx * gx;
          jyy += gy * gy;
          jxy += gx * gy;
          n++;
        }
      }

      if (n === 0) continue;

      const blockLumaMean = lumaSum / n;
      if (blockLumaMean < 44 || blockLumaMean > 240) continue;

      const hpMean = hpSum / n;
      const blockVar = Math.max(0, hpSqSum / n - hpMean * hpMean);
      const blockStd = Math.sqrt(blockVar);
      if (blockStd < minBlockContrast) continue;

      const trace = jxx + jyy;
      const meanGradEnergy = trace / n;
      if (meanGradEnergy < minGradEnergy) continue;

      const diff = jxx - jyy;
      const coherence = Math.sqrt(diff * diff + 4 * jxy * jxy) / (trace + 1e-6);
      if (coherence < minBlockCoherence) continue;

      // Dominant gradient direction (perpendicular to parallel ridge lines)
      const theta = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
      const nx = Math.cos(theta);
      const ny = Math.sin(theta);

      // 1D profile perpendicular to ridges, averaged along the ridge tangent
      let profSum = 0;
      for (let s = -halfSpan; s <= halfSpan; s++) {
        let acc = 0;
        let cnt = 0;
        for (let t = -tangentHalf; t <= tangentHalf; t++) {
          const sx = Math.round(bx + s * nx - t * ny);
          const sy = Math.round(by + s * ny + t * nx);
          if (sx >= 1 && sx < width - 1 && sy >= 1 && sy < height - 1) {
            acc += hp[sy * width + sx];
            cnt++;
          }
        }
        const val = cnt > 0 ? acc / cnt : 0;
        profile[s + halfSpan] = val;
        profSum += val;
      }

      const profMean = profSum / profileLen;
      let profVar = 0;
      for (let k = 0; k < profileLen; k++) {
        const d = profile[k] - profMean;
        profile[k] = d;
        profVar += d * d;
      }
      profVar /= profileLen;

      // Invariant 2: Parallel ridges survive wide tangent averaging; stucco bumps cancel out
      const tangentPersistence = blockVar > 0.2 ? profVar / blockVar : 0;
      if (tangentPersistence < minTangentPersistence) continue;

      // Invariant 3: Multi-cycle normalized autocorrelation periodicity R(lag)
      ac.fill(0);
      for (let lag = 1; lag <= maxLag; lag++) {
        let num = 0;
        let d1 = 0;
        let d2 = 0;
        const limit = profileLen - lag;
        for (let k = 0; k < limit; k++) {
          const a = profile[k];
          const b = profile[k + lag];
          num += a * b;
          d1 += a * a;
          d2 += b * b;
        }
        ac[lag] = d1 > 1e-6 && d2 > 1e-6 ? num / Math.sqrt(d1 * d2) : 0;
      }

      // True papillary ridges oscillate periodically across multiple consecutive ridges:
      // deep anti-phase trough at lam/2, strong in-phase peak at lam, AND second trough at 1.5*lam
      let bestPeriodicity = 0;
      let bestLag = 0;
      for (let lam = 4; lam <= maxLag; lam++) {
        const half = Math.round(lam / 2);
        const halfLo = Math.max(2, half - 1);
        const halfHi = Math.min(maxLag, half + 1);
        const trough = Math.min(ac[half], ac[halfLo], ac[halfHi]);
        const peak = ac[lam];
        const isLocalPeak = peak >= ac[lam - 1] && (lam === maxLag || peak >= ac[lam + 1]);
        const lag15 = Math.round(lam * 1.5);
        const secondCycleOk =
          lag15 > maxLag ||
          Math.min(ac[lag15], ac[Math.max(2, lag15 - 1)], ac[Math.min(maxLag, lag15 + 1)]) <=
            -0.12;
        if (isLocalPeak && peak >= 0.4 && trough <= -0.32 && secondCycleOk) {
          const periodicity = peak - trough;
          if (periodicity > bestPeriodicity) {
            bestPeriodicity = periodicity;
            bestLag = lam;
          }
        }
      }

      if (bestPeriodicity >= minPeriodicityScore && bestLag >= 4) {
        const contrastFactor = Math.min(1, blockStd / 4.2);
        const coherenceFactor = Math.min(1, (coherence - 0.34) / 0.45);
        const periodicityFactor = Math.min(1, (bestPeriodicity - 0.65) / 0.95);
        const strength =
          0.32 + 0.68 * (contrastFactor * 0.38 + coherenceFactor * 0.28 + periodicityFactor * 0.34);
        candidates.push({ bx, by, theta, lag: bestLag, strength });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Invariant 4: Global Fingertip Pitch & Smooth Orientation-Flow Consensus
  // ---------------------------------------------------------------------------
  let validRidgeBlocks = 0;
  let ridgeStrengthSum = 0;
  let flowMultiplier = 1;

  if (candidates.length >= 3) {
    const sortedLags = candidates.map((c) => c.lag).sort((a, b) => a - b);
    const medianLag = sortedLags[Math.floor(sortedLags.length / 2)];
    const consistent = candidates.filter((c) => Math.abs(c.lag - medianLag) <= 2.5);

    validRidgeBlocks = consistent.length;
    for (const b of consistent) {
      ridgeStrengthSum += b.strength;
    }

    // Measure orientation flow continuity between nearby valid blocks
    const neighborRadiusSq = Math.pow(stride * 2.25, 2);
    let alignSum = 0;
    let pairCount = 0;
    for (let i = 0; i < consistent.length; i++) {
      const a = consistent[i];
      for (let j = i + 1; j < consistent.length; j++) {
        const b = consistent[j];
        const ddx = a.bx - b.bx;
        const ddy = a.by - b.by;
        if (ddx * ddx + ddy * ddy <= neighborRadiusSq) {
          alignSum += Math.cos(2 * (a.theta - b.theta));
          pairCount++;
        }
      }
    }

    if (pairCount >= 4) {
      const flowSmoothness = alignSum / pairCount;
      // Chaotic unrelated edges in clutter have low neighbor orientation agreement
      if (flowSmoothness < 0.35) {
        flowMultiplier = Math.max(0.25, flowSmoothness / 0.35);
      }
    }
  }

  const ridgeCoverage = totalBlocks > 0 ? validRidgeBlocks / totalBlocks : 0;
  const meanRidgeStrength = validRidgeBlocks > 0 ? ridgeStrengthSum / validRidgeBlocks : 0;

  const coverageNorm = Math.min(1, ridgeCoverage / 0.46);
  const rawScore =
    (coverageNorm * 0.48 + meanRidgeStrength * coverageNorm * 0.62) * 100 * flowMultiplier;
  const sharpnessScore = Math.max(0, Math.min(100, Math.round(rawScore)));

  const sharpGreenMin = sensitivity === 'gentle' ? 32 : 38;
  const sharpYellowMin = sensitivity === 'gentle' ? 18 : 22;
  const minCoverageForGreen = sensitivity === 'gentle' ? 0.18 : 0.22;
  const minCoverageForYellow = 0.11;

  // Calibrated for real handheld macro photography; when the operator selects one of the
  // 3 stillness levels next to the lens control, use its exact motion tolerance thresholds.
  const stillnessCfg = stillnessLevel ? STILLNESS_CONFIG[stillnessLevel] : null;
  const motionGreenMax = stillnessCfg
    ? stillnessCfg.motionGreenMax
    : sensitivity === 'gentle'
      ? 19.5
      : 15.5;
  const motionYellowMax = stillnessCfg
    ? stillnessCfg.motionYellowMax
    : sensitivity === 'gentle'
      ? 28.0
      : 23.5;

  const sharpnessOk =
    lightOk && sharpnessScore >= sharpGreenMin && ridgeCoverage >= minCoverageForGreen;
  const steadyOk = motionDelta <= motionGreenMax;

  let state: LiveRingState;
  let guidanceText: string;

  if (backlightDetected) {
    state = 'red';
    guidanceText = 'Gegenlicht – Licht einschalten oder Hintergrund wechseln';
  } else if (isTooDark) {
    state = 'red';
    guidanceText = 'Mehr Licht einschalten';
  } else if (isTooBright) {
    state = 'red';
    guidanceText = 'Zu hell – Licht etwas reduzieren';
  } else if (sharpnessScore < sharpYellowMin || ridgeCoverage < minCoverageForYellow) {
    state = 'red';
    guidanceText = 'Kein Fingerabdruck erkannt – Finger mittig ins Oval halten';
  } else if (!steadyOk) {
    state = motionDelta <= motionYellowMax ? 'yellow' : 'red';
    guidanceText = 'Etwas ruhiger halten';
  } else if (!sharpnessOk) {
    state = 'yellow';
    guidanceText = 'Abstand leicht anpassen – fast scharf';
  } else {
    state = 'green';
    guidanceText = 'Perfekt – wird aufgenommen…';
  }

  let qualityLevel: CaptureQualityLevel;
  let qualityRatingText: string;

  if (backlightDetected) {
    qualityLevel = 'poor';
    qualityRatingText = 'Gegenlicht – Finger zu dunkel, bitte Licht einschalten';
  } else if (!lightOk) {
    qualityLevel = 'poor';
    qualityRatingText = isTooDark
      ? 'Aufnahme zu dunkel – bitte mit Licht neu aufnehmen'
      : 'Aufnahme zu hell – bitte erneut aufnehmen';
  } else if (sharpnessScore >= 54 && ridgeCoverage >= 0.28) {
    qualityLevel = 'good';
    qualityRatingText = 'Sehr klare Linien erkannt';
  } else if (sharpnessScore >= 36 && ridgeCoverage >= 0.19) {
    qualityLevel = 'fair';
    qualityRatingText = 'Gute Aufnahme – Linien sichtbar';
  } else {
    qualityLevel = 'poor';
    qualityRatingText = 'Kein klarer Fingerabdruck erkannt – bitte nochmal aufnehmen';
  }

  return {
    state,
    qualityLevel,
    sharpnessOk,
    lightOk,
    steadyOk,
    backlightDetected,
    ridgeCoverage,
    sharpnessScore,
    brightnessMean,
    motionDelta,
    guidanceText,
    qualityRatingText,
    lumaFrame,
  };
}
