import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPhotoCloudSyncSignature,
  hasCaseHeaderCloudChanges,
  hasPhotoCloudMetadataChanges,
  isQuotaExhaustedError,
} from './cloudQuotaGuard.ts';

describe('cloudQuotaGuard', () => {
  it('detects RESOURCE_EXHAUSTED and HTTP 429 errors across REST and SDK shapes', () => {
    assert.equal(isQuotaExhaustedError({ firestoreStatus: 'RESOURCE_EXHAUSTED', httpStatus: 429 }), true);
    assert.equal(isQuotaExhaustedError({ httpStatus: 429 }), true);
    assert.equal(isQuotaExhaustedError({ code: 'resource-exhausted' }), true);
    assert.equal(isQuotaExhaustedError(new Error('Quota exceeded for firestore')), true);
    assert.equal(isQuotaExhaustedError(new Error('Tageslimit der kostenlosen Cloud-Datenbank')), true);
    assert.equal(isQuotaExhaustedError({ firestoreStatus: 'TIMEOUT', httpStatus: 408 }), false);
    assert.equal(isQuotaExhaustedError(new Error('network error')), false);
  });

  it('produces identical signatures for unchanged photos and detects any real edit', () => {
    const base = {
      selectedForProcessing: true,
      templateId: 'classic-white',
      processedMode: 'ai',
      fineTune: { contrast: 55, brightness: 48, edgeSoftness: 50 },
      fingertipMask: { cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.4, angleDeg: 0 },
      aiQualityNote: 'Gute Papillarlinien',
      approvedForHandover: false,
      aiInkPrintDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(120),
      label: 'Rechter Daumen',
    };

    assert.equal(
      buildPhotoCloudSyncSignature(base),
      buildPhotoCloudSyncSignature({ ...base, fineTune: { ...base.fineTune } }),
    );

    assert.notEqual(
      buildPhotoCloudSyncSignature(base),
      buildPhotoCloudSyncSignature({ ...base, fineTune: { contrast: 56, brightness: 48, edgeSoftness: 50 } }),
    );
    assert.notEqual(
      buildPhotoCloudSyncSignature(base),
      buildPhotoCloudSyncSignature({ ...base, approvedForHandover: true }),
    );
    assert.notEqual(
      buildPhotoCloudSyncSignature(base),
      buildPhotoCloudSyncSignature({
        ...base,
        aiInkPrintDataUrl: 'data:image/jpeg;base64,' + 'B'.repeat(120),
      }),
    );
  });

  it('skips no-op photo metadata updates when Firestore doc already matches', () => {
    const existingData = {
      selectedForProcessing: true,
      fineTune: { contrast: 50, brightness: 50, edgeSoftness: 50 },
      templateId: 'classic-white',
      processedMode: 'local',
      fingertipMask: { cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.4, angleDeg: 0 },
      aiQualityNote: 'Klar',
      approvedForHandover: false,
      aiInkPrintDataUrl: 'data:image/jpeg;base64,' + 'X'.repeat(100),
    };

    assert.equal(
      hasPhotoCloudMetadataChanges({
        existingData,
        incoming: {
          selectedForProcessing: true,
          fineTune: { contrast: 50, brightness: 50, edgeSoftness: 50 },
          templateId: 'classic-white',
          processedMode: 'local',
          fingertipMask: { cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.4, angleDeg: 0 },
          aiQualityNote: 'Klar',
          approvedForHandover: false,
        },
      }),
      false,
    );

    assert.equal(
      hasPhotoCloudMetadataChanges({
        existingData,
        incoming: {
          selectedForProcessing: false,
          fineTune: { contrast: 50, brightness: 50, edgeSoftness: 50 },
          templateId: 'classic-white',
        },
      }),
      true,
    );
  });

  it('skips no-op parent case header updates when status and metadata are unchanged', () => {
    const existingData = {
      status: 'bereit',
      photoCount: 3,
      usbSaved: false,
      archiveSaved: false,
    };

    assert.equal(
      hasCaseHeaderCloudChanges({
        existingData,
        incoming: {
          status: 'bereit',
          photoCount: 3,
          usbSaved: false,
          archiveSaved: false,
        },
      }),
      false,
    );

    assert.equal(
      hasCaseHeaderCloudChanges({
        existingData,
        incoming: {
          status: 'erledigt',
          photoCount: 3,
          usbSaved: true,
          archiveSaved: true,
        },
      }),
      true,
    );
  });
});
