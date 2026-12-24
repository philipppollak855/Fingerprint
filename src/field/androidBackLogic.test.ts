import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMobileBackAction } from './androidBackLogic';

test('resolveMobileBackAction closes settings before navigating away from any screen', () => {
  const res = resolveMobileBackAction({
    screen: 'vault',
    settingsOpen: true,
    hasActiveCase: false,
    lastRootBackTapAtMs: 0,
    nowMs: 1000,
  });
  assert.deepEqual(res, { action: 'close_settings' });
});

test('resolveMobileBackAction steps cleanly backwards through inner mobile screens', () => {
  assert.deepEqual(
    resolveMobileBackAction({
      screen: 'review',
      settingsOpen: false,
      hasActiveCase: false,
      lastRootBackTapAtMs: 0,
      nowMs: 1000,
    }),
    { action: 'navigate', nextScreen: 'camera', clearPendingShot: true },
  );

  assert.deepEqual(
    resolveMobileBackAction({
      screen: 'camera',
      settingsOpen: false,
      hasActiveCase: true,
      lastRootBackTapAtMs: 0,
      nowMs: 1000,
    }),
    { action: 'navigate', nextScreen: 'detail' },
  );

  assert.deepEqual(
    resolveMobileBackAction({
      screen: 'camera',
      settingsOpen: false,
      hasActiveCase: false,
      lastRootBackTapAtMs: 0,
      nowMs: 1000,
    }),
    { action: 'navigate', nextScreen: 'name_entry' },
  );

  assert.deepEqual(
    resolveMobileBackAction({
      screen: 'detail',
      settingsOpen: false,
      hasActiveCase: true,
      lastRootBackTapAtMs: 0,
      nowMs: 1000,
    }),
    { action: 'navigate', nextScreen: 'vault', clearActiveCase: true },
  );
});

test('resolveMobileBackAction protects root vault screen with double-tap-to-exit guard', () => {
  const firstTap = resolveMobileBackAction({
    screen: 'vault',
    settingsOpen: false,
    hasActiveCase: false,
    lastRootBackTapAtMs: 0,
    nowMs: 10_000,
  });
  assert.deepEqual(firstTap, { action: 'prompt_exit', nextLastRootBackTapAtMs: 10_000 });

  // Second tap within 2.5 seconds confirms exit
  const secondTapFast = resolveMobileBackAction({
    screen: 'vault',
    settingsOpen: false,
    hasActiveCase: false,
    lastRootBackTapAtMs: 10_000,
    nowMs: 11_400,
  });
  assert.deepEqual(secondTapFast, { action: 'confirm_exit' });

  // Second tap after timeout prompts again instead of closing accidentally
  const secondTapLate = resolveMobileBackAction({
    screen: 'vault',
    settingsOpen: false,
    hasActiveCase: false,
    lastRootBackTapAtMs: 10_000,
    nowMs: 14_000,
  });
  assert.deepEqual(secondTapLate, { action: 'prompt_exit', nextLastRootBackTapAtMs: 14_000 });
});
