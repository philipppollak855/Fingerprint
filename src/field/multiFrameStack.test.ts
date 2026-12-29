import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeExposureCompensationTarget,
  computeNextAdaptiveEv,
  isExposureCompensationCompatible,
  isSpecularGlarePixel,
  pickSharpestSingleFrame,
  stackAlignedFrames,
} from './multiFrameStack';

function makeRidgeFrame(
  w: number,
  h: number,
  shiftX: number,
  shiftY: number,
  noiseSeed: number,
  noiseAmp: number,
  glareBox?: { x0: number; x1: number; y0: number; y1: number },
  brightnessScale = 1,
  ridgeAmp = 8.0,
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  let seed = noiseSeed >>> 0;
  const cx = w * 0.5 + shiftX;
  const cy = h * 0.5 + shiftY;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = (((seed >>> 20) & 0xff) / 255 - 0.5) * 2 * noiseAmp;
      const rDist = Math.hypot((x - cx) * 1.1, (y - cy) * 0.9);
      const ridge = Math.sin((rDist * 2 * Math.PI) / 6.2) * ridgeAmp;
      const p = (y * w + x) * 4;

      if (
        glareBox &&
        x >= glareBox.x0 &&
        x <= glareBox.x1 &&
        y >= glareBox.y0 &&
        y <= glareBox.y1
      ) {
        buf[p] = 255;
        buf[p + 1] = 254;
        buf[p + 2] = 253;
        buf[p + 3] = 255;
      } else {
        buf[p] = Math.max(0, Math.min(255, Math.round((186 + ridge * 0.5 + noise) * brightnessScale)));
        buf[p + 1] = Math.max(0, Math.min(255, Math.round((142 + ridge + noise) * brightnessScale)));
        buf[p + 2] = Math.max(0, Math.min(255, Math.round((126 + ridge + noise) * brightnessScale)));
        buf[p + 3] = 255;
      }
    }
  }
  return buf;
}

test('computeExposureCompensationTarget defaults to -0.7 EV in Senior mode, checks exposureMode, and snaps safely', () => {
  assert.equal(
    computeExposureCompensationTarget({
      seniorSkinMode: true,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.1,
    }),
    -0.7,
  );
  assert.equal(
    computeExposureCompensationTarget({
      seniorSkinMode: false,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.25,
    }),
    0,
  );
  // Respects user override and clamps/snaps cleanly
  assert.equal(
    computeExposureCompensationTarget({
      seniorSkinMode: true,
      userEvOffset: -1.4,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.33,
    }),
    -1.34,
  );
  assert.equal(
    computeExposureCompensationTarget({
      seniorSkinMode: true,
      userEvOffset: -5.0,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.5,
    }),
    -2.0,
  );
  // Returns null if camera only allows manual exposureMode (W3C Image Capture compatibility)
  assert.equal(isExposureCompensationCompatible(['manual']), false);
  assert.equal(isExposureCompensationCompatible(['continuous', 'manual']), true);
  assert.equal(
    computeExposureCompensationTarget({
      seniorSkinMode: true,
      capMin: -2.0,
      capMax: 2.0,
      exposureModes: ['manual'],
    }),
    null,
  );
  // Returns null if camera does not expose EV bounds
  assert.equal(
    computeExposureCompensationTarget({
      seniorSkinMode: true,
    }),
    null,
  );
});

test('Paket 3: computeNextAdaptiveEv quantizes safely without overshooting or stalling across step sizes (0.1, 0.33, 0.5, 1.0)', () => {
  // Fine 0.1 EV hardware step: -0.7 -> -1.0 -> -1.3 -> null (limit)
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: -0.7,
      targetFloor: -1.3,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.1,
    }),
    { nextEv: -1.0, reachedLimit: false },
  );
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: -1.0,
      targetFloor: -1.3,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.1,
    }),
    { nextEv: -1.3, reachedLimit: true },
  );
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: -1.3,
      targetFloor: -1.3,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.1,
    }),
    { nextEv: null, reachedLimit: true },
  );

  // Coarse 0.5 EV step: -0.5 -> -1.0 (limit reached; MUST NOT overshoot past -1.3 to -1.5!)
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: -0.5,
      targetFloor: -1.3,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.5,
    }),
    { nextEv: -1.0, reachedLimit: true },
  );
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: -1.0,
      targetFloor: -1.3,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.5,
    }),
    { nextEv: null, reachedLimit: true },
  );

  // Very coarse 1.0 EV step: 0.0 -> -1.0 (clean single step, stops cleanly without stalling or overshooting to -2.0)
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: 0.0,
      targetFloor: -1.3,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 1.0,
    }),
    { nextEv: -1.0, reachedLimit: true },
  );
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: -1.0,
      targetFloor: -1.3,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 1.0,
    }),
    { nextEv: null, reachedLimit: true },
  );

  // Fractional 0.33 EV step: -0.68 -> -1.01 (stops before -1.34 overshoot)
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: -0.68,
      targetFloor: -1.3,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.33,
    }),
    { nextEv: -1.01, reachedLimit: true },
  );

  // Respects tighter hardware capMin (e.g. -1.0) and manual-only exposureMode
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: -0.75,
      targetFloor: -1.3,
      capMin: -1.0,
      capMax: 1.0,
      capStep: 0.25,
    }),
    { nextEv: -1.0, reachedLimit: true },
  );
  assert.deepEqual(
    computeNextAdaptiveEv({
      currentEv: -0.7,
      targetFloor: -1.3,
      capMin: -2.0,
      capMax: 2.0,
      capStep: 0.1,
      exposureModes: ['manual'],
    }),
    { nextEv: null, reachedLimit: true },
  );
});

test('isSpecularGlarePixel preserves warm reddish skin (R=253, G=160, B=150) while catching white glare', () => {
  assert.equal(isSpecularGlarePixel(253, 160, 150), false);
  assert.equal(isSpecularGlarePixel(255, 175, 158), false);
  assert.equal(isSpecularGlarePixel(252, 250, 248), true);
  assert.equal(isSpecularGlarePixel(245, 244, 243), true);
  assert.equal(isSpecularGlarePixel(220, 250, 210), true);
});

test('stackAlignedFrames aligns handheld tremor shifts, cuts sensor noise >2.5x, and masks moving specular glare', () => {
  const w = 140;
  const h = 160;
  const cleanGroundTruth = makeRidgeFrame(w, h, 0, 0, 1, 0);

  const shifts = [
    { dx: 0, dy: 0 },
    { dx: 3, dy: -2 },
    { dx: -4, dy: 2 },
    { dx: 2, dy: 3 },
    { dx: -2, dy: -3 },
    { dx: 1, dy: -1 },
  ];

  const frames = shifts.map((s, idx) =>
    makeRidgeFrame(
      w,
      h,
      s.dx,
      s.dy,
      1001 + idx * 777,
      16,
      idx === 1 || idx === 3
        ? { x0: 55 + s.dx, x1: 85 + s.dx, y0: 65 + s.dy, y1: 95 + s.dy }
        : undefined,
      // Mild inter-frame AE brightness drift (±7%)
      idx === 2 ? 1.07 : idx === 4 ? 0.94 : 1.0,
    ),
  );

  const stacked = stackAlignedFrames(frames, w, h, {
    maxShiftPx: 8,
    maxResidualMad: 18,
    minSharpnessRetention: 0.7,
  });
  assert.equal(stacked.usedFrames, 6);
  assert.equal(stacked.rejectedFrames, 0);
  assert.ok(
    stacked.glareMaskedPixels > 400,
    `Expected glare pixels to be masked across burst, got ${stacked.glareMaskedPixels}`,
  );

  const refShift = shifts[stacked.referenceIndex];
  for (let i = 0; i < shifts.length; i++) {
    const expectedDx = shifts[i].dx - refShift.dx;
    const expectedDy = shifts[i].dy - refShift.dy;
    assert.ok(
      Math.abs(stacked.shifts[i].dx - expectedDx) <= 1 &&
        Math.abs(stacked.shifts[i].dy - expectedDy) <= 1,
      `Frame ${i}: expected shift (${expectedDx},${expectedDy}), got (${stacked.shifts[i].dx},${stacked.shifts[i].dy})`,
    );
  }

  const refTruth = makeRidgeFrame(w, h, refShift.dx, refShift.dy, 1, 0);
  const singleFrame = frames[stacked.referenceIndex];
  let singleMse = 0;
  let stackedMse = 0;
  let count = 0;
  for (let y = 30; y < h - 30; y++) {
    for (let x = 30; x < w - 30; x++) {
      const gIdx = (y * w + x) * 4 + 1;
      const gt = refTruth[gIdx];
      singleMse += (singleFrame[gIdx] - gt) ** 2;
      stackedMse += (stacked.rgba[gIdx] - gt) ** 2;
      count++;
    }
  }
  singleMse /= count;
  stackedMse /= count;

  assert.ok(
    singleMse / Math.max(0.01, stackedMse) > 2.5,
    `Expected stacked noise MSE (${stackedMse.toFixed(2)}) to be >2.5x lower than single frame (${singleMse.toFixed(2)})`,
  );

  const centerG = stacked.rgba[(80 * w + 70) * 4 + 1];
  assert.ok(centerG < 200, `Expected glare patch to be healed by stacking, got G=${centerG}`);
  assert.ok(cleanGroundTruth.length === stacked.rgba.length);
});

test('stackAlignedFrames avoids blurry frame as reference and rejects shaken outlier frames via residual SAD', () => {
  const w = 120;
  const h = 140;
  // Frame 0 is completely blurry/flat (ridgeAmp=0.5), frames 1..3 are sharp, frame 4 is a shaken outlier (rotated/wrong pattern)
  const blurryFrame = makeRidgeFrame(w, h, 0, 0, 11, 2, undefined, 1.0, 0.5);
  const sharp1 = makeRidgeFrame(w, h, 0, 0, 22, 4, undefined, 1.0, 10.0);
  const sharp2 = makeRidgeFrame(w, h, 2, -1, 33, 4, undefined, 1.0, 10.0);
  const sharp3 = makeRidgeFrame(w, h, -1, 2, 44, 4, undefined, 1.0, 10.0);
  const outlier = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const stripe = (x + y * 2) % 14 < 7 ? 215 : 85;
      outlier[p] = stripe;
      outlier[p + 1] = stripe;
      outlier[p + 2] = stripe;
      outlier[p + 3] = 255;
    }
  }

  const res = stackAlignedFrames([blurryFrame, sharp1, sharp2, sharp3, outlier], w, h, {
    maxShiftPx: 6,
    maxResidualMad: 6,
    minSharpnessRetention: 0.8,
  });

  // Reference must be one of the sharp frames (1, 2, or 3), NOT the blurry frame 0!
  assert.ok(
    res.referenceIndex >= 1 && res.referenceIndex <= 3,
    `Expected sharp frame as reference, got index ${res.referenceIndex}`,
  );
  // Shaken outlier frame must be rejected
  assert.ok(
    res.rejectedFrames >= 1,
    `Expected at least 1 shaken outlier frame rejected, got ${res.rejectedFrames} (SADs: ${res.residualSads.join(', ')})`,
  );
  assert.ok(res.usedFrames >= 3 && res.usedFrames <= 4);
});

test('stackAlignedFrames rejects 8px and 29px shifted frames under default strict gates and returns pixel-identical reference with zero border seams', () => {
  const w = 180;
  const h = 220;
  // Build a crisp finger-like frame with sharp 5.6px ridges + distinct finger contour edge
  const buildFingerFrame = (dx: number, dy: number, brightnessDelta = 0): Uint8ClampedArray => {
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        const fx = x - dx;
        const fy = y - dy;
        const nx = (fx - w * 0.5) / (w * 0.34);
        const ny = (fy - h * 0.55) / (h * 0.42);
        const inside = nx * nx + ny * ny <= 1.0;
        if (!inside) {
          buf[p] = 18;
          buf[p + 1] = 18;
          buf[p + 2] = 20;
          buf[p + 3] = 255;
        } else {
          const dist = Math.hypot(fx - w * 0.5, fy - h * 0.55);
          const ridge = Math.sin((dist * 2 * Math.PI) / 5.6) * 14;
          buf[p] = Math.max(0, Math.min(255, Math.round(188 + brightnessDelta + ridge * 0.6)));
          buf[p + 1] = Math.max(0, Math.min(255, Math.round(150 + brightnessDelta + ridge)));
          buf[p + 2] = Math.max(0, Math.min(255, Math.round(132 + brightnessDelta + ridge)));
          buf[p + 3] = 255;
        }
      }
    }
    return buf;
  };

  const ref = buildFingerFrame(0, 0, 0);
  const shifted8 = buildFingerFrame(8, -8, 12); // reproduces the exact y=height-8 / x=8 seam risk
  const shifted29 = buildFingerFrame(29, 4, -10); // reproduces the ~29px ghost contour shift

  const res = stackAlignedFrames([ref, shifted8, shifted29], w, h);

  assert.equal(
    res.usedFrames,
    1,
    `Expected strictly 1 frame used when secondary frames shifted 8px/29px, got ${res.usedFrames}`,
  );
  assert.equal(res.rejectedFrames, 2);
  const chosenRef = [ref, shifted8, shifted29][res.referenceIndex];
  assert.deepEqual(
    res.rgba,
    chosenRef,
    'Output must be pixel-identical to the unmodified reference frame with zero ghosting or 8px border seams',
  );

  // Verify pickSharpestSingleFrame selects the sharp frame unmodified without blending
  const blurry = makeRidgeFrame(w, h, 0, 0, 5, 1, undefined, 1.0, 0.5);
  const picked = pickSharpestSingleFrame([blurry, ref], w, h);
  assert.equal(picked.referenceIndex, 1);
  assert.deepEqual(picked.rgba, ref);
});
