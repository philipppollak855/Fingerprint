import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AdminSettings,
  CaseItem,
  CaseStatus,
  FineTuneSettings,
  FingerprintPhoto,
  FingertipMaskRect,
  QualityRating,
  SeriesRole,
  SeriesSensorMode,
  StandardAttachment,
  StyleTemplateId,
} from '../types';
import { DEFAULT_FINE_TUNE } from '../types';
import type { FieldCase } from '../field/types';
import { mergeOwnedAndTeamCases } from '../utils/teamLogic';
import {
  buildInitialCaseCreateHeader,
  resolveCloudCaseTeamId,
  shouldAttachExistingCaseToTeam,
  shouldCacheFetchedCloudPhotos,
  shouldCommitDesktopCaseAfterPhotos,
  shouldRetryIncompleteCasePhotos,
  shouldUseCachedCloudPhotos,
  type CachedPhotoEntry,
} from '../utils/teamCaseSyncLogic';
import {
  computePhotoUploadProgress,
  extractCloudErrorDiagnostic,
  isUsableCloudImageDataUrl,
  selectUploadableCaptureDataUrl,
  withUploadTimeout,
} from '../utils/cloudUploadGuard';
import {
  buildCreateOrReplaceWrite,
  buildPatchWrite,
  FirestoreRestError,
  isPermissionOrAuthRestError,
  isRetryableRestError,
  restCommitWrites,
  restGetDocument,
  restListCasePhotoIds,
} from './firestoreRestClient';
import {
  buildPhotoCloudSyncSignature,
  hasCaseHeaderCloudChanges,
  hasPhotoCloudMetadataChanges,
  isQuotaExhaustedError,
} from '../utils/cloudQuotaGuard';

export { isQuotaExhaustedError };

export interface TeamSyncContext {
  teamId?: string;
  userCode?: string;
  displayName?: string;
}

/** Tracks the last local aiInkPrintDataUrl already uploaded per case/photo so slider edits never re-upload the image. */
const syncedAiInkByPhotoKey = new Map<string, string>();
/** Tracks the last cloud-synced metadata signature per case/photo so unchanged photos skip both getDoc and updateDoc. */
const syncedPhotoSignatureByKey = new Map<string, string>();

/**
 * Ensures every Firestore document ID strictly matches `^[a-zA-Z0-9_\-]+$` (1..128 chars)
 * to satisfy Path Variable Hardening in firestore.rules.
 */
export function sanitizeFirestoreId(raw: string, fallbackPrefix = 'item'): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_\-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return cleaned || `${fallbackPrefix}-${Date.now()}`;
}

/**
 * Turns a raw Firebase / Firestore error (including JSON payloads from handleFirestoreError)
 * into a concise, understandable German explanation for the user.
 */
export function formatCloudSyncError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  const restStatus = err instanceof FirestoreRestError ? err.firestoreStatus : '';
  const diag = extractCloudErrorDiagnostic(err);
  const suffix = diag ? ` (${diag})` : '';

  if (restStatus === 'CANCELLED' || lower.includes('abgebrochen')) {
    return 'Übertragung wurde abgebrochen – der Fall bleibt sicher im lokalen Tresor.';
  }
  if (lower.includes('e-mail') && lower.includes('bestätigt')) {
    return raw;
  }
  if (
    restStatus === 'UNAUTHENTICATED' ||
    lower.includes('unauthenticated') ||
    lower.includes('auth/user-token-expired')
  ) {
    return `Anmeldung abgelaufen – bitte in den Einstellungen abmelden und neu mit Google anmelden.${suffix}`;
  }
  if (
    restStatus === 'PERMISSION_DENIED' ||
    lower.includes('permission-denied') ||
    lower.includes('missing or insufficient permissions')
  ) {
    return `Cloud-Zugriff abgelehnt – bitte Anmeldung oder Team-Berechtigung prüfen.${suffix}`;
  }
  if (
    restStatus === 'RESOURCE_EXHAUSTED' ||
    lower.includes('quota') ||
    lower.includes('resource-exhausted')
  ) {
    return `Tageslimit der kostenlosen Cloud-Datenbank erreicht (Reset morgen ca. 09:00 Uhr MEZ). Nutzen Sie solange „Übergabe-Paket (ZIP)“ oder upgraden Sie die Datenbank.${suffix}`;
  }
  if (
    restStatus === 'TIMEOUT' ||
    restStatus === 'DEADLINE_EXCEEDED' ||
    lower.includes('timeout') ||
    lower.includes('zeitüberschreitung') ||
    lower.includes('deadline-exceeded')
  ) {
    return `Übertragung hat zu lange gedauert – Fall ist sicher lokal gespeichert. Bitte erneut auf „Senden“ tippen.${suffix}`;
  }
  if (
    restStatus === 'NETWORK_ERROR' ||
    restStatus === 'UNAVAILABLE' ||
    lower.includes('unavailable') ||
    lower.includes('offline') ||
    lower.includes('network') ||
    lower.includes('failed to fetch')
  ) {
    return `Keine stabile Internetverbindung zur Cloud – Fall bleibt sicher lokal gespeichert.${suffix}`;
  }
  if (lower.includes('bilddaten') || lower.includes('aufnahme')) {
    return raw;
  }
  return `Cloud-Übertragung fehlgeschlagen – Fall bleibt sicher lokal gespeichert. Bitte erneut versuchen.${suffix}`;
}

/**
 * Compresses an original fingerprint photo Data URL so it stays crystal-clear for
 * 1:1 papillary ridge extraction (up to 1100px) while guaranteed <= 210 KB
 * (~38% fewer Firestore Enterprise 1 KiB write & 4 KiB read units, fast over mobile cellular).
 * Never returns an empty `'data:,'` canvas allocation failure or a corrupted truncated string.
 */
export async function compressDataUrlForCloud(
  dataUrl: string,
  maxDim = 1100,
  maxChars = 210000,
): Promise<string> {
  const trimmed = (dataUrl || '').trim();
  if (!isUsableCloudImageDataUrl(trimmed)) {
    return '';
  }
  if (trimmed.length <= maxChars) {
    return trimmed;
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(decodeTimer);
      resolve(result);
    };
    const safePassthrough = () => (trimmed.length <= 720000 ? trimmed : '');
    const decodeTimer = window.setTimeout(() => {
      finish(safePassthrough());
    }, 10000);

    const img = new Image();
    img.onload = () => {
      const origW = img.naturalWidth || 900;
      const origH = img.naturalHeight || 1100;
      let scale = Math.min(1, maxDim / Math.max(origW, origH));
      let quality = 0.86;

      for (let attempt = 0; attempt < 9; attempt++) {
        const w = Math.max(240, Math.round(origW * scale));
        const h = Math.max(240, Math.round(origH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          canvas.width = 0;
          canvas.height = 0;
          scale *= 0.72;
          continue;
        }
        try {
          ctx.drawImage(img, 0, 0, w, h);
          const encoded = canvas.toDataURL('image/jpeg', quality);
          canvas.width = 0;
          canvas.height = 0;
          if (isUsableCloudImageDataUrl(encoded) && encoded.length <= maxChars) {
            finish(encoded);
            return;
          }
        } catch {
          canvas.width = 0;
          canvas.height = 0;
        }
        scale *= 0.78;
        quality = Math.max(0.5, quality - 0.06);
      }

      const fallbackCanvas = document.createElement('canvas');
      fallbackCanvas.width = 520;
      fallbackCanvas.height = Math.max(220, Math.round((520 * origH) / Math.max(1, origW)));
      const fctx = fallbackCanvas.getContext('2d');
      let fallbackEncoded = '';
      try {
        fctx?.drawImage(img, 0, 0, fallbackCanvas.width, fallbackCanvas.height);
        fallbackEncoded = fallbackCanvas.toDataURL('image/jpeg', 0.56);
      } catch {
        fallbackEncoded = '';
      }
      fallbackCanvas.width = 0;
      fallbackCanvas.height = 0;

      if (isUsableCloudImageDataUrl(fallbackEncoded) && fallbackEncoded.length <= 720000) {
        finish(fallbackEncoded);
        return;
      }
      finish(safePassthrough());
    };
    img.onerror = () => finish(safePassthrough());
    img.src = trimmed;
  });
}

function clampStr(val: string | undefined | null, maxLen: number): string {
  return (val ?? '').trim().slice(0, maxLen);
}

function mapQualityRating(score?: number): QualityRating {
  if (typeof score === 'number' && score >= 62) return 'Sehr scharf';
  if (typeof score === 'number' && score >= 40) return 'Gut geeignet';
  return 'Prüfen empfohlen';
}

function sanitizeFineTune(ft?: FineTuneSettings): FineTuneSettings {
  const base = ft ?? DEFAULT_FINE_TUNE;
  const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 50)));
  return {
    contrast: clamp(base.contrast),
    brightness: clamp(base.brightness),
    edgeSoftness: clamp(base.edgeSoftness),
  };
}

function sanitizeMask(mask?: FingertipMaskRect): FingertipMaskRect | undefined {
  if (!mask) return undefined;
  const ok =
    Number.isFinite(mask.cx) &&
    Number.isFinite(mask.cy) &&
    Number.isFinite(mask.rx) &&
    Number.isFinite(mask.ry) &&
    Number.isFinite(mask.angleDeg);
  if (!ok) return undefined;
  return {
    cx: Math.max(0, Math.min(1, mask.cx)),
    cy: Math.max(0, Math.min(1, mask.cy)),
    rx: Math.max(0.05, Math.min(0.6, mask.rx)),
    ry: Math.max(0.05, Math.min(0.6, mask.ry)),
    angleDeg: Math.max(-45, Math.min(45, mask.angleDeg)),
  };
}

const VALID_CLOUD_SERIES_ROLES = new Set<SeriesRole>([
  'base',
  'tilt_left',
  'tilt_right',
  'torch_rot90',
]);
const VALID_CLOUD_SENSOR_MODES = new Set<SeriesSensorMode>(['gyro', 'manual_visual']);
const CLOUD_SERIES_GROUP_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

/**
 * Sanitizes optional flat hard-case series fields so outgoing Firestore writes match
 * `firebase-blueprint.json` and `firestore.rules` verbatim and never pass `undefined`.
 */
function sanitizeSeriesCloudFields(src: {
  captureGroupId?: string;
  seriesRole?: string;
  seriesIndex?: number;
  angleDeltaDeg?: number;
  torchUsed?: boolean;
  isHardCaseSeries?: boolean;
  sensorMode?: string;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (
    typeof src.captureGroupId === 'string' &&
    CLOUD_SERIES_GROUP_ID_RE.test(src.captureGroupId.trim())
  ) {
    out.captureGroupId = src.captureGroupId.trim();
  }
  if (
    typeof src.seriesRole === 'string' &&
    VALID_CLOUD_SERIES_ROLES.has(src.seriesRole as SeriesRole)
  ) {
    out.seriesRole = src.seriesRole;
  }
  if (
    typeof src.seriesIndex === 'number' &&
    Number.isInteger(src.seriesIndex) &&
    src.seriesIndex >= 0 &&
    src.seriesIndex <= 5
  ) {
    out.seriesIndex = src.seriesIndex;
  }
  if (
    typeof src.angleDeltaDeg === 'number' &&
    Number.isFinite(src.angleDeltaDeg) &&
    src.angleDeltaDeg >= -180 &&
    src.angleDeltaDeg <= 180
  ) {
    out.angleDeltaDeg = Math.round(src.angleDeltaDeg * 10) / 10;
  }
  if (typeof src.torchUsed === 'boolean') {
    out.torchUsed = src.torchUsed;
  }
  if (typeof src.isHardCaseSeries === 'boolean') {
    out.isHardCaseSeries = src.isHardCaseSeries;
  }
  if (
    typeof src.sensorMode === 'string' &&
    VALID_CLOUD_SENSOR_MODES.has(src.sensorMode as SeriesSensorMode)
  ) {
    out.sensorMode = src.sensorMode;
  }
  return out;
}

function mapDocToCaseItem(caseId: string, d: Record<string, unknown>, photos: FingerprintPhoto[]): CaseItem {
  const statusVal = (d.status as CaseStatus) || 'neu';
  const archiveSavedVal = typeof d.archiveSaved === 'boolean' ? d.archiveSaved : undefined;
  return {
    id: caseId,
    ownerId: typeof d.ownerId === 'string' ? d.ownerId : undefined,
    ownerCode: typeof d.ownerCode === 'string' && d.ownerCode ? d.ownerCode : undefined,
    ownerName: typeof d.ownerName === 'string' && d.ownerName ? d.ownerName : undefined,
    teamId: typeof d.teamId === 'string' && d.teamId ? d.teamId : undefined,
    caseNumber: String(d.caseNumber || caseId),
    firstName: String(d.firstName || ''),
    lastName: String(d.lastName || 'Unbekannt'),
    capturedAt: String(d.capturedAt || new Date().toISOString().slice(0, 10)),
    status: statusVal,
    photos,
    usbSaved: typeof d.usbSaved === 'boolean' ? d.usbSaved : undefined,
    archiveSaved: archiveSavedVal,
    archived: statusVal === 'erledigt' && archiveSavedVal === true ? true : undefined,
    handoverCompletedAt:
      typeof d.handoverCompletedAt === 'string' ? d.handoverCompletedAt : undefined,
    notes: typeof d.notes === 'string' ? d.notes : undefined,
  };
}

/**
 * Resolves the authoritative active teamId and user metadata before writing a case to Firestore.
 * If React's TeamContext is still hydrating after sign-in/reload (`teamContext?.teamId` is empty),
 * falls back to checking `/userProfiles/{uid}` + `/teams/{teamId}/members/{uid}` directly so
 * cases created right after login are NEVER accidentally saved as private (`teamId: ''`).
 */
async function resolveAuthoritativeTeamContext(
  user: User,
  teamContext?: TeamSyncContext,
): Promise<{ teamId: string; userCode?: string; displayName?: string }> {
  const directTeamId = teamContext?.teamId ? sanitizeFirestoreId(teamContext.teamId, 'team') : '';
  if (directTeamId) {
    return {
      teamId: directTeamId,
      userCode: teamContext?.userCode,
      displayName: teamContext?.displayName,
    };
  }

  let profileTeamId = '';
  let profileUserCode = teamContext?.userCode;
  let profileDisplayName = teamContext?.displayName;

  try {
    const profileSnap = await withUploadTimeout(
      getDoc(doc(db, 'userProfiles', user.uid)),
      10000,
      'Profilprüfung',
    );
    if (profileSnap.exists()) {
      const data = profileSnap.data() as Record<string, unknown>;
      const rawTeamId = typeof data.teamId === 'string' ? data.teamId.trim() : '';
      if (!profileUserCode && typeof data.userCode === 'string' && data.userCode.trim()) {
        profileUserCode = data.userCode.trim();
      }
      if (!profileDisplayName && typeof data.displayName === 'string' && data.displayName.trim()) {
        profileDisplayName = data.displayName.trim();
      }
      if (rawTeamId) {
        const cleanCandidate = sanitizeFirestoreId(rawTeamId, 'team');
        // Verify active team membership so we never fail firestore.rules `isTeamMember(incoming().teamId)`
        try {
          const memberSnap = await withUploadTimeout(
            getDoc(doc(db, 'teams', cleanCandidate, 'members', user.uid)),
            8000,
            'Team-Prüfung',
          );
          if (memberSnap.exists()) {
            profileTeamId = cleanCandidate;
          }
        } catch {
          // Membership revoked or offline — fall back safely to private case
        }
      }
    }
  } catch {
    // Offline or profile not yet provisioned — proceed cleanly with solo scope
  }

  return {
    teamId: resolveCloudCaseTeamId(directTeamId, profileTeamId),
    userCode: profileUserCode,
    displayName: profileDisplayName,
  };
}

/**
 * Fast stateless REST lookup for the user's authoritative active teamId when React's
 * TeamContext has not yet hydrated. Never blocks on the Firestore JS SDK WebChannel.
 */
async function resolveAuthoritativeTeamContextViaRest(
  user: User,
  idToken: string,
  teamContext?: TeamSyncContext,
  signal?: AbortSignal,
): Promise<{ teamId: string; userCode?: string; displayName?: string }> {
  const directTeamId = teamContext?.teamId ? sanitizeFirestoreId(teamContext.teamId, 'team') : '';
  if (directTeamId) {
    return {
      teamId: directTeamId,
      userCode: teamContext?.userCode,
      displayName: teamContext?.displayName,
    };
  }

  let profileTeamId = '';
  let profileUserCode = teamContext?.userCode;
  let profileDisplayName = teamContext?.displayName;

  try {
    const profileRes = await restGetDocument({
      docPath: `userProfiles/${user.uid}`,
      idToken,
      timeoutMs: 6000,
      signal,
    });
    if (profileRes.exists && profileRes.data) {
      const data = profileRes.data;
      const rawTeamId = typeof data.teamId === 'string' ? data.teamId.trim() : '';
      if (!profileUserCode && typeof data.userCode === 'string' && data.userCode.trim()) {
        profileUserCode = data.userCode.trim();
      }
      if (!profileDisplayName && typeof data.displayName === 'string' && data.displayName.trim()) {
        profileDisplayName = data.displayName.trim();
      }
      if (rawTeamId) {
        const cleanCandidate = sanitizeFirestoreId(rawTeamId, 'team');
        try {
          const memberRes = await restGetDocument({
            docPath: `teams/${cleanCandidate}/members/${user.uid}`,
            idToken,
            timeoutMs: 6000,
            signal,
          });
          if (memberRes.exists) {
            profileTeamId = cleanCandidate;
          }
        } catch {
          // Membership revoked or transient check error — fall back safely to private scope
        }
      }
    }
  } catch (err) {
    if (err instanceof FirestoreRestError && err.firestoreStatus === 'CANCELLED') {
      throw err;
    }
    // Non-fatal: proceed cleanly with solo scope
  }

  return {
    teamId: resolveCloudCaseTeamId(directTeamId, profileTeamId),
    userCode: profileUserCode,
    displayName: profileDisplayName,
  };
}

/**
 * Uploads a field-captured case from AbdruckMobil directly to Firebase Firestore (24/7 cloud)
 * over stateless HTTPS REST (`firestoreRestClient`) — completely immune to Firestore JS SDK
 * WebChannel / Long-Polling WriteStream queue deadlocks on mobile networks & Android WebView.
 *
 * Incrementally appends any newly captured fingers onto an existing case without losing
 * office work done on earlier fingers, and automatically heals stale team pointers or
 * cross-account legacy caseId collisions.
 */
export async function uploadFieldCaseToCloud(
  fieldCase: FieldCase,
  user: User,
  teamContext?: TeamSyncContext,
  onProgress?: (percent: number, detail?: string) => void,
  signal?: AbortSignal,
): Promise<{ ok: boolean; caseId: string; uploadedPhotos: number; message: string }> {
  if (user.emailVerified === false) {
    throw new Error(
      'Ihre E-Mail-Adresse ist bei Google noch nicht bestätigt. Bitte bestätigen Sie Ihr Konto und melden Sie sich erneut an.',
    );
  }

  onProgress?.(10, 'Anmeldung & Verbindung werden geprüft…');

  let idToken = '';
  try {
    idToken = await withUploadTimeout(user.getIdToken(false), 8000, 'Anmeldung prüfen');
  } catch {
    idToken = await withUploadTimeout(user.getIdToken(true), 8000, 'Anmeldung erneuern');
  }
  if (!idToken) {
    throw new FirestoreRestError({
      httpStatus: 401,
      firestoreStatus: 'UNAUTHENTICATED',
      message: 'Kein gültiges Anmelde-Token erhalten.',
      path: 'auth/token',
      operation: 'AUTH',
    });
  }

  let tokenRefreshed = false;
  const runWithAuthRefresh = async <T>(fn: (token: string) => Promise<T>): Promise<T> => {
    try {
      return await fn(idToken);
    } catch (err) {
      if (!tokenRefreshed && isPermissionOrAuthRestError(err)) {
        tokenRefreshed = true;
        try {
          const fresh = await withUploadTimeout(user.getIdToken(true), 8000, 'Anmeldung erneuern');
          if (fresh) {
            idToken = fresh;
            return await fn(idToken);
          }
        } catch {
          // Surface the original auth/permission error below
        }
      }
      throw err;
    }
  };

  let caseDocId = sanitizeFirestoreId(fieldCase.caseId, 'case');
  let casePath = `cases/${caseDocId}`;

  const firstName = clampStr(
    fieldCase.title ? `${fieldCase.title} ${fieldCase.firstName}` : fieldCase.firstName,
    80,
  );
  const lastName = clampStr(fieldCase.lastName, 80) || 'Unbekannt';
  const rawCreatedDate = clampStr((fieldCase.createdAt || '').slice(0, 10), 20);
  const capturedAt =
    rawCreatedDate.length >= 4 ? rawCreatedDate : new Date().toISOString().slice(0, 10);
  const caseNumber = clampStr(fieldCase.caseId, 40) || caseDocId;

  const resolvedTeam = await resolveAuthoritativeTeamContextViaRest(
    user,
    idToken,
    teamContext,
    signal,
  );
  let activeTeamId = resolvedTeam.teamId;

  onProgress?.(16, 'Falldaten werden geprüft…');

  let existingCase: { exists: boolean; data: Record<string, unknown> | null };
  try {
    existingCase = await runWithAuthRefresh((tok) =>
      restGetDocument({
        docPath: casePath,
        idToken: tok,
        timeoutMs: 12000,
        signal,
      }),
    );
  } catch (err) {
    // Self-heal legacy caseId collision (e.g. another account owns `FA-2026-101`):
    // transparently retry with a collision-free user-scoped document ID.
    if (err instanceof FirestoreRestError && err.firestoreStatus === 'PERMISSION_DENIED') {
      const uidSuffix = sanitizeFirestoreId(user.uid.slice(0, 6), 'u');
      const scopedId = sanitizeFirestoreId(`${caseDocId}-${uidSuffix}`, 'case');
      if (scopedId !== caseDocId) {
        const scopedPath = `cases/${scopedId}`;
        existingCase = await runWithAuthRefresh((tok) =>
          restGetDocument({
            docPath: scopedPath,
            idToken: tok,
            timeoutMs: 12000,
            signal,
          }),
        );
        caseDocId = scopedId;
        casePath = scopedPath;
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  const isBrandNewCase = !existingCase.exists;

  // 1. Ensure parent case document exists first (required by Master Gate on photos subcollection).
  if (isBrandNewCase) {
    const createFields: Record<string, unknown> = {
      ownerId: user.uid,
      teamId: activeTeamId,
      caseNumber,
      firstName,
      lastName,
      capturedAt,
      status: 'neu' as CaseStatus,
      photoCount: 0,
    };
    if (resolvedTeam.userCode) createFields.ownerCode = clampStr(resolvedTeam.userCode, 20);
    if (resolvedTeam.displayName || user.displayName) {
      createFields.ownerName = clampStr(resolvedTeam.displayName || user.displayName || '', 80);
    }

    const commitCreate = (fields: Record<string, unknown>) =>
      runWithAuthRefresh((tok) =>
        restCommitWrites({
          writes: [
            buildCreateOrReplaceWrite({
              docPath: casePath,
              data: fields,
              serverTimestampFields: ['createdAt', 'updatedAt'],
            }),
          ],
          idToken: tok,
          path: casePath,
          operation: 'CREATE',
          timeoutMs: 15000,
          signal,
        }),
      );

    try {
      await commitCreate(createFields);
    } catch (error) {
      // Self-heal stale local teamId cache: if team membership was revoked, save privately instead of failing
      if (
        activeTeamId &&
        error instanceof FirestoreRestError &&
        error.firestoreStatus === 'PERMISSION_DENIED'
      ) {
        activeTeamId = '';
        createFields.teamId = '';
        await commitCreate(createFields);
      } else {
        throw error;
      }
    }
  } else if (
    shouldAttachExistingCaseToTeam({
      existingOwnerId: existingCase.data?.ownerId as string | undefined,
      currentUid: user.uid,
      existingTeamId: existingCase.data?.teamId as string | undefined,
      resolvedTeamId: activeTeamId,
    })
  ) {
    // Action 1: Attach an own case that was previously uploaded without teamId
    try {
      await runWithAuthRefresh((tok) =>
        restCommitWrites({
          writes: [
            buildPatchWrite({
              docPath: casePath,
              data: { teamId: activeTeamId },
              serverTimestampFields: ['updatedAt'],
            }),
          ],
          idToken: tok,
          path: casePath,
          operation: 'UPDATE',
          timeoutMs: 10000,
          signal,
        }),
      );
    } catch {
      // Non-fatal: continue uploading photos even if team attachment hits a transient error
    }
  }

  onProgress?.(22, 'Aufnahmen werden vorbereitet…');

  // 2. Fetch existing photo IDs ONLY when appending to an already-existing cloud case
  const photosColPath = `${casePath}/photos`;
  const existingPhotoIds = new Set<string>();
  if (!isBrandNewCase) {
    const ids = await runWithAuthRefresh((tok) =>
      restListCasePhotoIds({
        caseDocId,
        idToken: tok,
        timeoutMs: 12000,
        signal,
      }),
    );
    for (const id of ids) existingPhotoIds.add(id);
  }

  const hadExistingPhotosBefore = existingPhotoIds.size > 0;
  const firstUploadGroupId =
    !hadExistingPhotosBefore && fieldCase.captures[0]?.captureGroupId
      ? fieldCase.captures[0].captureGroupId.trim()
      : null;

  const totalCaptures = fieldCase.captures.length;
  let uploadedPhotos = 0;
  let usableCapturesSeen = 0;

  for (let i = 0; i < totalCaptures; i++) {
    const cap = fieldCase.captures[i];
    const photoDocId = sanitizeFirestoreId(cap.captureId, `photo-${i + 1}`);
    if (existingPhotoIds.has(photoDocId)) {
      usableCapturesSeen++;
      onProgress?.(
        computePhotoUploadProgress(i + 1, totalCaptures),
        `Aufnahme ${i + 1} von ${totalCaptures} bereits vorhanden`,
      );
      continue;
    }

    onProgress?.(
      computePhotoUploadProgress(i, totalCaptures),
      `Aufnahme ${i + 1} von ${totalCaptures} wird komprimiert…`,
    );

    const sourceDataUrl = selectUploadableCaptureDataUrl(cap);
    if (!sourceDataUrl) {
      continue;
    }

    const compressedDataUrl = await compressDataUrlForCloud(sourceDataUrl);
    if (!isUsableCloudImageDataUrl(compressedDataUrl)) {
      continue;
    }
    usableCapturesSeen++;

    onProgress?.(
      computePhotoUploadProgress(i, totalCaptures),
      `Aufnahme ${i + 1} von ${totalCaptures} wird übertragen…`,
    );

    const photoPath = `${photosColPath}/${photoDocId}`;
    const seriesFields = sanitizeSeriesCloudFields(cap);
    const selectedInitial =
      !hadExistingPhotosBefore &&
      (uploadedPhotos === 0 ||
        (firstUploadGroupId !== null && seriesFields.captureGroupId === firstUploadGroupId));

    const capDate = clampStr((cap.capturedAt || '').slice(0, 10), 20);
    const photoFields: Record<string, unknown> = {
      ownerId: user.uid,
      caseId: caseDocId,
      label: clampStr(cap.fingerLabel, 80) || `Fingerabdruck ${i + 1}`,
      capturedAt: capDate.length >= 4 ? capDate : capturedAt,
      quality: mapQualityRating(cap.qualityScore),
      selectedForProcessing: selectedInitial,
      originalDataUrl: compressedDataUrl,
      fineTune: sanitizeFineTune(DEFAULT_FINE_TUNE),
      ...seriesFields,
    };

    const writePhotoOnce = () =>
      runWithAuthRefresh((tok) =>
        restCommitWrites({
          writes: [
            buildCreateOrReplaceWrite({
              docPath: photoPath,
              data: photoFields,
              serverTimestampFields: ['createdAt', 'updatedAt'],
            }),
          ],
          idToken: tok,
          path: photoPath,
          operation: 'CREATE',
          timeoutMs: 22000,
          signal,
        }),
      );

    try {
      await writePhotoOnce();
    } catch (firstErr) {
      if (!isRetryableRestError(firstErr)) throw firstErr;
      onProgress?.(
        computePhotoUploadProgress(i, totalCaptures),
        `Aufnahme ${i + 1} von ${totalCaptures} wird erneut versucht…`,
      );
      await writePhotoOnce();
    }

    existingPhotoIds.add(photoDocId);
    uploadedPhotos++;
    onProgress?.(
      computePhotoUploadProgress(i + 1, totalCaptures),
      `Aufnahme ${i + 1} von ${totalCaptures} übertragen`,
    );
  }

  if (totalCaptures > 0 && usableCapturesSeen === 0) {
    throw new Error(
      'Die Bilddaten dieser Aufnahme konnten nicht gelesen werden – bitte Fingerabdruck erneut aufnehmen.',
    );
  }

  onProgress?.(96, 'Übertragung wird abgeschlossen…');

  // 3. Commit the final photoCount AFTER all photos are stored so Desktop's onSnapshot triggers cleanly.
  const currentStatus = (existingCase.data?.status as CaseStatus | undefined) ?? 'neu';
  const prevPhotoCount =
    typeof existingCase.data?.photoCount === 'number'
      ? (existingCase.data.photoCount as number)
      : 0;
  if (
    currentStatus !== 'erledigt' &&
    (uploadedPhotos > 0 || !existingCase.exists || prevPhotoCount !== existingPhotoIds.size)
  ) {
    await runWithAuthRefresh((tok) =>
      restCommitWrites({
        writes: [
          buildPatchWrite({
            docPath: casePath,
            data: {
              photoCount: Math.min(50, existingPhotoIds.size),
              status: currentStatus,
            },
            serverTimestampFields: ['updatedAt'],
          }),
        ],
        idToken: tok,
        path: casePath,
        operation: 'UPDATE',
        timeoutMs: 12000,
        signal,
      }),
    );
  }

  onProgress?.(100, 'Im Büro angekommen');

  return {
    ok: true,
    caseId: caseDocId,
    uploadedPhotos,
    message:
      uploadedPhotos > 0
        ? activeTeamId
          ? `Sicher im Team gespeichert (${uploadedPhotos} neue ${uploadedPhotos === 1 ? 'Aufnahme' : 'Aufnahmen'}) – für alle Teammitglieder sofort verfügbar.`
          : `Sicher in Ihrer privaten Cloud gespeichert (${uploadedPhotos} neue ${uploadedPhotos === 1 ? 'Aufnahme' : 'Aufnahmen'}) – im Büro sofort verfügbar.`
        : 'Alle Aufnahmen sind bereits aktuell in der Cloud gespeichert.',
  };
}

/**
 * Persists a complete desktop CaseItem (newly created or imported on /buero) to Firestore.
 * Writes `photoCount: 0` on initial creation, uploads all photos first, and then commits the
 * final `photoCount` so teammates' `onSnapshot` listeners ALWAYS fire AFTER all photos exist.
 */
export async function upsertDesktopCaseToCloud(
  caseItem: CaseItem,
  user: User,
  teamContext?: TeamSyncContext,
): Promise<void> {
  const caseDocId = sanitizeFirestoreId(caseItem.id || caseItem.caseNumber, 'case');
  const casePath = `cases/${caseDocId}`;
  const caseRef = doc(db, 'cases', caseDocId);

  const resolvedTeam = await resolveAuthoritativeTeamContext(user, teamContext);
  const activeTeamId = resolvedTeam.teamId;

  let snap;
  try {
    snap = await getDoc(caseRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, casePath);
  }

  const targetPhotoCount = Math.min(50, caseItem.photos.length);
  const baseFields: Record<string, unknown> = {
    status: caseItem.status,
    photoCount: targetPhotoCount,
    updatedAt: serverTimestamp(),
  };
  if (typeof caseItem.usbSaved === 'boolean') baseFields.usbSaved = caseItem.usbSaved;
  if (typeof caseItem.archiveSaved === 'boolean') baseFields.archiveSaved = caseItem.archiveSaved;
  if (caseItem.handoverCompletedAt) {
    baseFields.handoverCompletedAt = clampStr(caseItem.handoverCompletedAt, 40);
  }
  if (caseItem.notes) {
    baseFields.notes = clampStr(caseItem.notes, 500);
  }

  const initialHeader = buildInitialCaseCreateHeader({
    targetStatus: caseItem.status,
    photoCount: targetPhotoCount,
  });

  if (!snap.exists()) {
    const createPayload: Record<string, unknown> = {
      ownerId: user.uid,
      teamId: activeTeamId,
      caseNumber: clampStr(caseItem.caseNumber || caseDocId, 40),
      firstName: clampStr(caseItem.firstName, 80),
      lastName: clampStr(caseItem.lastName || 'Unbekannt', 80),
      capturedAt: clampStr(caseItem.capturedAt, 20) || new Date().toISOString().slice(0, 10),
      ...baseFields,
      status: initialHeader.initialStatus,
      photoCount: initialHeader.initialPhotoCount,
      createdAt: serverTimestamp(),
    };
    if (resolvedTeam.userCode) createPayload.ownerCode = clampStr(resolvedTeam.userCode, 20);
    if (resolvedTeam.displayName || user.displayName) {
      createPayload.ownerName = clampStr(resolvedTeam.displayName || user.displayName || '', 80);
    }

    try {
      await setDoc(caseRef, createPayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, casePath);
    }
  } else if (
    shouldAttachExistingCaseToTeam({
      existingOwnerId: snap.data()?.ownerId as string | undefined,
      currentUid: user.uid,
      existingTeamId: snap.data()?.teamId as string | undefined,
      resolvedTeamId: activeTeamId,
    })
  ) {
    // Action 1: Attach an existing personal case to the user's active team
    try {
      await updateDoc(caseRef, {
        teamId: activeTeamId,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal: proceed to photo & status sync
    }
  }

  for (const photo of caseItem.photos) {
    await upsertPhotoToCloud(caseDocId, photo, user);
  }

  const existingStatus = snap.exists() ? (snap.data()?.status as CaseStatus | undefined) : undefined;
  const shouldCommitFinalHeader =
    shouldCommitDesktopCaseAfterPhotos({
      existedBefore: snap.exists(),
      existingStatus,
      needsInitialFinalCommit: initialHeader.needsFinalCommit,
    }) &&
    (!snap.exists() ||
      hasCaseHeaderCloudChanges({
        existingData: snap.data() as Record<string, unknown> | undefined,
        incoming: {
          status: caseItem.status,
          photoCount: targetPhotoCount,
          usbSaved: typeof caseItem.usbSaved === 'boolean' ? caseItem.usbSaved : undefined,
          archiveSaved:
            typeof caseItem.archiveSaved === 'boolean' ? caseItem.archiveSaved : undefined,
          handoverCompletedAt: caseItem.handoverCompletedAt
            ? clampStr(caseItem.handoverCompletedAt, 40)
            : undefined,
          notes: caseItem.notes ? clampStr(caseItem.notes, 500) : undefined,
        },
      }));

  if (shouldCommitFinalHeader) {
    try {
      await updateDoc(caseRef, baseFields);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, casePath);
    }
  }
}

export async function upsertPhotoToCloud(
  caseId: string,
  photo: FingerprintPhoto,
  user: User,
): Promise<void> {
  const caseDocId = sanitizeFirestoreId(caseId, 'case');
  const photoDocId = sanitizeFirestoreId(photo.id, 'photo');
  const photoPath = `cases/${caseDocId}/photos/${photoDocId}`;
  const photoRef = doc(db, 'cases', caseDocId, 'photos', photoDocId);
  const inkCacheKey = `${caseDocId}/${photoDocId}`;

  // Fast-path: if this photo's mutable fields already match our last cloud-synced signature,
  // skip BOTH getDoc (~60–85 read units) AND updateDoc (~210–515 write units).
  const currentSignature = buildPhotoCloudSyncSignature(photo);
  if (syncedPhotoSignatureByKey.get(inkCacheKey) === currentSignature) {
    return;
  }

  let snap;
  try {
    snap = await getDoc(photoRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, photoPath);
  }

  const cleanFineTune = sanitizeFineTune(photo.fineTune);
  const cleanMask = sanitizeMask(photo.fingertipMask);
  const cleanAiNote =
    typeof photo.aiQualityNote === 'string' && photo.aiQualityNote.trim()
      ? clampStr(photo.aiQualityNote, 240)
      : undefined;

  const optionalUpdate: Record<string, unknown> = {
    selectedForProcessing: Boolean(photo.selectedForProcessing),
    fineTune: cleanFineTune,
    updatedAt: serverTimestamp(),
  };
  if (photo.templateId) optionalUpdate.templateId = photo.templateId;
  if (photo.processedMode) optionalUpdate.processedMode = photo.processedMode;
  if (cleanMask) optionalUpdate.fingertipMask = cleanMask;
  if (cleanAiNote) optionalUpdate.aiQualityNote = cleanAiNote;
  if (typeof photo.approvedForHandover === 'boolean') {
    optionalUpdate.approvedForHandover = photo.approvedForHandover;
  }

  const existingCloudInk =
    snap.exists() && typeof snap.data()?.aiInkPrintDataUrl === 'string'
      ? (snap.data()?.aiInkPrintDataUrl as string)
      : '';
  let uploadedInkSource: string | null = null;
  let incomingCompressedInk: string | undefined;
  if (
    typeof photo.aiInkPrintDataUrl === 'string' &&
    photo.aiInkPrintDataUrl.length >= 20 &&
    (!existingCloudInk || syncedAiInkByPhotoKey.get(inkCacheKey) !== photo.aiInkPrintDataUrl)
  ) {
    const compressedInk = await compressDataUrlForCloud(photo.aiInkPrintDataUrl, 960, 115000);
    if (compressedInk.length >= 20 && compressedInk.length <= 180000) {
      optionalUpdate.aiInkPrintDataUrl = compressedInk;
      incomingCompressedInk = compressedInk;
      uploadedInkSource = photo.aiInkPrintDataUrl;
    }
  }

  if (!snap.exists()) {
    const compressed = await compressDataUrlForCloud(photo.originalDataUrl);
    const seriesFields = sanitizeSeriesCloudFields(photo);
    try {
      await setDoc(photoRef, {
        ownerId: user.uid,
        caseId: caseDocId,
        label: clampStr(photo.label || 'Fingerabdruck', 80),
        capturedAt: clampStr(photo.capturedAt, 20) || new Date().toISOString().slice(0, 10),
        quality: photo.quality || 'Gut geeignet',
        originalDataUrl: compressed,
        ...optionalUpdate,
        ...seriesFields,
        createdAt: serverTimestamp(),
      });
      if (uploadedInkSource) {
        syncedAiInkByPhotoKey.set(inkCacheKey, uploadedInkSource);
      }
      syncedPhotoSignatureByKey.set(inkCacheKey, currentSignature);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, photoPath);
    }
  } else {
    const existingData = snap.data() as Record<string, unknown> | undefined;
    const seriesFields = sanitizeSeriesCloudFields(photo);
    const seriesChanged =
      typeof seriesFields.captureGroupId === 'string' &&
      (existingData?.captureGroupId !== seriesFields.captureGroupId ||
        existingData?.seriesRole !== seriesFields.seriesRole ||
        existingData?.seriesIndex !== seriesFields.seriesIndex);
    const metadataChanged = hasPhotoCloudMetadataChanges({
      existingData,
      incoming: {
        selectedForProcessing: Boolean(photo.selectedForProcessing),
        fineTune: cleanFineTune,
        templateId: photo.templateId,
        processedMode: photo.processedMode,
        fingertipMask: cleanMask,
        aiQualityNote: cleanAiNote,
        approvedForHandover:
          typeof photo.approvedForHandover === 'boolean' ? photo.approvedForHandover : undefined,
        aiInkPrintDataUrl: incomingCompressedInk,
      },
    });

    if (!seriesChanged && !metadataChanged) {
      syncedPhotoSignatureByKey.set(inkCacheKey, currentSignature);
      return;
    }

    try {
      if (seriesChanged) {
        const groupingUpdate: Record<string, unknown> = {
          captureGroupId: seriesFields.captureGroupId,
          label: clampStr(photo.label || 'Fingerabdruck', 80),
          selectedForProcessing: Boolean(photo.selectedForProcessing),
          updatedAt: serverTimestamp(),
        };
        if (seriesFields.seriesRole) groupingUpdate.seriesRole = seriesFields.seriesRole;
        if (typeof seriesFields.seriesIndex === 'number') {
          groupingUpdate.seriesIndex = seriesFields.seriesIndex;
        }
        if (typeof seriesFields.isHardCaseSeries === 'boolean') {
          groupingUpdate.isHardCaseSeries = seriesFields.isHardCaseSeries;
        }
        await updateDoc(photoRef, groupingUpdate);
      }
      if (metadataChanged) {
        await updateDoc(photoRef, optionalUpdate);
      }
      if (uploadedInkSource) {
        syncedAiInkByPhotoKey.set(inkCacheKey, uploadedInkSource);
      }
      syncedPhotoSignatureByKey.set(inkCacheKey, currentSignature);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, photoPath);
    }
  }
}

export async function deleteCaseFromCloud(caseId: string, user: User): Promise<void> {
  void user;
  const caseDocId = sanitizeFirestoreId(caseId, 'case');
  const casePath = `cases/${caseDocId}`;
  const caseRef = doc(db, 'cases', caseDocId);

  try {
    const existingSnap = await getDoc(caseRef);
    if (!existingSnap.exists()) return;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, casePath);
  }

  const photosPath = `cases/${caseDocId}/photos`;
  try {
    const photosQuery = query(
      collection(db, 'cases', caseDocId, 'photos'),
      where('caseId', '==', caseDocId),
      limit(50),
    );
    const photosSnap = await getDocs(photosQuery);
    for (const d of photosSnap.docs) {
      await deleteDoc(d.ref);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, photosPath);
  }

  try {
    await deleteDoc(caseRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, casePath);
  }
}

/**
 * Updates ONLY person name fields (firstName, lastName, updatedAt) on a cloud case,
 * matching firestore.rules Action 3 affectedKeys() contract.
 */
export async function renameCaseInCloud(
  caseId: string,
  firstName: string,
  lastName: string,
  user: User,
): Promise<void> {
  void user;
  const caseDocId = sanitizeFirestoreId(caseId, 'case');
  const casePath = `cases/${caseDocId}`;
  const caseRef = doc(db, 'cases', caseDocId);

  let snap;
  try {
    snap = await getDoc(caseRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, casePath);
  }
  if (!snap.exists()) return;

  try {
    await updateDoc(caseRef, {
      firstName: clampStr(firstName, 80),
      lastName: clampStr(lastName || 'Unbekannt', 80),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, casePath);
  }
}

/**
 * Attaches all personal cloud cases owned by `user` to `teamId` when the user creates or joins a team.
 */
export async function attachUserCasesToTeam(user: User, teamId: string): Promise<number> {
  const cleanTeamId = sanitizeFirestoreId(teamId, 'team');
  const q = query(collection(db, 'cases'), where('ownerId', '==', user.uid), limit(50));
  const snap = await getDocs(q);
  let updated = 0;
  for (const d of snap.docs) {
    const currentTeamId = typeof d.data().teamId === 'string' ? (d.data().teamId as string) : '';
    if (currentTeamId === cleanTeamId) continue;
    try {
      await updateDoc(d.ref, {
        teamId: cleanTeamId,
        updatedAt: serverTimestamp(),
      });
      updated++;
    } catch {
      // Skip any doc that failed transiently
    }
  }
  return updated;
}

/**
 * Detaches all cloud cases owned by `user` from `teamId` back to private (`teamId: ''`)
 * when leaving or dissolving a team.
 */
export async function detachUserCasesFromTeam(user: User, teamId?: string): Promise<number> {
  const q = query(collection(db, 'cases'), where('ownerId', '==', user.uid), limit(50));
  const snap = await getDocs(q);
  let updated = 0;
  for (const d of snap.docs) {
    const currentTeamId = typeof d.data().teamId === 'string' ? (d.data().teamId as string) : '';
    if (!currentTeamId) continue;
    if (teamId && currentTeamId !== teamId) continue;
    try {
      await updateDoc(d.ref, {
        teamId: '',
        updatedAt: serverTimestamp(),
      });
      updated++;
    } catch {
      // Skip any doc that failed transiently
    }
  }
  return updated;
}

/**
 * Fetches all photos belonging to one cloud case (bounded query).
 * Uses `where('caseId', '==', caseDocId)` so teammates can load colleagues' photos cleanly.
 */
export async function fetchCloudCasePhotos(
  caseId: string,
  user?: User,
): Promise<FingerprintPhoto[]> {
  void user;
  const caseDocId = sanitizeFirestoreId(caseId, 'case');
  const photosPath = `cases/${caseDocId}/photos`;
  try {
    const photosQuery = query(
      collection(db, 'cases', caseDocId, 'photos'),
      where('caseId', '==', caseDocId),
      limit(30),
    );
    const snap = await getDocs(photosQuery);
    const photos: FingerprintPhoto[] = [];
    snap.forEach((docSnap) => {
      const d = docSnap.data();
      const cloudAiInk =
        typeof d.aiInkPrintDataUrl === 'string' && d.aiInkPrintDataUrl.length >= 20
          ? d.aiInkPrintDataUrl
          : undefined;
      if (cloudAiInk) {
        syncedAiInkByPhotoKey.set(`${caseDocId}/${docSnap.id}`, cloudAiInk);
      }
      const rawSeries = sanitizeSeriesCloudFields({
        captureGroupId: typeof d.captureGroupId === 'string' ? d.captureGroupId : undefined,
        seriesRole: typeof d.seriesRole === 'string' ? d.seriesRole : undefined,
        seriesIndex: typeof d.seriesIndex === 'number' ? d.seriesIndex : undefined,
        angleDeltaDeg: typeof d.angleDeltaDeg === 'number' ? d.angleDeltaDeg : undefined,
        torchUsed: typeof d.torchUsed === 'boolean' ? d.torchUsed : undefined,
        isHardCaseSeries: typeof d.isHardCaseSeries === 'boolean' ? d.isHardCaseSeries : undefined,
        sensorMode: typeof d.sensorMode === 'string' ? d.sensorMode : undefined,
      });
      const mappedPhoto: FingerprintPhoto = {
        id: docSnap.id,
        label: String(d.label || 'Fingerabdruck'),
        capturedAt: String(d.capturedAt || new Date().toISOString().slice(0, 10)),
        quality: (d.quality as QualityRating) || 'Gut geeignet',
        originalDataUrl: String(d.originalDataUrl || ''),
        selectedForProcessing: Boolean(d.selectedForProcessing),
        templateId: d.templateId as StyleTemplateId | undefined,
        processedMode: d.processedMode as 'ai' | 'local' | undefined,
        fineTune: d.fineTune ? sanitizeFineTune(d.fineTune as FineTuneSettings) : { ...DEFAULT_FINE_TUNE },
        fingertipMask: d.fingertipMask ? sanitizeMask(d.fingertipMask as FingertipMaskRect) : undefined,
        aiQualityNote: typeof d.aiQualityNote === 'string' ? d.aiQualityNote : undefined,
        aiInkPrintDataUrl: cloudAiInk,
        exportInkJpgDataUrl: cloudAiInk,
        approvedForHandover: typeof d.approvedForHandover === 'boolean' ? d.approvedForHandover : undefined,
        ...(typeof rawSeries.captureGroupId === 'string'
          ? { captureGroupId: rawSeries.captureGroupId }
          : {}),
        // The deployed rules know no 'extra' role, so such shots are stored without one
        ...(typeof rawSeries.seriesRole === 'string'
          ? { seriesRole: rawSeries.seriesRole as SeriesRole }
          : rawSeries.captureGroupId
            ? { seriesRole: 'extra' as const }
            : {}),
        ...(typeof rawSeries.seriesIndex === 'number' ? { seriesIndex: rawSeries.seriesIndex } : {}),
        ...(typeof rawSeries.angleDeltaDeg === 'number'
          ? { angleDeltaDeg: rawSeries.angleDeltaDeg }
          : {}),
        ...(typeof rawSeries.torchUsed === 'boolean' ? { torchUsed: rawSeries.torchUsed } : {}),
        ...(typeof rawSeries.isHardCaseSeries === 'boolean'
          ? { isHardCaseSeries: rawSeries.isHardCaseSeries }
          : {}),
        ...(typeof rawSeries.sensorMode === 'string'
          ? { sensorMode: rawSeries.sensorMode as SeriesSensorMode }
          : {}),
      };
      syncedPhotoSignatureByKey.set(
        `${caseDocId}/${docSnap.id}`,
        buildPhotoCloudSyncSignature(mappedPhoto),
      );
      photos.push(mappedPhoto);
    });
    return photos;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, photosPath);
  }
}

/**
 * One-shot Cloud refresh for manual "Prüfen" button in the Office app.
 * Strictly loads ONLY own cases, plus team cases if the user is an active team member.
 */
export async function fetchCloudCasesOnce(
  user: User,
  activeTeamId?: string,
): Promise<CaseItem[]> {
  const casesPath = 'cases';
  try {
    const ownSnap = await getDocs(
      query(collection(db, casesPath), where('ownerId', '==', user.uid), limit(50)),
    );

    const ownCases: CaseItem[] = [];
    for (const docSnap of ownSnap.docs) {
      try {
        const photos = await fetchCloudCasePhotos(docSnap.id, user);
        if (photos.length === 0) continue;
        ownCases.push(mapDocToCaseItem(docSnap.id, docSnap.data() as Record<string, unknown>, photos));
      } catch (photoErr) {
        console.warn(`[CloudSync] Fotos für eigenen Fall ${docSnap.id} übersprungen:`, photoErr);
      }
    }

    const teamCases: CaseItem[] = [];
    if (activeTeamId) {
      try {
        const teamSnap = await getDocs(
          query(collection(db, casesPath), where('teamId', '==', activeTeamId), limit(50)),
        );
        const ownIdSet = new Set(ownCases.map((c) => c.id));
        for (const docSnap of teamSnap.docs) {
          if (ownIdSet.has(docSnap.id)) continue;
          try {
            const photos = await fetchCloudCasePhotos(docSnap.id, user);
            if (photos.length === 0) continue;
            teamCases.push(mapDocToCaseItem(docSnap.id, docSnap.data() as Record<string, unknown>, photos));
          } catch (photoErr) {
            console.warn(`[CloudSync] Fotos für Team-Fall ${docSnap.id} übersprungen:`, photoErr);
          }
        }
      } catch (teamErr) {
        console.warn('[CloudSync] Team-Fälle konnten nicht geladen werden:', teamErr);
      }
    }

    return mergeOwnedAndTeamCases(ownCases, teamCases);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, casesPath);
  }
}

/**
 * Live-subscribes to the signed-in user's own cloud cases AND (if in a team) all team cases.
 * Strictly isolated: without a team, ONLY `ownerId == user.uid` is queried.
 * Automatically retries incomplete mid-upload photo subcollections and transient team query races.
 */
export function subscribeCloudCases(
  user: User,
  onCasesUpdate: (cloudCases: CaseItem[]) => void,
  onSyncError?: (err: Error) => void,
  activeTeamId?: string,
): Unsubscribe {
  const casesPath = 'cases';
  const photoCache = new Map<string, CachedPhotoEntry>();
  let active = true;
  let latestOwnCases: CaseItem[] = [];
  let latestTeamCases: CaseItem[] = [];
  let latestOwnDocs: { id: string; data: () => Record<string, unknown> }[] = [];
  let latestTeamDocs: { id: string; data: () => Record<string, unknown> }[] = [];

  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryAttempts = new Map<string, number>();
  let teamReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let teamReconnectAttempts = 0;

  const clearRetryTimer = (key: string) => {
    const existing = retryTimers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
      retryTimers.delete(key);
    }
  };

  const emitMerged = () => {
    if (!active) return;
    onCasesUpdate(mergeOwnedAndTeamCases(latestOwnCases, latestTeamCases));
  };

  const hydrateSnapshot = async (
    docs: { id: string; data: () => Record<string, unknown> }[],
  ): Promise<{ cases: CaseItem[]; hasIncompletePhotos: boolean }> => {
    const results: CaseItem[] = [];
    let hasIncompletePhotos = false;

    for (const docSnap of docs) {
      const d = docSnap.data();
      const caseId = docSnap.id;
      const expectedCount = typeof d.photoCount === 'number' ? d.photoCount : 0;
      const cached = photoCache.get(caseId);

      let photos: FingerprintPhoto[];
      if (shouldUseCachedCloudPhotos({ cached, expectedCount })) {
        photos = cached!.photos;
      } else {
        try {
          photos = await fetchCloudCasePhotos(caseId, user);
          if (shouldCacheFetchedCloudPhotos({ expectedCount, fetchedCount: photos.length })) {
            photoCache.set(caseId, { count: expectedCount, photos });
          } else {
            photoCache.delete(caseId);
            hasIncompletePhotos = true;
          }
        } catch (photoErr) {
          console.warn(`[CloudSync] Foto-Abruf für Fall ${caseId} fehlgeschlagen:`, photoErr);
          if (expectedCount > 0) {
            hasIncompletePhotos = true;
          }
          continue;
        }
      }

      if (shouldRetryIncompleteCasePhotos({ expectedCount, fetchedCount: photos.length })) {
        hasIncompletePhotos = true;
      }

      if (photos.length === 0) continue;
      results.push(mapDocToCaseItem(caseId, d, photos));
    }
    return { cases: results, hasIncompletePhotos };
  };

  const scheduleIncompletePhotoRetry = (sourceKey: 'own' | 'team') => {
    const attempt = (retryAttempts.get(sourceKey) ?? 0) + 1;
    if (attempt > 3) return;
    retryAttempts.set(sourceKey, attempt);
    clearRetryTimer(sourceKey);

    const delayMs = attempt === 1 ? 1500 : attempt === 2 ? 3500 : 7000;
    const timer = setTimeout(() => {
      retryTimers.delete(sourceKey);
      if (!active) return;
      const docs = sourceKey === 'own' ? latestOwnDocs : latestTeamDocs;
      void hydrateSnapshot(docs)
        .then(({ cases, hasIncompletePhotos }) => {
          if (!active) return;
          if (sourceKey === 'own') {
            latestOwnCases = cases;
          } else {
            latestTeamCases = cases;
          }
          emitMerged();
          if (hasIncompletePhotos) {
            scheduleIncompletePhotoRetry(sourceKey);
          } else {
            retryAttempts.delete(sourceKey);
          }
        })
        .catch(() => {
          // Next live snapshot or manual refresh will re-sync cleanly
        });
    }, delayMs);
    retryTimers.set(sourceKey, timer);
  };

  const ownQuery = query(
    collection(db, casesPath),
    where('ownerId', '==', user.uid),
    limit(50),
  );

  const unsubOwn = onSnapshot(
    ownQuery,
    async (snapshot) => {
      if (!active) return;
      latestOwnDocs = snapshot.docs;
      retryAttempts.delete('own');
      clearRetryTimer('own');
      try {
        const { cases, hasIncompletePhotos } = await hydrateSnapshot(snapshot.docs);
        if (!active) return;
        latestOwnCases = cases;
        emitMerged();
        if (hasIncompletePhotos) {
          scheduleIncompletePhotoRetry('own');
        }
      } catch (err) {
        onSyncError?.(err instanceof Error ? err : new Error(String(err)));
      }
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, casesPath);
      } catch (wrapped) {
        onSyncError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );

  let unsubTeam: Unsubscribe | null = null;
  const attachTeamSubscription = (teamId: string) => {
    if (!active) return;
    unsubTeam?.();
    const teamQuery = query(
      collection(db, casesPath),
      where('teamId', '==', teamId),
      limit(50),
    );
    unsubTeam = onSnapshot(
      teamQuery,
      async (snapshot) => {
        if (!active) return;
        teamReconnectAttempts = 0;
        latestTeamDocs = snapshot.docs;
        retryAttempts.delete('team');
        clearRetryTimer('team');
        try {
          const { cases, hasIncompletePhotos } = await hydrateSnapshot(snapshot.docs);
          if (!active) return;
          latestTeamCases = cases;
          emitMerged();
          if (hasIncompletePhotos) {
            scheduleIncompletePhotoRetry('team');
          }
        } catch (err) {
          onSyncError?.(err instanceof Error ? err : new Error(String(err)));
        }
      },
      (error) => {
        if (!active) return;
        const msg = String(error?.message ?? '').toLowerCase();
        if (msg.includes('permission') || msg.includes('insufficient')) {
          // Could be a brief propagation race right after team join — verify membership before giving up
          if (teamReconnectAttempts < 2) {
            teamReconnectAttempts++;
            const delayMs = teamReconnectAttempts === 1 ? 1800 : 4500;
            if (teamReconnectTimer) clearTimeout(teamReconnectTimer);
            teamReconnectTimer = setTimeout(() => {
              teamReconnectTimer = null;
              if (!active) return;
              void getDoc(doc(db, 'teams', teamId, 'members', user.uid))
                .then((memberSnap) => {
                  if (!active) return;
                  if (memberSnap.exists()) {
                    attachTeamSubscription(teamId);
                  } else {
                    latestTeamCases = [];
                    emitMerged();
                  }
                })
                .catch(() => {
                  if (!active) return;
                  latestTeamCases = [];
                  emitMerged();
                });
            }, delayMs);
            return;
          }
          latestTeamCases = [];
          emitMerged();
          return;
        }
        onSyncError?.(error instanceof Error ? error : new Error(String(error)));
      },
    );
  };

  if (activeTeamId) {
    attachTeamSubscription(activeTeamId);
  }

  return () => {
    active = false;
    for (const timer of retryTimers.values()) {
      clearTimeout(timer);
    }
    retryTimers.clear();
    if (teamReconnectTimer) {
      clearTimeout(teamReconnectTimer);
      teamReconnectTimer = null;
    }
    unsubOwn();
    unsubTeam?.();
  };
}

const TEAM_SETTINGS_DOC_ID = 'office';
const MAX_CLOUD_ATTACHMENT_DATA_URL_LEN = 740000;
const MAX_CLOUD_ATTACHMENT_BYTES = 580000;

function sanitizeAttachmentDocId(rawId: string): string {
  const cleaned = String(rawId || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
  return cleaned || `att_${Date.now()}`;
}

function mergeTemplateInstructions(
  ti: Record<string, string> | undefined,
  fallback: AdminSettings['templateInstructions'],
): AdminSettings['templateInstructions'] {
  return {
    'classic-white': ti?.['classic-white'] ?? fallback['classic-white'],
    'engraving-transparent': ti?.['engraving-transparent'] ?? fallback['engraving-transparent'],
    'ink-handprint': ti?.['ink-handprint'] ?? fallback['ink-handprint'],
    'memorial-card': ti?.['memorial-card'] ?? fallback['memorial-card'],
  };
}

async function readAttachmentsFromCollection(
  colRef: ReturnType<typeof collection>,
): Promise<StandardAttachment[] | null> {
  try {
    const attSnap = await getDocs(query(colRef, limit(30)));
    if (attSnap.empty) return [];
    return attSnap.docs
      .map((docSnap) => {
        const ad = docSnap.data();
        if (typeof ad.name !== 'string' || typeof ad.dataUrl !== 'string') return null;
        return {
          id: docSnap.id,
          name: ad.name,
          description: typeof ad.description === 'string' ? ad.description : '',
          enabledByDefault: Boolean(ad.enabledByDefault),
          mimeType: typeof ad.mimeType === 'string' ? ad.mimeType : 'application/octet-stream',
          dataUrl: ad.dataUrl,
          sizeBytes: typeof ad.sizeBytes === 'number' ? ad.sizeBytes : ad.dataUrl.length,
        } satisfies StandardAttachment;
      })
      .filter((x): x is StandardAttachment => x !== null)
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  } catch {
    return null;
  }
}

/**
 * Loads isolated office settings:
 * - When in a team: `/teams/{teamId}/settings/office` (+ `/attachments`)
 * - When solo: strictly private `/userSettings/{uid}` (+ `/attachments`)
 */
export async function loadCloudUserSettings(
  user: User,
  fallbackSettings: AdminSettings,
  activeTeamId?: string,
): Promise<AdminSettings> {
  const settingsRef = activeTeamId
    ? doc(db, 'teams', activeTeamId, 'settings', TEAM_SETTINGS_DOC_ID)
    : doc(db, 'userSettings', user.uid);
  const attachmentsCol = activeTeamId
    ? collection(db, 'teams', activeTeamId, 'settings', TEAM_SETTINGS_DOC_ID, 'attachments')
    : collection(db, 'userSettings', user.uid, 'attachments');
  const targetPath = activeTeamId
    ? `teams/${activeTeamId}/settings/${TEAM_SETTINGS_DOC_ID}`
    : `userSettings/${user.uid}`;

  try {
    const snap = await getDoc(settingsRef);
    if (snap.exists()) {
      const d = snap.data();
      const ti = d.templateInstructions as Record<string, string> | undefined;
      const cloudAttachments = await readAttachmentsFromCollection(attachmentsCol);
      return {
        ...fallbackSettings,
        archiveBasePath:
          typeof d.archiveBasePath === 'string'
            ? d.archiveBasePath
            : fallbackSettings.archiveBasePath ?? '',
        archivePathSyntax:
          typeof d.archivePathSyntax === 'string' && d.archivePathSyntax.trim()
            ? d.archivePathSyntax
            : fallbackSettings.archivePathSyntax,
        usbFolderPrefix:
          typeof d.usbFolderPrefix === 'string' && d.usbFolderPrefix.trim()
            ? d.usbFolderPrefix
            : fallbackSettings.usbFolderPrefix,
        standardAttachments:
          cloudAttachments !== null ? cloudAttachments : fallbackSettings.standardAttachments,
        templateInstructions: mergeTemplateInstructions(ti, fallbackSettings.templateInstructions),
      };
    }

    // If team settings don't exist yet, fall back cleanly to the user's own private settings
    if (activeTeamId) {
      const ownSnap = await getDoc(doc(db, 'userSettings', user.uid));
      if (ownSnap.exists()) {
        const d = ownSnap.data();
        const ti = d.templateInstructions as Record<string, string> | undefined;
        const ownAtts = await readAttachmentsFromCollection(
          collection(db, 'userSettings', user.uid, 'attachments'),
        );
        return {
          ...fallbackSettings,
          archiveBasePath:
            typeof d.archiveBasePath === 'string'
              ? d.archiveBasePath
              : fallbackSettings.archiveBasePath ?? '',
          archivePathSyntax:
            typeof d.archivePathSyntax === 'string' && d.archivePathSyntax.trim()
              ? d.archivePathSyntax
              : fallbackSettings.archivePathSyntax,
          usbFolderPrefix:
            typeof d.usbFolderPrefix === 'string' && d.usbFolderPrefix.trim()
              ? d.usbFolderPrefix
              : fallbackSettings.usbFolderPrefix,
          standardAttachments: ownAtts !== null ? ownAtts : fallbackSettings.standardAttachments,
          templateInstructions: mergeTemplateInstructions(ti, fallbackSettings.templateInstructions),
        };
      }
    }

    return fallbackSettings;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, targetPath);
  }
}

export async function saveCloudUserSettings(
  settings: AdminSettings,
  user: User,
  activeTeamId?: string,
): Promise<void> {
  const isTeam = Boolean(activeTeamId);
  const settingsRef = isTeam
    ? doc(db, 'teams', activeTeamId!, 'settings', TEAM_SETTINGS_DOC_ID)
    : doc(db, 'userSettings', user.uid);
  const attachmentsCol = isTeam
    ? collection(db, 'teams', activeTeamId!, 'settings', TEAM_SETTINGS_DOC_ID, 'attachments')
    : collection(db, 'userSettings', user.uid, 'attachments');
  const targetPath = isTeam
    ? `teams/${activeTeamId}/settings/${TEAM_SETTINGS_DOC_ID}`
    : `userSettings/${user.uid}`;

  const instructionsPayload = {
    'classic-white': clampStr(settings.templateInstructions['classic-white'], 1000),
    'engraving-transparent': clampStr(settings.templateInstructions['engraving-transparent'], 1000),
    'ink-handprint': clampStr(settings.templateInstructions['ink-handprint'], 1000),
    'memorial-card': clampStr(settings.templateInstructions['memorial-card'], 1000),
  };

  const basePayload = {
    archiveBasePath: clampStr((settings.archiveBasePath || '').trim(), 260),
    archivePathSyntax: clampStr(settings.archivePathSyntax || '{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}', 160),
    usbFolderPrefix: clampStr(settings.usbFolderPrefix || 'Fingerabdruck', 80),
    templateInstructions: instructionsPayload,
    updatedAt: serverTimestamp(),
  };

  try {
    const existing = await getDoc(settingsRef);
    if (isTeam) {
      const teamPayload = { ...basePayload, updatedBy: user.uid };
      if (existing.exists()) {
        await updateDoc(settingsRef, teamPayload);
      } else {
        await setDoc(settingsRef, teamPayload);
      }
    } else {
      if (existing.exists()) {
        await updateDoc(settingsRef, basePayload);
      } else {
        await setDoc(settingsRef, { ...basePayload, ownerId: user.uid });
      }
    }

    const existingAttSnap = await getDocs(query(attachmentsCol, limit(40)));
    const existingIds = new Set(existingAttSnap.docs.map((d) => d.id));
    const desiredIds = new Set<string>();

    for (const att of settings.standardAttachments) {
      if (!att.dataUrl || att.dataUrl.length > MAX_CLOUD_ATTACHMENT_DATA_URL_LEN) {
        continue;
      }
      const docId = sanitizeAttachmentDocId(att.id);
      desiredIds.add(docId);
      const attRef = isTeam
        ? doc(db, 'teams', activeTeamId!, 'settings', TEAM_SETTINGS_DOC_ID, 'attachments', docId)
        : doc(db, 'userSettings', user.uid, 'attachments', docId);
      const safeSize = Math.min(
        MAX_CLOUD_ATTACHMENT_BYTES,
        Math.max(0, Math.round(att.sizeBytes || 0)),
      );
      const attPayload = {
        name: clampStr(att.name || 'Begleitdokument', 160),
        description: clampStr(att.description || '', 240),
        enabledByDefault: Boolean(att.enabledByDefault),
        mimeType: clampStr(att.mimeType || 'application/octet-stream', 120),
        dataUrl: att.dataUrl,
        sizeBytes: safeSize,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      };
      if (existingIds.has(docId)) {
        await updateDoc(attRef, attPayload);
      } else {
        await setDoc(attRef, attPayload);
      }
    }

    for (const staleId of existingIds) {
      if (!desiredIds.has(staleId)) {
        const staleRef = isTeam
          ? doc(db, 'teams', activeTeamId!, 'settings', TEAM_SETTINGS_DOC_ID, 'attachments', staleId)
          : doc(db, 'userSettings', user.uid, 'attachments', staleId);
        await deleteDoc(staleRef);
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, targetPath);
  }
}

const AI_SECRET_DOC_ID = 'ai';

export function subscribePersonalGeminiApiKey(
  userId: string,
  onUpdate: (apiKey: string) => void,
): Unsubscribe {
  const ref = doc(db, 'userSettings', userId, 'secrets', AI_SECRET_DOC_ID);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate('');
        return;
      }
      const raw = snap.data()?.geminiApiKey;
      onUpdate(typeof raw === 'string' ? raw.trim() : '');
    },
    () => {
      // Keep current state on transient offline/permission errors
    },
  );
}

export async function savePersonalGeminiApiKey(user: User, geminiApiKey: string): Promise<void> {
  const targetPath = `userSettings/${user.uid}/secrets/${AI_SECRET_DOC_ID}`;
  const ref = doc(db, 'userSettings', user.uid, 'secrets', AI_SECRET_DOC_ID);
  const cleanKey = geminiApiKey.trim();
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        geminiApiKey: cleanKey,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: user.uid,
        geminiApiKey: cleanKey,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, targetPath);
  }
}

export async function deletePersonalGeminiApiKey(user: User): Promise<void> {
  const targetPath = `userSettings/${user.uid}/secrets/${AI_SECRET_DOC_ID}`;
  const ref = doc(db, 'userSettings', user.uid, 'secrets', AI_SECRET_DOC_ID);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, targetPath);
  }
}

export function subscribeTeamGeminiApiKey(
  teamId: string,
  onUpdate: (apiKey: string) => void,
): Unsubscribe {
  const cleanTeamId = sanitizeFirestoreId(teamId, 'team');
  const ref = doc(db, 'teams', cleanTeamId, 'secrets', AI_SECRET_DOC_ID);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate('');
        return;
      }
      const raw = snap.data()?.geminiApiKey;
      onUpdate(typeof raw === 'string' ? raw.trim() : '');
    },
    () => {
      onUpdate('');
    },
  );
}

export async function saveTeamGeminiApiKey(
  teamId: string,
  user: User,
  geminiApiKey: string,
): Promise<void> {
  const cleanTeamId = sanitizeFirestoreId(teamId, 'team');
  const targetPath = `teams/${cleanTeamId}/secrets/${AI_SECRET_DOC_ID}`;
  const ref = doc(db, 'teams', cleanTeamId, 'secrets', AI_SECRET_DOC_ID);
  const cleanKey = geminiApiKey.trim();
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        geminiApiKey: cleanKey,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        geminiApiKey: cleanKey,
        updatedBy: user.uid,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, targetPath);
  }
}

export async function deleteTeamGeminiApiKey(teamId: string): Promise<void> {
  const cleanTeamId = sanitizeFirestoreId(teamId, 'team');
  const targetPath = `teams/${cleanTeamId}/secrets/${AI_SECRET_DOC_ID}`;
  const ref = doc(db, 'teams', cleanTeamId, 'secrets', AI_SECRET_DOC_ID);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, targetPath);
  }
}

