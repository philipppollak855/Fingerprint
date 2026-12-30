export type FieldCaseStatus = 'draft' | 'completed';

export type FieldSyncStatus = 'local_saved' | 'syncing' | 'synced';

export type FingerType = 'Daumen' | 'Zeigefinger' | 'Mittelfinger';
export type FingerSide = 'Links' | 'Rechts';

export type SeriesRole = 'base' | 'tilt_left' | 'tilt_right' | 'torch_rot90' | 'extra';
export type SeriesSensorMode = 'gyro' | 'manual_visual';

export interface CaptureSeriesMeta {
  /** Eindeutige Gruppen-ID für alle Aufnahmen desselben Fingers in einer Serie, z. B. "grp-1798500000000-a1b2" */
  captureGroupId: string;
  /** Position in der Serie (0 = Basis; ab 'extra' beliebig viele) */
  seriesIndex: number;
  /** Rolle der Aufnahme innerhalb des geführten Ablaufs */
  seriesRole: SeriesRole;
  /** Gemessene relative Kipp-/Drehänderung ggü. Basisbild in Grad (gerundet auf 0.1) */
  rollDeltaDeg?: number;
  pitchDeltaDeg?: number;
  yawDeltaDeg?: number;
  /** Ob die eingebaute Smartphone-LED aktiv war */
  torchUsed: boolean;
  /** Kennzeichnet eine automatisch oder manuell gestartete Härtefall-Serie */
  isHardCaseSeries: true;
  /** Ob Winkelsensor-Daten oder der manuelle/visuelle Fallback genutzt wurden */
  sensorMode: SeriesSensorMode;
}

export interface FieldCapture {
  captureId: string;
  /** Unmodified full-resolution original JPEG Data URL */
  originalDataUrl: string;
  /** High-contrast grayscale preview Data URL for quick inspection */
  contrastPreviewDataUrl: string;
  fingerType?: FingerType;
  fingerSide?: FingerSide;
  /** Combined human-readable label, e.g. "Daumen rechts" */
  fingerLabel: string;
  qualityScore: number; // 0..100
  qualityLabel: string; // e.g. "Sehr klare Linien erkannt"
  capturedAt: string; // ISO timestamp
  width: number;
  height: number;
  /** 'skin' for live finger camera photos, 'inkpad' for photographed paper/ink-pad cards */
  captureSource?: 'skin' | 'inkpad';
  /** Selected color channel chosen during mobile review ('auto' | 'gb' | 'green' | 'blue') */
  selectedChannelMode?: 'auto' | 'gb' | 'green' | 'blue';
  /** Flat optional hard-case series metadata (backward-compatible) */
  captureGroupId?: string;
  seriesRole?: SeriesRole;
  seriesIndex?: number;
  angleDeltaDeg?: number;
  torchUsed?: boolean;
  isHardCaseSeries?: boolean;
  sensorMode?: SeriesSensorMode;
}

/**
 * Exact requested case data model compatible with the Desktop Office App:
 * { caseId, lastName, firstName, createdAt, status, syncStatus, captures[] }
 */
export interface FieldCase {
  caseId: string;
  lastName: string;
  firstName: string;
  /** Optional academic title preserved for display, e.g. "Dr." */
  title?: string;
  createdAt: string; // ISO timestamp
  status: FieldCaseStatus;
  syncStatus: FieldSyncStatus;
  syncedAt?: string;
  captures: FieldCapture[];
}

export type TriggerSensitivity = 'normal' | 'gentle';

export interface FieldSettings {
  autoSyncOnWifi: boolean;
  syncMode: 'demo' | 'custom';
  officeServerUrl: string;
  offlineSimulation: boolean;
  triggerSensitivity: TriggerSensitivity;
  /** Optimizes exposure (starts at -0.7 EV, steps down on glare), burst stacking, and faint ridge sensitivity */
  seniorSkinMode?: boolean;
  /** Optional exposure compensation override in EV (-2.0 .. +0.5); null uses mode default */
  exposureOffsetEv?: number | null;
}

const BUILD_OFFICE_SERVER_URL =
  typeof import.meta !== 'undefined' &&
  typeof import.meta.env?.VITE_OFFICE_SERVER_URL === 'string'
    ? import.meta.env.VITE_OFFICE_SERVER_URL.trim()
    : '';

export const HAS_FIXED_OFFICE_SERVER = Boolean(BUILD_OFFICE_SERVER_URL);

export const DEFAULT_FIELD_SETTINGS: FieldSettings = {
  autoSyncOnWifi: true,
  syncMode: BUILD_OFFICE_SERVER_URL ? 'custom' : 'demo',
  officeServerUrl: BUILD_OFFICE_SERVER_URL,
  offlineSimulation: false,
  triggerSensitivity: 'normal',
  seniorSkinMode: false,
  exposureOffsetEv: null,
};

export const SYNC_STATUS_META: Record<
  FieldSyncStatus,
  { label: string; bgClass: string; textClass: string; borderClass: string }
> = {
  local_saved: {
    label: 'Lokal gesichert',
    bgClass: 'bg-[#FBF3E4]',
    textClass: 'text-[#8B5A12]',
    borderClass: 'border-[#ECD7AF]',
  },
  syncing: {
    label: 'Wird ans Büro gesendet…',
    bgClass: 'bg-[#EBF3FB]',
    textClass: 'text-[#1D5488]',
    borderClass: 'border-[#C5DDF4]',
  },
  synced: {
    label: 'Im Büro angekommen',
    bgClass: 'bg-[#E9F4ED]',
    textClass: 'text-[#215C38]',
    borderClass: 'border-[#C0E0CB]',
  },
};
