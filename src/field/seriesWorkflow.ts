import type { SeriesRole } from './types';

/**
 * Pure photo series state machine (AbdruckMobil)
 * ----------------------------------------------------------------------------
 * Single capture -> optional series offer -> any number of further shots -> completion,
 * with the zoom frozen during the series and Shot 1 never lost.
 */

export type SeriesWorkflowPhase =
  | 'single_idle'
  | 'single_evaluating'
  | 'series_offer'
  | 'series_extra'
  | 'series_complete';

export interface SeriesCapturedEntry<TShot = unknown> {
  seriesRole: SeriesRole;
  seriesIndex: number;
  shot: TShot;
}

export interface SeriesWorkflowState<TShot = unknown> {
  phase: SeriesWorkflowPhase;
  captureGroupId: string | null;
  shots: SeriesCapturedEntry<TShot>[];
  /** Frozen zoom value during the series so scale remains consistent */
  lockedZoom: number | null;
  /** Remembered autoZoomEnabled preference before series started */
  previousAutoZoomEnabled: boolean | null;
  /** True once this finger has been offered/escalated automatically */
  alreadyEscalatedForFinger: boolean;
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
    alreadyEscalatedForFinger: false,
  };
}

export type SeriesWorkflowEvent<TShot = unknown> =
  | { type: 'FREEZE_BASE_SHOT'; shot: TShot }
  | { type: 'BASE_OK_COMPLETE' }
  | { type: 'OFFER_SERIES_AFTER_BASE' }
  | { type: 'OFFER_SERIES_FROM_LIVE_STALL' }
  | { type: 'ACCEPT_SERIES'; currentZoom: number; autoZoomEnabled: boolean; groupId?: string }
  | { type: 'DECLINE_SERIES_KEEP_BASE' }
  | { type: 'RECORD_STEP_SHOT'; shot: TShot }
  | { type: 'FINISH_WITH_COLLECTED' }
  | { type: 'CANCEL_SERIES' }
  | { type: 'RESET' };

export function getActiveSeriesRole(phase: SeriesWorkflowPhase): SeriesRole | null {
  switch (phase) {
    case 'single_idle':
    case 'single_evaluating':
      return 'base';
    case 'series_extra':
      return 'extra';
    default:
      return null;
  }
}

export function isSeriesActivePhase(phase: SeriesWorkflowPhase): boolean {
  return phase === 'series_extra';
}

export function reduceSeriesWorkflow<TShot>(
  state: SeriesWorkflowState<TShot>,
  event: SeriesWorkflowEvent<TShot>,
): SeriesWorkflowState<TShot> {
  switch (event.type) {
    case 'RESET':
      return createInitialSeriesWorkflowState<TShot>();

    case 'FREEZE_BASE_SHOT':
      return {
        ...state,
        phase: 'single_evaluating',
        shots: [{ seriesRole: 'base', seriesIndex: 0, shot: event.shot }],
      };

    case 'BASE_OK_COMPLETE':
      return { ...state, phase: 'series_complete', lockedZoom: null };

    case 'OFFER_SERIES_AFTER_BASE':
    case 'OFFER_SERIES_FROM_LIVE_STALL':
      return { ...state, phase: 'series_offer', alreadyEscalatedForFinger: true };

    case 'DECLINE_SERIES_KEEP_BASE':
      return {
        ...state,
        phase: state.shots.length > 0 ? 'series_complete' : 'single_idle',
        captureGroupId: null,
        lockedZoom: null,
      };

    case 'ACCEPT_SERIES':
      return {
        ...state,
        phase: 'series_extra',
        captureGroupId: event.groupId ?? state.captureGroupId ?? createCaptureGroupId(),
        lockedZoom: event.currentZoom,
        previousAutoZoomEnabled: event.autoZoomEnabled,
        alreadyEscalatedForFinger: true,
      };

    case 'RECORD_STEP_SHOT':
      if (state.phase !== 'series_extra') return state;
      return {
        ...state,
        shots: [
          ...state.shots,
          {
            seriesRole: 'extra',
            seriesIndex: state.shots.length,
            shot: event.shot,
          },
        ],
      };

    case 'FINISH_WITH_COLLECTED':
    case 'CANCEL_SERIES':
      return {
        ...state,
        phase: state.shots.length > 0 ? 'series_complete' : 'single_idle',
        lockedZoom: null,
      };
  }
}
