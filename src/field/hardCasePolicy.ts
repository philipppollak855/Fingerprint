/**
 * Deterministic Hard-Case Escalation Policy (AbdruckMobil)
 * ----------------------------------------------------------------------------
 * Pure, DOM-free decision rules that keep normal clear captures fast (1 shot)
 * and automatically offer the guided multi-angle / optional LED hard-case series
 * ONLY when skin ridges are weak, glare-clipped, or crease-dominated.
 */

export const HARD_CASE_MIN_READABLE_PERCENT = 45;
export const HARD_CASE_MIN_LARGEST_CORE_PERCENT = 28;
export const HARD_CASE_MAX_CLIPPED_PERCENT = 5;
export const HARD_CASE_MAX_CREASE_PERCENT = 15;
export const HARD_CASE_FALLBACK_MIN_QUALITY_SCORE = 54;
export const HARD_CASE_FALLBACK_MIN_RIDGE_COVERAGE = 0.28;
export const HARD_CASE_LIVE_STALL_MS = 3500;

export const TORCH_STEP_MAX_AMBIENT_BRIGHTNESS = 85;
export const TORCH_STEP_MIN_REMAINING_GLARE_PERCENT = 8;
export const TORCH_STEP_MIN_COMBINED_READABLE_PERCENT = 55;

export const SERIES_CRITICAL_READABLE_PERCENT = 30;
export const SERIES_CRITICAL_GLARE_PERCENT = 15;

export type HardCaseReason =
  | 'low_readable'
  | 'small_core'
  | 'glare_clipping'
  | 'deep_creases'
  | 'low_ridge_signal';

export type LiveBlockerReason = 'glare' | 'ridge' | 'focus' | 'dark' | 'other';

export interface HardCaseInput {
  /** Qualitätseinstufung der Einzelaufnahme */
  qualityScore: number; // 0..100
  ridgeCoverage: number; // 0..1 (aus qualityAnalyzer.ts)
  opticalFocusOk: boolean;
  lightOk: boolean;
  backlightDetected: boolean;
  /** Optionale v1.2-Metriken (falls vorhanden, bevorzugt nutzen) */
  readablePercent?: number; // 0..100
  largestCorePercent?: number; // 0..100
  clippedPercent?: number; // 0..100
  creasePercent?: number; // 0..100
  /** Wurde für diesen Finger bereits automatisch eskaliert? */
  alreadyEscalatedForFinger: boolean;
  /** Liegt ein Tuschpad-Import vor? Dann nie als Haut-Härtefall eskalieren */
  isInkpadProfile?: boolean;
}

export interface HardCaseEvaluation {
  shouldEscalate: boolean;
  reasons: HardCaseReason[];
}

export function evaluatePostFreezeHardCase(input: HardCaseInput): HardCaseEvaluation {
  if (input.alreadyEscalatedForFinger || input.isInkpadProfile) {
    return { shouldEscalate: false, reasons: [] };
  }

  const reasons: HardCaseReason[] = [];
  const hasV12Metrics =
    typeof input.readablePercent === 'number' ||
    typeof input.largestCorePercent === 'number' ||
    typeof input.clippedPercent === 'number' ||
    typeof input.creasePercent === 'number';

  if (typeof input.readablePercent === 'number' && input.readablePercent < HARD_CASE_MIN_READABLE_PERCENT) {
    reasons.push('low_readable');
  }
  if (
    typeof input.largestCorePercent === 'number' &&
    input.largestCorePercent < HARD_CASE_MIN_LARGEST_CORE_PERCENT
  ) {
    reasons.push('small_core');
  }
  if (typeof input.clippedPercent === 'number' && input.clippedPercent >= HARD_CASE_MAX_CLIPPED_PERCENT) {
    reasons.push('glare_clipping');
  }
  if (typeof input.creasePercent === 'number' && input.creasePercent >= HARD_CASE_MAX_CREASE_PERCENT) {
    reasons.push('deep_creases');
  }

  if (!hasV12Metrics) {
    if (
      input.qualityScore < HARD_CASE_FALLBACK_MIN_QUALITY_SCORE ||
      input.ridgeCoverage < HARD_CASE_FALLBACK_MIN_RIDGE_COVERAGE ||
      !input.lightOk
    ) {
      reasons.push('low_ridge_signal');
    }
  }

  return {
    shouldEscalate: reasons.length > 0,
    reasons,
  };
}

export interface LiveStallOfferParams {
  steadyElapsedMs: number;
  hasGreenLock: boolean;
  lastRingState: 'neutral' | 'yellow' | 'green';
  lastBlockerReason: LiveBlockerReason;
  alreadyEscalatedForFinger: boolean;
  seriesActive: boolean;
}

/**
 * Triggers the calm hard-case series offer once if the phone has been held steady
 * for >= 3500 ms without achieving a green auto-freeze lock due to glare, flat ridges, or darkness.
 * Never escalates on focus/distance issues alone (where moving slightly back helps more).
 */
export function shouldOfferSeriesDuringLive(params: LiveStallOfferParams): boolean {
  if (params.alreadyEscalatedForFinger || params.seriesActive || params.hasGreenLock) {
    return false;
  }
  if (params.lastRingState === 'green') {
    return false;
  }
  if (params.steadyElapsedMs < HARD_CASE_LIVE_STALL_MS) {
    return false;
  }
  return (
    params.lastBlockerReason === 'glare' ||
    params.lastBlockerReason === 'ridge' ||
    params.lastBlockerReason === 'dark'
  );
}

export interface TorchStepDecisionParams {
  combinedReadablePercent: number;
  remainingGlarePercent: number;
  ambientBrightnessMean: number; // 0..255
  torchSupported: boolean;
}

/**
 * Decides whether optional step 4 (90° rotated capture with built-in smartphone LED)
 * should be offered after the 3 ambient-light tilted captures.
 */
export function shouldRunTorchStep(params: TorchStepDecisionParams): boolean {
  if (!params.torchSupported) return false;
  return (
    params.ambientBrightnessMean < TORCH_STEP_MAX_AMBIENT_BRIGHTNESS ||
    params.remainingGlarePercent >= TORCH_STEP_MIN_REMAINING_GLARE_PERCENT ||
    params.combinedReadablePercent < TORCH_STEP_MIN_COMBINED_READABLE_PERCENT
  );
}

export interface CompletedSeriesParams {
  combinedReadablePercent: number;
  remainingGlarePercent: number;
  shotCount?: number;
}

export interface CompletedSeriesEvaluation {
  recommendAlternative: boolean;
  notice: string | null;
}

/**
 * Honest completion check after a hard-case series. If even multiple angles leave
 * the fingertip too smooth or glare-clipped, advises trying another finger, side flank, or ink pad.
 */
export function evaluateCompletedSeries(params: CompletedSeriesParams): CompletedSeriesEvaluation {
  const critical =
    params.combinedReadablePercent < SERIES_CRITICAL_READABLE_PERCENT ||
    params.remainingGlarePercent >= SERIES_CRITICAL_GLARE_PERCENT;

  if (!critical) {
    return { recommendAlternative: false, notice: null };
  }

  return {
    recommendAlternative: true,
    notice:
      'Diese Kuppe bleibt zu glatt oder stark gespiegelt – bitte Daumen/Ringfinger, die seitliche Flanke oder das Tuschpad testen.',
  };
}
