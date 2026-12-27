import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyGeminiErrorToGerman,
  extractValidGeminiKey,
  resolveServerGeminiKey,
} from './geminiServer';

test('extractValidGeminiKey accepts clean API keys and rejects invalid/placeholder strings', () => {
  assert.equal(extractValidGeminiKey('  AIzaSyRealKey1234567890  '), 'AIzaSyRealKey1234567890');
  assert.equal(extractValidGeminiKey('MY_GEMINI_API_KEY'), null);
  assert.equal(extractValidGeminiKey('short'), null);
  assert.equal(extractValidGeminiKey('bad key with spaces 123456'), null);
  assert.equal(extractValidGeminiKey(''), null);
});

test('resolveServerGeminiKey prioritizes valid client BYOK header over env key', () => {
  const res = resolveServerGeminiKey('AIzaClientKey123456789', 'AIzaServerEnvKey123456');
  assert.deepEqual(res, { apiKey: 'AIzaClientKey123456789', source: 'client' });
});

test('resolveServerGeminiKey falls back to env key when no header key is sent', () => {
  const res = resolveServerGeminiKey(undefined, 'AIzaServerEnvKey123456');
  assert.deepEqual(res, { apiKey: 'AIzaServerEnvKey123456', source: 'env' });
});

test('resolveServerGeminiKey returns null when neither client nor server key is configured', () => {
  assert.equal(resolveServerGeminiKey('', ''), null);
  assert.equal(resolveServerGeminiKey(null, 'MY_GEMINI_API_KEY'), null);
});

test('classifyGeminiErrorToGerman maps invalid key and billing errors to distinct codes', () => {
  const invalid = classifyGeminiErrorToGerman(new Error('API_KEY_INVALID'), true);
  assert.equal(invalid.status, 403);
  assert.equal(invalid.code, 'KEY_INVALID');

  const invalid400Test = classifyGeminiErrorToGerman(new Error('400 INVALID_ARGUMENT'), true, 'test');
  assert.equal(invalid400Test.status, 403);
  assert.equal(invalid400Test.code, 'KEY_INVALID');

  const fallbackTest = classifyGeminiErrorToGerman(new Error('unknown'), true, 'test');
  assert.match(fallbackTest.message, /Gemini API-Schlüssel/);

  const quota = classifyGeminiErrorToGerman(new Error('429 RESOURCE_EXHAUSTED'), true);
  assert.equal(quota.status, 429);
  assert.equal(quota.code, 'QUOTA_OR_BILLING');
});
