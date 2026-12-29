import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateCompletedSeries,
  evaluatePostFreezeHardCase,
  HARD_CASE_LIVE_STALL_MS,
  shouldOfferSeriesDuringLive,
  shouldRunTorchStep,
} from './hardCasePolicy';

test('clean normal capture does NOT escalate into hard-case series', () => {
  const res = evaluatePostFreezeHardCase({
    qualityScore: 76,
    ridgeCoverage: 0.48,
    opticalFocusOk: true,
    lightOk: true,
    backlightDetected: false,
    readablePercent: 64,
    largestCorePercent: 42,
    clippedPercent: 1,
    creasePercent: 4,
    alreadyEscalatedForFinger: false,
  });
  assert.equal(res.shouldEscalate, false);
  assert.deepEqual(res.reasons, []);
});

test('each individual v1.2 threshold and v1.1 fallback triggers hard-case escalation', () => {
  const lowReadable = evaluatePostFreezeHardCase({
    qualityScore: 70,
    ridgeCoverage: 0.5,
    opticalFocusOk: true,
    lightOk: true,
    backlightDetected: false,
    readablePercent: 44,
    largestCorePercent: 35,
    clippedPercent: 1,
    creasePercent: 3,
    alreadyEscalatedForFinger: false,
  });
  assert.equal(lowReadable.shouldEscalate, true);
  assert.ok(lowReadable.reasons.includes('low_readable'));

  const smallCore = evaluatePostFreezeHardCase({
    qualityScore: 70,
    ridgeCoverage: 0.5,
    opticalFocusOk: true,
    lightOk: true,
    backlightDetected: false,
    readablePercent: 52,
    largestCorePercent: 27,
    clippedPercent: 1,
    creasePercent: 3,
    alreadyEscalatedForFinger: false,
  });
  assert.equal(smallCore.shouldEscalate, true);
  assert.ok(smallCore.reasons.includes('small_core'));

  const glareClip = evaluatePostFreezeHardCase({
    qualityScore: 70,
    ridgeCoverage: 0.5,
    opticalFocusOk: true,
    lightOk: true,
    backlightDetected: false,
    readablePercent: 60,
    largestCorePercent: 40,
    clippedPercent: 5,
    creasePercent: 2,
    alreadyEscalatedForFinger: false,
  });
  assert.equal(glareClip.shouldEscalate, true);
  assert.ok(glareClip.reasons.includes('glare_clipping'));

  const deepCreases = evaluatePostFreezeHardCase({
    qualityScore: 70,
    ridgeCoverage: 0.5,
    opticalFocusOk: true,
    lightOk: true,
    backlightDetected: false,
    readablePercent: 60,
    largestCorePercent: 40,
    clippedPercent: 0,
    creasePercent: 15,
    alreadyEscalatedForFinger: false,
  });
  assert.equal(deepCreases.shouldEscalate, true);
  assert.ok(deepCreases.reasons.includes('deep_creases'));

  const v11Fallback = evaluatePostFreezeHardCase({
    qualityScore: 51,
    ridgeCoverage: 0.25,
    opticalFocusOk: true,
    lightOk: true,
    backlightDetected: false,
    alreadyEscalatedForFinger: false,
  });
  assert.equal(v11Fallback.shouldEscalate, true);
  assert.ok(v11Fallback.reasons.includes('low_ridge_signal'));
});

test('alreadyEscalatedForFinger or isInkpadProfile suppresses automatic escalation', () => {
  const already = evaluatePostFreezeHardCase({
    qualityScore: 30,
    ridgeCoverage: 0.1,
    opticalFocusOk: false,
    lightOk: false,
    backlightDetected: true,
    readablePercent: 18,
    largestCorePercent: 10,
    clippedPercent: 22,
    creasePercent: 30,
    alreadyEscalatedForFinger: true,
  });
  assert.equal(already.shouldEscalate, false);

  const inkpad = evaluatePostFreezeHardCase({
    qualityScore: 40,
    ridgeCoverage: 0.2,
    opticalFocusOk: true,
    lightOk: true,
    backlightDetected: false,
    readablePercent: 25,
    clippedPercent: 40,
    alreadyEscalatedForFinger: false,
    isInkpadProfile: true,
  });
  assert.equal(inkpad.shouldEscalate, false);
});

test('live stall offers series at >=3500ms on glare/ridge/dark but NOT on focus alone', () => {
  assert.equal(
    shouldOfferSeriesDuringLive({
      steadyElapsedMs: HARD_CASE_LIVE_STALL_MS,
      hasGreenLock: false,
      lastRingState: 'yellow',
      lastBlockerReason: 'glare',
      alreadyEscalatedForFinger: false,
      seriesActive: false,
    }),
    true,
  );

  assert.equal(
    shouldOfferSeriesDuringLive({
      steadyElapsedMs: 4200,
      hasGreenLock: false,
      lastRingState: 'yellow',
      lastBlockerReason: 'ridge',
      alreadyEscalatedForFinger: false,
      seriesActive: false,
    }),
    true,
  );

  assert.equal(
    shouldOfferSeriesDuringLive({
      steadyElapsedMs: 5000,
      hasGreenLock: false,
      lastRingState: 'yellow',
      lastBlockerReason: 'focus',
      alreadyEscalatedForFinger: false,
      seriesActive: false,
    }),
    false,
  );

  assert.equal(
    shouldOfferSeriesDuringLive({
      steadyElapsedMs: 3400,
      hasGreenLock: false,
      lastRingState: 'yellow',
      lastBlockerReason: 'dark',
      alreadyEscalatedForFinger: false,
      seriesActive: false,
    }),
    false,
  );
});

test('shouldRunTorchStep responds to dark room, remaining glare, low coverage, and respects torchSupported', () => {
  assert.equal(
    shouldRunTorchStep({
      combinedReadablePercent: 68,
      remainingGlarePercent: 2,
      ambientBrightnessMean: 130,
      torchSupported: true,
    }),
    false,
  );

  assert.equal(
    shouldRunTorchStep({
      combinedReadablePercent: 68,
      remainingGlarePercent: 2,
      ambientBrightnessMean: 75,
      torchSupported: true,
    }),
    true,
  );

  assert.equal(
    shouldRunTorchStep({
      combinedReadablePercent: 68,
      remainingGlarePercent: 9,
      ambientBrightnessMean: 130,
      torchSupported: true,
    }),
    true,
  );

  assert.equal(
    shouldRunTorchStep({
      combinedReadablePercent: 50,
      remainingGlarePercent: 2,
      ambientBrightnessMean: 130,
      torchSupported: true,
    }),
    true,
  );

  assert.equal(
    shouldRunTorchStep({
      combinedReadablePercent: 30,
      remainingGlarePercent: 20,
      ambientBrightnessMean: 40,
      torchSupported: false,
    }),
    false,
  );
});

test('evaluateCompletedSeries recommends alternative finger or inkpad when skin remains critically unreadable', () => {
  const bad = evaluateCompletedSeries({
    combinedReadablePercent: 24,
    remainingGlarePercent: 18,
    shotCount: 3,
  });
  assert.equal(bad.recommendAlternative, true);
  assert.ok(bad.notice && bad.notice.includes('Tuschpad'));

  const ok = evaluateCompletedSeries({
    combinedReadablePercent: 62,
    remainingGlarePercent: 4,
    shotCount: 3,
  });
  assert.equal(ok.recommendAlternative, false);
  assert.equal(ok.notice, null);
});
