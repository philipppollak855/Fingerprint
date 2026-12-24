import assert from 'node:assert/strict';
import test from 'node:test';
import type { CaseItem } from '../types';
import {
  PENDING_CLOUD_DELETE_GRACE_MS,
  reconcileCloudCasesSnapshot,
  resolvePostSyncVisibility,
} from './cloudCaseReconcile';

function makeCase(overrides: Partial<CaseItem> & { id: string }): CaseItem {
  return {
    caseNumber: overrides.id,
    firstName: 'Max',
    lastName: 'Mustermann',
    capturedAt: '2026-12-24',
    status: 'neu',
    photos: [
      {
        id: `${overrides.id}-p1`,
        label: 'Rechter Daumen',
        capturedAt: '2026-12-24',
        quality: 'Sehr scharf',
        originalDataUrl: 'data:image/jpeg;base64,AAAA',
        selectedForProcessing: true,
        fineTune: { contrast: 50, brightness: 50, edgeSoftness: 30 },
      },
    ],
    ...overrides,
  };
}

test('reconcileCloudCasesSnapshot displays a live Cloud case even when its ID/caseNumber was in stale persisted deletedIds', () => {
  // Exact regression: Desktop previously deleted FA-2026-102, Android APK was reinstalled and created FA-2026-102 again
  const incomingCloud = makeCase({
    id: 'FA-2026-102',
    caseNumber: 'FA-2026-102',
    firstName: 'Anna',
    lastName: 'Huber',
  });

  const result = reconcileCloudCasesSnapshot({
    currentCases: [],
    cloudCases: [incomingCloud],
    knownCloudIds: new Set(),
    pendingCloudDeletes: new Map(),
    deletedIds: new Set(['FA-2026-102', 'synced-FA-2026-102']),
    locallyEditedPhotoIds: new Set(),
    isCaseProtectedLocally: () => false,
    nowMs: 1_000_000,
  });

  assert.equal(result.addedCaseCount, 1);
  assert.equal(result.activeCloudCount, 1);
  assert.equal(result.nextCases.length, 1);
  assert.equal(result.nextCases[0].id, 'FA-2026-102');
  assert.equal(result.nextCases[0].lastName, 'Huber');
  assert.equal(result.deletedIdsChanged, true);
  assert.equal(result.cleanedDeletedIds.has('FA-2026-102'), false);
  assert.equal(result.cleanedDeletedIds.has('synced-FA-2026-102'), false);
});

test('reconcileCloudCasesSnapshot suppresses a racing echo only during active pendingCloudDeletes grace window', () => {
  const incomingCloud = makeCase({ id: 'FA-2026-105' });
  const now = 5_000_000;
  const pending = new Map<string, number>([['FA-2026-105', now + PENDING_CLOUD_DELETE_GRACE_MS]]);

  const suppressed = reconcileCloudCasesSnapshot({
    currentCases: [],
    cloudCases: [incomingCloud],
    knownCloudIds: new Set(),
    pendingCloudDeletes: pending,
    deletedIds: new Set(),
    locallyEditedPhotoIds: new Set(),
    isCaseProtectedLocally: () => false,
    nowMs: now,
  });

  assert.equal(suppressed.nextCases.length, 0);
  assert.equal(suppressed.activeCloudCount, 0);

  // After grace window expires, a live Cloud case is accepted again
  const afterExpiry = reconcileCloudCasesSnapshot({
    currentCases: [],
    cloudCases: [incomingCloud],
    knownCloudIds: new Set(),
    pendingCloudDeletes: pending,
    deletedIds: new Set(),
    locallyEditedPhotoIds: new Set(),
    isCaseProtectedLocally: () => false,
    nowMs: now + PENDING_CLOUD_DELETE_GRACE_MS + 1,
  });

  assert.equal(afterExpiry.nextCases.length, 1);
  assert.equal(afterExpiry.addedCaseCount, 1);
  assert.equal(afterExpiry.activeCloudCount, 1);
});

test('reconcileCloudCasesSnapshot does not merge two different people who collide on caseNumber', () => {
  const localArchived = makeCase({
    id: 'local-old-1',
    caseNumber: 'FA-2026-102',
    firstName: 'Karl',
    lastName: 'Altmann',
    archived: true,
    status: 'erledigt',
  });
  const incomingDifferentPerson = makeCase({
    id: 'FA-2026-102-A7F',
    caseNumber: 'FA-2026-102',
    firstName: 'Maria',
    lastName: 'Neu',
  });

  const result = reconcileCloudCasesSnapshot({
    currentCases: [localArchived],
    cloudCases: [incomingDifferentPerson],
    knownCloudIds: new Set(),
    pendingCloudDeletes: new Map(),
    deletedIds: new Set(),
    locallyEditedPhotoIds: new Set(),
    isCaseProtectedLocally: () => false,
  });

  assert.equal(result.nextCases.length, 2);
  const maria = result.nextCases.find((c) => c.id === 'FA-2026-102-A7F');
  assert.ok(maria);
  assert.equal(maria.archived, undefined);
});

test('resolvePostSyncVisibility reveals newly arrived Cloud case when hidden behind stale filter or search', () => {
  const incoming = makeCase({
    id: 'FA-2026-200',
    firstName: 'Erika',
    lastName: 'Berger',
    status: 'neu',
  });

  const vis = resolvePostSyncVisibility({
    nextCases: [incoming],
    currentSelectedId: '',
    currentFilterTab: 'erledigt',
    currentSearchQuery: 'nicht-vorhanden',
    activeStep: 1,
    addedCaseCount: 1,
    newestCloudCase: incoming,
    isManualRefresh: false,
  });

  assert.equal(vis.nextSelectedCaseId, 'FA-2026-200');
  assert.equal(vis.nextFilterTab, 'alle');
  assert.equal(vis.nextSearchQuery, '');
  assert.equal(vis.revealedHiddenCases, true);
});

test('resolvePostSyncVisibility reveals archived Cloud case on manual Prüfen when Aktiv tab is empty', () => {
  const archivedCloud = makeCase({
    id: 'FA-2026-201',
    firstName: 'Franz',
    lastName: 'Weber',
    status: 'erledigt',
    archiveSaved: true,
    archived: true,
  });

  const vis = resolvePostSyncVisibility({
    nextCases: [archivedCloud],
    currentSelectedId: '',
    currentFilterTab: 'alle',
    currentSearchQuery: '',
    activeStep: 1,
    addedCaseCount: 0,
    newestCloudCase: null,
    isManualRefresh: true,
  });

  assert.equal(vis.nextFilterTab, 'archiv');
  assert.equal(vis.nextSelectedCaseId, 'FA-2026-201');
  assert.equal(vis.revealedHiddenCases, true);
});
