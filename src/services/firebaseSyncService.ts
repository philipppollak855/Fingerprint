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
  StandardAttachment,
  StyleTemplateId,
} from '../types';
import { DEFAULT_FINE_TUNE } from '../types';
import type { FieldCase } from '../field/types';
import { mergeOwnedAndTeamCases } from '../utils/teamLogic';

export interface TeamSyncContext {
  teamId?: string;
  userCode?: string;
  displayName?: string;
}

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

  if (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return 'Cloud-Zugriff abgelehnt – bitte Anmeldung oder Team-Berechtigung prüfen.';
  }
  if (lower.includes('quota') || lower.includes('resource-exhausted')) {
    return 'Tageslimit der kostenlosen Cloud-Datenbank erreicht – wird morgen automatisch zurückgesetzt.';
  }
  if (lower.includes('unavailable') || lower.includes('offline') || lower.includes('network')) {
    return 'Keine stabile Internetverbindung zur Cloud – Fall bleibt sicher lokal gespeichert.';
  }
  if (lower.includes('unauthenticated')) {
    return 'Anmeldung abgelaufen – bitte oben neu mit Google anmelden.';
  }
  return 'Cloud-Übertragung fehlgeschlagen – Fall bleibt sicher lokal gespeichert. Bitte erneut versuchen.';
}

/**
 * Compresses an original fingerprint photo Data URL so it stays crystal-clear for
 * 1:1 papillary ridge extraction (up to 1350px) while guaranteed <= 680 KB
 * (safely inside Firestore's 1 MB document limit and firestore.rules' 750 KB cap).
 */
export async function compressDataUrlForCloud(
  dataUrl: string,
  maxDim = 1350,
  maxChars = 680000,
): Promise<string> {
  if (dataUrl.length <= maxChars) {
    return dataUrl;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const origW = img.naturalWidth || 900;
      const origH = img.naturalHeight || 1100;
      let scale = Math.min(1, maxDim / Math.max(origW, origH));
      let quality = 0.88;

      for (let attempt = 0; attempt < 8; attempt++) {
        const w = Math.max(280, Math.round(origW * scale));
        const h = Math.max(280, Math.round(origH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl.slice(0, maxChars));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const encoded = canvas.toDataURL('image/jpeg', quality);
        if (encoded.length <= maxChars) {
          resolve(encoded);
          return;
        }
        scale *= 0.8;
        quality = Math.max(0.55, quality - 0.06);
      }

      const fallbackCanvas = document.createElement('canvas');
      fallbackCanvas.width = 560;
      fallbackCanvas.height = Math.max(240, Math.round((560 * origH) / Math.max(1, origW)));
      const fctx = fallbackCanvas.getContext('2d');
      fctx?.drawImage(img, 0, 0, fallbackCanvas.width, fallbackCanvas.height);
      resolve(fallbackCanvas.toDataURL('image/jpeg', 0.58));
    };
    img.onerror = () => resolve(dataUrl.slice(0, maxChars));
    img.src = dataUrl;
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
 * Uploads a field-captured case from AbdruckMobil directly to Firebase Firestore (24/7 cloud),
 * incrementally appending any newly captured fingers onto an existing case without losing
 * office work done on earlier fingers.
 */
export async function uploadFieldCaseToCloud(
  fieldCase: FieldCase,
  user: User,
  teamContext?: TeamSyncContext,
): Promise<{ ok: boolean; caseId: string; uploadedPhotos: number; message: string }> {
  const caseDocId = sanitizeFirestoreId(fieldCase.caseId, 'case');
  const casePath = `cases/${caseDocId}`;
  const caseRef = doc(db, 'cases', caseDocId);

  const firstName = clampStr(
    fieldCase.title ? `${fieldCase.title} ${fieldCase.firstName}` : fieldCase.firstName,
    80,
  );
  const lastName = clampStr(fieldCase.lastName || 'Unbekannt', 80);
  const capturedAt = clampStr(fieldCase.createdAt.slice(0, 10), 20) || new Date().toISOString().slice(0, 10);
  const caseNumber = clampStr(fieldCase.caseId || caseDocId, 40);
  const activeTeamId = teamContext?.teamId ? sanitizeFirestoreId(teamContext.teamId, 'team') : '';

  let existingCaseSnap;
  try {
    existingCaseSnap = await getDoc(caseRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, casePath);
  }

  // 1. Ensure parent case document exists first (required by Master Gate on photos subcollection).
  if (!existingCaseSnap.exists()) {
    const createPayload: Record<string, unknown> = {
      ownerId: user.uid,
      teamId: activeTeamId,
      caseNumber,
      firstName,
      lastName,
      capturedAt,
      status: 'neu' as CaseStatus,
      photoCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (teamContext?.userCode) createPayload.ownerCode = clampStr(teamContext.userCode, 20);
    if (teamContext?.displayName || user.displayName) {
      createPayload.ownerName = clampStr(teamContext?.displayName || user.displayName || '', 80);
    }
    try {
      await setDoc(caseRef, createPayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, casePath);
    }
  }

  // 2. Fetch existing photo IDs so we only create newly captured fingers (never overwrite processed office photos)
  const photosColPath = `${casePath}/photos`;
  const existingPhotoIds = new Set<string>();
  try {
    const photosSnap = await getDocs(
      query(
        collection(db, 'cases', caseDocId, 'photos'),
        where('caseId', '==', caseDocId),
        limit(50),
      ),
    );
    photosSnap.forEach((d) => existingPhotoIds.add(d.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, photosColPath);
  }

  let uploadedPhotos = 0;
  for (let i = 0; i < fieldCase.captures.length; i++) {
    const cap = fieldCase.captures[i];
    const photoDocId = sanitizeFirestoreId(cap.captureId, `photo-${i + 1}`);
    if (existingPhotoIds.has(photoDocId)) continue;

    const compressedDataUrl = await compressDataUrlForCloud(cap.originalDataUrl);
    const photoPath = `${photosColPath}/${photoDocId}`;
    const photoRef = doc(db, 'cases', caseDocId, 'photos', photoDocId);

    try {
      await setDoc(photoRef, {
        ownerId: user.uid,
        caseId: caseDocId,
        label: clampStr(cap.fingerLabel || `Fingerabdruck ${i + 1}`, 80),
        capturedAt: clampStr(cap.capturedAt.slice(0, 10), 20) || capturedAt,
        quality: mapQualityRating(cap.qualityScore),
        selectedForProcessing: existingPhotoIds.size === 0 && uploadedPhotos === 0,
        originalDataUrl: compressedDataUrl,
        fineTune: sanitizeFineTune(DEFAULT_FINE_TUNE),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      existingPhotoIds.add(photoDocId);
      uploadedPhotos++;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, photoPath);
    }
  }

  // 3. Commit the final photoCount AFTER all photos are stored so Desktop's onSnapshot triggers cleanly.
  const currentStatus = (existingCaseSnap.data()?.status as CaseStatus | undefined) ?? 'neu';
  const prevPhotoCount =
    typeof existingCaseSnap.data()?.photoCount === 'number'
      ? (existingCaseSnap.data()?.photoCount as number)
      : 0;
  if (
    currentStatus !== 'erledigt' &&
    (uploadedPhotos > 0 || !existingCaseSnap.exists() || prevPhotoCount !== existingPhotoIds.size)
  ) {
    try {
      await updateDoc(caseRef, {
        photoCount: Math.min(50, existingPhotoIds.size),
        status: currentStatus,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, casePath);
    }
  }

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
 */
export async function upsertDesktopCaseToCloud(
  caseItem: CaseItem,
  user: User,
  teamContext?: TeamSyncContext,
): Promise<void> {
  const caseDocId = sanitizeFirestoreId(caseItem.id || caseItem.caseNumber, 'case');
  const casePath = `cases/${caseDocId}`;
  const caseRef = doc(db, 'cases', caseDocId);

  let snap;
  try {
    snap = await getDoc(caseRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, casePath);
  }

  const baseFields: Record<string, unknown> = {
    status: caseItem.status,
    photoCount: Math.min(50, caseItem.photos.length),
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

  if (!snap.exists()) {
    const activeTeamId = teamContext?.teamId ? sanitizeFirestoreId(teamContext.teamId, 'team') : '';
    const createPayload: Record<string, unknown> = {
      ownerId: user.uid,
      teamId: activeTeamId,
      caseNumber: clampStr(caseItem.caseNumber || caseDocId, 40),
      firstName: clampStr(caseItem.firstName, 80),
      lastName: clampStr(caseItem.lastName || 'Unbekannt', 80),
      capturedAt: clampStr(caseItem.capturedAt, 20) || new Date().toISOString().slice(0, 10),
      ...baseFields,
      createdAt: serverTimestamp(),
    };
    if (teamContext?.userCode) createPayload.ownerCode = clampStr(teamContext.userCode, 20);
    if (teamContext?.displayName || user.displayName) {
      createPayload.ownerName = clampStr(teamContext?.displayName || user.displayName || '', 80);
    }

    try {
      await setDoc(caseRef, createPayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, casePath);
    }
  }

  for (const photo of caseItem.photos) {
    await upsertPhotoToCloud(caseDocId, photo, user);
  }

  if (snap.exists()) {
    const existingStatus = snap.data()?.status as CaseStatus | undefined;
    if (existingStatus !== 'erledigt') {
      try {
        await updateDoc(caseRef, baseFields);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, casePath);
      }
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

  let snap;
  try {
    snap = await getDoc(photoRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, photoPath);
  }

  const optionalUpdate: Record<string, unknown> = {
    selectedForProcessing: Boolean(photo.selectedForProcessing),
    fineTune: sanitizeFineTune(photo.fineTune),
    updatedAt: serverTimestamp(),
  };
  if (photo.templateId) optionalUpdate.templateId = photo.templateId;
  if (photo.processedMode) optionalUpdate.processedMode = photo.processedMode;
  const cleanMask = sanitizeMask(photo.fingertipMask);
  if (cleanMask) optionalUpdate.fingertipMask = cleanMask;
  if (typeof photo.aiQualityNote === 'string' && photo.aiQualityNote.trim()) {
    optionalUpdate.aiQualityNote = clampStr(photo.aiQualityNote, 240);
  }
  if (typeof photo.approvedForHandover === 'boolean') {
    optionalUpdate.approvedForHandover = photo.approvedForHandover;
  }

  if (!snap.exists()) {
    const compressed = await compressDataUrlForCloud(photo.originalDataUrl);
    try {
      await setDoc(photoRef, {
        ownerId: user.uid,
        caseId: caseDocId,
        label: clampStr(photo.label || 'Fingerabdruck', 80),
        capturedAt: clampStr(photo.capturedAt, 20) || new Date().toISOString().slice(0, 10),
        quality: photo.quality || 'Gut geeignet',
        originalDataUrl: compressed,
        ...optionalUpdate,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, photoPath);
    }
  } else {
    try {
      await updateDoc(photoRef, optionalUpdate);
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
      photos.push({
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
        approvedForHandover: typeof d.approvedForHandover === 'boolean' ? d.approvedForHandover : undefined,
      });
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
      const photos = await fetchCloudCasePhotos(docSnap.id, user);
      if (photos.length === 0) continue;
      ownCases.push(mapDocToCaseItem(docSnap.id, docSnap.data() as Record<string, unknown>, photos));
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
          const photos = await fetchCloudCasePhotos(docSnap.id, user);
          if (photos.length === 0) continue;
          teamCases.push(mapDocToCaseItem(docSnap.id, docSnap.data() as Record<string, unknown>, photos));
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
 */
export function subscribeCloudCases(
  user: User,
  onCasesUpdate: (cloudCases: CaseItem[]) => void,
  onSyncError?: (err: Error) => void,
  activeTeamId?: string,
): Unsubscribe {
  const casesPath = 'cases';
  const photoCache = new Map<string, { count: number; photos: FingerprintPhoto[] }>();
  let latestOwnCases: CaseItem[] = [];
  let latestTeamCases: CaseItem[] = [];

  const emitMerged = () => {
    onCasesUpdate(mergeOwnedAndTeamCases(latestOwnCases, latestTeamCases));
  };

  const hydrateSnapshot = async (
    docs: { id: string; data: () => Record<string, unknown> }[],
  ): Promise<CaseItem[]> => {
    const results: CaseItem[] = [];
    for (const docSnap of docs) {
      const d = docSnap.data();
      const caseId = docSnap.id;
      const expectedCount = typeof d.photoCount === 'number' ? d.photoCount : 0;
      const cached = photoCache.get(caseId);

      let photos: FingerprintPhoto[];
      if (cached && cached.count === expectedCount && (expectedCount === 0 || cached.photos.length > 0)) {
        photos = cached.photos;
      } else {
        photos = await fetchCloudCasePhotos(caseId, user);
        photoCache.set(caseId, { count: expectedCount, photos });
      }

      if (photos.length === 0) continue;
      results.push(mapDocToCaseItem(caseId, d, photos));
    }
    return results;
  };

  const ownQuery = query(
    collection(db, casesPath),
    where('ownerId', '==', user.uid),
    limit(50),
  );

  const unsubOwn = onSnapshot(
    ownQuery,
    async (snapshot) => {
      try {
        latestOwnCases = await hydrateSnapshot(snapshot.docs);
        emitMerged();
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
  if (activeTeamId) {
    const teamQuery = query(
      collection(db, casesPath),
      where('teamId', '==', activeTeamId),
      limit(50),
    );
    unsubTeam = onSnapshot(
      teamQuery,
      async (snapshot) => {
        try {
          latestTeamCases = await hydrateSnapshot(snapshot.docs);
          emitMerged();
        } catch (err) {
          onSyncError?.(err instanceof Error ? err : new Error(String(err)));
        }
      },
      (error) => {
        // If membership was just revoked, team query cleanly clears team cases instead of crashing own view
        const msg = String(error?.message ?? '').toLowerCase();
        if (msg.includes('permission') || msg.includes('insufficient')) {
          latestTeamCases = [];
          emitMerged();
          return;
        }
        onSyncError?.(error instanceof Error ? error : new Error(String(error)));
      },
    );
  }

  return () => {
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

