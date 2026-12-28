import type { LiveRingState } from './qualityAnalyzer';

export const MANUAL_ZOOM_STEPS = [1, 1.5, 2, 3] as const;
export const AUTO_ZOOM_DEFAULT_MIN = 1.0;
export const AUTO_ZOOM_DEFAULT_MAX = 3.2;
export const AUTO_ZOOM_COOLDOWN_MS = 750;
export const AUTO_ZOOM_STREAK_REQUIRED = 3;
export const AUTO_ZOOM_NO_RIDGE_RESET_MS = 2400;

export interface AutoZoomTrackerState {
  lastAdjustAt: number;
  inStreak: number;
  outStreak: number;
  noRidgeSince: number | null;
}

export function createInitialAutoZoomState(): AutoZoomTrackerState {
  return {
    lastAdjustAt: 0,
    inStreak: 0,
    outStreak: 0,
    noRidgeSince: null,
  };
}

export function roundZoomToTenth(z: number): number {
  return Math.round(z * 10) / 10;
}

export function clampZoom(z: number, minZoom: number, maxZoom: number): number {
  const safeMin = Math.max(0.5, Number.isFinite(minZoom) ? minZoom : AUTO_ZOOM_DEFAULT_MIN);
  const safeMax = Math.max(safeMin, Number.isFinite(maxZoom) ? maxZoom : AUTO_ZOOM_DEFAULT_MAX);
  return roundZoomToTenth(Math.max(safeMin, Math.min(safeMax, z)));
}

/**
 * Picks a calm starting zoom for fingerprint framing based on the active rear lens.
 * Dedicated macro lenses already magnify closely (1.2x), whereas standard wide lenses
 * perform best around 1.8x so the phone stays 12–16 cm away without casting shadows.
 */
export function getInitialAutoZoom(
  lensLabel?: string,
  minZoom = AUTO_ZOOM_DEFAULT_MIN,
  maxZoom = AUTO_ZOOM_DEFAULT_MAX,
): number {
  const normalized = (lensLabel || '').toLowerCase();
  const isMacro =
    normalized.includes('macro') ||
    normalized.includes('makro') ||
    normalized.includes('nahaufnahme');
  return clampZoom(isMacro ? 1.2 : 1.8, minZoom, maxZoom);
}

export function formatZoomLabel(zoom: number): string {
  const rounded = roundZoomToTenth(zoom);
  const str = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace('.', ',');
  return `${str}×`;
}

export interface EvaluateAutoZoomParams {
  enabled: boolean;
  now: number;
  currentZoom: number;
  minZoom: number;
  maxZoom: number;
  ringState: LiveRingState;
  holdProgress: number;
  lightOk: boolean;
  backlightDetected: boolean;
  opticalFocusOk: boolean;
  ridgeCoverage: number;
  medianLag: number;
  validRidgeBlocks: number;
  motionDelta: number;
  state: AutoZoomTrackerState;
}

export interface AutoZoomDecision {
  nextZoom: number;
  changed: boolean;
  direction: 'in' | 'out' | 'reset' | 'hold';
  nextState: AutoZoomTrackerState;
}

/**
 * Smooth, anti-hunting automatic zoom controller for smartphone fingerprint capture.
 *
 * Uses the real-time papillary ridge wavelength (`medianLag` in px) and oval fill
 * (`ridgeCoverage`) as an optical ruler:
 * - Small/far finger (fine ridges <= 4.8px, or <= 6px with low coverage) -> zoom IN gently.
 * - Too-close/magnified finger (wide ridges >= 10.5px, defocused >= 8.5px, or overfilled) -> zoom OUT gently.
 * - Never disturbs a sharp green lock, active auto-capture countdown, or rapid hand movement.
 * - If zoomed far in (> 2.1x) with no finger visible for > 2.4s, gently widens back toward 1.8x.
 */
export function evaluateAutoZoom(params: EvaluateAutoZoomParams): AutoZoomDecision {
  const {
    enabled,
    now,
    currentZoom,
    minZoom,
    maxZoom,
    ringState,
    holdProgress,
    lightOk,
    backlightDetected,
    opticalFocusOk,
    ridgeCoverage,
    medianLag,
    validRidgeBlocks,
    motionDelta,
    state,
  } = params;

  const holdResult = (nextState: AutoZoomTrackerState): AutoZoomDecision => ({
    nextZoom: currentZoom,
    changed: false,
    direction: 'hold',
    nextState,
  });

  if (!enabled) {
    return holdResult({ ...state, inStreak: 0, outStreak: 0, noRidgeSince: null });
  }

  // Never disturb an active sharp green lock or auto-capture countdown
  if (ringState === 'green' || holdProgress > 0) {
    return holdResult({ ...state, inStreak: 0, outStreak: 0, noRidgeSince: null });
  }

  // Wait for hand motion or broken lighting to settle before touching zoom
  if (backlightDetected || !lightOk || motionDelta > 16) {
    return holdResult({ ...state, inStreak: 0, outStreak: 0 });
  }

  // Respect cooldown between zoom steps so hardware autofocus has time to re-lock
  if (state.lastAdjustAt > 0 && now - state.lastAdjustAt < AUTO_ZOOM_COOLDOWN_MS) {
    return holdResult(state);
  }

  // Case 1: No fingerprint ridges visible yet -> if zoomed very tightly, gently widen back to search range
  if (validRidgeBlocks < 3 || medianLag <= 0) {
    const noRidgeSince = state.noRidgeSince ?? now;
    if (currentZoom > 2.1 && now - noRidgeSince >= AUTO_ZOOM_NO_RIDGE_RESET_MS) {
      const target = clampZoom(Math.max(1.8, currentZoom - 0.4), minZoom, maxZoom);
      if (Math.abs(target - currentZoom) >= 0.08) {
        return {
          nextZoom: target,
          changed: true,
          direction: 'reset',
          nextState: {
            lastAdjustAt: now,
            inStreak: 0,
            outStreak: 0,
            noRidgeSince: now,
          },
        };
      }
    }
    return holdResult({ ...state, inStreak: 0, outStreak: 0, noRidgeSince });
  }

  // Finger ridges detected -> clear wide-search timer
  const wantsZoomOut =
    medianLag >= 10.5 ||
    (!opticalFocusOk && medianLag >= 8.5) ||
    ridgeCoverage >= 0.68;

  const wantsZoomIn =
    !wantsZoomOut &&
    opticalFocusOk &&
    (medianLag <= 4.8 || (medianLag <= 6.0 && ridgeCoverage < 0.22));

  if (wantsZoomOut) {
    const nextOutStreak = state.outStreak + 1;
    if (nextOutStreak >= AUTO_ZOOM_STREAK_REQUIRED && currentZoom > minZoom + 0.05) {
      const step = !opticalFocusOk && medianLag >= 10 ? 0.4 : 0.3;
      const target = clampZoom(currentZoom - step, minZoom, maxZoom);
      if (Math.abs(target - currentZoom) >= 0.08) {
        return {
          nextZoom: target,
          changed: true,
          direction: 'out',
          nextState: {
            lastAdjustAt: now,
            inStreak: 0,
            outStreak: 0,
            noRidgeSince: null,
          },
        };
      }
    }
    return holdResult({
      ...state,
      inStreak: 0,
      outStreak: nextOutStreak,
      noRidgeSince: null,
    });
  }

  if (wantsZoomIn) {
    const nextInStreak = state.inStreak + 1;
    if (nextInStreak >= AUTO_ZOOM_STREAK_REQUIRED && currentZoom < maxZoom - 0.05) {
      const step = medianLag <= 3.8 ? 0.4 : 0.3;
      const target = clampZoom(currentZoom + step, minZoom, maxZoom);
      if (Math.abs(target - currentZoom) >= 0.08) {
        return {
          nextZoom: target,
          changed: true,
          direction: 'in',
          nextState: {
            lastAdjustAt: now,
            inStreak: 0,
            outStreak: 0,
            noRidgeSince: null,
          },
        };
      }
    }
    return holdResult({
      ...state,
      inStreak: nextInStreak,
      outStreak: 0,
      noRidgeSince: null,
    });
  }

  // Inside sweet spot (optimal ridge size & oval fill) -> hold steady
  return holdResult({
    ...state,
    inStreak: 0,
    outStreak: 0,
    noRidgeSince: null,
  });
}
