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
