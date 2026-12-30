import assert from 'node:assert/strict';
import test from 'node:test';
import type { CaseItem } from '../types';
import {
  buildTeamInviteId,
  buildUserScopedStorageKey,
  canUserAccessCase,
  canUserDeleteCase,
  classifyMembershipVerificationResult,
  generateTeamCode,
  generateUserCode,
  isValidTeamCode,
  isValidUserCode,
  isWithinTeamJoinGraceWindow,
  mergeOwnedAndTeamCases,
  normalizeTeamCode,
  normalizeUserCode,
  resolveJoinByTeamCodePlan,
  shouldIgnoreStaleEmptyProfileTeamId,
  shouldTreatSnapshotAsMembershipLoss,
  TEAM_JOIN_GRACE_MS,
} from './teamLogic';

test('generateUserCode and generateTeamCode create valid AT/TM-XXXX-XXXX IDs without ambiguous 0/O/1/I characters', () => {
  const deterministic = generateUserCode(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]));
  assert.equal(isValidUserCode(deterministic), true);
  assert.match(deterministic, /^AT-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
  assert.equal(/[01OI]/.test(deterministic.slice(3)), false);

  const teamCode = generateTeamCode(new Uint8Array([8, 9, 10, 11, 12, 13, 14, 15]));
  assert.equal(isValidTeamCode(teamCode), true);
  assert.match(teamCode, /^TM-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
  assert.equal(/[01OI]/.test(teamCode.slice(3)), false);
});

test('normalizeUserCode and normalizeTeamCode accept lowercase, missing hyphens, and bare 8-char codes while rejecting invalid strings', () => {
  assert.equal(normalizeUserCode('at-7k3m-92qx'), 'AT-7K3M-92QX');
  assert.equal(normalizeUserCode('  at7k3m92qx  '), 'AT-7K3M-92QX');
  assert.equal(normalizeUserCode('7k3m 92qx'), 'AT-7K3M-92QX');
  assert.equal(normalizeUserCode('AT-123'), null);
  assert.equal(normalizeUserCode(''), null);

  assert.equal(normalizeTeamCode('tm-8p4r-29wx'), 'TM-8P4R-29WX');
  assert.equal(normalizeTeamCode('tm8p4r29wx'), 'TM-8P4R-29WX');
  assert.equal(normalizeTeamCode('8p4r 29wx'), 'TM-8P4R-29WX');
  assert.equal(normalizeTeamCode('TM-12'), null);
  assert.equal(normalizeTeamCode(''), null);
});

test('buildTeamInviteId produces deterministic sanitized IDs for Firestore atomic verification', () => {
  assert.equal(buildTeamInviteId('team_abc-1', 'uid_99'), 'team_abc-1__uid_99');
  assert.match(buildTeamInviteId('team/bad!id', 'uid$123'), /^[a-zA-Z0-9_-]+__[a-zA-Z0-9_-]+$/);
});

test('canUserAccessCase and canUserDeleteCase enforce strict personal isolation and team sharing', () => {
  // Solo user sees only own cases
  assert.equal(
    canUserAccessCase({ caseOwnerId: 'u1', currentUid: 'u1', currentTeamId: null }),
    true,
  );
  assert.equal(
    canUserAccessCase({ caseOwnerId: 'u2', currentUid: 'u1', currentTeamId: null }),
    false,
  );
  // Team member sees team cases from colleagues, NOT cases from other teams
  assert.equal(
    canUserAccessCase({ caseOwnerId: 'u2', caseTeamId: 'team-A', currentUid: 'u1', currentTeamId: 'team-A' }),
    true,
  );
  assert.equal(
    canUserAccessCase({ caseOwnerId: 'u3', caseTeamId: 'team-B', currentUid: 'u1', currentTeamId: 'team-A' }),
    false,
  );

  // Every team member can delete any case of their team, but no case of another team
  assert.equal(
    canUserDeleteCase({
      caseOwnerId: 'u2',
      caseTeamId: 'team-A',
      currentUid: 'leader1',
      currentTeamId: 'team-A',
      currentTeamRole: 'leader',
    }),
    true,
  );
  assert.equal(
    canUserDeleteCase({
      caseOwnerId: 'u2',
      caseTeamId: 'team-A',
      currentUid: 'member1',
      currentTeamId: 'team-A',
      currentTeamRole: 'member',
    }),
    true,
  );
  assert.equal(
    canUserDeleteCase({
      caseOwnerId: 'u2',
      caseTeamId: 'team-B',
      currentUid: 'member1',
      currentTeamId: 'team-A',
      currentTeamRole: 'member',
    }),
    false,
  );
});

test('mergeOwnedAndTeamCases deduplicates shared cases and buildUserScopedStorageKey isolates per user', () => {
  const baseCase: CaseItem = {
    id: 'FA-2026-101',
    caseNumber: 'FA-2026-101',
    firstName: 'Anna',
    lastName: 'Berger',
    capturedAt: '2026-12-27',
    status: 'neu',
    photos: [],
    ownerId: 'u1',
    teamId: 'team-A',
  };
  const colleagueCase: CaseItem = {
    ...baseCase,
    id: 'FA-2026-102',
    caseNumber: 'FA-2026-102',
    ownerId: 'u2',
  };
  const merged = mergeOwnedAndTeamCases([baseCase], [baseCase, colleagueCase]);
  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged.map((c) => c.id).sort(),
    ['FA-2026-101', 'FA-2026-102'],
  );

  assert.equal(buildUserScopedStorageKey('cases_v1', 'uid_A'), 'cases_v1__u_uid_A');
  assert.notEqual(
    buildUserScopedStorageKey('cases_v1', 'uid_A'),
    buildUserScopedStorageKey('cases_v1', 'uid_B'),
  );
  assert.equal(buildUserScopedStorageKey('cases_v1', null), 'cases_v1');
});

test('Firestore membership-loss and team-join grace guards prevent newly created teams from being wiped by initial empty cache snapshots', () => {
  // Initial cached empty members snapshot right after createTeam MUST NOT trigger membership loss
  assert.equal(
    shouldTreatSnapshotAsMembershipLoss({ fromCache: true, hasPendingWrites: false, isPresent: false }),
    false,
  );
  // Pending local write snapshot MUST NOT trigger membership loss
  assert.equal(
    shouldTreatSnapshotAsMembershipLoss({ fromCache: false, hasPendingWrites: true, isPresent: false }),
    false,
  );
  // Present member on server snapshot MUST NOT trigger membership loss
  assert.equal(
    shouldTreatSnapshotAsMembershipLoss({ fromCache: false, hasPendingWrites: false, isPresent: true }),
    false,
  );
  // Authoritative server snapshot with member absent SHOULD trigger verification
  assert.equal(
    shouldTreatSnapshotAsMembershipLoss({ fromCache: false, hasPendingWrites: false, isPresent: false }),
    true,
  );

  const now = 1_000_000;
  const grace = { teamId: 'team-new-1', untilMs: now + TEAM_JOIN_GRACE_MS };
  assert.equal(isWithinTeamJoinGraceWindow(grace, 'team-new-1', now + 2000), true);
  assert.equal(isWithinTeamJoinGraceWindow(grace, 'team-other', now + 2000), false);
  assert.equal(isWithinTeamJoinGraceWindow(grace, 'team-new-1', now + TEAM_JOIN_GRACE_MS + 1), false);

  // Stale cached profile with empty teamId is ignored during grace window
  assert.equal(
    shouldIgnoreStaleEmptyProfileTeamId({ nextTeamId: '', recentJoin: grace, nowMs: now + 500 }),
    true,
  );
  // Real non-empty teamId is never ignored
  assert.equal(
    shouldIgnoreStaleEmptyProfileTeamId({ nextTeamId: 'team-new-1', recentJoin: grace, nowMs: now + 500 }),
    false,
  );
  // After grace window expires, empty teamId is honored (e.g. left/dissolved on another device)
  assert.equal(
    shouldIgnoreStaleEmptyProfileTeamId({
      nextTeamId: '',
      recentJoin: grace,
      nowMs: now + TEAM_JOIN_GRACE_MS + 100,
    }),
    false,
  );
});

test('classifyMembershipVerificationResult NEVER revokes team membership on permission-denied or cached reads after app update', () => {
  // Permission-denied during token refresh after app update MUST retry, NEVER wipe teamId
  assert.equal(
    classifyMembershipVerificationResult({
      status: 'error',
      errorMessage: 'Missing or insufficient permissions.',
    }),
    'transient_retry',
  );
  // Offline / network errors MUST retry
  assert.equal(
    classifyMembershipVerificationResult({
      status: 'error',
      errorMessage: 'Failed to get document because the client is offline.',
    }),
    'transient_retry',
  );
  // Stale cached empty snapshot MUST retry, NEVER wipe teamId
  assert.equal(
    classifyMembershipVerificationResult({
      status: 'ok',
      memberExists: false,
      fromCache: true,
    }),
    'transient_retry',
  );
  // Confirmed server member stays confirmed
  assert.equal(
    classifyMembershipVerificationResult({
      status: 'ok',
      memberExists: true,
      fromCache: false,
      teamExists: true,
      teamFromCache: false,
    }),
    'confirmed_member',
  );
  // ONLY an authoritative non-cached server response saying memberExists=false confirms removal
  assert.equal(
    classifyMembershipVerificationResult({
      status: 'ok',
      memberExists: false,
      fromCache: false,
    }),
    'confirmed_removed',
  );
});

test('resolveJoinByTeamCodePlan re-links existing members/leaders without triggering allow-update PERMISSION_DENIED', () => {
  // Already in members subcollection as leader (profile pointer was cleared) -> relink ONLY profile as leader
  assert.deepEqual(
    resolveJoinByTeamCodePlan({
      existingMemberExists: true,
      existingMemberRole: 'leader',
      teamLeaderUid: 'uid-leader',
      currentUid: 'uid-leader',
    }),
    { mode: 'relink_existing_member', targetRole: 'leader' },
  );

  // Already in members subcollection as member -> relink ONLY profile as member
  assert.deepEqual(
    resolveJoinByTeamCodePlan({
      existingMemberExists: true,
      existingMemberRole: 'member',
      teamLeaderUid: 'uid-leader',
      currentUid: 'uid-colleague',
    }),
    { mode: 'relink_existing_member', targetRole: 'member' },
  );

  // Leader whose member doc was somehow missing -> restore via Action 1 as leader
  assert.deepEqual(
    resolveJoinByTeamCodePlan({
      existingMemberExists: false,
      existingMemberRole: null,
      teamLeaderUid: 'uid-leader',
      currentUid: 'uid-leader',
    }),
    { mode: 'restore_leader_member', targetRole: 'leader' },
  );

  // Brand-new colleague joining via Team-ID -> create member via Action 3
  assert.deepEqual(
    resolveJoinByTeamCodePlan({
      existingMemberExists: false,
      existingMemberRole: null,
      teamLeaderUid: 'uid-leader',
      currentUid: 'uid-new',
    }),
    { mode: 'create_new_member', targetRole: 'member' },
  );
});

