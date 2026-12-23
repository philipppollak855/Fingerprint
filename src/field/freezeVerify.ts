import type { LiveRingState } from './qualityAnalyzer';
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
  const holdDurationMs = input.holdDurationMs ?? 340;
  const tremorGraceMs = input.tremorGraceMs ?? 200;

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

export interface FrozenShotVerificationInput {
  sharpnessOk: boolean;
  lightOk: boolean;
  sharpnessScore: number;
  manualTrigger: boolean;
  sensitivity: TriggerSensitivity;
}

export interface FrozenShotVerificationResult {
  accepted: boolean;
  isCrisp: boolean;
  shouldRefocus: boolean;
  feedbackText: string;
}

/**
 * Evaluates a frozen high-resolution still frame immediately after capture.
 * Auto-triggered shots are rejected cleanly (triggering refocus & resuming live preview)
 * if sudden movement blurred the actual snapshot; manual shutter presses always allow
 * the operator to proceed while still reporting crispness honestly.
 */
export function evaluateFrozenShot(
  input: FrozenShotVerificationInput,
): FrozenShotVerificationResult {
  const minScore = input.sensitivity === 'gentle' ? 40 : 48;
  const isCrisp = input.lightOk && (input.sharpnessOk || input.sharpnessScore >= minScore);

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
    feedbackText: !input.lightOk
      ? 'Licht unruhig – fokussiere neu…'
      : 'Leicht unscharf – fokussiere neu…',
  };
}
