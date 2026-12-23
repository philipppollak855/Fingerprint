import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { mergeIncomingFieldCases } from './fieldMerge';
import { importFieldPackageZip } from './zipImport';
import { normalizeSyncEndpoint } from './syncEndpoints';
import { DEFAULT_FINE_TUNE, type CaseItem } from '../types';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_B64}`;

test('mergeIncomingFieldCases adds new cases AND appends newly captured fingers to existing cases', () => {
  const existing: CaseItem[] = [
    {
      id: 'synced-FA-2026-200',
      caseNumber: 'FA-2026-200',
      firstName: 'Max',
      lastName: 'Mustermann',
      capturedAt: '2026-12-23',
      status: 'erledigt',
      photos: [
        {
          id: 'cap-1',
          label: 'Daumen rechts',
          capturedAt: '2026-12-23',
          quality: 'Sehr scharf',
          originalDataUrl: TINY_PNG_DATA_URL,
          selectedForProcessing: true,
          fineTune: { ...DEFAULT_FINE_TUNE },
          finalPreviewDataUrl: TINY_PNG_DATA_URL,
        },
      ],
    },
  ];

  const merged = mergeIncomingFieldCases(existing, [
    {
      caseId: 'FA-2026-200',
      lastName: 'Mustermann',
      firstName: 'Max',
      createdAt: '2026-12-23T09:00:00Z',
      captures: [
        { captureId: 'cap-1', fingerLabel: 'Daumen rechts', originalDataUrl: TINY_PNG_DATA_URL },
        {
          captureId: 'cap-2',
          fingerLabel: 'Zeigefinger rechts',
          originalDataUrl: TINY_PNG_DATA_URL,
          qualityScore: 90,
        },
      ],
    },
    {
      caseId: 'FA-2026-201',
      lastName: 'Huber',
      firstName: 'Anna',
      createdAt: '2026-12-23T10:00:00Z',
      captures: [
        { captureId: 'cap-a1', fingerLabel: 'Daumen links', originalDataUrl: TINY_PNG_DATA_URL },
      ],
    },
  ]);

  assert.equal(merged.changed, true);
  assert.equal(merged.addedCaseCount, 1);
  assert.equal(merged.mergedCases.length, 2);

  const mustermann = merged.mergedCases.find((c) => c.caseNumber === 'FA-2026-200')!;
  assert.equal(mustermann.photos.length, 2);
  // Preserves already processed first photo while appending the new finger and reopening status
  assert.equal(mustermann.photos[0].finalPreviewDataUrl, TINY_PNG_DATA_URL);
  assert.equal(mustermann.photos[1].label, 'Zeigefinger rechts');
  assert.equal(mustermann.status, 'in_bearbeitung');
});

test('importFieldPackageZip parses AbdruckMobil Fallpaket ZIP and blocks path traversal entries', async () => {
  const zip = new JSZip();
  zip.file(
    'case.json',
    JSON.stringify({
      caseId: 'FA-2026-333',
      lastName: 'Berger',
      firstName: 'Clara',
      createdAt: '2026-12-23T11:30:00.000Z',
      captures: [
        {
          captureId: 'cap-333-1',
          fingerLabel: 'Daumen rechts',
          qualityScore: 92,
          capturedAt: '2026-12-23T11:31:00.000Z',
          originalFile: 'original/Berger_Clara_1_Daumen_rechts_Original.png',
        },
        {
          captureId: 'cap-evil',
          fingerLabel: 'Evil',
          originalFile: '../../etc/passwd.png',
        },
      ],
    }),
  );
  zip.file('original/Berger_Clara_1_Daumen_rechts_Original.png', TINY_PNG_B64, { base64: true });
  zip.file('vorschau/Berger_Clara_1_Daumen_rechts_Kontrast.png', TINY_PNG_B64, { base64: true });

  const buffer = await zip.generateAsync({ type: 'uint8array' });
  const imported = await importFieldPackageZip(buffer, 'FA-2026-999', 'Fallpaket_Berger_Clara.zip');

  assert.equal(imported.caseNumber, 'FA-2026-333');
  assert.equal(imported.lastName, 'Berger');
  assert.equal(imported.firstName, 'Clara');
  assert.equal(imported.photos.length, 1);
  assert.equal(imported.photos[0].label, 'Daumen rechts');
  assert.ok(imported.photos[0].originalDataUrl.startsWith('data:image/png;base64,'));
});

test('normalizeSyncEndpoint auto-appends /api/sync-case to base host URLs', () => {
  assert.equal(
    normalizeSyncEndpoint('https://buero.firma.de'),
    'https://buero.firma.de/api/sync-case',
  );
  assert.equal(
    normalizeSyncEndpoint('https://buero.firma.de/'),
    'https://buero.firma.de/api/sync-case',
  );
  assert.equal(
    normalizeSyncEndpoint('https://buero.firma.de/api/sync-case'),
    'https://buero.firma.de/api/sync-case',
  );
  assert.equal(normalizeSyncEndpoint('/api/sync-case'), '/api/sync-case');
  assert.equal(normalizeSyncEndpoint(''), '');
});
