import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCreateOrReplaceWrite,
  buildFirestoreDocumentName,
  buildFirestoreDocumentsBaseUrl,
  buildPatchWrite,
  decodeFirestoreFields,
  encodeFirestoreFields,
  FirestoreRestError,
  isPermissionOrAuthRestError,
  isRetryableRestError,
  restCommitWrites,
  restGetDocument,
  restListCasePhotoIds,
} from './firestoreRestClient.ts';

const TEST_TARGET = {
  projectId: 'test-proj',
  databaseId: 'test-db',
};

describe('firestoreRestClient', () => {
  it('encodes integers vs floats, booleans, strings, maps, and skips undefined', () => {
    const encoded = encodeFirestoreFields({
      ownerId: 'uid_1',
      photoCount: 3,
      seriesIndex: 0,
      angleDeltaDeg: -14.5,
      negativeZero: -0,
      torchUsed: true,
      fineTune: { contrast: 50, brightness: 50, edgeSoftness: 50 },
      omitted: undefined,
    });

    assert.deepEqual(encoded.ownerId, { stringValue: 'uid_1' });
    assert.deepEqual(encoded.photoCount, { integerValue: '3' });
    assert.deepEqual(encoded.seriesIndex, { integerValue: '0' });
    assert.deepEqual(encoded.angleDeltaDeg, { doubleValue: -14.5 });
    assert.deepEqual(encoded.negativeZero, { integerValue: '0' });
    assert.deepEqual(encoded.torchUsed, { booleanValue: true });
    assert.deepEqual(encoded.fineTune, {
      mapValue: {
        fields: {
          contrast: { integerValue: '50' },
          brightness: { integerValue: '50' },
          edgeSoftness: { integerValue: '50' },
        },
      },
    });
    assert.equal('omitted' in encoded, false);

    const decoded = decodeFirestoreFields(encoded);
    assert.equal(decoded.ownerId, 'uid_1');
    assert.equal(decoded.photoCount, 3);
    assert.equal(decoded.angleDeltaDeg, -14.5);
    assert.equal(decoded.torchUsed, true);
    assert.deepEqual(decoded.fineTune, { contrast: 50, brightness: 50, edgeSoftness: 50 });
  });

  it('builds atomic create write with REQUEST_TIME transforms matching firestore.rules', () => {
    const write = buildCreateOrReplaceWrite({
      docPath: 'cases/FA-2026-200',
      data: {
        ownerId: 'uid_1',
        teamId: '',
        caseNumber: 'FA-2026-200',
        firstName: 'Anna',
        lastName: 'Berger',
        capturedAt: '2026-12-29',
        status: 'neu',
        photoCount: 0,
      },
      target: TEST_TARGET,
    });

    assert.equal(
      write.update.name,
      buildFirestoreDocumentName('cases/FA-2026-200', TEST_TARGET),
    );
    assert.deepEqual(write.update.fields.photoCount, { integerValue: '0' });
    assert.equal(write.updateMask, undefined);
    assert.deepEqual(write.updateTransforms, [
      { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
      { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
    ]);
  });

  it('builds partial patch write with updateMask + currentDocument.exists + updatedAt REQUEST_TIME', () => {
    const write = buildPatchWrite({
      docPath: 'cases/FA-2026-200',
      data: {
        photoCount: 2,
        status: 'neu',
      },
      target: TEST_TARGET,
    });

    assert.deepEqual(write.updateMask, { fieldPaths: ['photoCount', 'status'] });
    assert.deepEqual(write.currentDocument, { exists: true });
    assert.deepEqual(write.updateTransforms, [
      { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
    ]);
  });

  it('restGetDocument handles 200, 404 (not found), and 403 PERMISSION_DENIED cleanly', async () => {
    const mock200: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          name: 'projects/test-proj/databases/test-db/documents/cases/FA-1',
          fields: {
            ownerId: { stringValue: 'uid_1' },
            photoCount: { integerValue: '2' },
          },
        }),
        { status: 200 },
      );

    const found = await restGetDocument({
      docPath: 'cases/FA-1',
      idToken: 'tok',
      target: TEST_TARGET,
      fetchImpl: mock200,
    });
    assert.equal(found.exists, true);
    assert.equal(found.data?.ownerId, 'uid_1');
    assert.equal(found.data?.photoCount, 2);

    const mock404: typeof fetch = async () => new Response('', { status: 404 });
    const missing = await restGetDocument({
      docPath: 'cases/FA-NEW',
      idToken: 'tok',
      target: TEST_TARGET,
      fetchImpl: mock404,
    });
    assert.equal(missing.exists, false);
    assert.equal(missing.data, null);

    const mock403: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: { code: 403, status: 'PERMISSION_DENIED', message: 'Missing or insufficient permissions.' },
        }),
        { status: 403 },
      );

    await assert.rejects(
      () =>
        restGetDocument({
          docPath: 'cases/FA-OTHER',
          idToken: 'tok',
          target: TEST_TARGET,
          fetchImpl: mock403,
        }),
      (err: unknown) => {
        assert.ok(err instanceof FirestoreRestError);
        assert.equal(err.httpStatus, 403);
        assert.equal(err.firestoreStatus, 'PERMISSION_DENIED');
        assert.equal(isPermissionOrAuthRestError(err), true);
        assert.equal(isRetryableRestError(err), false);
        return true;
      },
    );
  });

  it('restListCasePhotoIds extracts photo IDs from runQuery response', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const mockFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(
        JSON.stringify([
          {
            document: {
              name: 'projects/test-proj/databases/test-db/documents/cases/FA-1/photos/cap-1',
              fields: { caseId: { stringValue: 'FA-1' } },
            },
          },
          {
            document: {
              name: 'projects/test-proj/databases/test-db/documents/cases/FA-1/photos/cap-2',
              fields: { caseId: { stringValue: 'FA-1' } },
            },
          },
        ]),
        { status: 200 },
      );
    };

    const ids = await restListCasePhotoIds({
      caseDocId: 'FA-1',
      idToken: 'jwt-123',
      target: TEST_TARGET,
      fetchImpl: mockFetch,
    });

    assert.equal(seenUrl, `${buildFirestoreDocumentsBaseUrl(TEST_TARGET)}/cases/FA-1:runQuery`);
    assert.equal(seenAuth, 'Bearer jwt-123');
    assert.deepEqual(ids, ['cap-1', 'cap-2']);
  });

  it('restCommitWrites aborts promptly on timeout and marks TIMEOUT as retryable', async () => {
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted.');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });

    const write = buildCreateOrReplaceWrite({
      docPath: 'cases/FA-1',
      data: { ownerId: 'u1' },
      target: TEST_TARGET,
    });

    await assert.rejects(
      () =>
        restCommitWrites({
          writes: [write],
          idToken: 'tok',
          path: 'cases/FA-1',
          operation: 'CREATE',
          timeoutMs: 35,
          target: TEST_TARGET,
          fetchImpl: hangingFetch,
        }),
      (err: unknown) => {
        assert.ok(err instanceof FirestoreRestError);
        assert.equal(err.firestoreStatus, 'TIMEOUT');
        assert.equal(isRetryableRestError(err), true);
        return true;
      },
    );
  });

  it('restCommitWrites respects external user cancellation signal immediately', async () => {
    const ac = new AbortController();
    ac.abort();
    const write = buildCreateOrReplaceWrite({
      docPath: 'cases/FA-1',
      data: { ownerId: 'u1' },
      target: TEST_TARGET,
    });

    await assert.rejects(
      () =>
        restCommitWrites({
          writes: [write],
          idToken: 'tok',
          path: 'cases/FA-1',
          operation: 'CREATE',
          signal: ac.signal,
          target: TEST_TARGET,
          fetchImpl: async () => new Response('{}', { status: 200 }),
        }),
      (err: unknown) => {
        assert.ok(err instanceof FirestoreRestError);
        assert.equal(err.firestoreStatus, 'CANCELLED');
        assert.equal(isRetryableRestError(err), false);
        return true;
      },
    );
  });

  it('restCommitWrites marks HTTP 429 RESOURCE_EXHAUSTED as non-retryable to avoid wasting quota', async () => {
    const write = buildCreateOrReplaceWrite({
      docPath: 'cases/FA-2026-109-6HK',
      data: { ownerId: 'u1' },
      target: TEST_TARGET,
    });
    const mock429: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded.' },
        }),
        { status: 429 },
      );

    await assert.rejects(
      () =>
        restCommitWrites({
          writes: [write],
          idToken: 'tok',
          path: 'cases/FA-2026-109-6HK',
          operation: 'CREATE',
          target: TEST_TARGET,
          fetchImpl: mock429,
        }),
      (err: unknown) => {
        assert.ok(err instanceof FirestoreRestError);
        assert.equal(err.httpStatus, 429);
        assert.equal(err.firestoreStatus, 'RESOURCE_EXHAUSTED');
        assert.equal(isRetryableRestError(err), false);
        return true;
      },
    );
  });
});
