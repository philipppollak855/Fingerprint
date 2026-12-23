import type { TriggerSensitivity } from './types';

export type LiveRingState = 'red' | 'yellow' | 'green';

export interface OvalQualityMetrics {
  state: LiveRingState;
  sharpnessOk: boolean;
  lightOk: boolean;
  steadyOk: boolean;
  /** Normalized 0..100 ridge sharpness score */
  sharpnessScore: number;
  /** Mean brightness 0..255 inside oval */
  brightnessMean: number;
  /** Mean frame-to-frame luminance movement 0..255 */
  motionDelta: number;
  /** Clear, non-technical 1-line German instruction */
  guidanceText: string;
  /** Human-readable quality verdict for review screen */
  qualityRatingText: string;
  /** Compact grayscale snapshot of oval region for next-frame motion comparison */
  lumaFrame: Float32Array;
}

/**
 * Pure real-time quality analyzer running exclusively within the centered vertical oval
 * of a downscaled RGBA frame buffer.
 *
 * Evaluates:
 * 1. Ridge sharpness via discrete 2D second-derivative energy (edge variance) inside the oval
 * 2. Exposure via mean luminance & clipped dark/bright ratios inside the oval
 * 3. Steadiness via mean absolute luminance difference against the previous frame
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

  const cx = width * 0.5;
  const cy = height * 0.5;
  // Centered vertical finger oval covering inner ~64% width and ~76% height of analysis crop
  const rx = width * 0.34;
  const ry = height * 0.4;

  let pixelCount = 0;
  let lumaSum = 0;
  let darkPixels = 0;
  let brightPixels = 0;
  let edgeEnergySum = 0;
  let edgeAbsSum = 0;
  let edgeCount = 0;
  let motionSum = 0;

  const hasPrev = prevLuma !== null && prevLuma.length === total;

  for (let y = 1; y < height - 1; y++) {
    const dy = (y - cy) / ry;
    const dy2 = dy * dy;
    if (dy2 > 1) continue;

    for (let x = 1; x < width - 1; x++) {
      const dx = (x - cx) / rx;
      if (dx * dx + dy2 > 1) continue;

      const idx = y * width + x;
      const c = lumaFrame[idx];
      pixelCount++;
      lumaSum += c;
      if (c < 38) darkPixels++;
      if (c > 242) brightPixels++;

      if (hasPrev && prevLuma) {
        motionSum += Math.abs(c - prevLuma[idx]);
      }

      // 4-neighbor discrete Laplacian kernel for crisp papillary ridge detection
      const lap =
        lumaFrame[idx - 1] +
        lumaFrame[idx + 1] +
        lumaFrame[idx - width] +
        lumaFrame[idx + width] -
        4 * c;
      edgeEnergySum += lap * lap;
      edgeAbsSum += Math.abs(lap);
      edgeCount++;
    }
  }

  if (pixelCount === 0 || edgeCount === 0) {
    return {
      state: 'red',
      sharpnessOk: false,
      lightOk: false,
      steadyOk: false,
      sharpnessScore: 0,
      brightnessMean: 0,
      motionDelta: 0,
      guidanceText: 'Finger mittig in das Oval halten',
      qualityRatingText: 'Aufnahme bitte prüfen',
      lumaFrame,
    };
  }

  const brightnessMean = lumaSum / pixelCount;
  const darkRatio = darkPixels / pixelCount;
  const brightRatio = brightPixels / pixelCount;
  const motionDelta = hasPrev ? motionSum / pixelCount : 0;

  // Variance of Laplacian response
  const meanAbsEdge = edgeAbsSum / edgeCount;
  const lapVariance = Math.max(0, edgeEnergySum / edgeCount - meanAbsEdge * meanAbsEdge * 0.25);

  // Map Laplacian variance onto intuitive 0..100 score
  const sharpnessScore = Math.max(0, Math.min(100, Math.round((Math.sqrt(lapVariance) / 34) * 100)));

  // Sensitivity thresholds (gentle allows slightly softer focus / tiny hand tremor)
  const sharpGreenMin = sensitivity === 'gentle' ? 32 : 42;
  const sharpYellowMin = sensitivity === 'gentle' ? 20 : 26;
  const motionGreenMax = sensitivity === 'gentle' ? 6.5 : 4.2;
  const motionYellowMax = sensitivity === 'gentle' ? 12 : 9.0;

  const isTooDark = brightnessMean < 68 || darkRatio > 0.55;
  const isTooBright = brightnessMean > 228 || brightRatio > 0.55;
  const lightOk = !isTooDark && !isTooBright;

  const sharpnessOk = sharpnessScore >= sharpGreenMin;
  const steadyOk = motionDelta <= motionGreenMax;

  let state: LiveRingState;
  let guidanceText: string;

  if (isTooDark) {
    state = 'red';
    guidanceText = 'Mehr Licht einschalten';
  } else if (isTooBright) {
    state = 'red';
    guidanceText = 'Zu hell – Licht etwas reduzieren';
  } else if (sharpnessScore < sharpYellowMin) {
    state = 'red';
    guidanceText = 'Finger mittig in das Oval halten';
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

  let qualityRatingText: string;
  if (sharpnessScore >= 62 && lightOk) {
    qualityRatingText = 'Sehr klare Linien erkannt';
  } else if (sharpnessScore >= 36 && lightOk) {
    qualityRatingText = 'Gute Aufnahme – Linien gut sichtbar';
  } else {
    qualityRatingText = 'Bitte prüfen – eventuell nochmals aufnehmen';
  }

  return {
    state,
    sharpnessOk,
    lightOk,
    steadyOk,
    sharpnessScore,
    brightnessMean,
    motionDelta,
    guidanceText,
    qualityRatingText,
    lumaFrame,
  };
}
