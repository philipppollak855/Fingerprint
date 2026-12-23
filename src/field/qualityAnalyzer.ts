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
  /** Fraction (0..1) of fingertip core blocks containing coherent parallel papillary ridges */
  ridgeCoverage: number;
  /** Normalized 0..100 genuine ridge visibility score */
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
 * so subtle real-skin papillary ridges (±2.5..10 gray levels) oscillate cleanly around 0.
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

/**
 * Real-time fingerprint ridge quality analyzer calibrated for REAL smartphone skin photos.
 *
 * Balances two real-world demands simultaneously:
 * 1. Reliably detects genuine subtle papillary ridges on human skin (±2.5..10 gray levels),
 *    using the Green+Blue skin ridge channel, local illumination detrending (removing 3D
 *    curved-finger shading ramps), and a gentle center-weighted filter that preserves
 *    fine 3.5..9px ridge wavelengths.
 * 2. Strictly rejects false positives: backlit dark finger silhouettes against bright
 *    monitors/windows, blurry out-of-focus skin, random high-ISO sensor noise, and
 *    single step edges without periodic parallel ridge-valley oscillations.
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
    // Standard luma for exposure/backlight/motion
    lumaFrame[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    // Green+Blue channel preserves 2-3x stronger papillary ridges on human skin
    skinRidge[i] = 0.10 * r + 0.60 * g + 0.30 * b;
  }

  const cx = width * 0.5;
  const cy = height * 0.5;
  // Inner fingertip pad core — stays inside slender fingers & avoids background clutter
  const coreRx = width * 0.22;
  const coreRy = height * 0.27;
  // Outer surround ring used solely for backlight detection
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
      guidanceText: 'Finger mittig in das Oval halten',
      qualityRatingText: 'Linien nicht klar erkennbar – bitte nochmal aufnehmen',
      lumaFrame,
    };
  }

  const brightnessMean = coreLumaSum / coreCount;
  const coreDarkRatio = coreDarkPixels / coreCount;
  const coreBrightRatio = coreBrightPixels / coreCount;
  const outerMean = outerCount > 0 ? outerLumaSum / outerCount : brightnessMean;
  const motionDelta = hasPrev ? motionSum / coreCount : 0;

  // Backlight detection: dark fingertip core surrounded by bright monitor/window/light source
  const backlightDetected =
    (outerMean - brightnessMean >= 55 && brightnessMean < 105) ||
    (outerMean > 175 && coreDarkRatio > 0.35);

  const isTooDark = brightnessMean < 64 || coreDarkRatio > 0.45;
  const isTooBright = brightnessMean > 232 || coreBrightRatio > 0.5;
  const lightOk = !isTooDark && !isTooBright && !backlightDetected;

  // ---------------------------------------------------------------------------
  // Detrended Skin-Ridge High-Pass + Light Center-Weighted Denoise
  // ---------------------------------------------------------------------------
  // Removes curved-finger lighting gradients so genuine low-amplitude papillary ridges
  // oscillate cleanly around zero without being masked by 3D shading slopes.
  const detrendRadius = Math.max(4, Math.min(9, Math.round(Math.min(width, height) * 0.026)));
  const localMean = computeFastLocalMean(skinRidge, width, height, detrendRadius);
  const rawHp = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    rawHp[i] = skinRidge[i] - localMean[i];
  }

  // Light center-weighted kernel [0.5 1 0.5; 1 6 1; 0.5 1 0.5] / 12
  // Dampens single-pixel ISO speckle while preserving >78% of 3.5..5px real skin ridge contrast
  const hp = new Float32Array(total);
  const xMin = Math.max(2, Math.floor(cx - coreRx) - 3);
  const xMax = Math.min(width - 3, Math.ceil(cx + coreRx) + 3);
  const yMin = Math.max(2, Math.floor(cy - coreRy) - 3);
  const yMax = Math.min(height - 3, Math.ceil(cy + coreRy) + 3);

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

  // Precompute Sobel gradients on the detrended ridge signal inside core bounding box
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

  // Adaptive block size scaled cleanly for 120..360px analysis buffers
  const blockHalf = Math.max(5, Math.min(10, Math.round(Math.min(width, height) * 0.044)));
  const stride = Math.max(4, Math.round(blockHalf * 0.9));

  let totalBlocks = 0;
  let validRidgeBlocks = 0;
  let ridgeStrengthSum = 0;

  // Calibrated specifically for real smartphone video feeds of human skin ridges
  // (compressed H.264/VP8 fingertip detrended std typically 1.2..6.5) while staying
  // safely above out-of-focus blur (< 0.65) and random ISO noise (coherence < 0.22)
  const minBlockContrast = sensitivity === 'gentle' ? 0.85 : 1.05;
  const minGradEnergy = sensitivity === 'gentle' ? 0.55 : 0.85;
  const minBlockCoherence = sensitivity === 'gentle' ? 0.22 : 0.26;

  for (let by = yMin + blockHalf; by <= yMax - blockHalf; by += stride) {
    const dy = (by - cy) / coreRy;
    if (dy * dy > 1) continue;

    for (let bx = xMin + blockHalf; bx <= xMax - blockHalf; bx += stride) {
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
      // Reject blocks that are crushed pitch-dark or clipped white
      if (blockLumaMean < 44 || blockLumaMean > 240) continue;

      const hpMean = hpSum / n;
      const blockStd = Math.sqrt(Math.max(0, hpSqSum / n - hpMean * hpMean));
      if (blockStd < minBlockContrast) continue;

      const trace = jxx + jyy;
      const meanGradEnergy = trace / n;
      if (meanGradEnergy < minGradEnergy) continue;

      // Structure tensor orientation coherence (0 = random ISO noise, 1 = crisp parallel ridges)
      const diff = jxx - jyy;
      const coherence = Math.sqrt(diff * diff + 4 * jxy * jxy) / (trace + 1e-6);
      if (coherence < minBlockCoherence) continue;

      // Dominant gradient direction (perpendicular to ridge lines)
      const theta = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
      const nx = Math.cos(theta);
      const ny = Math.sin(theta);

      // Sample 1D detrended profile perpendicular to the ridges (averaging 5px along tangent
      // suppresses remaining random noise while amplifying parallel papillary ridges)
      const halfSpan = Math.min(blockHalf + 2, 12);
      const profileLen = halfSpan * 2 + 1;
      const profile = new Float32Array(profileLen);
      let profSum = 0;

      for (let s = -halfSpan; s <= halfSpan; s++) {
        let acc = 0;
        let cnt = 0;
        for (let t = -2; t <= 2; t++) {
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
      const deadband = Math.max(0.35, blockStd * 0.14);
      let signChanges = 0;
      let prevSign = 0;
      let posPeaks = 0;
      let negPeaks = 0;

      for (let k = 0; k < profileLen; k++) {
        const delta = profile[k] - profMean;
        const sign = delta > deadband ? 1 : delta < -deadband ? -1 : 0;
        if (sign !== 0) {
          if (prevSign === 0) {
            if (sign > 0) posPeaks++;
            else negPeaks++;
          } else if (sign !== prevSign) {
            signChanges++;
            if (sign > 0) posPeaks++;
            else negPeaks++;
          }
          prevSign = sign;
        }
      }

      // Real papillary ridges cross mean at least twice with recurring ridges & valleys
      // (a single silhouette step edge has only 1 overshoot transition -> posPeaks=1, negPeaks=1, signChanges=1)
      if (signChanges >= 2 && (posPeaks >= 2 || negPeaks >= 2)) {
        validRidgeBlocks++;
        // Saturate nicely for real smartphone skin contrast (~4.2 gray-level detrended std = full clarity)
        const contrastFactor = Math.min(1, blockStd / 4.2);
        const coherenceFactor = Math.min(1, (coherence - 0.18) / 0.48);
        ridgeStrengthSum += 0.38 + 0.62 * contrastFactor * coherenceFactor;
      }
    }
  }

  const ridgeCoverage = totalBlocks > 0 ? validRidgeBlocks / totalBlocks : 0;
  const meanRidgeStrength = validRidgeBlocks > 0 ? ridgeStrengthSum / validRidgeBlocks : 0;

  // Normalize score so even a slender real finger covering ~28% of the oval scores cleanly green
  const coverageNorm = Math.min(1, ridgeCoverage / 0.48);
  const rawScore = (coverageNorm * 0.52 + meanRidgeStrength * coverageNorm * 0.58) * 100;
  const sharpnessScore = Math.max(0, Math.min(100, Math.round(rawScore)));

  const sharpGreenMin = sensitivity === 'gentle' ? 22 : 28;
  const sharpYellowMin = sensitivity === 'gentle' ? 12 : 15;
  const minCoverageForGreen = sensitivity === 'gentle' ? 0.13 : 0.17;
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
  } else if (sharpnessScore < sharpYellowMin || ridgeCoverage < 0.08) {
    state = 'red';
    guidanceText = 'Keine Linien erkennbar – näher heran oder scharfstellen';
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
  } else if (sharpnessScore >= 46 && ridgeCoverage >= 0.24) {
    qualityLevel = 'good';
    qualityRatingText = 'Sehr klare Linien erkannt';
  } else if (sharpnessScore >= 26 && ridgeCoverage >= 0.14) {
    qualityLevel = 'fair';
    qualityRatingText = 'Gute Aufnahme – Linien sichtbar';
  } else {
    qualityLevel = 'poor';
    qualityRatingText = 'Linien nicht klar erkennbar – bitte nochmal aufnehmen';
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
