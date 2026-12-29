import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateFrozenShot,
  measureNativeFocusSharpness,
  updateHoldTimer,
} from './freezeVerify';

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

test('measureNativeFocusSharpness clearly separates crisp 1:1 skin ridges from defocused blur', () => {
  const width = 180;
  const height = 180;
  const sharpRgba = new Uint8ClampedArray(width * height * 4);

  // Crisp 1:1 native-pixel fingerprint ridges with subtle curved-finger shading
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const shading = ((x - width / 2) / width) * 28;
      const ridge = Math.sin((x * 2 * Math.PI) / 14 + Math.sin(y * 0.04) * 1.4) * 14;
      const v = Math.max(0, Math.min(255, Math.round(150 + shading + ridge)));
      const p = (y * width + x) * 4;
      sharpRgba[p] = Math.min(255, v + 22);
      sharpRgba[p + 1] = v;
      sharpRgba[p + 2] = Math.max(0, v - 10);
      sharpRgba[p + 3] = 255;
    }
  }

  // Apply realistic 2-pass box defocus blur (radius 6px) simulating out-of-focus camera shot
  const blurOnce = (src: Uint8ClampedArray, r: number) => {
    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let cnt = 0;
        for (let dy = -r; dy <= r; dy++) {
          const yy = Math.max(0, Math.min(height - 1, y + dy));
          for (let dx = -r; dx <= r; dx++) {
            const xx = Math.max(0, Math.min(width - 1, x + dx));
            const p = (yy * width + xx) * 4;
            sr += src[p];
            sg += src[p + 1];
            sb += src[p + 2];
            cnt++;
          }
        }
        const dp = (y * width + x) * 4;
        out[dp] = Math.round(sr / cnt);
        out[dp + 1] = Math.round(sg / cnt);
        out[dp + 2] = Math.round(sb / cnt);
        out[dp + 3] = 255;
      }
    }
    return out;
  };
  const blurryRgba = blurOnce(blurOnce(sharpRgba, 4), 4);

  const sharpScore = measureNativeFocusSharpness(sharpRgba, width, height);
  const blurryScore = measureNativeFocusSharpness(blurryRgba, width, height);

  assert.ok(sharpScore >= 45, `Expected crisp 1:1 ridge score >= 45, got ${sharpScore}`);
  assert.ok(blurryScore < 18, `Expected defocused blurry score < 18, got ${blurryScore}`);
});

test('evaluateFrozenShot strictly rejects blurry auto-shots and triggers autofocus return to camera', () => {
  const sharpAuto = evaluateFrozenShot({
    sharpnessOk: true,
    lightOk: true,
    sharpnessScore: 76,
    ridgeCoverage: 0.34,
    previewQualityLevel: 'good',
    nativeSharpnessScore: 52,
    manualTrigger: false,
    sensitivity: 'normal',
  });
  assert.equal(sharpAuto.accepted, true);
  assert.equal(sharpAuto.shouldRefocus, false);

  // Downscaled thumbnail looked borderline OK, but 1:1 native pixel focus is clearly blurred -> MUST reject!
  const blurryNativeAuto = evaluateFrozenShot({
    sharpnessOk: true,
    lightOk: true,
    sharpnessScore: 52,
    ridgeCoverage: 0.25,
    previewQualityLevel: 'fair',
    nativeSharpnessScore: 14,
    manualTrigger: false,
    sensitivity: 'normal',
  });
  assert.equal(blurryNativeAuto.accepted, false);
  assert.equal(blurryNativeAuto.shouldRefocus, true);

  // Poor preview quality -> MUST reject on auto-freeze!
  const poorPreviewAuto = evaluateFrozenShot({
    sharpnessOk: true,
    lightOk: true,
    sharpnessScore: 48,
    ridgeCoverage: 0.24,
    previewQualityLevel: 'poor',
    nativeSharpnessScore: 40,
    manualTrigger: false,
    sensitivity: 'normal',
  });
  assert.equal(poorPreviewAuto.accepted, false);
  assert.equal(poorPreviewAuto.shouldRefocus, true);

  // Low ridge coverage -> MUST reject on auto-freeze!
  const lowCoverageAuto = evaluateFrozenShot({
    sharpnessOk: true,
    lightOk: true,
    sharpnessScore: 48,
    ridgeCoverage: 0.14,
    previewQualityLevel: 'fair',
    nativeSharpnessScore: 40,
    manualTrigger: false,
    sensitivity: 'normal',
  });
  assert.equal(lowCoverageAuto.accepted, false);
  assert.equal(lowCoverageAuto.shouldRefocus, true);

  // Manual shutter press always lets the operator review while marking isCrisp honestly
  const manualSoft = evaluateFrozenShot({
    sharpnessOk: false,
    lightOk: true,
    sharpnessScore: 31,
    nativeSharpnessScore: 12,
    manualTrigger: true,
    sensitivity: 'normal',
  });
  assert.equal(manualSoft.accepted, true);
  assert.equal(manualSoft.isCrisp, false);

  // Blown-out specular glare -> MUST reject on auto-freeze with clear glare guidance!
  const glareAuto = evaluateFrozenShot({
    sharpnessOk: true,
    lightOk: false,
    sharpnessScore: 68,
    ridgeCoverage: 0.3,
    previewQualityLevel: 'fair',
    nativeSharpnessScore: 45,
    highlightClippingDetected: true,
    manualTrigger: false,
    sensitivity: 'normal',
  });
  assert.equal(glareAuto.accepted, false);
  assert.equal(glareAuto.shouldRefocus, true);
  assert.ok(glareAuto.feedbackText.includes('Spiegelung'));
});
