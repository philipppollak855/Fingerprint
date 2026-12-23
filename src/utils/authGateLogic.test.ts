import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readLastSignedInEmail,
  resolveAuthGateState,
  saveLastSignedInEmail,
  shouldAutoBypassGateFromSearch,
} from './authGateLogic';

test('resolveAuthGateState checks saved device session before showing login screen', () => {
  assert.equal(
    resolveAuthGateState({
      authReady: false,
      hasUser: false,
      offlineBypass: false,
      autostart: false,
    }),
    'checking',
  );

  assert.equal(
    resolveAuthGateState({
      authReady: true,
      hasUser: false,
      offlineBypass: false,
      autostart: false,
    }),
    'login_required',
  );

  assert.equal(
    resolveAuthGateState({
      authReady: true,
      hasUser: true,
      offlineBypass: false,
      autostart: false,
    }),
    'app_ready',
  );
});

test('resolveAuthGateState allows offline bypass and autostart without trapping the user', () => {
  assert.equal(
    resolveAuthGateState({
      authReady: true,
      hasUser: false,
      offlineBypass: true,
      autostart: false,
    }),
    'app_ready',
  );

  assert.equal(
    resolveAuthGateState({
      authReady: false,
      hasUser: false,
      offlineBypass: false,
      autostart: true,
    }),
    'app_ready',
  );

  assert.equal(shouldAutoBypassGateFromSearch('?autostart=1'), true);
  assert.equal(shouldAutoBypassGateFromSearch('?app=mobil'), false);
});

test('last signed-in email helper saves, reads, and clears cleanly', () => {
  const map = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };

  assert.equal(readLastSignedInEmail(mockStorage), null);
  saveLastSignedInEmail('  team@bestattung.at  ', mockStorage);
  assert.equal(readLastSignedInEmail(mockStorage), 'team@bestattung.at');
  saveLastSignedInEmail(null, mockStorage);
  assert.equal(readLastSignedInEmail(mockStorage), null);
});
