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
  assert.match(rules, /philipp\.pollak855@gmail\.com/);
});

test('Firestore rules enforce all Eight Pillars: Master Gate, Blueprints, ID Guard, Immutability, Timestamps, and Secure List', () => {
  const rules = readRules();
  // Pillar 1: Master Gate on photos subcollection
  assert.match(rules, /exists\(\/databases\/\$\(database\)\/documents\/cases\/\$\(caseId\)\)/);
  assert.match(rules, /get\(\/databases\/\$\(database\)\/documents\/cases\/\$\(caseId\)\)/);
  // Pillar 2: Validation helpers on create & update + strict hasOnly
  assert.match(rules, /function isValidCaseRecord\(data\)/);
  assert.match(rules, /function isValidCasePhoto\(data, caseId\)/);
  assert.match(rules, /function isValidUserSettings\(data, userId\)/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly/);
  // Pillar 3: Path Variable Hardening
  assert.match(rules, /function isValidId\(id\)/);
  assert.match(rules, /isValidId\(caseId\)/);
  assert.match(rules, /isValidId\(photoId\)/);
  // Pillar 6: Zero blanket reads; secure allow list evaluating resource.data.ownerId
  assert.equal(/allow\s+read:\s*if\s*isSignedIn\(\)\s*;/.test(rules), false);
  assert.match(rules, /allow list: if isVerified\(\) && \(resource\.data\.ownerId == request\.auth\.uid \|\| isAdmin\(\)\)/);
  // Pillar 7 / Terminal state & server timestamp integrity
  assert.match(rules, /existing\(\)\.status != 'erledigt'/);
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /incoming\(\)\.updatedAt == request\.time/);
  // Zero admin privilege escalation from client
  assert.match(rules, /match \/admins\/\{uid\}[\s\S]*allow list, create, update, delete: if false;/);
  // Null-resource guard so getDoc() on brand-new or deleted case IDs never throws PERMISSION_DENIED
  assert.match(
    rules,
    /allow get: if isVerified\(\) && isValidId\(caseId\) && \(resource == null \|\| existing\(\)\.ownerId == request\.auth\.uid \|\| isAdmin\(\)\);/,
  );
});
