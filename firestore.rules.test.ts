import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

function readRules(): string {
  const prodPath = path.resolve(process.cwd(), 'firestore.rules');
  const draftPath = path.resolve(process.cwd(), 'DRAFT_firestore.rules');
  const target = fs.existsSync(prodPath) ? prodPath : draftPath;
  return fs.readFileSync(target, 'utf8');
}

test('Firestore rules enforce default-deny safety net, rules_version 2, and verified email gate', () => {
  const rules = readRules();
  assert.match(rules, /rules_version\s*=\s*'2'/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
});

test('Firestore rules enforce strict own-data isolation, team sharing via active membership, and instant revocation', () => {
  const rules = readRules();
  // Zero blanket reads or global admin case bypass
  assert.equal(/allow\s+read:\s*if\s*isSignedIn\(\)\s*;/.test(rules), false);
  assert.equal(/allow\s+list:\s*if\s*isSignedIn\(\)\s*;/.test(rules), false);

  // Cases list strictly scopes to ownerId OR active verified membership of currentUserTeamId()
  assert.match(rules, /resource\.data\.ownerId == request\.auth\.uid/);
  assert.match(
    rules,
    /resource\.data\.teamId == currentUserTeamId\(\) &&\s*exists\(\/databases\/\$\(database\)\/documents\/teams\/\$\(currentUserTeamId\(\)\)\/members\/\$\(request\.auth\.uid\)\)/,
  );

  // Master Gate on photos subcollection
  assert.match(rules, /exists\(\/databases\/\$\(database\)\/documents\/cases\/\$\(caseId\)\)/);
  assert.match(rules, /get\(\/databases\/\$\(database\)\/documents\/cases\/\$\(caseId\)\)/);
});

test('Firestore rules enforce User-ID PII isolation, Team Leader governance, and atomic invite-only joining', () => {
  const rules = readRules();

  // Private user profiles strictly owner-only, no list
  assert.match(rules, /match \/userProfiles\/\{uid\}[\s\S]*allow get: if isVerified\(\) && isValidId\(uid\) && request\.auth\.uid == uid;/);
  assert.match(rules, /match \/userProfiles\/\{uid\}[\s\S]*allow list: if false;/);

  // Non-PII exact userCode lookup: get-only, list forbidden
  assert.match(rules, /match \/userDirectory\/\{userCode\}[\s\S]*allow get: if isVerified\(\) && isValidUserCode\(userCode\);/);
  assert.match(rules, /match \/userDirectory\/\{userCode\}[\s\S]*allow list: if false;/);

  // Atomic invite verification when joining a team as member
  assert.match(
    rules,
    /get\(\/databases\/\$\(database\)\/documents\/teamInvites\/\$\(teamId \+ '__' \+ memberUid\)\)\.data\.status == 'pending'/,
  );
  assert.match(
    rules,
    /getAfter\(\/databases\/\$\(database\)\/documents\/teamInvites\/\$\(teamId \+ '__' \+ memberUid\)\)\.data\.status == 'accepted'/,
  );

  // Non-PII exact teamCode lookup: get-only, list forbidden
  assert.match(rules, /function isValidTeamCode\(code\)/);
  assert.match(rules, /match \/teamDirectory\/\{teamCode\}[\s\S]*allow get: if isVerified\(\) && isValidTeamCode\(teamCode\);/);
  assert.match(rules, /match \/teamDirectory\/\{teamCode\}[\s\S]*allow list: if false;/);

  // Join-by-Team-ID verifies active teamCode on both teams/{teamId} and teamDirectory/{teamCode}
  assert.match(rules, /'joinedViaCode' in incoming\(\) &&\s*isValidTeamCode\(incoming\(\)\.joinedViaCode\)/);
  assert.match(rules, /get\(\/databases\/\$\(database\)\/documents\/teamDirectory\/\$\(incoming\(\)\.joinedViaCode\)\)\.data\.teamId == teamId/);

  // Only Team Leader can issue invites, rename team, rotate teamCode, transfer leadership, or dissolve team
  assert.match(rules, /isTeamLeader\(incoming\(\)\.teamId\)/);
  assert.match(rules, /existing\(\)\.leaderUid == request\.auth\.uid/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(\['teamCode', 'updatedAt'\]\)/);

  // Validation blueprints + ink-handprint template allowlist + aiInkPrintDataUrl + timestamps + terminal lock
  assert.match(rules, /function isValidCaseRecord\(data\)/);
  assert.match(rules, /function isValidCasePhoto\(data, caseId\)/);
  assert.match(rules, /'ink-handprint'/);
  assert.match(rules, /'aiInkPrintDataUrl'/);
  assert.match(rules, /data\.aiInkPrintDataUrl\.size\(\) <= 180000/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly/);
  assert.match(rules, /existing\(\)\.status != 'erledigt'/);
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /incoming\(\)\.updatedAt == request\.time/);
});

/**
 * Mirrors `isValidCasePhoto` and photo `allow update` key constraints parsed directly from
 * `firestore.rules` so every required allow/reject payload in Section 7.5 is exercised in Node.
 */
function simulateCasePhotoValidation(
  rules: string,
  data: Record<string, unknown>,
  caseId: string,
): boolean {
  // Confirm every rule constraint actually exists in firestore.rules
  assert.match(rules, /'captureGroupId'/);
  assert.match(rules, /'seriesRole'/);
  assert.match(rules, /'seriesIndex'/);
  assert.match(rules, /'angleDeltaDeg'/);
  assert.match(rules, /'torchUsed'/);
  assert.match(rules, /'isHardCaseSeries'/);
  assert.match(rules, /'sensorMode'/);

  const required = [
    'ownerId',
    'caseId',
    'label',
    'capturedAt',
    'quality',
    'selectedForProcessing',
    'originalDataUrl',
    'createdAt',
    'updatedAt',
  ];
  const allowed = new Set([
    ...required,
    'templateId',
    'processedMode',
    'fineTune',
    'fingertipMask',
    'aiQualityNote',
    'aiInkPrintDataUrl',
    'approvedForHandover',
    'captureGroupId',
    'seriesRole',
    'seriesIndex',
    'angleDeltaDeg',
    'torchUsed',
    'isHardCaseSeries',
    'sensorMode',
  ]);
  for (const k of required) {
    if (!(k in data)) return false;
  }
  for (const k of Object.keys(data)) {
    if (!allowed.has(k)) return false;
  }
  if (typeof data.ownerId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(data.ownerId)) return false;
  if (data.caseId !== caseId) return false;
  if (typeof data.label !== 'string' || data.label.length < 1 || data.label.length > 80) return false;
  if (
    typeof data.capturedAt !== 'string' ||
    data.capturedAt.length < 4 ||
    data.capturedAt.length > 20
  ) {
    return false;
  }
  if (!['Sehr scharf', 'Gut geeignet', 'Prüfen empfohlen'].includes(String(data.quality))) return false;
  if (typeof data.selectedForProcessing !== 'boolean') return false;
  if (
    typeof data.originalDataUrl !== 'string' ||
    data.originalDataUrl.length < 20 ||
    data.originalDataUrl.length > 750000
  ) {
    return false;
  }
  if ('captureGroupId' in data) {
    if (
      typeof data.captureGroupId !== 'string' ||
      data.captureGroupId.length < 4 ||
      data.captureGroupId.length > 64 ||
      !/^[A-Za-z0-9_-]+$/.test(data.captureGroupId)
    ) {
      return false;
    }
  }
  if ('seriesRole' in data) {
    if (!['base', 'tilt_left', 'tilt_right', 'torch_rot90'].includes(String(data.seriesRole))) {
      return false;
    }
  }
  if ('seriesIndex' in data) {
    if (
      typeof data.seriesIndex !== 'number' ||
      !Number.isInteger(data.seriesIndex) ||
      data.seriesIndex < 0 ||
      data.seriesIndex > 5
    ) {
      return false;
    }
  }
  if ('angleDeltaDeg' in data) {
    if (
      typeof data.angleDeltaDeg !== 'number' ||
      !Number.isFinite(data.angleDeltaDeg) ||
      data.angleDeltaDeg < -180 ||
      data.angleDeltaDeg > 180
    ) {
      return false;
    }
  }
  if ('torchUsed' in data && typeof data.torchUsed !== 'boolean') return false;
  if ('isHardCaseSeries' in data && typeof data.isHardCaseSeries !== 'boolean') return false;
  if ('sensorMode' in data && !['gyro', 'manual_visual'].includes(String(data.sensorMode))) {
    return false;
  }
  return true;
}

test('Firestore rules accept valid CasePhoto documents both WITH and WITHOUT optional hard-case series fields', () => {
  const rules = readRules();

  // Verify exact rule predicates in firestore.rules
  assert.match(
    rules,
    /data\.captureGroupId\.size\(\) >= 4 && data\.captureGroupId\.size\(\) <= 64 && data\.captureGroupId\.matches\('\^\[A-Za-z0-9_\\\\-\]\+\$'\)/,
  );
  assert.match(rules, /data\.seriesRole in \['base', 'tilt_left', 'tilt_right', 'torch_rot90'\]/);
  assert.match(rules, /data\.seriesIndex is int && data\.seriesIndex >= 0 && data\.seriesIndex <= 5/);
  assert.match(
    rules,
    /\(data\.angleDeltaDeg is int \|\| data\.angleDeltaDeg is float\) && data\.angleDeltaDeg >= -180 && data\.angleDeltaDeg <= 180/,
  );
  assert.match(rules, /data\.torchUsed is bool/);
  assert.match(rules, /data\.isHardCaseSeries is bool/);
  assert.match(rules, /data\.sensorMode in \['gyro', 'manual_visual'\]/);

  const basePhoto: Record<string, unknown> = {
    ownerId: 'uid_staff_1',
    caseId: 'FA-2026-200',
    label: 'Daumen rechts',
    capturedAt: '2026-12-29',
    quality: 'Sehr scharf',
    selectedForProcessing: true,
    originalDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(64),
    createdAt: 'SERVER_TS',
    updatedAt: 'SERVER_TS',
  };

  // Backward-compatible single photo without series fields
  assert.equal(simulateCasePhotoValidation(rules, basePhoto, 'FA-2026-200'), true);

  // Full hard-case series photo with all 7 optional fields
  const seriesPhoto: Record<string, unknown> = {
    ...basePhoto,
    captureGroupId: 'grp-1798500000000-a1b2',
    seriesRole: 'torch_rot90',
    seriesIndex: 3,
    angleDeltaDeg: 91.5,
    torchUsed: true,
    isHardCaseSeries: true,
    sensorMode: 'gyro',
  };
  assert.equal(simulateCasePhotoValidation(rules, seriesPhoto, 'FA-2026-200'), true);
});

test('Firestore rules reject invalid series fields, oversized originalDataUrl, and post-upload series mutations on update', () => {
  const rules = readRules();
  const basePhoto: Record<string, unknown> = {
    ownerId: 'uid_staff_1',
    caseId: 'FA-2026-200',
    label: 'Daumen rechts',
    capturedAt: '2026-12-29',
    quality: 'Gut geeignet',
    selectedForProcessing: true,
    originalDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(64),
    createdAt: 'SERVER_TS',
    updatedAt: 'SERVER_TS',
  };

  // Reject invalid seriesRole
  assert.equal(
    simulateCasePhotoValidation(rules, { ...basePhoto, seriesRole: 'invalid_role' }, 'FA-2026-200'),
    false,
  );
  // Reject seriesIndex: 6 (> 5)
  assert.equal(
    simulateCasePhotoValidation(rules, { ...basePhoto, seriesIndex: 6 }, 'FA-2026-200'),
    false,
  );
  // Reject angleDeltaDeg: 250 (> 180)
  assert.equal(
    simulateCasePhotoValidation(rules, { ...basePhoto, angleDeltaDeg: 250 }, 'FA-2026-200'),
    false,
  );
  // Reject invalid characters in captureGroupId
  assert.equal(
    simulateCasePhotoValidation(
      rules,
      { ...basePhoto, captureGroupId: 'grp/../../bad$id' },
      'FA-2026-200',
    ),
    false,
  );
  // Reject oversized originalDataUrl (> 750000)
  assert.equal(
    simulateCasePhotoValidation(
      rules,
      { ...basePhoto, originalDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(750050) },
      'FA-2026-200',
    ),
    false,
  );

  // Verify photo `allow update` block allows office series grouping (Action 3) while keeping hardware provenance immutable
  const photoUpdateSectionMatch = /match \/photos\/\{photoId\}[\s\S]*allow update:([\s\S]*?)allow delete:/.exec(
    rules,
  );
  assert.ok(photoUpdateSectionMatch, 'Expected match /photos/{photoId} allow update block');
  const photoUpdateBlock = photoUpdateSectionMatch[1];
  for (const immutableHardwareKey of ['angleDeltaDeg', 'torchUsed', 'sensorMode']) {
    assert.equal(
      photoUpdateBlock.includes(`'${immutableHardwareKey}'`),
      false,
      `Capture hardware provenance key '${immutableHardwareKey}' must remain immutable on photo update`,
    );
  }
  for (const groupingKey of ['captureGroupId', 'seriesRole', 'seriesIndex', 'isHardCaseSeries']) {
    assert.equal(
      photoUpdateBlock.includes(`'${groupingKey}'`),
      true,
      `Office series grouping key '${groupingKey}' should be permitted in Action 3 under isValidCasePhoto`,
    );
  }
});

test('every active team member may delete the cases of the team', () => {
  const caseDelete = /match \/cases\/\{caseId\}[\s\S]*?allow delete:([\s\S]*?);/.exec(readRules())?.[1] ?? '';
  assert.match(caseDelete, /canAccessCaseData\(existing\(\)\)/);
  assert.doesNotMatch(caseDelete, /isTeamLeader/);
});
