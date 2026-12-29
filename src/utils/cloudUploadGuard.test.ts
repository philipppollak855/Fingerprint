import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CloudUploadTimeoutError,
  computePhotoUploadProgress,
  extractCloudErrorDiagnostic,
  isUsableCloudImageDataUrl,
  recoverStuckSyncingCases,
  selectUploadableCaptureDataUrl,
  stripTransientSyncingForStorage,
  withUploadTimeout,
} from './cloudUploadGuard.ts';
import type { FieldCase } from '../field/types';

function makeCase(caseId: string, syncStatus: FieldCase['syncStatus']): FieldCase {
  return {
    caseId,
    lastName: 'Berger',
    firstName: 'Anna',
    createdAt: '2026-12-29T10:00:00.000Z',
    status: 'completed',
    syncStatus,
    captures: [],
  };
}

describe('cloudUploadGuard', () => {
  it('withUploadTimeout resolves promptly when operation finishes before deadline', async () => {
    const val = await withUploadTimeout(Promise.resolve('ok'), 200, 'Test');
    assert.equal(val, 'ok');
  });

  it('withUploadTimeout rejects stalled promises with CloudUploadTimeoutError', async () => {
    const never = new Promise<string>(() => {
      // Intentionally never settles (simulates stalled Firestore WebChannel / offline write)
    });
    await assert.rejects(
      () => withUploadTimeout(never, 35, 'Aufnahme 1/3 senden'),
      (err: unknown) => {
        assert.ok(err instanceof CloudUploadTimeoutError);
        assert.equal(err.code, 'timeout');
        assert.ok(err.message.includes('Aufnahme 1/3 senden'));
        return true;
      },
    );
  });

  it('recoverStuckSyncingCases resets stale syncing cases to local_saved and preserves others', () => {
    const cases = [
      makeCase('FA-1', 'syncing'),
      makeCase('FA-2', 'synced'),
      makeCase('FA-3', 'local_saved'),
    ];
    const recovered = recoverStuckSyncingCases(cases);
    assert.equal(recovered[0].syncStatus, 'local_saved');
    assert.equal(recovered[1].syncStatus, 'synced');
    assert.equal(recovered[2].syncStatus, 'local_saved');

    // No-op returns exact same array reference
    const clean = [makeCase('FA-2', 'synced'), makeCase('FA-3', 'local_saved')];
    assert.equal(recoverStuckSyncingCases(clean), clean);
  });

  it('stripTransientSyncingForStorage never persists syncing status to IndexedDB', () => {
    const prepared = stripTransientSyncingForStorage([makeCase('FA-9', 'syncing')]);
    assert.equal(prepared[0].syncStatus, 'local_saved');
  });

  it('computePhotoUploadProgress advances monotonically across multi-angle series photos', () => {
    const p0 = computePhotoUploadProgress(0, 3);
    const p1 = computePhotoUploadProgress(1, 3);
    const p2 = computePhotoUploadProgress(2, 3);
    const p3 = computePhotoUploadProgress(3, 3);
    assert.equal(p0, 25);
    assert.ok(p1 > p0 && p2 > p1 && p3 > p2);
    assert.equal(p3, 93);
  });

  it('selectUploadableCaptureDataUrl rejects unresolved capfs:// refs and falls back to contrastPreviewDataUrl', () => {
    const validPreview = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
    assert.equal(isUsableCloudImageDataUrl('capfs://image/jpeg|tresor/FA-1/cap-1.jpg'), false);
    assert.equal(isUsableCloudImageDataUrl(validPreview), true);
    assert.equal(
      selectUploadableCaptureDataUrl({
        originalDataUrl: 'capfs://image/jpeg|tresor/FA-1/cap-1.jpg',
        contrastPreviewDataUrl: validPreview,
      }),
      validPreview,
    );
    assert.equal(
      selectUploadableCaptureDataUrl({
        originalDataUrl: '',
        contrastPreviewDataUrl: 'too-short',
      }),
      null,
    );
  });

  it('extractCloudErrorDiagnostic surfaces concise operation/path/error info for debugging', () => {
    const timeoutDiag = extractCloudErrorDiagnostic(
      new CloudUploadTimeoutError('Aufnahme 2/3 senden', 30000),
    );
    assert.equal(timeoutDiag, 'Zeitüberschreitung · Aufnahme 2/3 senden');

    const jsonDiag = extractCloudErrorDiagnostic(
      new Error(
        JSON.stringify({
          error: 'FirebaseError: Missing or insufficient permissions.',
          operationType: 'create',
          path: 'cases/FA-2026-102/photos/cap-1',
        }),
      ),
    );
    assert.ok(jsonDiag?.includes('CREATE'));
    assert.ok(jsonDiag?.includes('photos/cap-1'));
    assert.ok(jsonDiag?.includes('Missing or insufficient permissions'));

    const restDiag = extractCloudErrorDiagnostic({
      httpStatus: 403,
      firestoreStatus: 'PERMISSION_DENIED',
      operation: 'CREATE',
      path: 'cases/FA-2026-200/photos/cap-2',
      message: 'Missing or insufficient permissions.',
    });
    assert.equal(restDiag, 'CREATE · photos/cap-2 · PERMISSION_DENIED (403)');
  });
});
