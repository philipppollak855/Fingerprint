import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeRelativeOrientation,
  evaluateTargetAngle,
  mapOrientationToScreenAxes,
  normalizeAngleDeltaDeg,
  ORIENTATION_NO_DATA_TIMEOUT_MS,
  shouldFallbackToManualVisual,
  smoothOrientationSample,
} from './orientationGuide';

test('normalizeAngleDeltaDeg computes shortest signed arc across 360° wraparound', () => {
  assert.equal(normalizeAngleDeltaDeg(2, 355), 7);
  assert.equal(normalizeAngleDeltaDeg(355, 2), -7);
  assert.equal(normalizeAngleDeltaDeg(90, 0), 90);
  assert.equal(normalizeAngleDeltaDeg(270, 0), -90);
  assert.equal(normalizeAngleDeltaDeg(10, 10), 0);
});

test('evaluateTargetAngle enforces tilt_left, tilt_right, and torch_rot90 ranges including boundaries', () => {
  // tilt_left: [-18, -8]
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: -8, pitchDeltaDeg: 0, yawDeltaDeg: 0 }, 'tilt_left').inTarget,
    true,
  );
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: -18, pitchDeltaDeg: 0, yawDeltaDeg: 0 }, 'tilt_left').inTarget,
    true,
  );
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: -7.9, pitchDeltaDeg: 0, yawDeltaDeg: 0 }, 'tilt_left').inTarget,
    false,
  );
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: -18.5, pitchDeltaDeg: 0, yawDeltaDeg: 0 }, 'tilt_left').inTarget,
    false,
  );

  // tilt_right: [+8, +18]
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: 8, pitchDeltaDeg: 0, yawDeltaDeg: 0 }, 'tilt_right').inTarget,
    true,
  );
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: 18, pitchDeltaDeg: 0, yawDeltaDeg: 0 }, 'tilt_right').inTarget,
    true,
  );
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: 5, pitchDeltaDeg: 0, yawDeltaDeg: 0 }, 'tilt_right').inTarget,
    false,
  );

  // torch_rot90: |yaw| in [70, 110] in either direction
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: 0, pitchDeltaDeg: 0, yawDeltaDeg: 70 }, 'torch_rot90').inTarget,
    true,
  );
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: 0, pitchDeltaDeg: 0, yawDeltaDeg: -92 }, 'torch_rot90').inTarget,
    true,
  );
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: 0, pitchDeltaDeg: 0, yawDeltaDeg: 110 }, 'torch_rot90').inTarget,
    true,
  );
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: 0, pitchDeltaDeg: 0, yawDeltaDeg: 55 }, 'torch_rot90').inTarget,
    false,
  );
  assert.equal(
    evaluateTargetAngle({ rollDeltaDeg: 0, pitchDeltaDeg: 0, yawDeltaDeg: 125 }, 'torch_rot90').inTarget,
    false,
  );
});

test('missing or null orientation data switches cleanly to manual_visual after 1200ms', () => {
  const nullSmooth = smoothOrientationSample(null, {
    alpha: null,
    beta: null,
    gamma: null,
    timestamp: 100,
  });
  assert.equal(nullSmooth, null);

  assert.equal(
    shouldFallbackToManualVisual({
      startedAtMs: 1000,
      nowMs: 1800,
      hasValidSample: false,
    }),
    false,
  );
  assert.equal(
    shouldFallbackToManualVisual({
      startedAtMs: 1000,
      nowMs: 1000 + ORIENTATION_NO_DATA_TIMEOUT_MS,
      hasValidSample: false,
    }),
    true,
  );
  assert.equal(
    shouldFallbackToManualVisual({
      startedAtMs: 1000,
      nowMs: 5000,
      hasValidSample: true,
    }),
    false,
  );
  assert.equal(
    shouldFallbackToManualVisual({
      startedAtMs: 1000,
      nowMs: 1100,
      hasValidSample: false,
      permissionDenied: true,
    }),
    true,
  );
});

test('EMA smoothing damps noise, guards gimbal flips, and maps screen rotations (0°, 90°, 270°)', () => {
  const s0 = smoothOrientationSample(null, { alpha: 358, beta: 10, gamma: 0, timestamp: 100 })!;
  const s1 = smoothOrientationSample(s0, { alpha: 6, beta: 14, gamma: -12, timestamp: 150 }, 0.25)!;
  // Circular alpha smoothing from 358° towards 6° (+8° * 0.25 = +2° -> 0°)
  assert.equal(Math.round(s1.alpha), 0);
  assert.equal(s1.beta, 11);
  assert.equal(s1.gamma, -3);

  // Gimbal-flip guard: sudden jump >90° in gamma is rejected
  const s2 = smoothOrientationSample(s1, { alpha: 6, beta: 14, gamma: 110, timestamp: 200 }, 0.25)!;
  assert.equal(s2.gamma, s1.gamma);

  // Screen rotation axis mapping
  assert.deepEqual(mapOrientationToScreenAxes(20, -12, 0), { rollDeg: -12, pitchDeg: 20 });
  assert.deepEqual(mapOrientationToScreenAxes(20, -12, 90), { rollDeg: 20, pitchDeg: 12 });
  assert.deepEqual(mapOrientationToScreenAxes(20, -12, 270), { rollDeg: -20, pitchDeg: -12 });

  const rel90 = computeRelativeOrientation(
    { alpha: 10, beta: 5, gamma: 0, timestamp: 0 },
    { alpha: 100, beta: 17, gamma: 2, timestamp: 100 },
    90,
  );
  assert.equal(rel90.rollDeltaDeg, 12);
  assert.equal(rel90.yawDeltaDeg, 90);
});
