import type { SeriesRole } from './types';

/**
 * Pure Orientation Geometry & Smoothing Helpers (AbdruckMobil)
 * ----------------------------------------------------------------------------
 * Maps standard DeviceOrientationEvent angles into screen-relative tilt/rotation
 * deltas with EMA noise filtering, gimbal-flip protection, and clean fallback
 * detection for devices without orientation sensors.
 */

export const ORIENTATION_EMA_FACTOR = 0.25;
export const ORIENTATION_NO_DATA_TIMEOUT_MS = 1200;
export const ORIENTATION_GIMBAL_JUMP_GUARD_DEG = 90;

export const TILT_LEFT_MIN_DEG = -18;
export const TILT_LEFT_MAX_DEG = -8;
export const TILT_LEFT_CENTER_DEG = -12;

export const TILT_RIGHT_MIN_DEG = 8;
export const TILT_RIGHT_MAX_DEG = 18;
export const TILT_RIGHT_CENTER_DEG = 12;

export const TORCH_ROT90_MIN_ABS_DEG = 70;
export const TORCH_ROT90_MAX_ABS_DEG = 110;
export const TORCH_ROT90_CENTER_DEG = 90;

export interface RawOrientationSample {
  alpha: number | null;
  beta: number | null;
  gamma: number | null;
  timestamp: number;
}

export interface SmoothedOrientation {
  alpha: number;
  beta: number;
  gamma: number;
  timestamp: number;
}

export interface RelativeOrientationDelta {
  /** Screen-aligned left/right tilt delta in degrees (negative = tilt left edge down) */
  rollDeltaDeg: number;
  /** Screen-aligned forward/back pitch delta in degrees */
  pitchDeltaDeg: number;
  /** Shortest in-plane rotation delta in degrees [-180, +180] */
  yawDeltaDeg: number;
}

export interface TargetAngleEvaluation {
  inTarget: boolean;
  /** Normalized progress [0..1] towards target zone center */
  progress: number;
  /** Dominant delta recorded on capture metadata (roll for tilt_*, yaw for torch_rot90) */
  dominantDeltaDeg: number;
  /** Normalized signed offset [-1..+1] for visual spirit-level bubble (-1 = too far left, +1 = too far right, 0 = centered) */
  bubbleOffset: number;
  directionHint: string;
}

function roundTenth(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * Shortest signed angular distance from `baseline` to `current`, wrapped to [-180, +180].
 * Example: normalizeAngleDeltaDeg(2, 355) === 7; normalizeAngleDeltaDeg(355, 2) === -7.
 */
export function normalizeAngleDeltaDeg(current: number, baseline: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(baseline)) return 0;
  let delta = ((current - baseline + 540) % 360) - 180;
  if (delta === -180) delta = 180;
  return roundTenth(delta);
}

/**
 * Normalizes screen orientation angle into one of 0 | 90 | 180 | 270.
 */
export function normalizeScreenAngle(angle: number | undefined | null): 0 | 90 | 180 | 270 {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return 0;
  const wrapped = ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
  if (wrapped === 90 || wrapped === 180 || wrapped === 270) return wrapped;
  return 0;
}

/**
 * Maps raw W3C DeviceOrientationEvent `beta` & `gamma` into screen-relative
 * left/right roll and forward/back pitch accounting for portrait/landscape screen rotation.
 * Standard portrait (`0°`): left/right = `gamma` (negative = left edge tilted down), pitch = `beta`.
 */
export function mapOrientationToScreenAxes(
  beta: number,
  gamma: number,
  screenAngle = 0,
): { rollDeg: number; pitchDeg: number } {
  const norm = normalizeScreenAngle(screenAngle);
  switch (norm) {
    case 90:
      return { rollDeg: beta, pitchDeg: -gamma };
    case 180:
      return { rollDeg: -gamma, pitchDeg: -beta };
    case 270:
      return { rollDeg: -beta, pitchDeg: gamma };
    default:
      return { rollDeg: gamma, pitchDeg: beta };
  }
}

export function isValidOrientationSample(sample: RawOrientationSample | null | undefined): boolean {
  if (!sample) return false;
  return (
    typeof sample.beta === 'number' &&
    Number.isFinite(sample.beta) &&
    typeof sample.gamma === 'number' &&
    Number.isFinite(sample.gamma)
  );
}

/**
 * Applies EMA smoothing against MEMS jitter and guards against >90° gimbal-flip discontinuities
 * on `gamma` when the phone is tilted steeply.
 */
export function smoothOrientationSample(
  prev: SmoothedOrientation | null,
  sample: RawOrientationSample,
  factor = ORIENTATION_EMA_FACTOR,
): SmoothedOrientation | null {
  if (!isValidOrientationSample(sample)) {
    return prev;
  }

  const nextAlpha =
    typeof sample.alpha === 'number' && Number.isFinite(sample.alpha)
      ? ((sample.alpha % 360) + 360) % 360
      : prev?.alpha ?? 0;
  const nextBeta = sample.beta as number;
  const rawGamma = sample.gamma as number;

  if (!prev) {
    return {
      alpha: nextAlpha,
      beta: nextBeta,
      gamma: rawGamma,
      timestamp: sample.timestamp,
    };
  }

  const f = Math.max(0.05, Math.min(1, factor));

  // Guard gimbal flip near ±90° where gamma jumps suddenly by > 90°
  const gammaDiff = rawGamma - prev.gamma;
  const safeGamma =
    Math.abs(gammaDiff) > ORIENTATION_GIMBAL_JUMP_GUARD_DEG
      ? prev.gamma
      : prev.gamma + gammaDiff * f;

  const alphaDelta = normalizeAngleDeltaDeg(nextAlpha, prev.alpha);
  const smoothedAlpha = (((prev.alpha + alphaDelta * f) % 360) + 360) % 360;
  const smoothedBeta = prev.beta + (nextBeta - prev.beta) * f;

  return {
    alpha: smoothedAlpha,
    beta: smoothedBeta,
    gamma: safeGamma,
    timestamp: sample.timestamp,
  };
}

/**
 * Computes screen-relative tilt & in-plane rotation deltas between `baseline` (Shot 1) and `current`.
 */
export function computeRelativeOrientation(
  baseline: SmoothedOrientation,
  current: SmoothedOrientation,
  screenAngle = 0,
): RelativeOrientationDelta {
  const baseAxes = mapOrientationToScreenAxes(baseline.beta, baseline.gamma, screenAngle);
  const currAxes = mapOrientationToScreenAxes(current.beta, current.gamma, screenAngle);

  return {
    rollDeltaDeg: roundTenth(currAxes.rollDeg - baseAxes.rollDeg),
    pitchDeltaDeg: roundTenth(currAxes.pitchDeg - baseAxes.pitchDeg),
    yawDeltaDeg: normalizeAngleDeltaDeg(current.alpha, baseline.alpha),
  };
}

/**
 * Evaluates whether current relative device orientation satisfies the guided series role target.
 * Sign convention (W3C DeviceOrientationEvent, portrait 0°):
 * - Tilting left edge down -> negative `gamma` -> `tilt_left` target [-18°, -8°]
 * - Tilting right edge down -> positive `gamma` -> `tilt_right` target [+8°, +18°]
 * - Rotating 90° in camera plane (left or right) -> |`yawDeltaDeg`| in [70°, 110°]
 */
export function evaluateTargetAngle(
  delta: RelativeOrientationDelta,
  role: SeriesRole,
): TargetAngleEvaluation {
  if (role === 'base') {
    return {
      inTarget: true,
      progress: 1,
      dominantDeltaDeg: 0,
      bubbleOffset: 0,
      directionHint: 'Ruhig halten',
    };
  }

  if (role === 'tilt_left') {
    const d = delta.rollDeltaDeg;
    const inTarget = d >= TILT_LEFT_MIN_DEG && d <= TILT_LEFT_MAX_DEG;
    const distFromCenter = Math.abs(d - TILT_LEFT_CENTER_DEG);
    const progress = inTarget
      ? 1
      : Math.max(0, Math.min(0.95, 1 - distFromCenter / Math.abs(TILT_LEFT_CENTER_DEG * 1.4)));
    const bubbleOffset = Math.max(-1, Math.min(1, (d - TILT_LEFT_CENTER_DEG) / 14));
    const directionHint = inTarget
      ? 'Winkel perfekt – ruhig halten'
      : d > TILT_LEFT_MAX_DEG
        ? 'Etwas weiter nach links kippen'
        : 'Etwas zurück nach rechts richten';
    return {
      inTarget,
      progress,
      dominantDeltaDeg: roundTenth(d),
      bubbleOffset,
      directionHint,
    };
  }

  if (role === 'tilt_right') {
    const d = delta.rollDeltaDeg;
    const inTarget = d >= TILT_RIGHT_MIN_DEG && d <= TILT_RIGHT_MAX_DEG;
    const distFromCenter = Math.abs(d - TILT_RIGHT_CENTER_DEG);
    const progress = inTarget
      ? 1
      : Math.max(0, Math.min(0.95, 1 - distFromCenter / Math.abs(TILT_RIGHT_CENTER_DEG * 1.4)));
    const bubbleOffset = Math.max(-1, Math.min(1, (d - TILT_RIGHT_CENTER_DEG) / 14));
    const directionHint = inTarget
      ? 'Winkel perfekt – ruhig halten'
      : d < TILT_RIGHT_MIN_DEG
        ? 'Etwas weiter nach rechts kippen'
        : 'Etwas zurück nach links richten';
    return {
      inTarget,
      progress,
      dominantDeltaDeg: roundTenth(d),
      bubbleOffset,
      directionHint,
    };
  }

  // torch_rot90: either clockwise (+90°) or counter-clockwise (-90°) for left/right-handed ergonomics
  const yaw = delta.yawDeltaDeg;
  const absYaw = Math.abs(yaw);
  const inTarget = absYaw >= TORCH_ROT90_MIN_ABS_DEG && absYaw <= TORCH_ROT90_MAX_ABS_DEG;
  const distFrom90 = Math.abs(absYaw - TORCH_ROT90_CENTER_DEG);
  const progress = inTarget ? 1 : Math.max(0, Math.min(0.95, 1 - distFrom90 / 90));
  const bubbleOffset = Math.max(-1, Math.min(1, (absYaw - TORCH_ROT90_CENTER_DEG) / 45));
  const directionHint = inTarget
    ? 'Quer ausgerichtet – ruhig halten'
    : absYaw < TORCH_ROT90_MIN_ABS_DEG
      ? 'Handy weiter auf 90° quer drehen'
      : 'Etwas zurück auf 90° drehen';

  return {
    inTarget,
    progress,
    dominantDeltaDeg: roundTenth(yaw),
    bubbleOffset,
    directionHint,
  };
}

/**
 * Returns true if orientation guidance should gracefully switch to `'manual_visual'`
 * (permission denied or no valid beta/gamma readings within 1200ms).
 */
export function shouldFallbackToManualVisual(params: {
  startedAtMs: number;
  nowMs: number;
  hasValidSample: boolean;
  permissionDenied?: boolean;
}): boolean {
  if (params.permissionDenied) return true;
  if (params.hasValidSample) return false;
  return params.nowMs - params.startedAtMs >= ORIENTATION_NO_DATA_TIMEOUT_MS;
}
