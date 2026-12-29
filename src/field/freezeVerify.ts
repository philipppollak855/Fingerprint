import type { CaptureQualityLevel, LiveRingState } from './qualityAnalyzer';
import type { TriggerSensitivity } from './types';

export interface HoldTimerInput {
  state: LiveRingState;
  now: number;
  greenSince: number | null;
  lastGreenAt: number | null;
  holdDurationMs?: number;
  tremorGraceMs?: number;
}

export interface HoldTimerResult {
  greenSince: number | null;
  lastGreenAt: number | null;
  progress: number; // 0..1
  shouldFreezeCapture: boolean;
}

/**
 * Computes auto-capture hold progress with a forgiving micro-tremor grace window
 * so tiny hand movements don't reset the lock before the freeze-and-verify snapshot.
 */
export function updateHoldTimer(input: HoldTimerInput): HoldTimerResult {
  const holdDurationMs = input.holdDurationMs ?? 180;
  const tremorGraceMs = input.tremorGraceMs ?? 420;

  if (input.state === 'green') {
    const start = input.greenSince ?? input.now;
    const elapsed = Math.max(0, input.now - start);
    const progress = Math.max(0, Math.min(1, elapsed / holdDurationMs));
    return {
      greenSince: start,
      lastGreenAt: input.now,
      progress,
      shouldFreezeCapture: elapsed >= holdDurationMs,
    };
  }

  // Allow brief yellow micro-tremor without losing lock
  if (
    input.state === 'yellow' &&
    input.greenSince !== null &&
    input.lastGreenAt !== null &&
    input.now - input.lastGreenAt <= tremorGraceMs
  ) {
    const elapsed = Math.max(0, input.lastGreenAt - input.greenSince);
    const progress = Math.max(0, Math.min(0.95, elapsed / holdDurationMs));
    return {
      greenSince: input.greenSince,
      lastGreenAt: input.lastGreenAt,
      progress,
      shouldFreezeCapture: false,
    };
  }

  return {
    greenSince: null,
    lastGreenAt: null,
    progress: 0,
    shouldFreezeCapture: false,
  };
}

/**
 * Measures true optical focus crispness on a 1:1 unscaled native-pixel center crop
 * directly from the frozen camera still frame (without downscaling, which otherwise
 * artificially sharpens optical defocus or motion blur).
 *
 * Returns a normalized 0..100 native focus score:
 * - Crisp in-focus fingertip ridges: typically 32..100
 * - Out-of-focus / motion-blurred shots: typically 0..18
 */
export function measureNativeFocusSharpness(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): number {
  if (width < 20 || height < 20 || rgba.length < width * height * 4) {
    return 0;
  }

  const total = width * height;
  const ridge = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    // Green+Blue weighted skin-ridge channel preserves papillary ridges cleanly
    ridge[i] = 0.1 * rgba[p] + 0.6 * rgba[p + 1] + 0.3 * rgba[p + 2];
  }

  const margin = Math.max(6, Math.round(Math.min(width, height) * 0.1));
  const xStart = margin;
  const xEnd = width - margin - 1;
  const yStart = margin;
  const yEnd = height - margin - 1;

  let g1SqSum = 0;
  let lapSqSum = 0;
  let g6SqSum = 0;
  let count = 0;

  for (let y = yStart; y <= yEnd; y++) {
    const row = y * width;
    for (let x = xStart; x <= xEnd; x++) {
      const idx = row + x;

      // 1-pixel Sobel (suppresses isolated single-pixel speckle while measuring crisp 1px focus)
      const gx1 =
        (-ridge[idx - width - 1] +
          ridge[idx - width + 1] -
          2 * ridge[idx - 1] +
          2 * ridge[idx + 1] -
          ridge[idx + width - 1] +
          ridge[idx + width + 1]) *
        0.25;
      const gy1 =
        (-ridge[idx - width - 1] -
          2 * ridge[idx - width] -
          ridge[idx - width + 1] +
          ridge[idx + width - 1] +
          2 * ridge[idx + width] +
          ridge[idx + width + 1]) *
        0.25;

      // 3x3 discrete Laplacian (high-frequency optical curvature that collapses rapidly under defocus)
      const lap =
        ridge[idx - 1] +
        ridge[idx + 1] +
        ridge[idx - width] +
        ridge[idx + width] -
        4 * ridge[idx];

      // 6-pixel coarse shading reference (remains strong on defocused fingers while fine gradients vanish)
      const w6 = width * 6;
      const gx6 = (ridge[idx + 6] - ridge[idx - 6]) * 0.5;
      const gy6 = (ridge[idx + w6] - ridge[idx - w6]) * 0.5;

      g1SqSum += gx1 * gx1 + gy1 * gy1;
      lapSqSum += lap * lap;
      g6SqSum += gx6 * gx6 + gy6 * gy6;
      count++;
    }
  }

  if (count === 0) return 0;

  const rms1 = Math.sqrt(g1SqSum / count);
  const lapRms = Math.sqrt(lapSqSum / count);
  const rms6 = Math.sqrt(g6SqSum / count);

  const acutanceRatio = rms1 / Math.max(0.85, rms6);

  const gradNorm = Math.min(1, Math.max(0, (rms1 - 1.15) / 5.5));
  const lapNorm = Math.min(1, Math.max(0, (lapRms - 0.55) / 2.6));
  const acutanceNorm = Math.min(1, Math.max(0, (acutanceRatio - 0.16) / 0.42));

  const score =
    (gradNorm * 0.45 + lapNorm * 0.35 + Math.min(gradNorm, lapNorm) * acutanceNorm * 0.2) * 100;
  return Math.max(0, Math.min(100, Math.round(score)));
}

export interface FrozenShotVerificationInput {
  sharpnessOk: boolean;
  lightOk: boolean;
  sharpnessScore: number;
  manualTrigger: boolean;
  sensitivity: TriggerSensitivity;
  /** Fraction (0..1) of fingertip core blocks with coherent papillary ridges */
  ridgeCoverage?: number;
  /** Preview quality rating from contrast extraction */
  previewQualityLevel?: CaptureQualityLevel;
  /** 0..100 native 1:1 unscaled optical sharpness score from snapshot center crop */
  nativeSharpnessScore?: number;
  /** True when blown-out specular highlights were detected inside the fingertip core */
  highlightClippingDetected?: boolean;
  /** Gently relaxes thresholds for faint elderly skin while keeping glare rejection strict */
  seniorSkinMode?: boolean;
}

export interface FrozenShotVerificationResult {
  accepted: boolean;
  isCrisp: boolean;
  shouldRefocus: boolean;
  feedbackText: string;
}

/**
 * Strictly evaluates a frozen high-resolution still frame immediately after capture.
 * Auto-triggered shots MUST pass exposure, highlight clipping, ridge clarity, ridge coverage,
 * preview quality, AND native 1:1 unscaled focus crispness. If any check fails, the frozen shot
 * is rejected, autofocus is triggered, and the camera immediately returns to live mode.
 * Manual shutter presses always allow the operator to proceed while reporting crispness honestly.
 */
export function evaluateFrozenShot(
  input: FrozenShotVerificationInput,
): FrozenShotVerificationResult {
  const minScore = input.seniorSkinMode ? 28 : input.sensitivity === 'gentle' ? 36 : 42;
  const minCoverage = input.seniorSkinMode ? 0.11 : input.sensitivity === 'gentle' ? 0.13 : 0.16;
  const minNativeFocus = input.seniorSkinMode ? 17 : input.sensitivity === 'gentle' ? 22 : 26;

  const noGlare = !input.highlightClippingDetected;
  const coverageOk = input.ridgeCoverage === undefined || input.ridgeCoverage >= minCoverage;
  const previewOk =
    input.previewQualityLevel === undefined || input.previewQualityLevel !== 'poor';
  const nativeOk =
    input.nativeSharpnessScore === undefined || input.nativeSharpnessScore >= minNativeFocus;

  const isCrisp =
    noGlare &&
    input.lightOk &&
    input.sharpnessOk &&
    input.sharpnessScore >= minScore &&
    coverageOk &&
    previewOk &&
    nativeOk;

  if (isCrisp) {
    return {
      accepted: true,
      isCrisp: true,
      shouldRefocus: false,
      feedbackText: 'Scharf – Aufnahme übernommen',
    };
  }

  if (input.manualTrigger) {
    return {
      accepted: true,
      isCrisp: false,
      shouldRefocus: false,
      feedbackText: 'Aufnahme übernommen',
    };
  }

  return {
    accepted: false,
    isCrisp: false,
    shouldRefocus: true,
    feedbackText: input.highlightClippingDetected
      ? 'Spiegelung erkannt – Winkel leicht drehen…'
      : !input.lightOk
        ? 'Licht unruhig – fokussiere neu…'
        : 'Unscharf – fokussiere neu…',
  };
}
