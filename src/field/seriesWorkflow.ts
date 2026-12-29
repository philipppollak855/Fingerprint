import type { SeriesRole, SeriesSensorMode } from './types';

/**
 * Pure Guided Hard-Case Series State Machine (AbdruckMobil)
 * ----------------------------------------------------------------------------
 * Manages transitions from single capture -> hard-case offer -> tilted ambient shots
 * (torch strictly OFF) -> optional 90° smartphone LED shot (torch ON once with EV protection)
 * -> completion, while freezing zoom from step 2 onward and guaranteeing Shot 1 is never lost.
 */

export type SeriesWorkflowPhase =
  | 'single_idle'
  | 'single_evaluating'
  | 'series_offer'
  | 'series_tilt_left'
  | 'series_tilt_right'
  | 'series_torch_confirm'
  | 'series_torch_rot90'
  | 'series_complete';

export const TORCH_STEP_PROTECTED_EV = -1.15;

/**
 * Mandatory minimum settling cooldown (ms) after entering a new series step
 * (e.g. immediately after Shot 1 -> tilt_left or tilt_left -> tilt_right) so
 * Step 2/3 can never auto-trigger instantaneously before the user moves.
 */
export const SERIES_STEP_COOLDOWN_MS = 900;

export interface SeriesAutoTriggerGateParams {
  sharpnessOk: boolean;
  opticalFocusOk: boolean;
  steadyOk: boolean;
  lightOk: boolean;
  glareBlocked: boolean;
  angleInTarget: boolean;
  seriesMatchOk: boolean;
  elapsedSinceStepStartMs: number;
}

/**
 * Strict auto-trigger gate for EVERY guided series step (tilt_left, tilt_right, torch_rot90).
 * ALL conditions AND the 900 ms step cooldown must hold simultaneously before the hold timer
 * may advance — angle alone can NEVER trigger a blurry or misaligned shot.
 */
export function canSeriesAutoTrigger(params: SeriesAutoTriggerGateParams): boolean {
  return (
    params.sharpnessOk &&
    params.opticalFocusOk &&
    params.steadyOk &&
    params.lightOk &&
    !params.glareBlocked &&
    params.angleInTarget &&
    params.seriesMatchOk &&
    params.elapsedSinceStepStartMs >= SERIES_STEP_COOLDOWN_MS
  );
}

export interface SeriesCapturedEntry<TShot = unknown> {
  seriesRole: SeriesRole;
  seriesIndex: number;
  angleDeltaDeg: number;
  torchUsed: boolean;
  sensorMode: SeriesSensorMode;
  shot: TShot;
}

export interface SeriesWorkflowState<TShot = unknown> {
  phase: SeriesWorkflowPhase;
  captureGroupId: string | null;
  shots: SeriesCapturedEntry<TShot>[];
  /** Frozen zoom value locked during steps 2-4 so scale remains consistent */
  lockedZoom: number | null;
  /** Remembered autoZoomEnabled preference before series started */
  previousAutoZoomEnabled: boolean | null;
  /** Strictly false in steps 1-3, true ONLY inside series_torch_rot90 */
  torchActive: boolean;
  /** Target EV compensation (-1.0 .. -1.3) while torchActive is true */
  torchEvTarget: number | null;
  /** Planned total steps (3 for ambient-only, 4 once optional LED step is entered/confirmed) */
  totalSteps: 3 | 4;
  sensorMode: SeriesSensorMode;
  /** True once this finger has been offered/escalated automatically */
  alreadyEscalatedForFinger: boolean;
  /** Whether series was triggered from live stall (before Shot 1) vs post-Shot-1 */
  pendingBaseFromLiveStall: boolean;
  /** Optional calm German notice (e.g. if LED frame was discarded due to clipping) */
  notice: string | null;
}

export function createCaptureGroupId(nowMs = Date.now(), randomToken?: string): string {
  const suffix =
    randomToken ?? Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, 'x').padEnd(4, 'x');
  return `grp-${nowMs}-${suffix}`;
}

export function createInitialSeriesWorkflowState<TShot = unknown>(): SeriesWorkflowState<TShot> {
  return {
    phase: 'single_idle',
    captureGroupId: null,
    shots: [],
    lockedZoom: null,
    previousAutoZoomEnabled: null,
    torchActive: false,
    torchEvTarget: null,
    totalSteps: 3,
    sensorMode: 'gyro',
    alreadyEscalatedForFinger: false,
    pendingBaseFromLiveStall: false,
    notice: null,
  };
}

export type SeriesWorkflowEvent<TShot = unknown> =
  | { type: 'FREEZE_BASE_SHOT'; shot: TShot }
  | { type: 'BASE_OK_COMPLETE' }
  | { type: 'OFFER_SERIES_AFTER_BASE' }
  | { type: 'OFFER_SERIES_FROM_LIVE_STALL' }
  | {
      type: 'ACCEPT_SERIES';
      currentZoom: number;
      autoZoomEnabled: boolean;
      sensorMode: SeriesSensorMode;
      groupId?: string;
    }
  | { type: 'DECLINE_SERIES_KEEP_BASE' }
  | { type: 'SET_SENSOR_MODE'; sensorMode: SeriesSensorMode }
  | {
      type: 'RECORD_STEP_SHOT';
      shot: TShot;
      angleDeltaDeg: number;
      shouldOfferTorchAfterRight?: boolean;
      ledFrameClipped?: boolean;
    }
  | { type: 'CONFIRM_TORCH_STEP' }
  | { type: 'SKIP_TORCH_STEP' }
  | { type: 'SKIP_CURRENT_STEP'; shouldOfferTorchAfterRight?: boolean }
  | { type: 'FINISH_WITH_COLLECTED' }
  | { type: 'CANCEL_SERIES' }
  | { type: 'RESET' };

export function getActiveSeriesRole(phase: SeriesWorkflowPhase): SeriesRole | null {
  switch (phase) {
    case 'single_idle':
    case 'single_evaluating':
      return 'base';
    case 'series_tilt_left':
      return 'tilt_left';
    case 'series_tilt_right':
      return 'tilt_right';
    case 'series_torch_rot90':
      return 'torch_rot90';
    default:
      return null;
  }
}

export function getSeriesStepNumber(phase: SeriesWorkflowPhase): number {
  switch (phase) {
    case 'series_tilt_left':
      return 2;
    case 'series_tilt_right':
      return 3;
    case 'series_torch_confirm':
    case 'series_torch_rot90':
      return 4;
    default:
      return 1;
  }
}

export function isSeriesActivePhase(phase: SeriesWorkflowPhase): boolean {
  return (
    phase === 'series_tilt_left' ||
    phase === 'series_tilt_right' ||
    phase === 'series_torch_confirm' ||
    phase === 'series_torch_rot90'
  );
}

export function reduceSeriesWorkflow<TShot>(
  state: SeriesWorkflowState<TShot>,
  event: SeriesWorkflowEvent<TShot>,
): SeriesWorkflowState<TShot> {
  switch (event.type) {
    case 'RESET':
      return createInitialSeriesWorkflowState<TShot>();

    case 'FREEZE_BASE_SHOT': {
      const baseEntry: SeriesCapturedEntry<TShot> = {
        seriesRole: 'base',
        seriesIndex: 0,
        angleDeltaDeg: 0,
        torchUsed: false,
        sensorMode: state.sensorMode,
        shot: event.shot,
      };
      return {
        ...state,
        phase: 'single_evaluating',
        shots: [baseEntry],
        torchActive: false,
        torchEvTarget: null,
        notice: null,
      };
    }

    case 'BASE_OK_COMPLETE':
      return {
        ...state,
        phase: 'series_complete',
        lockedZoom: null,
        torchActive: false,
        torchEvTarget: null,
      };

    case 'OFFER_SERIES_AFTER_BASE':
      return {
        ...state,
        phase: 'series_offer',
        alreadyEscalatedForFinger: true,
        pendingBaseFromLiveStall: false,
        torchActive: false,
        torchEvTarget: null,
      };

    case 'OFFER_SERIES_FROM_LIVE_STALL':
      return {
        ...state,
        phase: 'series_offer',
        alreadyEscalatedForFinger: true,
        pendingBaseFromLiveStall: true,
        torchActive: false,
        torchEvTarget: null,
      };

    case 'DECLINE_SERIES_KEEP_BASE':
      if (state.shots.length > 0) {
        return {
          ...state,
          phase: 'series_complete',
          captureGroupId: null,
          lockedZoom: null,
          torchActive: false,
          torchEvTarget: null,
          pendingBaseFromLiveStall: false,
        };
      }
      return {
        ...state,
        phase: 'single_idle',
        captureGroupId: null,
        lockedZoom: null,
        torchActive: false,
        torchEvTarget: null,
        pendingBaseFromLiveStall: false,
      };

    case 'ACCEPT_SERIES': {
      const groupId = event.groupId ?? state.captureGroupId ?? createCaptureGroupId();
      const updatedBase = state.shots.map((entry, idx) =>
        idx === 0 ? { ...entry, sensorMode: event.sensorMode } : entry,
      );
      return {
        ...state,
        phase: 'series_tilt_left',
        captureGroupId: groupId,
        shots: updatedBase,
        lockedZoom: event.currentZoom,
        previousAutoZoomEnabled: event.autoZoomEnabled,
        torchActive: false,
        torchEvTarget: null,
        totalSteps: 3,
        sensorMode: event.sensorMode,
        alreadyEscalatedForFinger: true,
        pendingBaseFromLiveStall: false,
        notice: null,
      };
    }

    case 'SET_SENSOR_MODE':
      return {
        ...state,
        sensorMode: event.sensorMode,
      };

    case 'RECORD_STEP_SHOT': {
      const role = getActiveSeriesRole(state.phase);
      if (!role || role === 'base') {
        return state;
      }

      // If LED frame was severely glare-clipped, discard it cleanly and keep ambient shots
      if (state.phase === 'series_torch_rot90' && event.ledFrameClipped) {
        return {
          ...state,
          phase: 'series_complete',
          lockedZoom: null,
          torchActive: false,
          torchEvTarget: null,
          notice: 'Licht war zu stark – die 3 Raumlicht-Bilder wurden gespeichert.',
        };
      }

      const nextEntry: SeriesCapturedEntry<TShot> = {
        seriesRole: role,
        seriesIndex: state.shots.length,
        angleDeltaDeg: Math.round(event.angleDeltaDeg * 10) / 10,
        torchUsed: state.phase === 'series_torch_rot90',
        sensorMode: state.sensorMode,
        shot: event.shot,
      };
      const nextShots = [...state.shots, nextEntry];

      if (state.phase === 'series_tilt_left') {
        return {
          ...state,
          phase: 'series_tilt_right',
          shots: nextShots,
          torchActive: false,
          torchEvTarget: null,
          notice: null,
        };
      }

      if (state.phase === 'series_tilt_right') {
        if (event.shouldOfferTorchAfterRight) {
          return {
            ...state,
            phase: 'series_torch_confirm',
            shots: nextShots,
            totalSteps: 4,
            torchActive: false,
            torchEvTarget: null,
            notice: null,
          };
        }
        return {
          ...state,
          phase: 'series_complete',
          shots: nextShots,
          lockedZoom: null,
          torchActive: false,
          torchEvTarget: null,
          notice: null,
        };
      }

      // series_torch_rot90 completed cleanly
      return {
        ...state,
        phase: 'series_complete',
        shots: nextShots,
        lockedZoom: null,
        torchActive: false,
        torchEvTarget: null,
        notice: null,
      };
    }

    case 'CONFIRM_TORCH_STEP':
      if (state.phase !== 'series_torch_confirm') return state;
      return {
        ...state,
        phase: 'series_torch_rot90',
        totalSteps: 4,
        torchActive: true,
        torchEvTarget: TORCH_STEP_PROTECTED_EV,
        notice: null,
      };

    case 'SKIP_TORCH_STEP':
      if (state.phase !== 'series_torch_confirm' && state.phase !== 'series_torch_rot90') {
        return state;
      }
      return {
        ...state,
        phase: 'series_complete',
        lockedZoom: null,
        torchActive: false,
        torchEvTarget: null,
      };

    case 'SKIP_CURRENT_STEP': {
      if (state.phase === 'series_tilt_left') {
        return {
          ...state,
          phase: 'series_tilt_right',
          torchActive: false,
          torchEvTarget: null,
        };
      }
      if (state.phase === 'series_tilt_right') {
        if (event.shouldOfferTorchAfterRight) {
          return {
            ...state,
            phase: 'series_torch_confirm',
            totalSteps: 4,
            torchActive: false,
            torchEvTarget: null,
          };
        }
        return {
          ...state,
          phase: 'series_complete',
          lockedZoom: null,
          torchActive: false,
          torchEvTarget: null,
        };
      }
      if (state.phase === 'series_torch_confirm' || state.phase === 'series_torch_rot90') {
        return {
          ...state,
          phase: 'series_complete',
          lockedZoom: null,
          torchActive: false,
          torchEvTarget: null,
        };
      }
      return state;
    }

    case 'FINISH_WITH_COLLECTED':
    case 'CANCEL_SERIES':
      return {
        ...state,
        phase: state.shots.length > 0 ? 'series_complete' : 'single_idle',
        lockedZoom: null,
        torchActive: false,
        torchEvTarget: null,
      };
  }
}
