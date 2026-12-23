import type { TriggerSensitivity } from './types';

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
 * Real-time fingerprint ridge quality analyzer.
 *
 * Designed specifically to resist real-world smartphone false positives such as:
 * - Backlit dark fingers silhouetted against bright monitors or windows
 * - Sharp background objects (text, monitors, walls) outside the fingertip pad
 * - High-ISO camera sensor noise on smooth/out-of-focus skin
 * - Single high-contrast silhouette edges (finger outline) without parallel ridges
 *
 * Method:
 * 1. Computes luminance & applies a 3x3 Gaussian pre-filter to suppress pixel-level ISO noise.
 * 2. Evaluates exposure strictly inside the INNER fingertip core (central ~44% x 54% oval)
 *    and compares it against the outer surround to detect strong backlighting.
 * 3. Runs a block-wise Structure Tensor + directional ridge-valley alternation test inside
 *    the inner fingertip core: a block only counts as visible ridges when it has BOTH
 *    local mid-frequency ridge contrast, high directional coherence (parallel lines, not noise),
 *    AND multiple ridge-valley oscillations perpendicular to the dominant orientation
 *    (ruling out single finger-boundary edges).
 */
export function analyzeOvalFrame(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  prevLuma: Float32Array | null;
  sensitivity: TriggerSensitivity;
}): OvalQualityMetrics {
  const { rgba, width, height, prevLuma, sensitivity } = params;
  const total = width * height;
  const lumaFrame = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    lumaFrame[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }

  // Gentle 3x3 Gaussian pre-smoothing to suppress high-ISO smartphone sensor grain
  // while preserving papillary ridge structure (typically 3..10 px wavelength).
  const smooth = new Float32Array(total);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      smooth[idx] =
        (lumaFrame[idx - width - 1] +
          2 * lumaFrame[idx - width] +
          lumaFrame[idx - width + 1] +
          2 * lumaFrame[idx - 1] +
          4 * lumaFrame[idx] +
          2 * lumaFrame[idx + 1] +
          lumaFrame[idx + width - 1] +
          2 * lumaFrame[idx + width] +
          lumaFrame[idx + width + 1]) *
        0.0625;
    }
  }

  const cx = width * 0.5;
  const cy = height * 0.5;
  // Inner fingertip pad core — avoids finger silhouette border & background clutter
  const coreRx = width * 0.22;
  const coreRy = height * 0.27;
  // Outer surround ring used solely for backlight detection
  const outerRx = width * 0.44;
  const outerRy = height * 0.44;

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

  const isTooDark = brightnessMean < 68 || coreDarkRatio > 0.45;
  const isTooBright = brightnessMean > 228 || coreBrightRatio > 0.5;
  const lightOk = !isTooDark && !isTooBright && !backlightDetected;

  // ---------------------------------------------------------------------------
  // Block-wise Papillary Ridge Detector (inside inner fingertip core ONLY)
  // ---------------------------------------------------------------------------
  // Precompute Sobel gradients on the denoised image inside core bounding box
  const gxBuf = new Float32Array(total);
  const gyBuf = new Float32Array(total);

  const xMin = Math.max(2, Math.floor(cx - coreRx) - 2);
  const xMax = Math.min(width - 3, Math.ceil(cx + coreRx) + 2);
  const yMin = Math.max(2, Math.floor(cy - coreRy) - 2);
  const yMax = Math.min(height - 3, Math.ceil(cy + coreRy) + 2);

  for (let y = yMin; y <= yMax; y++) {
    const row = y * width;
    for (let x = xMin; x <= xMax; x++) {
      const idx = row + x;
      const gx =
        -smooth[idx - width - 1] +
        smooth[idx - width + 1] -
        2 * smooth[idx - 1] +
        2 * smooth[idx + 1] -
        smooth[idx + width - 1] +
        smooth[idx + width + 1];
      const gy =
        -smooth[idx - width - 1] -
        2 * smooth[idx - width] -
        smooth[idx - width + 1] +
        smooth[idx + width - 1] +
        2 * smooth[idx + width] +
        smooth[idx + width + 1];
      gxBuf[idx] = gx * 0.25;
      gyBuf[idx] = gy * 0.25;
    }
  }

  // Adaptive block size scaled cleanly for 120..300px analysis buffers
  const blockHalf = Math.max(5, Math.min(9, Math.round(Math.min(width, height) * 0.045)));
  const stride = Math.max(4, Math.round(blockHalf * 0.95));

  let totalBlocks = 0;
  let validRidgeBlocks = 0;
  let ridgeStrengthSum = 0;

  const minBlockContrast = sensitivity === 'gentle' ? 7.0 : 9.0;
  const minBlockCoherence = sensitivity === 'gentle' ? 0.36 : 0.42;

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
      let sum = 0;
      let sumSq = 0;
      let n = 0;

      for (let y = by - blockHalf; y <= by + blockHalf; y++) {
        const row = y * width;
        for (let x = bx - blockHalf; x <= bx + blockHalf; x++) {
          const idx = row + x;
          const v = smooth[idx];
          sum += v;
          sumSq += v * v;
          const gx = gxBuf[idx];
          const gy = gyBuf[idx];
          jxx += gx * gx;
          jyy += gy * gy;
          jxy += gx * gy;
          n++;
        }
      }

      if (n === 0) continue;

      const blockMean = sum / n;
      // Reject blocks that are crushed pitch-dark or clipped white
      if (blockMean < 45 || blockMean > 240) continue;

      const blockStd = Math.sqrt(Math.max(0, sumSq / n - blockMean * blockMean));
      if (blockStd < minBlockContrast) continue;

      const trace = jxx + jyy;
      const meanGradEnergy = trace / n;
      if (meanGradEnergy < (sensitivity === 'gentle' ? 28 : 42)) continue;

      // Structure tensor orientation coherence (0 = random ISO noise, 1 = crisp parallel ridges)
      const diff = jxx - jyy;
      const coherence = Math.sqrt(diff * diff + 4 * jxy * jxy) / (trace + 1e-6);
      if (coherence < minBlockCoherence) continue;

      // Dominant gradient direction (perpendicular to ridge lines)
      const theta = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
      const nx = Math.cos(theta);
      const ny = Math.sin(theta);

      // Sample 1D profile across the block perpendicular to the ridges to verify
      // periodic ridge-valley alternations (rejects a single silhouette cliff edge!)
      const halfSpan = blockHalf;
      const profileLen = halfSpan * 2 + 1;
      const profile = new Float32Array(profileLen);
      let profSum = 0;

      for (let s = -halfSpan; s <= halfSpan; s++) {
        // Average 3 samples along the ridge tangent for clean noise-free 1D wave
        let acc = 0;
        let cnt = 0;
        for (let t = -1; t <= 1; t++) {
          const sx = Math.round(bx + s * nx - t * ny);
          const sy = Math.round(by + s * ny + t * nx);
          if (sx >= 1 && sx < width - 1 && sy >= 1 && sy < height - 1) {
            acc += smooth[sy * width + sx];
            cnt++;
          }
        }
        const val = cnt > 0 ? acc / cnt : blockMean;
        profile[s + halfSpan] = val;
        profSum += val;
      }

      const profMean = profSum / profileLen;
      const deadband = Math.max(2.5, blockStd * 0.18);
      let signChanges = 0;
      let prevSign = 0;

      for (let k = 0; k < profileLen; k++) {
        const delta = profile[k] - profMean;
        const sign = delta > deadband ? 1 : delta < -deadband ? -1 : 0;
        if (sign !== 0) {
          if (prevSign !== 0 && sign !== prevSign) {
            signChanges++;
          }
          prevSign = sign;
        }
      }

      // Real papillary ridges cross mean at least 2..6 times inside a ~14px span;
      // a single finger-edge silhouette only crosses once (signChanges === 1).
      if (signChanges >= 2) {
        validRidgeBlocks++;
        const contrastFactor = Math.min(1, blockStd / 32);
        const coherenceFactor = Math.min(1, (coherence - 0.25) / 0.55);
        ridgeStrengthSum += contrastFactor * coherenceFactor;
      }
    }
  }

  const ridgeCoverage = totalBlocks > 0 ? validRidgeBlocks / totalBlocks : 0;
  const meanRidgeStrength = validRidgeBlocks > 0 ? ridgeStrengthSum / validRidgeBlocks : 0;

  // Combine ridge coverage (how much of the fingertip pad shows ridges) + ridge clarity
  const rawScore = (ridgeCoverage * 0.65 + meanRidgeStrength * ridgeCoverage * 0.55) * 100;
  const sharpnessScore = Math.max(0, Math.min(100, Math.round(rawScore)));

  const sharpGreenMin = sensitivity === 'gentle' ? 40 : 50;
  const sharpYellowMin = sensitivity === 'gentle' ? 24 : 30;
  const minCoverageForGreen = sensitivity === 'gentle' ? 0.36 : 0.45;
  const motionGreenMax = sensitivity === 'gentle' ? 6.5 : 4.2;
  const motionYellowMax = sensitivity === 'gentle' ? 12 : 9.0;

  const sharpnessOk = sharpnessScore >= sharpGreenMin && ridgeCoverage >= minCoverageForGreen;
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
  } else if (sharpnessScore < sharpYellowMin || ridgeCoverage < 0.22) {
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
  } else if (sharpnessScore >= 65 && ridgeCoverage >= 0.55) {
    qualityLevel = 'good';
    qualityRatingText = 'Sehr klare Linien erkannt';
  } else if (sharpnessScore >= 46 && ridgeCoverage >= 0.38) {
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
