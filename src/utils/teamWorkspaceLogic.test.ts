import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FINE_TUNE, type CaseItem } from '../types';
import {
  buildTeamShareInviteText,
  computeTeamCaseStats,
  filterTeamCases,
  formatTeamCaseStatus,
} from './teamWorkspaceLogic';

function makeCase(overrides: Partial<CaseItem>): CaseItem {
  return {
    id: 'case-1',
    caseNumber: 'F-2026-001',
    firstName: 'Anna',
    lastName: 'Weber',
    capturedAt: '2026-05-10',
    status: 'neu',
    photos: [
      {
        id: 'p1',
        label: 'Rechter Daumen',
        capturedAt: '2026-05-10',
        quality: 'Sehr scharf',
        originalDataUrl: 'data:image/jpeg;base64,AA==',
        selectedForProcessing: true,
        fineTune: { ...DEFAULT_FINE_TUNE },
      },
    ],
    ...overrides,
  };
}

test('computeTeamCaseStats counts total, open, ready, completed, and photo totals accurately', () => {
  const sample: CaseItem[] = [
    makeCase({ id: 'c1', status: 'neu' }),
    makeCase({ id: 'c2', status: 'in_bearbeitung', photos: [] }),
    makeCase({
      id: 'c3',
      status: 'bereit',
      photos: [
        makeCase({}).photos[0],
        { ...makeCase({}).photos[0], id: 'p2', label: 'Zeigefinger' },
      ],
    }),
    makeCase({ id: 'c4', status: 'erledigt' }),
  ];

  const stats = computeTeamCaseStats(sample);
  assert.equal(stats.total, 4);
  assert.equal(stats.open, 3);
  assert.equal(stats.ready, 1);
  assert.equal(stats.completed, 1);
  assert.equal(stats.totalPhotos, 4);
});

test('filterTeamCases filters by status bucket, searches name/caseNumber/owner, and sorts newest first', () => {
  const sample: CaseItem[] = [
    makeCase({
      id: 'old-open',
      caseNumber: 'F-2026-001',
      firstName: 'Karl',
      lastName: 'Bauer',
      capturedAt: '2026-04-02',
      status: 'neu',
      ownerName: 'Lisa Berg',
    }),
    makeCase({
      id: 'new-open',
      caseNumber: 'F-2026-014',
      firstName: 'Maria',
      lastName: 'Schneider',
      capturedAt: '2026-05-12',
      status: 'bereit',
      ownerName: 'Thomas Wolf',
    }),
    makeCase({
      id: 'done-case',
      caseNumber: 'F-2026-009',
      firstName: 'Heinz',
      lastName: 'Keller',
      capturedAt: '2026-05-15',
      status: 'erledigt',
      ownerName: 'Lisa Berg',
    }),
  ];

  const all = filterTeamCases(sample, '', 'alle');
  assert.deepEqual(
    all.map((c) => c.id),
    ['done-case', 'new-open', 'old-open'],
  );

  const openOnly = filterTeamCases(sample, '', 'offen');
  assert.deepEqual(
    openOnly.map((c) => c.id),
    ['new-open', 'old-open'],
  );

  const doneOnly = filterTeamCases(sample, '', 'erledigt');
  assert.deepEqual(
    doneOnly.map((c) => c.id),
    ['done-case'],
  );

  const byOwner = filterTeamCases(sample, 'lisa berg', 'alle');
  assert.deepEqual(
    byOwner.map((c) => c.id),
    ['done-case', 'old-open'],
  );

  const byNumber = filterTeamCases(sample, '2026-014', 'offen');
  assert.deepEqual(
    byNumber.map((c) => c.id),
    ['new-open'],
  );
});

test('formatTeamCaseStatus returns clear German labels', () => {
  assert.equal(formatTeamCaseStatus('neu').label, 'Neu eingegangen');
  assert.equal(formatTeamCaseStatus('in_bearbeitung').label, 'In Bearbeitung');
  assert.equal(formatTeamCaseStatus('bereit').label, 'Bereit zur Übergabe');
  assert.equal(formatTeamCaseStatus('erledigt').label, 'Erledigt');
  assert.equal(formatTeamCaseStatus('neu', true).label, 'Erledigt');
});

test('buildTeamShareInviteText includes team name and normalized Team-ID', () => {
  const msg = buildTeamShareInviteText('Bestattungshaus Linde', 'tm-7k3m-92qx');
  assert.match(msg, /Bestattungshaus Linde/);
  assert.match(msg, /TM-7K3M-92QX/);
});
