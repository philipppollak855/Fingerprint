import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_ZOOM_COOLDOWN_MS,
  AUTO_ZOOM_NO_RIDGE_RESET_MS,
  createInitialAutoZoomState,
  evaluateAutoZoom,
  formatZoomLabel,
  getInitialAutoZoom,
} from './autoZoomLogic';

test('getInitialAutoZoom chooses 1.2x for Macro lenses and 1.8x for standard rear lenses', () => {
  assert.equal(getInitialAutoZoom('Macro Kamera', 1, 4), 1.2);
  assert.equal(getInitialAutoZoom('Rückkamera (Weitwinkel)', 1, 4), 1.8);
  assert.equal(getInitialAutoZoom(undefined, 1, 1.5), 1.5);
  assert.equal(formatZoomLabel(1.8), '1,8×');
  assert.equal(formatZoomLabel(2.0), '2×');
});

test('evaluateAutoZoom zooms in smoothly after 3 consecutive small-ridge readings and respects cooldown', () => {
  let state = createInitialAutoZoomState();
  let zoom = 1.5;

  for (let i = 0; i < 2; i++) {
    const step = evaluateAutoZoom({
      enabled: true,
      now: 1000 + i * 100,
      currentZoom: zoom,
      minZoom: 1,
      maxZoom: 3.2,
      ringState: 'yellow',
      holdProgress: 0,
      lightOk: true,
      backlightDetected: false,
      opticalFocusOk: true,
      ridgeCoverage: 0.16,
      medianLag: 4.0,
      validRidgeBlocks: 8,
      motionDelta: 3,
      state,
    });
    assert.equal(step.changed, false);
    state = step.nextState;
  }

  const third = evaluateAutoZoom({
    enabled: true,
    now: 1200,
    currentZoom: zoom,
    minZoom: 1,
    maxZoom: 3.2,
    ringState: 'yellow',
    holdProgress: 0,
    lightOk: true,
    backlightDetected: false,
    opticalFocusOk: true,
    ridgeCoverage: 0.16,
    medianLag: 4.0,
    validRidgeBlocks: 8,
    motionDelta: 3,
    state,
  });
  assert.equal(third.changed, true);
  assert.equal(third.direction, 'in');
  assert.equal(third.nextZoom, 1.8);

  // Immediately within cooldown -> must hold steady
  zoom = third.nextZoom;
  state = third.nextState;
  const duringCooldown = evaluateAutoZoom({
    enabled: true,
    now: 1200 + AUTO_ZOOM_COOLDOWN_MS - 100,
    currentZoom: zoom,
    minZoom: 1,
    maxZoom: 3.2,
    ringState: 'yellow',
    holdProgress: 0,
    lightOk: true,
    backlightDetected: false,
    opticalFocusOk: true,
    ridgeCoverage: 0.15,
    medianLag: 3.6,
    validRidgeBlocks: 8,
    motionDelta: 2,
    state,
  });
  assert.equal(duringCooldown.changed, false);
});

test('evaluateAutoZoom zooms out when finger is too close or defocused with wide ridges', () => {
  let state = createInitialAutoZoomState();
  let decision = evaluateAutoZoom({
    enabled: true,
    now: 2000,
    currentZoom: 2.4,
    minZoom: 1,
    maxZoom: 3.2,
    ringState: 'yellow',
    holdProgress: 0,
    lightOk: true,
    backlightDetected: false,
    opticalFocusOk: false,
    ridgeCoverage: 0.45,
    medianLag: 10.5,
    validRidgeBlocks: 10,
    motionDelta: 2,
    state,
  });
  state = decision.nextState;

  decision = evaluateAutoZoom({
    enabled: true,
    now: 2100,
    currentZoom: 2.4,
    minZoom: 1,
    maxZoom: 3.2,
    ringState: 'yellow',
    holdProgress: 0,
    lightOk: true,
    backlightDetected: false,
    opticalFocusOk: false,
    ridgeCoverage: 0.45,
    medianLag: 10.5,
    validRidgeBlocks: 10,
    motionDelta: 2,
    state,
  });
  state = decision.nextState;

  decision = evaluateAutoZoom({
    enabled: true,
    now: 2200,
    currentZoom: 2.4,
    minZoom: 1,
    maxZoom: 3.2,
    ringState: 'yellow',
    holdProgress: 0,
    lightOk: true,
    backlightDetected: false,
    opticalFocusOk: false,
    ridgeCoverage: 0.45,
    medianLag: 10.5,
    validRidgeBlocks: 10,
    motionDelta: 2,
    state,
  });
  assert.equal(decision.changed, true);
  assert.equal(decision.direction, 'out');
  assert.equal(decision.nextZoom, 2.0);
});

test('evaluateAutoZoom NEVER changes zoom during green lock, countdown, or rapid hand motion', () => {
  const hotState = { ...createInitialAutoZoomState(), inStreak: 5 };
  const onGreen = evaluateAutoZoom({
    enabled: true,
    now: 3000,
    currentZoom: 1.5,
    minZoom: 1,
    maxZoom: 3.2,
    ringState: 'green',
    holdProgress: 0.4,
    lightOk: true,
    backlightDetected: false,
    opticalFocusOk: true,
    ridgeCoverage: 0.16,
    medianLag: 4.0,
    validRidgeBlocks: 8,
    motionDelta: 2,
    state: hotState,
  });
  assert.equal(onGreen.changed, false);

  const onMotion = evaluateAutoZoom({
    enabled: true,
    now: 3100,
    currentZoom: 1.5,
    minZoom: 1,
    maxZoom: 3.2,
    ringState: 'yellow',
    holdProgress: 0,
    lightOk: true,
    backlightDetected: false,
    opticalFocusOk: true,
    ridgeCoverage: 0.16,
    medianLag: 4.0,
    validRidgeBlocks: 8,
    motionDelta: 22,
    state: hotState,
  });
  assert.equal(onMotion.changed, false);
});

test('evaluateAutoZoom widens gently back toward 1.8x if zoomed high with no finger found for 2.4s', () => {
  const first = evaluateAutoZoom({
    enabled: true,
    now: 5000,
    currentZoom: 2.8,
    minZoom: 1,
    maxZoom: 3.2,
    ringState: 'red',
    holdProgress: 0,
    lightOk: true,
    backlightDetected: false,
    opticalFocusOk: false,
    ridgeCoverage: 0,
    medianLag: 0,
    validRidgeBlocks: 0,
    motionDelta: 2,
    state: createInitialAutoZoomState(),
  });
  assert.equal(first.changed, false);

  const afterWait = evaluateAutoZoom({
    enabled: true,
    now: 5000 + AUTO_ZOOM_NO_RIDGE_RESET_MS + 100,
    currentZoom: 2.8,
    minZoom: 1,
    maxZoom: 3.2,
    ringState: 'red',
    holdProgress: 0,
    lightOk: true,
    backlightDetected: false,
    opticalFocusOk: false,
    ridgeCoverage: 0,
    medianLag: 0,
    validRidgeBlocks: 0,
    motionDelta: 2,
    state: first.nextState,
  });
  assert.equal(afterWait.changed, true);
  assert.equal(afterWait.direction, 'reset');
  assert.equal(afterWait.nextZoom, 2.4);
});
