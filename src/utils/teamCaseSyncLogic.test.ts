import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CaseItem, FingerprintPhoto } from '../types';
import { DEFAULT_FINE_TUNE } from '../types';
import {
  buildInitialCaseCreateHeader,
  findLocalCasesNeedingTeamSync,
  resolveCloudCaseTeamId,
  shouldAttachExistingCaseToTeam,
  shouldCacheFetchedCloudPhotos,
  shouldCommitDesktopCaseAfterPhotos,
  shouldRetryIncompleteCasePhotos,
  shouldUseCachedCloudPhotos,
} from './teamCaseSyncLogic';

function makePhoto(id: string): FingerprintPhoto {
  return {
    id,
    label: 'Daumen rechts',
    capturedAt: '2026-04-01',
    quality: 'Sehr scharf',
    originalDataUrl: 'data:image/jpeg;base64,AAA',
    selectedForProcessing: true,
    fineTune: { ...DEFAULT_FINE_TUNE },
  };
}

function makeCase(overrides: Partial<CaseItem> = {}): CaseItem {
  return {
    id: 'case-1',
    caseNumber: 'FA-2026-001',
    firstName: 'Max',
    lastName: 'Mustermann',
    capturedAt: '2026-04-01',
    status: 'neu',
    photos: [makePhoto('p1')],
    ...overrides,
  };
}

describe('teamCaseSyncLogic', () => {
  describe('resolveCloudCaseTeamId', () => {
    it('prefers explicit context teamId over profile fallback', () => {
      assert.equal(resolveCloudCaseTeamId('team-a', 'team-b'), 'team-a');
    });

    it('falls back to profile teamId during startup race when context teamId is missing', () => {
      assert.equal(resolveCloudCaseTeamId(undefined, 'team-from-profile'), 'team-from-profile');
      assert.equal(resolveCloudCaseTeamId('  ', 'team-from-profile'), 'team-from-profile');
    });

    it('returns empty string for solo users', () => {
      assert.equal(resolveCloudCaseTeamId(undefined, ''), '');
    });
  });

  describe('shouldAttachExistingCaseToTeam', () => {
    it('attaches an existing personal case owned by the current user when teamId is now active', () => {
      assert.equal(
        shouldAttachExistingCaseToTeam({
          existingOwnerId: 'uid-1',
          currentUid: 'uid-1',
          existingTeamId: '',
          resolvedTeamId: 'team-123',
        }),
        true,
      );
    });

    it('does not re-attach a case that already has a teamId', () => {
      assert.equal(
        shouldAttachExistingCaseToTeam({
          existingOwnerId: 'uid-1',
          currentUid: 'uid-1',
          existingTeamId: 'team-123',
          resolvedTeamId: 'team-123',
        }),
        false,
      );
    });

    it('never attempts to mutate teamId on a colleague-owned case', () => {
      assert.equal(
        shouldAttachExistingCaseToTeam({
          existingOwnerId: 'uid-colleague',
          currentUid: 'uid-1',
          existingTeamId: '',
          resolvedTeamId: 'team-123',
        }),
        false,
      );
    });
  });

  describe('buildInitialCaseCreateHeader & shouldCommitDesktopCaseAfterPhotos', () => {
    it('writes photoCount 0 first for a new desktop case with photos and requires final commit after upload', () => {
      const header = buildInitialCaseCreateHeader({ targetStatus: 'neu', photoCount: 2 });
      assert.deepEqual(header, {
        initialStatus: 'neu',
        initialPhotoCount: 0,
        needsFinalCommit: true,
      });
      assert.equal(
        shouldCommitDesktopCaseAfterPhotos({
          existedBefore: false,
          needsInitialFinalCommit: header.needsFinalCommit,
        }),
        true,
      );
    });

    it('avoids locking a newly imported erledigt case before final photoCount commit', () => {
      const header = buildInitialCaseCreateHeader({ targetStatus: 'erledigt', photoCount: 1 });
      assert.equal(header.initialStatus, 'bereit');
      assert.equal(header.initialPhotoCount, 0);
      assert.equal(header.needsFinalCommit, true);
    });

    it('respects immutable erledigt status for already-existing cases', () => {
      assert.equal(
        shouldCommitDesktopCaseAfterPhotos({
          existedBefore: true,
          existingStatus: 'erledigt',
          needsInitialFinalCommit: false,
        }),
        false,
      );
      assert.equal(
        shouldCommitDesktopCaseAfterPhotos({
          existedBefore: true,
          existingStatus: 'in_bearbeitung',
          needsInitialFinalCommit: false,
        }),
        true,
      );
    });
  });

  describe('photo cache & incomplete subcollection retry logic', () => {
    it('never uses or stores a cache entry when fetched photos are fewer than expectedCount', () => {
      assert.equal(
        shouldCacheFetchedCloudPhotos({ expectedCount: 2, fetchedCount: 0 }),
        false,
      );
      assert.equal(
        shouldCacheFetchedCloudPhotos({ expectedCount: 2, fetchedCount: 1 }),
        false,
      );
      assert.equal(
        shouldCacheFetchedCloudPhotos({ expectedCount: 2, fetchedCount: 2 }),
        true,
      );

      assert.equal(
        shouldUseCachedCloudPhotos({
          cached: { count: 2, photos: [makePhoto('p1')] },
          expectedCount: 2,
        }),
        false,
      );
      assert.equal(
        shouldUseCachedCloudPhotos({
          cached: { count: 2, photos: [makePhoto('p1'), makePhoto('p2')] },
          expectedCount: 2,
        }),
        true,
      );
    });

    it('flags incomplete photo fetches for automatic retry', () => {
      assert.equal(shouldRetryIncompleteCasePhotos({ expectedCount: 1, fetchedCount: 0 }), true);
      assert.equal(shouldRetryIncompleteCasePhotos({ expectedCount: 3, fetchedCount: 2 }), true);
      assert.equal(shouldRetryIncompleteCasePhotos({ expectedCount: 2, fetchedCount: 2 }), false);
      assert.equal(shouldRetryIncompleteCasePhotos({ expectedCount: 0, fetchedCount: 0 }), false);
    });
  });

  describe('findLocalCasesNeedingTeamSync', () => {
    it('does not re-upload a case that was in the cloud before and has been deleted there', () => {
      const found = findLocalCasesNeedingTeamSync({
        cases: [makeCase({ id: 'deleted', ownerId: 'uid-1' }), makeCase({ id: 'new', ownerId: 'uid-1' })],
        currentUid: 'uid-1',
        knownCloudIds: new Set(),
        seenCloudIds: new Set(['deleted']),
      });
      assert.deepEqual(found.map((item) => item.id), ['new']);
    });

    it('finds unsynced local cases and own cloud cases missing teamId once activeTeamId hydrates', () => {
      const localUnsynced = makeCase({ id: 'case-local' });
      const cloudMissingTeam = makeCase({ id: 'case-cloud-private', ownerId: 'uid-1', teamId: undefined });
      const cloudAlreadyTeam = makeCase({ id: 'case-cloud-team', ownerId: 'uid-1', teamId: 'team-1' });
      const colleagueCase = makeCase({ id: 'case-colleague', ownerId: 'uid-2', teamId: 'team-1' });

      const found = findLocalCasesNeedingTeamSync({
        cases: [localUnsynced, cloudMissingTeam, cloudAlreadyTeam, colleagueCase],
        currentUid: 'uid-1',
        activeTeamId: 'team-1',
        knownCloudIds: new Set(['case-cloud-private', 'case-cloud-team', 'case-colleague']),
      });

      assert.deepEqual(
        found.map((c) => c.id),
        ['case-local', 'case-cloud-private'],
      );
    });
  });
});
