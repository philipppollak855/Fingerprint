import type { CaseItem, CaseStatus, FingerprintPhoto } from '../types';

export interface CachedPhotoEntry {
  count: number;
  photos: FingerprintPhoto[];
}

/**
 * Resolves the authoritative teamId to stamp onto a cloud case,
 * preferring the explicit context teamId and falling back to the
 * verified userProfile teamId during startup/post-login races.
 */
export function resolveCloudCaseTeamId(
  providedTeamId?: string | null,
  profileTeamId?: string | null,
): string {
  const fromContext = (providedTeamId ?? '').trim();
  if (fromContext) return fromContext;
  const fromProfile = (profileTeamId ?? '').trim();
  if (fromProfile) return fromProfile;
  return '';
}

/**
 * Determines whether an existing cloud case owned by the current user
 * has an empty `teamId` and should be attached to `resolvedTeamId`
 * (matching firestore.rules Action 1: `affectedKeys().hasOnly(['teamId', 'updatedAt'])`).
 */
export function shouldAttachExistingCaseToTeam(params: {
  existingOwnerId?: string | null;
  currentUid: string;
  existingTeamId?: string | null;
  resolvedTeamId: string;
}): boolean {
  const cleanResolved = params.resolvedTeamId.trim();
  if (!cleanResolved) return false;
  if (!params.existingOwnerId || params.existingOwnerId !== params.currentUid) return false;
  const existingTeam = (params.existingTeamId ?? '').trim();
  return existingTeam.length === 0;
}

/**
 * Determines the initial `status` and `photoCount` to write when creating a new
 * parent `/cases/{caseId}` document BEFORE uploading its `/photos` subcollection.
 *
 * Writing `photoCount: 0` first ensures teammates' `onSnapshot` listeners do not
 * prematurely fetch an empty `/photos` subcollection and poison their local cache.
 * After all photos are stored, a final Action 2 update commits the real `photoCount`
 * and `status`, reliably triggering teammates' `onSnapshot`.
 */
export function buildInitialCaseCreateHeader(params: {
  targetStatus: CaseStatus;
  photoCount: number;
}): { initialStatus: CaseStatus; initialPhotoCount: number; needsFinalCommit: boolean } {
  const clampedCount = Math.max(0, Math.min(50, Math.trunc(params.photoCount)));
  if (clampedCount === 0) {
    return {
      initialStatus: params.targetStatus,
      initialPhotoCount: 0,
      needsFinalCommit: false,
    };
  }
  // Action 2 in firestore.rules requires `existing().status != 'erledigt'`.
  // If a new case already starts as 'erledigt' (e.g. archived import), create with 'bereit'
  // and finalize to 'erledigt' once all photos are uploaded.
  const initialStatus: CaseStatus = params.targetStatus === 'erledigt' ? 'bereit' : params.targetStatus;
  return {
    initialStatus,
    initialPhotoCount: 0,
    needsFinalCommit: true,
  };
}

/**
 * Determines whether `upsertDesktopCaseToCloud` should perform the final parent
 * document update after uploading photos.
 */
export function shouldCommitDesktopCaseAfterPhotos(params: {
  existedBefore: boolean;
  existingStatus?: CaseStatus;
  needsInitialFinalCommit: boolean;
}): boolean {
  if (!params.existedBefore) {
    return params.needsInitialFinalCommit;
  }
  return params.existingStatus !== 'erledigt';
}

/**
 * Returns true only if the cached photo entry completely satisfies `expectedCount`.
 * Prevents a mid-upload empty or partial photo list from permanently hiding photos.
 */
export function shouldUseCachedCloudPhotos(params: {
  cached: CachedPhotoEntry | undefined;
  expectedCount: number;
}): boolean {
  const { cached, expectedCount } = params;
  if (!cached) return false;
  if (cached.count !== expectedCount) return false;
  if (expectedCount === 0) return true;
  return cached.photos.length >= expectedCount;
}

/**
 * Returns false if fewer photos than `expectedCount` were fetched (upload still in flight),
 * so the incomplete result is NEVER stored in the photo cache.
 */
export function shouldCacheFetchedCloudPhotos(params: {
  expectedCount: number;
  fetchedCount: number;
}): boolean {
  if (params.expectedCount > 0 && params.fetchedCount < params.expectedCount) {
    return false;
  }
  return true;
}

/**
 * Returns true when Firestore reports `expectedCount > 0` photos on the case header,
 * but fewer photos were visible in `/cases/{caseId}/photos` (transient subcollection lag).
 */
export function shouldRetryIncompleteCasePhotos(params: {
  expectedCount: number;
  fetchedCount: number;
}): boolean {
  return params.expectedCount > 0 && params.fetchedCount < params.expectedCount;
}

/**
 * Finds local Desktop cases that should be immediately synced or attached once a user
 * is signed in and their active team context has hydrated.
 */
export function findLocalCasesNeedingTeamSync(params: {
  cases: CaseItem[];
  currentUid: string;
  activeTeamId?: string;
  knownCloudIds: Set<string>;
  /** Cases this device has seen in the cloud before, also in earlier sessions */
  seenCloudIds?: Set<string>;
}): CaseItem[] {
  const { cases, currentUid, activeTeamId, knownCloudIds, seenCloudIds } = params;
  return cases.filter((item) => {
    if (item.photos.length === 0) return false;
    const isKnownInCloud = knownCloudIds.has(item.id);
    if (!isKnownInCloud) {
      // Deleted in the cloud since, possibly by a team member: don't bring it back
      if (seenCloudIds?.has(item.id)) return false;
      // Local case created before cloud sync completed (e.g. navigated away or offline)
      return !item.ownerId || item.ownerId === currentUid;
    }
    if (activeTeamId && (!item.teamId || item.teamId.trim().length === 0)) {
      // Case is in cloud under this user, but still missing teamId
      return !item.ownerId || item.ownerId === currentUid;
    }
    return false;
  });
}

const seenCloudIdsKey = (uid: string) => `abdruckatelier_seen_cloud_cases_${uid}`;

export function loadSeenCloudIds(uid: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(seenCloudIdsKey(uid)) ?? '[]'));
  } catch {
    return new Set();
  }
}

export function rememberSeenCloudIds(uid: string, ids: Iterable<string>): void {
  try {
    const seen = loadSeenCloudIds(uid);
    for (const id of ids) seen.add(id);
    localStorage.setItem(seenCloudIdsKey(uid), JSON.stringify([...seen]));
  } catch {
    // Without storage only the current session's knowledge is used
  }
}
