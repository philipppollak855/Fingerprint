import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateSeriesFrameMatch,
  extractSeriesReferenceGeometry,
  resolveSeriesGuidanceLine,
  SERIES_REJECT_FEEDBACK,
  verifySeriesShotCompatibility,
} from './seriesMatchGuard';

const W = 220;
const H = 280;

interface FingerTestOpts {
  scale?: number;
  shiftX?: number;
  shiftY?: number;
  rotDeg?: number;
  differentPattern?: boolean;
  glareRight?: boolean;
}

function makeFingerRgba(opts: FingerTestOpts = {}): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(W * H * 4);
  const cx = W * 0.5;
  const cy = H * 0.5;
  const scale = opts.scale ?? 1.0;
  const shiftX = opts.shiftX ?? 0;
  const shiftY = opts.shiftY ?? 0;
  const rad = ((opts.rotDeg ?? 0) * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = (x - cx - shiftX) / scale;
      const dy = (y - cy - shiftY) / scale;
      const fx = cx + dx * cosR + dy * sinR;
      const fy = cy - dx * sinR + dy * cosR;

      const nx = (fx - cx) / (W * 0.25);
      const ny = (fy - cy) / (H * 0.34);
      const p = (y * W + x) * 4;

      if (nx * nx + ny * ny > 1.0) {
        // Dark neutral background
        rgba[p] = 28;
        rgba[p + 1] = 28;
        rgba[p + 2] = 32;
        rgba[p + 3] = 255;
        continue;
      }

      let wave = 0;
      if (opts.differentPattern) {
        const p1 = ((fx * 0.72 - fy * 0.69) / 13.0) * Math.PI * 2;
        const p2 = ((fx * 0.69 + fy * 0.72) / 13.0) * Math.PI * 2;
        wave = Math.sin(p1) * Math.cos(p2);
      } else {
        const r = Math.hypot((fx - (cx - 4)) * 1.06, (fy - (cy + 5)) * 0.92);
        const swirl = Math.atan2(fy - (cy + 5), fx - (cx - 4)) * 0.5;
        wave = Math.sin(((r + Math.sin(fx * 0.03) * 1.3) / 7.2) * Math.PI * 2 + swirl);
      }

      const inGlare = opts.glareRight && nx > 0.28 && nx < 0.78 && Math.abs(ny) < 0.5;
      if (inGlare) {
        rgba[p] = 254;
        rgba[p + 1] = 254;
        rgba[p + 2] = 254;
      } else {
        rgba[p] = Math.max(35, Math.min(235, Math.round(192 - wave * 14)));
        rgba[p + 1] = Math.max(35, Math.min(235, Math.round(144 - wave * 24)));
        rgba[p + 2] = Math.max(35, Math.min(235, Math.round(126 - wave * 22)));
      }
      rgba[p + 3] = 255;
    }
  }
  return rgba;
}

test('Paket 6: live series match guard detects too-close (1.35x), rotated (25°), and off-center (>15%) mismatches', () => {
  const baseRgba = makeFingerRgba();
  const baseGeo = extractSeriesReferenceGeometry(baseRgba, W, H, 7.2);
  assert.equal(baseGeo.valid, true);
  assert.ok(baseGeo.contourPoints.length >= 28);

  // Case 1: 1.35x larger scale -> too_close_for_series
  const closerGeo = extractSeriesReferenceGeometry(makeFingerRgba({ scale: 1.35 }), W, H, 9.7);
  const closeMatch = evaluateSeriesFrameMatch(baseGeo, closerGeo, 'tilt_left');
  assert.equal(closeMatch.matchOk, false);
  assert.equal(closeMatch.blocker, 'too_close_for_series');
  assert.ok(closeMatch.scaleRatio > 1.18);

  // Case 2: 25° rotation during tilt_left -> rotated_for_series
  const rotGeo = extractSeriesReferenceGeometry(makeFingerRgba({ rotDeg: 25 }), W, H, 7.2);
  const rotMatch = evaluateSeriesFrameMatch(baseGeo, rotGeo, 'tilt_left');
  assert.equal(rotMatch.matchOk, false);
  assert.equal(rotMatch.blocker, 'rotated_for_series');
  assert.ok(rotMatch.axisDeltaDeg > 15);

  // Case 3: >15% off-center shift -> off_center_for_series
  const shiftGeo = extractSeriesReferenceGeometry(makeFingerRgba({ shiftX: 40, shiftY: 16 }), W, H, 7.2);
  const shiftMatch = evaluateSeriesFrameMatch(baseGeo, shiftGeo, 'tilt_right');
  assert.equal(shiftMatch.matchOk, false);
  assert.equal(shiftMatch.blocker, 'off_center_for_series');
  assert.ok(shiftMatch.centerDelta > 0.12);
});

test('Paket 6: matched tilted frame passes live match + instant post-shutter compatibility check (< 150 ms)', () => {
  const baseRgba = makeFingerRgba();
  const candRgba = makeFingerRgba({
    scale: 1.04,
    shiftX: 5,
    shiftY: -4,
    rotDeg: 4,
    glareRight: true,
  });

  const baseGeo = extractSeriesReferenceGeometry(baseRgba, W, H, 7.2);
  const candGeo = extractSeriesReferenceGeometry(candRgba, W, H, 7.5);
  const liveMatch = evaluateSeriesFrameMatch(baseGeo, candGeo, 'tilt_left');
  assert.equal(liveMatch.matchOk, true, `Expected matched tilted frame to pass live match, got ${JSON.stringify(liveMatch)}`);

  const t0 = performance.now();
  const postCheck = verifySeriesShotCompatibility({
    baseRgba,
    baseWidth: W,
    baseHeight: H,
    candidateRgba: candRgba,
    candidateWidth: W,
    candidateHeight: H,
    baseGeometry: baseGeo,
    candidateGeometry: candGeo,
    role: 'tilt_left',
    sharpnessOk: true,
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(postCheck.compatible, true, `Expected post-shutter compatibility pass, got ${JSON.stringify(postCheck)}`);
  assert.equal(postCheck.reason, 'ok');
  assert.equal(postCheck.feedbackText, null);
  assert.ok(elapsedMs < 150, `Expected post-shutter check < 150 ms, took ${elapsedMs.toFixed(1)} ms`);
});

test('Paket 6: incompatible post-shutter frames (unsharp, 1.45x scale, foreign pattern) are rejected cleanly with feedback', () => {
  const baseRgba = makeFingerRgba();
  const baseGeo = extractSeriesReferenceGeometry(baseRgba, W, H, 7.2);

  // 1. Unsharp shot rejected immediately
  const unsharp = verifySeriesShotCompatibility({
    baseRgba,
    baseWidth: W,
    baseHeight: H,
    candidateRgba: baseRgba,
    candidateWidth: W,
    candidateHeight: H,
    baseGeometry: baseGeo,
    role: 'tilt_left',
    sharpnessOk: false,
  });
  assert.equal(unsharp.compatible, false);
  assert.equal(unsharp.reason, 'not_sharp');
  assert.equal(unsharp.feedbackText, SERIES_REJECT_FEEDBACK);

  // 2. Scale 1.45x mismatch rejected
  const bigRgba = makeFingerRgba({ scale: 1.45 });
  const bigRes = verifySeriesShotCompatibility({
    baseRgba,
    baseWidth: W,
    baseHeight: H,
    candidateRgba: bigRgba,
    candidateWidth: W,
    candidateHeight: H,
    baseGeometry: baseGeo,
    role: 'tilt_right',
    sharpnessOk: true,
  });
  assert.equal(bigRes.compatible, false);
  assert.equal(bigRes.reason, 'geometry_mismatch');
  assert.equal(bigRes.feedbackText, SERIES_REJECT_FEEDBACK);

  // 3. Completely unrelated ridge pattern rejected by quick NCC gate
  const foreignRgba = makeFingerRgba({ differentPattern: true });
  const t0 = performance.now();
  const foreignRes = verifySeriesShotCompatibility({
    baseRgba,
    baseWidth: W,
    baseHeight: H,
    candidateRgba: foreignRgba,
    candidateWidth: W,
    candidateHeight: H,
    baseGeometry: baseGeo,
    role: 'tilt_left',
    sharpnessOk: true,
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(foreignRes.compatible, false);
  assert.equal(foreignRes.reason, 'low_correlation');
  assert.equal(foreignRes.feedbackText, SERIES_REJECT_FEEDBACK);
  assert.ok(elapsedMs < 150, `Expected foreign post-shutter rejection < 150 ms, took ${elapsedMs.toFixed(1)} ms`);
});

test('Paket 6: resolveSeriesGuidanceLine enforces strict 7-level priority order', () => {
  const base = {
    isSeriesStep: true,
    role: 'tilt_left' as const,
    lightOk: true,
    glareDetected: false,
    tooDark: false,
    sharpnessOk: true,
    opticalFocusOk: true,
    matchResult: {
      matchOk: true,
      scaleRatio: 1,
      centerDelta: 0.02,
      axisDeltaDeg: 2,
      blocker: null,
      hint: null,
    },
    angleInTarget: true,
    steadyOk: true,
    autoTriggerEnabled: true,
  };

  // Level 1: Glare overrides everything
  assert.equal(
    resolveSeriesGuidanceLine({
      ...base,
      glareDetected: true,
      sharpnessOk: false,
      angleInTarget: false,
      steadyOk: false,
    }),
    'Glanz erkannt – Finger leicht drehen',
  );

  // Level 2: Sharpness overrides scale/angle/stillness
  assert.equal(
    resolveSeriesGuidanceLine({
      ...base,
      sharpnessOk: false,
      matchResult: { ...base.matchResult, matchOk: false, blocker: 'too_close_for_series' },
      angleInTarget: false,
    }),
    'Unscharf – Abstand kurz anpassen',
  );

  // Level 3: Scale overrides angle & stillness
  assert.equal(
    resolveSeriesGuidanceLine({
      ...base,
      matchResult: { ...base.matchResult, matchOk: false, blocker: 'too_close_for_series' },
      angleInTarget: false,
      steadyOk: false,
    }),
    'Etwas weiter weg halten',
  );

  // Level 4: Position / Rotation overrides tilt angle
  assert.equal(
    resolveSeriesGuidanceLine({
      ...base,
      matchResult: { ...base.matchResult, matchOk: false, blocker: 'off_center_for_series' },
      angleInTarget: false,
    }),
    'Kuppe in die Kontur legen',
  );

  // Level 5: Tilt angle overrides stillness
  assert.equal(
    resolveSeriesGuidanceLine({
      ...base,
      angleInTarget: false,
      steadyOk: false,
    }),
    'Handy leicht nach links kippen',
  );

  // Level 6: Stillness before ready
  assert.equal(
    resolveSeriesGuidanceLine({
      ...base,
      steadyOk: false,
    }),
    'Hand ruhig halten',
  );

  // Level 7: Ready
  assert.equal(resolveSeriesGuidanceLine(base), 'Perfekt – wird aufgenommen…');
});
