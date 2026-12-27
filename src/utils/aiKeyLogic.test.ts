import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isValidGeminiApiKeyFormat,
  maskGeminiApiKey,
  normalizeGeminiApiKey,
  resolveEffectiveGeminiApiKey,
} from './aiKeyLogic';

test('normalizeGeminiApiKey accepts valid keys and trims surrounding spaces', () => {
  assert.equal(
    normalizeGeminiApiKey('  AIzaSyTestKey1234567890_abc-xyz  '),
    'AIzaSyTestKey1234567890_abc-xyz',
  );
  assert.equal(isValidGeminiApiKeyFormat('AIzaSyTestKey1234567890'), true);
});

test('normalizeGeminiApiKey rejects empty, placeholder, too short, or whitespace-containing keys', () => {
  assert.equal(normalizeGeminiApiKey(''), '');
  assert.equal(normalizeGeminiApiKey('MY_GEMINI_API_KEY'), '');
  assert.equal(normalizeGeminiApiKey('short123'), '');
  assert.equal(normalizeGeminiApiKey('AIzaSy invalid key with spaces'), '');
  assert.equal(normalizeGeminiApiKey('AIzaSyKey\nWithNewline12345'), '');
  assert.equal(normalizeGeminiApiKey('A'.repeat(201)), '');
  assert.equal(isValidGeminiApiKeyFormat('short'), false);
});

test('maskGeminiApiKey preserves only first 4 and last 4 characters', () => {
  assert.equal(maskGeminiApiKey('AIzaSyD1234567890abcdXYZ9'), 'AIza••••••••••••XYZ9');
  assert.equal(maskGeminiApiKey(''), '');
});

test('resolveEffectiveGeminiApiKey prioritizes team key when in a team', () => {
  const res = resolveEffectiveGeminiApiKey({
    activeTeamId: 'team-1',
    teamApiKey: 'AIzaTeamKey1234567890',
    personalApiKey: 'AIzaPersonalKey123456',
  });
  assert.deepEqual(res, { apiKey: 'AIzaTeamKey1234567890', source: 'team' });
});

test('resolveEffectiveGeminiApiKey falls back to personal key if team has no key', () => {
  const res = resolveEffectiveGeminiApiKey({
    activeTeamId: 'team-1',
    teamApiKey: '',
    personalApiKey: 'AIzaPersonalKey123456',
  });
  assert.deepEqual(res, { apiKey: 'AIzaPersonalKey123456', source: 'user' });
});

test('resolveEffectiveGeminiApiKey ignores stale team key when user is not in a team', () => {
  const res = resolveEffectiveGeminiApiKey({
    activeTeamId: '',
    teamApiKey: 'AIzaStaleTeamKey123456',
    personalApiKey: 'AIzaPersonalKey123456',
  });
  assert.deepEqual(res, { apiKey: 'AIzaPersonalKey123456', source: 'user' });
});

test('resolveEffectiveGeminiApiKey returns none when neither key is configured', () => {
  const res = resolveEffectiveGeminiApiKey({
    activeTeamId: 'team-1',
    teamApiKey: '',
    personalApiKey: '',
  });
  assert.deepEqual(res, { apiKey: '', source: 'none' });
});
