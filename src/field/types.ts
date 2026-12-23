export type FieldCaseStatus = 'draft' | 'completed';

export type FieldSyncStatus = 'local_saved' | 'syncing' | 'synced';

export type FingerType = 'Daumen' | 'Zeigefinger' | 'Mittelfinger';
export type FingerSide = 'Links' | 'Rechts';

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
