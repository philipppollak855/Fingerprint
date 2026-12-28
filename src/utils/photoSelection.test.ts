import test from 'node:test';
import assert from 'node:assert/strict';
import type { FingerprintPhoto } from '../types';
import { DEFAULT_FINE_TUNE } from '../types';
import {
  mergeCloudCasePhotosPreservingLocal,
  resolveActiveWorkingPhotoId,
  resolveFocusedPhotoIndex,
} from './photoSelection';

function makePhoto(id: string, selected: boolean, extra?: Partial<FingerprintPhoto>): FingerprintPhoto {
  return {
    id,
    label: `Aufnahme ${id}`,
    capturedAt: '2026-12-23',
    quality: 'Sehr scharf',
    originalDataUrl: `data:image/jpeg;base64,${id}`,
    selectedForProcessing: selected,
    fineTune: { ...DEFAULT_FINE_TUNE },
    ...extra,
  };
}

test('mergeCloudCasePhotosPreservingLocal keeps photo 2 selected even when stale cloud cache echoes photo 1 only', () => {
  const localPhotos = [
    makePhoto('photo-1', false),
    makePhoto('photo-2', true),
  ];
  const staleCloudPhotos = [
    makePhoto('photo-1', true),
    makePhoto('photo-2', false),
  ];

  const merged = mergeCloudCasePhotosPreservingLocal({
    localPhotos,
    cloudPhotos: staleCloudPhotos,
    protectCaseLocally: false,
    locallyEditedPhotoIds: new Set(['photo-1', 'photo-2']),
  });

  assert.equal(merged.addedPhotoCount, 0);
  assert.deepEqual(
    merged.photos.map((p) => [p.id, p.selectedForProcessing]),
    [
      ['photo-1', false],
      ['photo-2', true],
    ],
  );
});

test('mergeCloudCasePhotosPreservingLocal protects recently written case even if photo 2 is unprocessed', () => {
  const localPhotos = [
    makePhoto('photo-1', true),
    makePhoto('photo-2', true),
  ];
  const staleCloudPhotos = [
    makePhoto('photo-2', false), // also reversed order from Firestore doc-id sort
    makePhoto('photo-1', true),
  ];

  const merged = mergeCloudCasePhotosPreservingLocal({
    localPhotos,
    cloudPhotos: staleCloudPhotos,
    protectCaseLocally: true,
    locallyEditedPhotoIds: new Set(),
  });

  // Order stays stable AND photo-2 stays selected
  assert.deepEqual(
    merged.photos.map((p) => [p.id, p.selectedForProcessing]),
    [
      ['photo-1', true],
      ['photo-2', true],
    ],
  );
});

test('mergeCloudCasePhotosPreservingLocal appends newly arrived field photo without losing local selection', () => {
  const localPhotos = [
    makePhoto('photo-1', false),
    makePhoto('photo-2', true),
  ];
  const cloudPhotos = [
    makePhoto('photo-1', true),
    makePhoto('photo-2', false),
    makePhoto('photo-3', false),
  ];

  const merged = mergeCloudCasePhotosPreservingLocal({
    localPhotos,
    cloudPhotos,
    protectCaseLocally: false,
    locallyEditedPhotoIds: new Set(['photo-1', 'photo-2']),
  });

  assert.equal(merged.addedPhotoCount, 1);
  assert.deepEqual(
    merged.photos.map((p) => [p.id, p.selectedForProcessing]),
    [
      ['photo-1', false],
      ['photo-2', true],
      ['photo-3', false],
    ],
  );
});

test('resolveActiveWorkingPhotoId opens preferred photo 2 when both photo 1 and photo 2 are selected', () => {
  const working = [{ id: 'photo-1' }, { id: 'photo-2' }];
  assert.equal(resolveActiveWorkingPhotoId(working, null, 'photo-2'), 'photo-2');
  assert.equal(resolveActiveWorkingPhotoId(working, 'photo-2', 'photo-1'), 'photo-2');
  assert.equal(resolveActiveWorkingPhotoId(working, 'photo-missing', 'photo-2'), 'photo-2');
  assert.equal(resolveActiveWorkingPhotoId(working, 'photo-missing', null), 'photo-1');
});

test('resolveFocusedPhotoIndex keeps index 1 locked on photo 2 across updates', () => {
  const photos = [{ id: 'photo-1' }, { id: 'photo-2' }, { id: 'photo-3' }];
  assert.equal(resolveFocusedPhotoIndex(photos, 'photo-2'), 1);
  assert.equal(resolveFocusedPhotoIndex(photos, 'photo-3'), 2);
  assert.equal(resolveFocusedPhotoIndex(photos, 'nonexistent'), 0);
  assert.equal(resolveFocusedPhotoIndex(photos, null), 0);
});

test('mergeCloudCasePhotosPreservingLocal NEVER wipes local aiInkPrintDataUrl on Firestore snapshot echo and hydrates from cloud when missing locally', () => {
  const localInk = 'data:image/jpeg;base64,LOCAL_AI_INK_PRINT_DATA';
  const cloudInk = 'data:image/jpeg;base64,CLOUD_AI_INK_PRINT_DATA';

  const merged = mergeCloudCasePhotosPreservingLocal({
    localPhotos: [
      makePhoto('photo-1', true, {
        templateId: 'ink-handprint',
        selectedTemplates: ['classic-white', 'ink-handprint'],
        aiInkPrintDataUrl: localInk,
      }),
      makePhoto('photo-2', true),
    ],
    cloudPhotos: [
      makePhoto('photo-1', true), // Cloud echo does NOT carry aiInkPrintDataUrl yet
      makePhoto('photo-2', true, { aiInkPrintDataUrl: cloudInk }),
    ],
    protectCaseLocally: false,
    locallyEditedPhotoIds: new Set(),
  });

  assert.equal(merged.photos[0].aiInkPrintDataUrl, localInk);
  assert.equal(merged.photos[0].exportInkJpgDataUrl, localInk);
  assert.equal(merged.photos[1].aiInkPrintDataUrl, cloudInk);
  assert.equal(merged.photos[1].exportInkJpgDataUrl, cloudInk);
});

