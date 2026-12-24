import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildArchivePathSegments,
  buildUsbFolderName,
  ensureUniqueFilename,
  filterAndSortCases,
  formatArchivePreviewPath,
  formatGermanDate,
  generateNextCaseNumber,
  parseFullName,
  resolveUniqueFolderName,
  sanitizePathSegment,
  swapNameParts,
} from './caseLogic';
import type { CaseItem } from '../types';

const sampleCases: CaseItem[] = [
  {
    id: '1',
    caseNumber: 'FA-2026-001',
    firstName: 'Johann',
    lastName: 'Gruber',
    capturedAt: '2026-12-20',
    status: 'neu',
    photos: [],
  },
  {
    id: '2',
    caseNumber: 'FA-2026-002',
    firstName: 'Maria',
    lastName: 'Bauer',
    capturedAt: '2026-12-22',
    status: 'in_bearbeitung',
    photos: [],
  },
  {
    id: '3',
    caseNumber: 'FA-2026-003',
    firstName: 'Franz',
    lastName: 'Steiner',
    capturedAt: '2026-12-18',
    status: 'erledigt',
    photos: [],
  },
];

test('parseFullName splits standard, comma, and noble-particle German names', () => {
  assert.deepEqual(parseFullName('Max Mustermann'), {
    firstName: 'Max',
    lastName: 'Mustermann',
  });
  assert.deepEqual(parseFullName('Mustermann, Max'), {
    firstName: 'Max',
    lastName: 'Mustermann',
  });
  assert.deepEqual(parseFullName('Anna-Lena von Berg'), {
    firstName: 'Anna-Lena',
    lastName: 'von Berg',
  });
  assert.deepEqual(parseFullName('  Gruber  '), {
    firstName: '',
    lastName: 'Gruber',
  });
});

test('swapNameParts exchanges firstName and lastName symmetrically', () => {
  const parsed = parseFullName('Mustermann Max');
  const swapped = swapNameParts(parsed);
  assert.deepEqual(swapped, { firstName: 'Max', lastName: 'Mustermann' });
  assert.deepEqual(swapNameParts(swapped), parsed);
});

test('sanitizePathSegment converts umlauts and removes invalid filesystem characters', () => {
  assert.equal(sanitizePathSegment('Müller-Weiß / Test?'), 'Mueller-Weiss_Test');
  assert.equal(sanitizePathSegment('Österreich Über'), 'Oesterreich_Ueber');
});

test('buildUsbFolderName and buildArchivePathSegments produce exact requested structures', () => {
  const person = { firstName: 'Max', lastName: 'Mustermann', capturedAt: '2026-12-23' };
  assert.equal(buildUsbFolderName(person), 'Fingerabdruck_Mustermann_Max');

  const segments = buildArchivePathSegments('{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}', person, '2026-12-23');
  assert.deepEqual(segments, ['2026', 'Mustermann_Max_2026-12-23']);

  assert.equal(
    formatArchivePreviewPath('{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}', person, '2026-12-23'),
    '[Archiv-Laufwerk] / 2026 / Mustermann_Max_2026-12-23 /',
  );
});

test('filterAndSortCases handles search, status tabs, and alphabetical vs date sorting', () => {
  const byName = filterAndSortCases(sampleCases, '', 'alle', 'name');
  assert.deepEqual(
    byName.map((c) => c.lastName),
    ['Bauer', 'Gruber', 'Steiner'],
  );

  const byDate = filterAndSortCases(sampleCases, '', 'alle', 'date');
  assert.deepEqual(
    byDate.map((c) => c.lastName),
    ['Bauer', 'Gruber', 'Steiner'],
  );

  const searchCaseNum = filterAndSortCases(sampleCases, '003', 'alle', 'name');
  assert.equal(searchCaseNum.length, 1);
  assert.equal(searchCaseNum[0].lastName, 'Steiner');

  const onlyNew = filterAndSortCases(sampleCases, '', 'neu', 'name');
  assert.equal(onlyNew.length, 1);
  assert.equal(onlyNew[0].lastName, 'Gruber');

  const onlyDone = filterAndSortCases(sampleCases, '', 'erledigt', 'name');
  assert.equal(onlyDone.length, 1);
  assert.equal(onlyDone[0].lastName, 'Steiner');
});

test('filterAndSortCases separates archived cases into the archiv tab', () => {
  const withArchived: CaseItem[] = [
    ...sampleCases,
    {
      id: '4',
      caseNumber: 'FA-2026-004',
      firstName: 'Hermine',
      lastName: 'Albrecht',
      capturedAt: '2026-12-15',
      status: 'erledigt',
      archiveSaved: true,
      archived: true,
      photos: [],
    },
  ];

  const activeAll = filterAndSortCases(withArchived, '', 'alle', 'name');
  assert.equal(activeAll.length, 3);
  assert.ok(!activeAll.some((c) => c.id === '4'));

  const onlyArchived = filterAndSortCases(withArchived, '', 'archiv', 'name');
  assert.equal(onlyArchived.length, 1);
  assert.equal(onlyArchived[0].lastName, 'Albrecht');
});

test('generateNextCaseNumber increments cleanly and formatGermanDate formats DD.MM.YYYY', () => {
  assert.equal(generateNextCaseNumber(sampleCases, 2026), 'FA-2026-004');
  assert.equal(formatGermanDate('2026-12-23'), '23.12.2026');
});

test('same-name cases on the same day always get separate USB and archive folders even without {FALLNR}', () => {
  const caseA = {
    firstName: 'Johann',
    lastName: 'Gruber',
    capturedAt: '2026-12-23',
    caseNumber: 'FA-2026-001',
  };
  const caseB = {
    firstName: 'Johann',
    lastName: 'Gruber',
    capturedAt: '2026-12-23',
    caseNumber: 'FA-2026-002',
  };

  // USB folder includes unique case number
  const usbA = buildUsbFolderName(caseA);
  const usbB = buildUsbFolderName(caseB);
  assert.equal(usbA, 'Fingerabdruck_Gruber_Johann_FA-2026-001');
  assert.equal(usbB, 'Fingerabdruck_Gruber_Johann_FA-2026-002');
  assert.notEqual(usbA, usbB);

  // Archive path with explicit {FALLNR}
  const archExplicitA = buildArchivePathSegments(
    '{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}_{FALLNR}',
    caseA,
  );
  const archExplicitB = buildArchivePathSegments(
    '{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}_{FALLNR}',
    caseB,
  );
  assert.deepEqual(archExplicitA, ['2026', 'Gruber_Johann_2026-12-23_FA-2026-001']);
  assert.deepEqual(archExplicitB, ['2026', 'Gruber_Johann_2026-12-23_FA-2026-002']);

  // Legacy admin syntax WITHOUT {FALLNR} still auto-appends caseNumber to prevent collision
  const archLegacyA = buildArchivePathSegments('{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}', caseA);
  const archLegacyB = buildArchivePathSegments('{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}', caseB);
  assert.deepEqual(archLegacyA, ['2026', 'Gruber_Johann_2026-12-23_FA-2026-001']);
  assert.deepEqual(archLegacyB, ['2026', 'Gruber_Johann_2026-12-23_FA-2026-002']);
});

test('ensureUniqueFilename and resolveUniqueFolderName prevent any silent overwrite', () => {
  const used = new Set<string>();
  assert.equal(
    ensureUniqueFilename('Gruber_Johann_Daumen_Klassisch.jpg', used),
    'Gruber_Johann_Daumen_Klassisch.jpg',
  );
  assert.equal(
    ensureUniqueFilename('Gruber_Johann_Daumen_Klassisch.jpg', used),
    'Gruber_Johann_Daumen_Klassisch_2.jpg',
  );
  assert.equal(
    ensureUniqueFilename('gruber_johann_daumen_klassisch.jpg', used),
    'gruber_johann_daumen_klassisch_3.jpg',
  );

  const occupied = new Set(['Gruber_Johann', 'Gruber_Johann_2']);
  assert.equal(
    resolveUniqueFolderName('Gruber_Johann', (c) => occupied.has(c)),
    'Gruber_Johann_3',
  );
});
