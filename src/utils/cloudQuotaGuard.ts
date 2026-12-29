import type { CaseStatus, FineTuneSettings, FingertipMaskRect } from '../types';

/**
 * Detects Firestore quota-exhausted errors across both the Firebase JS SDK
 * (`resource-exhausted`) and our stateless REST client (`RESOURCE_EXHAUSTED` / HTTP 429).
 */
export function isQuotaExhaustedError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const rec = err as {
      firestoreStatus?: unknown;
      httpStatus?: unknown;
      code?: unknown;
      message?: unknown;
    };
    if (rec.firestoreStatus === 'RESOURCE_EXHAUSTED') return true;
    if (rec.httpStatus === 429) return true;
    if (typeof rec.code === 'string' && rec.code.toLowerCase().includes('resource-exhausted')) {
      return true;
    }
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('resource_exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('tageslimit')
  );
}

/**
 * Compact fingerprint for large base64 image strings so change detection never allocates
 * or compares multi-hundred-kilobyte strings on every render/sync check.
 */
export function fingerprintDataUrl(dataUrl?: string | null): string {
  if (typeof dataUrl !== 'string' || dataUrl.length < 20) return '';
  return `${dataUrl.length}:${dataUrl.slice(0, 32)}:${dataUrl.slice(-32)}`;
}

export interface PhotoCloudComparable {
  selectedForProcessing?: boolean;
  templateId?: string;
  processedMode?: string;
  fineTune?: FineTuneSettings;
  fingertipMask?: FingertipMaskRect;
  aiQualityNote?: string;
  approvedForHandover?: boolean;
  aiInkPrintDataUrl?: string;
  captureGroupId?: string;
  seriesRole?: string;
  seriesIndex?: number;
  isHardCaseSeries?: boolean;
  label?: string;
}

function normFineTune(ft?: FineTuneSettings): string {
  const c = Math.max(0, Math.min(100, Math.round(Number.isFinite(ft?.contrast) ? ft!.contrast : 50)));
  const b = Math.max(0, Math.min(100, Math.round(Number.isFinite(ft?.brightness) ? ft!.brightness : 50)));
  const e = Math.max(
    0,
    Math.min(100, Math.round(Number.isFinite(ft?.edgeSoftness) ? ft!.edgeSoftness : 50)),
  );
  return `${c},${b},${e}`;
}

function normMask(mask?: FingertipMaskRect): string {
  if (
    !mask ||
    !Number.isFinite(mask.cx) ||
    !Number.isFinite(mask.cy) ||
    !Number.isFinite(mask.rx) ||
    !Number.isFinite(mask.ry) ||
    !Number.isFinite(mask.angleDeg)
  ) {
    return '';
  }
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  return [
    r4(Math.max(0, Math.min(1, mask.cx))),
    r4(Math.max(0, Math.min(1, mask.cy))),
    r4(Math.max(0.05, Math.min(0.6, mask.rx))),
    r4(Math.max(0.05, Math.min(0.6, mask.ry))),
    r4(Math.max(-45, Math.min(45, mask.angleDeg))),
  ].join(',');
}

/**
 * Produces a deterministic signature over all mutable cloud-synced fields of a photo.
 * Matching signatures allow `upsertPhotoToCloud` to skip BOTH `getDoc` (saves ~60–85 read units
 * per unchanged 200–340 KB photo doc) AND `updateDoc` (saves ~210–515 write units per doc!).
 */
export function buildPhotoCloudSyncSignature(photo: PhotoCloudComparable): string {
  const cleanNote = (photo.aiQualityNote ?? '').trim().slice(0, 240);
  const cleanGroup = (photo.captureGroupId ?? '').trim();
  const cleanLabel = (photo.label ?? 'Fingerabdruck').trim().slice(0, 80);
  return JSON.stringify([
    Boolean(photo.selectedForProcessing),
    photo.templateId ?? '',
    photo.processedMode ?? '',
    normFineTune(photo.fineTune),
    normMask(photo.fingertipMask),
    cleanNote,
    typeof photo.approvedForHandover === 'boolean' ? photo.approvedForHandover : null,
    fingerprintDataUrl(photo.aiInkPrintDataUrl),
    cleanGroup,
    photo.seriesRole ?? '',
    typeof photo.seriesIndex === 'number' ? photo.seriesIndex : null,
    typeof photo.isHardCaseSeries === 'boolean' ? photo.isHardCaseSeries : null,
    cleanLabel,
  ]);
}

/**
 * Checks whether an incoming optional photo metadata update actually differs from
 * the existing Firestore document, preventing no-op `updateDoc` calls that bill
 * full document size (210–515 write units) in Firestore Enterprise.
 */
export function hasPhotoCloudMetadataChanges(params: {
  existingData?: Record<string, unknown> | null;
  incoming: {
    selectedForProcessing: boolean;
    fineTune: FineTuneSettings;
    templateId?: string;
    processedMode?: string;
    fingertipMask?: FingertipMaskRect;
    aiQualityNote?: string;
    approvedForHandover?: boolean;
    aiInkPrintDataUrl?: string;
  };
}): boolean {
  const { existingData, incoming } = params;
  if (!existingData) return true;

  if (Boolean(existingData.selectedForProcessing) !== incoming.selectedForProcessing) return true;
  if (
    normFineTune(existingData.fineTune as FineTuneSettings | undefined) !==
    normFineTune(incoming.fineTune)
  ) {
    return true;
  }
  if (incoming.templateId !== undefined && existingData.templateId !== incoming.templateId) {
    return true;
  }
  if (
    incoming.processedMode !== undefined &&
    existingData.processedMode !== incoming.processedMode
  ) {
    return true;
  }
  if (
    incoming.fingertipMask !== undefined &&
    normMask(existingData.fingertipMask as FingertipMaskRect | undefined) !==
      normMask(incoming.fingertipMask)
  ) {
    return true;
  }
  if (
    incoming.aiQualityNote !== undefined &&
    (existingData.aiQualityNote ?? '') !== incoming.aiQualityNote
  ) {
    return true;
  }
  if (
    incoming.approvedForHandover !== undefined &&
    existingData.approvedForHandover !== incoming.approvedForHandover
  ) {
    return true;
  }
  if (
    incoming.aiInkPrintDataUrl !== undefined &&
    fingerprintDataUrl(existingData.aiInkPrintDataUrl as string | undefined) !==
      fingerprintDataUrl(incoming.aiInkPrintDataUrl)
  ) {
    return true;
  }

  return false;
}

/**
 * Checks whether the parent case header actually changed before issuing a final
 * `updateDoc(caseRef, baseFields)` in `upsertDesktopCaseToCloud`.
 * Skipping unchanged headers avoids wasted writes and unnecessary `onSnapshot` fanout.
 */
export function hasCaseHeaderCloudChanges(params: {
  existingData?: Record<string, unknown> | null;
  incoming: {
    status: CaseStatus;
    photoCount: number;
    usbSaved?: boolean;
    archiveSaved?: boolean;
    handoverCompletedAt?: string;
    notes?: string;
  };
}): boolean {
  const { existingData, incoming } = params;
  if (!existingData) return true;

  if (existingData.status !== incoming.status) return true;
  if (existingData.photoCount !== incoming.photoCount) return true;
  if (incoming.usbSaved !== undefined && existingData.usbSaved !== incoming.usbSaved) return true;
  if (incoming.archiveSaved !== undefined && existingData.archiveSaved !== incoming.archiveSaved) {
    return true;
  }
  if (
    incoming.handoverCompletedAt !== undefined &&
    existingData.handoverCompletedAt !== incoming.handoverCompletedAt
  ) {
    return true;
  }
  if (incoming.notes !== undefined && existingData.notes !== incoming.notes) return true;

  return false;
}
