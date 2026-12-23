import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cycleStillnessLevel,
  loadPreferredStillnessLevel,
  savePreferredStillnessLevel,
  STILLNESS_CONFIG,
  STILLNESS_STORAGE_KEY,
} from './stillnessLevel';
import { analyzeOvalFrame } from './qualityAnalyzer';

test('stillness levels cycle through all 3 levels and enforce strict < medium < relaxed motion tolerances', () => {
  assert.equal(cycleStillnessLevel('relaxed'), 'medium');
  assert.equal(cycleStillnessLevel('medium'), 'strict');
  assert.equal(cycleStillnessLevel('strict'), 'relaxed');

  assert.ok(STILLNESS_CONFIG.relaxed.motionGreenMax > STILLNESS_CONFIG.medium.motionGreenMax);
  assert.ok(STILLNESS_CONFIG.medium.motionGreenMax > STILLNESS_CONFIG.strict.motionGreenMax);
  assert.ok(STILLNESS_CONFIG.relaxed.holdDurationMs < STILLNESS_CONFIG.strict.holdDurationMs);
});

test('loadPreferredStillnessLevel and savePreferredStillnessLevel persist and fallback cleanly', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => {
      store.set(key, val);
    },
  };

  assert.equal(loadPreferredStillnessLevel(mockStorage), 'medium');

  savePreferredStillnessLevel('relaxed', mockStorage);
  assert.equal(store.get(STILLNESS_STORAGE_KEY), 'relaxed');
  assert.equal(loadPreferredStillnessLevel(mockStorage), 'relaxed');

  savePreferredStillnessLevel('strict', mockStorage);
  assert.equal(loadPreferredStillnessLevel(mockStorage), 'strict');

  store.set(STILLNESS_STORAGE_KEY, 'invalid-value');
  assert.equal(loadPreferredStillnessLevel(mockStorage), 'medium');
});

test('analyzeOvalFrame respects chosen stillnessLevel motion tolerances', () => {
  const width = 160;
  const height = 200;
  const makeFrame = (offsetX: number) => {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const wave = Math.sin(((x + offsetX) * 2 * Math.PI) / 6.5) * 22;
        const v = Math.max(0, Math.min(255, Math.round(145 + wave)));
        const p = (y * width + x) * 4;
        rgba[p] = v;
        rgba[p + 1] = v;
        rgba[p + 2] = v;
        rgba[p + 3] = 255;
      }
    }
    return rgba;
  };

  const frameA = makeFrame(0);
  const frameB = makeFrame(1.0); // Moderate handheld micro-shift (~11–13 luma delta)

  const base = analyzeOvalFrame({
    rgba: frameA,
    width,
    height,
    prevLuma: null,
    sensitivity: 'normal',
    stillnessLevel: 'medium',
  });

  const relaxedEval = analyzeOvalFrame({
    rgba: frameB,
    width,
    height,
    prevLuma: base.lumaFrame,
    sensitivity: 'normal',
    stillnessLevel: 'relaxed',
  });
  const strictEval = analyzeOvalFrame({
    rgba: frameB,
    width,
    height,
    prevLuma: base.lumaFrame,
    sensitivity: 'normal',
    stillnessLevel: 'strict',
  });

  assert.ok(
    relaxedEval.motionDelta > STILLNESS_CONFIG.strict.motionGreenMax &&
      relaxedEval.motionDelta < STILLNESS_CONFIG.relaxed.motionGreenMax,
    `Expected moderate motion delta between strict and relaxed thresholds, got ${relaxedEval.motionDelta.toFixed(2)}`,
  );
  assert.equal(relaxedEval.steadyOk, true);
  assert.equal(strictEval.steadyOk, false);
});
