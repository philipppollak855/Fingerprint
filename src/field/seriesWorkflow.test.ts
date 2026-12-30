import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canSeriesAutoTrigger,
  createInitialSeriesWorkflowState,
  reduceSeriesWorkflow,
  SERIES_STEP_COOLDOWN_MS,
  TORCH_STEP_PROTECTED_EV,
} from './seriesWorkflow';

test('full hard-case series transitions through all 4 steps with strict torch and zoom invariants', () => {
  let s = createInitialSeriesWorkflowState<string>();
  assert.equal(s.phase, 'single_idle');
  assert.equal(s.torchActive, false);
  assert.equal(s.lockedZoom, null);

  // Step 1 frozen -> evaluating -> offer
  s = reduceSeriesWorkflow(s, { type: 'FREEZE_BASE_SHOT', shot: 'shot-base' });
  assert.equal(s.phase, 'single_evaluating');
  assert.equal(s.shots.length, 1);
  assert.equal(s.torchActive, false);

  s = reduceSeriesWorkflow(s, { type: 'OFFER_SERIES_AFTER_BASE' });
  assert.equal(s.phase, 'series_offer');
  assert.equal(s.torchActive, false);
  assert.equal(s.alreadyEscalatedForFinger, true);

  // Accept series -> enters tilt_left, freezes zoom, remembers autoZoomEnabled, torch stays OFF
  s = reduceSeriesWorkflow(s, {
    type: 'ACCEPT_SERIES',
    currentZoom: 2.4,
    autoZoomEnabled: true,
    sensorMode: 'gyro',
    groupId: 'grp-1798500000000-test',
  });
  assert.equal(s.phase, 'series_tilt_left');
  assert.equal(s.captureGroupId, 'grp-1798500000000-test');
  assert.equal(s.lockedZoom, 2.4);
  assert.equal(s.previousAutoZoomEnabled, true);
  assert.equal(s.torchActive, false);

  // Step 2 recorded -> tilt_right (torch still OFF, zoom still locked)
  s = reduceSeriesWorkflow(s, {
    type: 'RECORD_STEP_SHOT',
    shot: 'shot-left',
    angleDeltaDeg: -12.4,
  });
  assert.equal(s.phase, 'series_tilt_right');
  assert.equal(s.shots.length, 2);
  assert.equal(s.shots[1].seriesRole, 'tilt_left');
  assert.equal(s.shots[1].torchUsed, false);
  assert.equal(s.lockedZoom, 2.4);
  assert.equal(s.torchActive, false);

  // Step 3 recorded with torch needed -> series_torch_confirm (torch STILL OFF before confirmation)
  s = reduceSeriesWorkflow(s, {
    type: 'RECORD_STEP_SHOT',
    shot: 'shot-right',
    angleDeltaDeg: 13.2,
    shouldOfferTorchAfterRight: true,
  });
  assert.equal(s.phase, 'series_torch_confirm');
  assert.equal(s.totalSteps, 4);
  assert.equal(s.torchActive, false);
  assert.equal(s.lockedZoom, 2.4);

  // User confirms step 4 -> torch switches ON once with EV protection
  s = reduceSeriesWorkflow(s, { type: 'CONFIRM_TORCH_STEP' });
  assert.equal(s.phase, 'series_torch_rot90');
  assert.equal(s.torchActive, true);
  assert.equal(s.torchEvTarget, TORCH_STEP_PROTECTED_EV);
  assert.ok(s.torchEvTarget !== null && s.torchEvTarget <= -1.0 && s.torchEvTarget >= -1.3);

  // Step 4 recorded -> extra shots possible, torch OFF, zoom stays locked
  s = reduceSeriesWorkflow(s, {
    type: 'RECORD_STEP_SHOT',
    shot: 'shot-torch',
    angleDeltaDeg: 91.0,
  });
  assert.equal(s.phase, 'series_extra');
  assert.equal(s.shots.length, 4);
  assert.equal(s.shots[3].seriesRole, 'torch_rot90');
  assert.equal(s.shots[3].torchUsed, true);
  assert.equal(s.torchActive, false);
  assert.equal(s.torchEvTarget, null);
  assert.equal(s.lockedZoom, 2.4);

  // Any number of further shots until the user finishes
  for (let i = 0; i < 6; i++) {
    s = reduceSeriesWorkflow(s, { type: 'RECORD_STEP_SHOT', shot: `extra-${i}`, angleDeltaDeg: 0 });
    assert.equal(s.phase, 'series_extra');
  }
  s = reduceSeriesWorkflow(s, { type: 'FINISH_WITH_COLLECTED' });
  assert.equal(s.phase, 'series_complete');
  assert.equal(s.lockedZoom, null);
  assert.deepEqual(
    s.shots.slice(4).map((e) => [e.seriesRole, e.seriesIndex, e.torchUsed]),
    [4, 5, 6, 7, 8, 9].map((i) => ['extra', i, false]),
  );
});

test('skip, cancel, and over-clipped LED frame always preserve Shot 1 and release torch & zoom', () => {
  let s = createInitialSeriesWorkflowState<string>();
  s = reduceSeriesWorkflow(s, { type: 'FREEZE_BASE_SHOT', shot: 'shot-base' });
  s = reduceSeriesWorkflow(s, { type: 'OFFER_SERIES_AFTER_BASE' });
  s = reduceSeriesWorkflow(s, {
    type: 'ACCEPT_SERIES',
    currentZoom: 2.1,
    autoZoomEnabled: true,
    sensorMode: 'manual_visual',
    groupId: 'grp-cancel-test',
  });

  // Skip step 2 -> advances to tilt_right without losing shot-base
  s = reduceSeriesWorkflow(s, { type: 'SKIP_CURRENT_STEP' });
  assert.equal(s.phase, 'series_tilt_right');
  assert.equal(s.shots.length, 1);
  assert.equal(s.shots[0].shot, 'shot-base');

  // Cancel mid-series -> completes with Shot 1 intact and zoom/torch released
  const cancelled = reduceSeriesWorkflow(s, { type: 'CANCEL_SERIES' });
  assert.equal(cancelled.phase, 'series_complete');
  assert.equal(cancelled.shots.length, 1);
  assert.equal(cancelled.shots[0].shot, 'shot-base');
  assert.equal(cancelled.torchActive, false);
  assert.equal(cancelled.lockedZoom, null);

  // Over-clipped LED frame is discarded cleanly while preserving ambient shots
  let led = reduceSeriesWorkflow(s, {
    type: 'RECORD_STEP_SHOT',
    shot: 'shot-right',
    angleDeltaDeg: 11.5,
    shouldOfferTorchAfterRight: true,
  });
  led = reduceSeriesWorkflow(led, { type: 'CONFIRM_TORCH_STEP' });
  assert.equal(led.torchActive, true);
  led = reduceSeriesWorkflow(led, {
    type: 'RECORD_STEP_SHOT',
    shot: 'shot-clipped-led',
    angleDeltaDeg: 88,
    ledFrameClipped: true,
  });
  assert.equal(led.phase, 'series_extra');
  assert.equal(led.torchActive, false);
  assert.equal(led.lockedZoom, 2.1);
  assert.equal(led.shots.length, 2); // base + right only, clipped LED dropped
  assert.ok(led.notice && led.notice.includes('Licht war zu stark'));
});

test('Paket 2: canSeriesAutoTrigger strictly blocks blurry, unaligned, glare, or pre-cooldown frames even when angleInTarget is true', () => {
  assert.equal(SERIES_STEP_COOLDOWN_MS, 900);

  const allReady = {
    sharpnessOk: true,
    opticalFocusOk: true,
    steadyOk: true,
    lightOk: true,
    glareBlocked: false,
    angleInTarget: true,
    seriesMatchOk: true,
    elapsedSinceStepStartMs: 950,
  };

  assert.equal(canSeriesAutoTrigger(allReady), true);

  // Angle alone MUST NEVER trigger a blurry shot
  assert.equal(canSeriesAutoTrigger({ ...allReady, sharpnessOk: false }), false);
  assert.equal(canSeriesAutoTrigger({ ...allReady, opticalFocusOk: false }), false);

  // Cooldown (< 900 ms) blocks immediate double-trigger between series steps
  assert.equal(canSeriesAutoTrigger({ ...allReady, elapsedSinceStepStartMs: 0 }), false);
  assert.equal(canSeriesAutoTrigger({ ...allReady, elapsedSinceStepStartMs: 899 }), false);
  assert.equal(canSeriesAutoTrigger({ ...allReady, elapsedSinceStepStartMs: 900 }), true);

  // Live series match guard, stillness, light, glare, and angle all strictly required
  assert.equal(canSeriesAutoTrigger({ ...allReady, seriesMatchOk: false }), false);
  assert.equal(canSeriesAutoTrigger({ ...allReady, steadyOk: false }), false);
  assert.equal(canSeriesAutoTrigger({ ...allReady, lightOk: false }), false);
  assert.equal(canSeriesAutoTrigger({ ...allReady, glareBlocked: true }), false);
  assert.equal(canSeriesAutoTrigger({ ...allReady, angleInTarget: false }), false);
});

