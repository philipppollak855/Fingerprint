import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateFrozenShot, updateHoldTimer } from './freezeVerify';

test('updateHoldTimer preserves lock across brief yellow micro-tremors and triggers on steady green', () => {
  const t0 = updateHoldTimer({
    state: 'green',
    now: 1000,
    greenSince: null,
    lastGreenAt: null,
  });
  assert.equal(t0.greenSince, 1000);
  assert.equal(t0.shouldFreezeCapture, false);

  const t1 = updateHoldTimer({
    state: 'green',
    now: 1110,
    greenSince: t0.greenSince,
    lastGreenAt: t0.lastGreenAt,
  });
  assert.ok(t1.progress > 0.5 && t1.progress < 1);
  assert.equal(t1.shouldFreezeCapture, false);

  // 250ms yellow handheld micro-tremor should NOT reset lock (grace window is 420ms)
  const tremor = updateHoldTimer({
    state: 'yellow',
    now: 1360,
    greenSince: t1.greenSince,
    lastGreenAt: t1.lastGreenAt,
  });
  assert.equal(tremor.greenSince, 1000);
  assert.ok(tremor.progress > 0.5);
  assert.equal(tremor.shouldFreezeCapture, false);

  // Returning to green finishes capture quickly
  const t2 = updateHoldTimer({
    state: 'green',
    now: 1400,
    greenSince: tremor.greenSince,
    lastGreenAt: tremor.lastGreenAt,
  });
  assert.equal(t2.shouldFreezeCapture, true);
  assert.equal(t2.progress, 1);

  // Long drop or red resets cleanly
  const reset = updateHoldTimer({
    state: 'red',
    now: 1400,
    greenSince: t1.greenSince,
    lastGreenAt: t1.lastGreenAt,
  });
  assert.equal(reset.greenSince, null);
  assert.equal(reset.progress, 0);
});

test('evaluateFrozenShot accepts sharp frozen frames and triggers refocus on blurry auto-shots', () => {
  const sharpAuto = evaluateFrozenShot({
    sharpnessOk: true,
    lightOk: true,
    sharpnessScore: 76,
    manualTrigger: false,
    sensitivity: 'normal',
  });
  assert.equal(sharpAuto.accepted, true);
  assert.equal(sharpAuto.shouldRefocus, false);

  const blurryAuto = evaluateFrozenShot({
    sharpnessOk: false,
    lightOk: true,
    sharpnessScore: 31,
    manualTrigger: false,
    sensitivity: 'normal',
  });
  assert.equal(blurryAuto.accepted, false);
  assert.equal(blurryAuto.shouldRefocus, true);

  const manualSoft = evaluateFrozenShot({
    sharpnessOk: false,
    lightOk: true,
    sharpnessScore: 31,
    manualTrigger: true,
    sensitivity: 'normal',
  });
  assert.equal(manualSoft.accepted, true);
  assert.equal(manualSoft.isCrisp, false);
});
