import type { CaseFilterTab, CaseItem, WorkflowStep } from '../types';
import { filterAndSortCases } from './caseLogic';
import { mergeCloudCasePhotosPreservingLocal } from './photoSelection';

/**
 * Short in-memory grace window while an explicit Cloud delete initiated in THIS
 * Desktop session propagates through Firestore so a racing onSnapshot echo
 * cannot resurrect the case mid-delete.
 */
export const PENDING_CLOUD_DELETE_GRACE_MS = 15_000;

export interface ReconcileCloudSnapshotInput {
  currentCases: CaseItem[];
  cloudCases: CaseItem[];
  knownCloudIds: Set<string>;
  /** Map of caseId -> expiry timestamp (ms) for deletes triggered in THIS session */
  pendingCloudDeletes: Map<string, number>;
  /** Local persisted tombstone set (used for local/shared-server hydration only) */
  deletedIds: Set<string>;
  locallyEditedPhotoIds: Set<string>;
  isCaseProtectedLocally: (localId: string, cloudId: string) => boolean;
  nowMs?: number;
}

export interface ReconcileCloudSnapshotResult {
  nextCases: CaseItem[];
  nextKnownCloudIds: Set<string>;
  cleanedDeletedIds: Set<string>;
  deletedIdsChanged: boolean;
  addedCaseCount: number;
  addedPhotoCount: number;
  removedCloudCount: number;
  newestCloudCase: CaseItem | null;
  activeCloudCount: number;
  archivedCloudCount: number;
}

/**
 * Pure, deterministic reconciliation between the local Desktop case list and an
 * authoritative Firestore Cloud snapshot.
 *
 * Key invariants:
 * 1. Live Cloud cases from Firestore are NEVER silently hidden by stale persisted
 *    `deletedIds` or reused `caseNumber` values (e.g. after reinstalling the Android APK).
 * 2. Only exact `incoming.id` entries actively in `pendingCloudDeletes` (within the short
 *    in-flight grace window) are suppressed while `deleteCaseFromCloud` completes.
 * 3. Any active Cloud case automatically clears stale tombstones for its id / caseNumber
 *    so it stays visible across reloads.
 * 4. Distinct people who happen to share a sequential `caseNumber` never overwrite
 *    each other or inherit `archived: true`.
 */
export function reconcileCloudCasesSnapshot(
  input: ReconcileCloudSnapshotInput,
): ReconcileCloudSnapshotResult {
  const nowMs = input.nowMs ?? Date.now();

  // Prune expired pending deletes
  const activePendingDeleteIds = new Set<string>();
  for (const [id, expiresAt] of input.pendingCloudDeletes.entries()) {
    if (expiresAt > nowMs) {
      activePendingDeleteIds.add(id);
    } else {
      input.pendingCloudDeletes.delete(id);
    }
  }

  const activeCloudCases = input.cloudCases.filter(
    (incoming) => !activePendingDeleteIds.has(incoming.id),
  );

  const currentById = new Map(input.currentCases.map((c) => [c.id, c]));
  const incomingCloudIds = new Set(activeCloudCases.map((c) => c.id));
  const cleanedDeletedIds = new Set(input.deletedIds);
  let deletedIdsChanged = false;

  let addedCaseCount = 0;
  let addedPhotoCount = 0;
  let removedCloudCount = 0;
  let newestCloudCase: CaseItem | null = null;
  let archivedCloudCount = 0;

  const mergedById = new Map<string, CaseItem>();
  for (const c of input.currentCases) {
    // If this case was previously synced from Cloud and has since been deleted in Cloud, remove it locally too
    if (input.knownCloudIds.has(c.id) && !incomingCloudIds.has(c.id)) {
      removedCloudCount++;
      continue;
    }
    mergedById.set(c.id, c);
  }

  for (const incoming of activeCloudCases) {
    // Live Firestore document is authoritative -> purge any stale local tombstones for it
    for (const staleKey of [
      incoming.id,
      incoming.caseNumber,
      `synced-${incoming.id}`,
      `synced-${incoming.caseNumber}`,
    ]) {
      if (staleKey && cleanedDeletedIds.delete(staleKey)) {
        deletedIdsChanged = true;
      }
    }

    // Match by exact ID, legacy `synced-` prefix, or identical local-only person with same caseNumber
    const existing =
      currentById.get(incoming.id) ??
      input.currentCases.find(
        (c) =>
          c.id === `synced-${incoming.id}` ||
          c.id === `synced-${incoming.caseNumber}` ||
          (c.caseNumber === incoming.caseNumber &&
            !input.knownCloudIds.has(c.id) &&
            c.firstName.trim().toLowerCase() === incoming.firstName.trim().toLowerCase() &&
            c.lastName.trim().toLowerCase() === incoming.lastName.trim().toLowerCase()),
      );

    if (!existing) {
      mergedById.set(incoming.id, incoming);
      addedCaseCount++;
      newestCloudCase = incoming;
      if (incoming.archived) archivedCloudCount++;
      continue;
    }

    if (existing.id !== incoming.id) {
      mergedById.delete(existing.id);
    }

    const protectCaseLocally = input.isCaseProtectedLocally(existing.id, incoming.id);
    const mergedPhotoResult = mergeCloudCasePhotosPreservingLocal({
      localPhotos: existing.photos,
      cloudPhotos: incoming.photos,
      protectCaseLocally,
      locallyEditedPhotoIds: input.locallyEditedPhotoIds,
    });
    addedPhotoCount += mergedPhotoResult.addedPhotoCount;

    const mergedArchived =
      typeof existing.archived === 'boolean' ? existing.archived : incoming.archived;
    if (mergedArchived) archivedCloudCount++;

    mergedById.set(incoming.id, {
      ...existing,
      ...incoming,
      archived: mergedArchived,
      photos: mergedPhotoResult.photos,
    });
  }

  return {
    nextCases: Array.from(mergedById.values()),
    nextKnownCloudIds: incomingCloudIds,
    cleanedDeletedIds,
    deletedIdsChanged,
    addedCaseCount,
    addedPhotoCount,
    removedCloudCount,
    newestCloudCase,
    activeCloudCount: activeCloudCases.length,
    archivedCloudCount,
  };
}

export interface VisibilityResolutionInput {
  nextCases: CaseItem[];
  currentSelectedId: string;
  currentFilterTab: CaseFilterTab;
  currentSearchQuery: string;
  activeStep: WorkflowStep;
  addedCaseCount: number;
  newestCloudCase: CaseItem | null;
  isManualRefresh: boolean;
}

export interface VisibilityResolutionResult {
  nextSelectedCaseId: string | null;
  nextFilterTab: CaseFilterTab;
  nextSearchQuery: string;
  revealedHiddenCases: boolean;
}

/**
 * Ensures newly arrived Cloud cases (and existing Cloud cases on manual "Prüfen")
 * are never left invisible behind an active search query, mismatched status tab,
 * or empty selection.
 */
export function resolvePostSyncVisibility(
  input: VisibilityResolutionInput,
): VisibilityResolutionResult {
  let nextFilterTab = input.currentFilterTab;
  let nextSearchQuery = input.currentSearchQuery;
  let nextSelectedCaseId: string | null = null;
  let revealedHiddenCases = false;

  const hasValidSelection =
    Boolean(input.currentSelectedId) &&
    input.nextCases.some((c) => c.id === input.currentSelectedId);

  if (input.addedCaseCount > 0 && input.newestCloudCase) {
    if (input.activeStep === 1 || !hasValidSelection) {
      nextSelectedCaseId = input.newestCloudCase.id;
    }

    const currentlyVisible = filterAndSortCases(
      input.nextCases,
      nextSearchQuery,
      nextFilterTab,
      'name',
    );
    const newestIsVisible = currentlyVisible.some((c) => c.id === input.newestCloudCase!.id);
    if (!newestIsVisible && (currentlyVisible.length === 0 || input.isManualRefresh || input.activeStep === 1)) {
      nextFilterTab = input.newestCloudCase.archived ? 'archiv' : 'alle';
      nextSearchQuery = '';
      revealedHiddenCases = true;
    }

    return {
      nextSelectedCaseId,
      nextFilterTab,
      nextSearchQuery,
      revealedHiddenCases,
    };
  }

  // On manual "Prüfen", if Cloud cases exist in the workspace but the current filter/search hides ALL of them,
  // automatically switch to the tab where those cases live so the user immediately sees them.
  if (input.isManualRefresh && input.nextCases.length > 0) {
    const currentlyVisible = filterAndSortCases(
      input.nextCases,
      nextSearchQuery,
      nextFilterTab,
      'name',
    );
    if (currentlyVisible.length === 0) {
      const hasActive = input.nextCases.some((c) => !c.archived);
      nextFilterTab = hasActive ? 'alle' : 'archiv';
      nextSearchQuery = '';
      const revealed = filterAndSortCases(input.nextCases, '', nextFilterTab, 'name');
      nextSelectedCaseId = revealed[0]?.id ?? input.nextCases[0]?.id ?? null;
      revealedHiddenCases = true;
    } else if (!hasValidSelection) {
      nextSelectedCaseId = currentlyVisible[0]?.id ?? null;
    }
  } else if (!hasValidSelection && input.nextCases.length > 0) {
    const currentlyVisible = filterAndSortCases(
      input.nextCases,
      nextSearchQuery,
      nextFilterTab,
      'name',
    );
    nextSelectedCaseId = currentlyVisible[0]?.id ?? input.nextCases[0]?.id ?? null;
  }

  return {
    nextSelectedCaseId,
    nextFilterTab,
    nextSearchQuery,
    revealedHiddenCases,
  };
}
