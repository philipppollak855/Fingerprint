import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFallbackEllipseContour,
  extractSeriesReferenceGeometry,
  evaluateSeriesFrameMatch,
  evaluateRelativeViewChange,
  resolveSeriesGuidanceLine,
  verifySeriesShotCompatibility,
  angularAxisDiffDeg,
  shortestDirectedAngleDiffDeg,
  type SeriesReferenceGeometry,
} from './seriesMatchGuard.ts';

function createSyntheticFingerRgba(opts: {
  width?: number;
  height?: number;
  cxNorm?: number;
  cyNorm?: number;
  rxNorm?: number;
  ryNorm?: number;
  angleDeg?: number;
  ridgePeriodPx?: number;
  lumaBiasDelta?: number;
  glareXNorm?: number;
  glareYNorm?: number;
  glareRadiusNorm?: number;
  bgLuma?: number;
} = {}): { rgba: Uint8ClampedArray; width: number; height: number } {
  const width = opts.width ?? 160;
  const height = opts.height ?? 200;
  const cx = (opts.cxNorm ?? 0.5) * width;
  const cy = (opts.cyNorm ?? 0.54) * height;
  const rx = (opts.rxNorm ?? 0.28) * width;
  const ry = (opts.ryNorm ?? 0.36) * height;
  const rad = ((opts.angleDeg ?? 0) * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const ridgePeriod = opts.ridgePeriodPx ?? 5.5;
  const lumaBiasDelta = opts.lumaBiasDelta ?? 0;
  const bgLuma = opts.bgLuma ?? 26;

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const dx = x - cx;
      const dy = y - cy;
      // Rotate into finger-local coords (lx across, ly along downward)
      const lx = dx * cosA + dy * sinA;
      const ly = -dx * sinA + dy * cosA;
      const normDist = (lx / rx) ** 2 + (ly / ry) ** 2;

      if (normDist <= 1.0) {
        const ridge = Math.sin((lx * 0.85 + ly * 0.35) * ((2 * Math.PI) / ridgePeriod)) * 18;
        const shading = (lx / Math.max(1, rx)) * lumaBiasDelta;
        let r = 196 + ridge + shading;
        let g = 152 + ridge + shading;
        let b = 128 + ridge + shading;

        if (opts.glareXNorm !== undefined) {
          const gx = opts.glareXNorm * width;
          const gy = (opts.glareYNorm ?? 0.48) * height;
          const gr = (opts.glareRadiusNorm ?? 0.08) * width;
          if (Math.hypot(x - gx, y - gy) <= gr) {
            r = 252;
            g = 250;
            b = 248;
          }
        }

        rgba[p] = Math.max(0, Math.min(255, Math.round(r)));
        rgba[p + 1] = Math.max(0, Math.min(255, Math.round(g)));
        rgba[p + 2] = Math.max(0, Math.min(255, Math.round(b)));
        rgba[p + 3] = 255;
      } else {
        rgba[p] = bgLuma;
        rgba[p + 1] = bgLuma;
        rgba[p + 2] = bgLuma;
        rgba[p + 3] = 255;
      }
    }
  }
  return { rgba, width, height };
}

function makeGeo(overrides: Partial<SeriesReferenceGeometry> = {}): SeriesReferenceGeometry {
  return {
    fingerWidthNorm: 0.56,
    medianLagPx: 5.5,
    centerX: 0.5,
    centerY: 0.52,
    axisAngleDeg: 0,
    directedAxisDeg: 0,
    directedAxisConfident: true,
    leftRightLumaBias: 0,
    glareCenterX: null,
    contourPoints: buildFallbackEllipseContour(),
    usedFallbackContour: false,
    areaFraction: 0.35,
    meanTextureEnergy: 12,
    valid: true,
    ...overrides,
  };
}

describe('seriesMatchGuard: fallback contour & geometry extraction', () => {
  it('buildFallbackEllipseContour always returns 32 normalized points inside [0..1]', () => {
    const pts = buildFallbackEllipseContour();
    assert.equal(pts.length, 32);
    for (const pt of pts) {
      assert.ok(pt.x >= 0 && pt.x <= 1, `x out of bounds: ${pt.x}`);
      assert.ok(pt.y >= 0 && pt.y <= 1, `y out of bounds: ${pt.y}`);
    }
  });

  it('extractSeriesReferenceGeometry returns non-empty fallback contour even on completely flat/blank frame', () => {
    const blank = new Uint8ClampedArray(120 * 160 * 4);
    for (let i = 0; i < blank.length; i += 4) {
      blank[i] = 20;
      blank[i + 1] = 20;
      blank[i + 2] = 20;
      blank[i + 3] = 255;
    }
    const geo = extractSeriesReferenceGeometry(blank, 120, 160);
    assert.equal(geo.valid, false);
    assert.equal(geo.usedFallbackContour, true);
    assert.ok(geo.contourPoints.length >= 24, 'Fallback contour must never be empty');
    assert.ok(geo.meanTextureEnergy < 1.2);
  });

  it('extractSeriesReferenceGeometry measures illumination L/R bias and glare centroid inside fingertip pad', () => {
    const base = createSyntheticFingerRgba({ lumaBiasDelta: -18, glareXNorm: 0.42 });
    const tilted = createSyntheticFingerRgba({ lumaBiasDelta: 18, glareXNorm: 0.58 });
    const geoBase = extractSeriesReferenceGeometry(base.rgba, base.width, base.height, 5.5);
    const geoTilted = extractSeriesReferenceGeometry(tilted.rgba, tilted.width, tilted.height, 5.5);

    assert.equal(geoBase.valid, true);
    assert.equal(geoTilted.valid, true);
    assert.ok(geoBase.contourPoints.length >= 24);
    assert.ok(
      Math.abs(geoTilted.leftRightLumaBias - geoBase.leftRightLumaBias) >= 6.5,
      `Expected L/R luma bias shift >= 6.5, got base=${geoBase.leftRightLumaBias}, tilted=${geoTilted.leftRightLumaBias}`,
    );
    assert.ok(geoBase.glareCenterX !== null && geoTilted.glareCenterX !== null);
    assert.ok(
      Math.abs(geoTilted.glareCenterX! - geoBase.glareCenterX!) >= 0.08,
      `Expected glareCenterX shift >= 0.08, got ${geoBase.glareCenterX} -> ${geoTilted.glareCenterX}`,
    );
  });
});

describe('seriesMatchGuard: realistic freehand parallax tolerances', () => {
  it('accepts natural freehand tilt parallax (scale 0.80 & 1.28, centerDelta 0.18, axisDelta 20°)', () => {
    const ref = makeGeo();
    const smaller = makeGeo({
      fingerWidthNorm: 0.56 * 0.8,
      medianLagPx: 5.5 * 0.8,
      centerX: 0.62,
      centerY: 0.65, // hypot(0.12, 0.13) ≈ 0.177 <= 0.22
      axisAngleDeg: 20,
    });
    const larger = makeGeo({
      fingerWidthNorm: 0.56 * 1.28,
      medianLagPx: 5.5 * 1.28,
      centerX: 0.38,
      centerY: 0.4,
      axisAngleDeg: -20,
    });

    const mSmall = evaluateSeriesFrameMatch(ref, smaller, 'tilt_left');
    const mLarge = evaluateSeriesFrameMatch(ref, larger, 'tilt_right');
    assert.equal(mSmall.matchOk, true, `Expected 0.80× to pass: ${JSON.stringify(mSmall)}`);
    assert.equal(mLarge.matchOk, true, `Expected 1.28× to pass: ${JSON.stringify(mLarge)}`);
  });

  it('flags severe distance, offset, or rotation mismatch with specific German hints', () => {
    const ref = makeGeo();

    const tooClose = evaluateSeriesFrameMatch(
      ref,
      makeGeo({ fingerWidthNorm: 0.56 * 1.5, medianLagPx: 5.5 * 1.5 }),
      'tilt_left',
    );
    assert.equal(tooClose.matchOk, false);
    assert.equal(tooClose.blocker, 'too_close_for_series');
    assert.ok(tooClose.hint?.includes('weiter weg'));

    const tooFar = evaluateSeriesFrameMatch(
      ref,
      makeGeo({ fingerWidthNorm: 0.56 * 0.65, medianLagPx: 5.5 * 0.65 }),
      'tilt_left',
    );
    assert.equal(tooFar.matchOk, false);
    assert.equal(tooFar.blocker, 'too_far_for_series');
    assert.ok(tooFar.hint?.includes('näher ran'));

    const offCenter = evaluateSeriesFrameMatch(
      ref,
      makeGeo({ centerX: 0.78, centerY: 0.52 }),
      'tilt_left',
    );
    assert.equal(offCenter.matchOk, false);
    assert.equal(offCenter.blocker, 'off_center_for_series');
    assert.ok(offCenter.hint?.includes('Ziel-Umriss'));

    const rotated = evaluateSeriesFrameMatch(ref, makeGeo({ axisAngleDeg: 32 }), 'tilt_left');
    assert.equal(rotated.matchOk, false);
    assert.equal(rotated.blocker, 'rotated_for_series');
    assert.ok(rotated.hint?.includes('ausrichten'));
  });

  it('never false-negative blocks when live or reference silhouette is briefly uncertain', () => {
    const ref = makeGeo();
    const uncertainLive = makeGeo({ valid: false, fingerWidthNorm: 0, areaFraction: 0 });
    const res = evaluateSeriesFrameMatch(ref, uncertainLive, 'tilt_left');
    assert.equal(res.matchOk, true);
    assert.equal(res.blocker, null);
  });
});

describe('seriesMatchGuard: non-destructive post-shutter compatibility', () => {
  it('accepts sharp tilted shot with shifted glare and moderate scale change (no 128x160 NCC false reject)', () => {
    const shot1 = createSyntheticFingerRgba({
      rxNorm: 0.28,
      ryNorm: 0.36,
      lumaBiasDelta: -15,
      glareXNorm: 0.42,
      ridgePeriodPx: 5.5,
    });
    const shot2 = createSyntheticFingerRgba({
      cxNorm: 0.56,
      cyNorm: 0.51,
      rxNorm: 0.31,
      ryNorm: 0.38,
      angleDeg: 10,
      lumaBiasDelta: 15,
      glareXNorm: 0.6,
      ridgePeriodPx: 5.9,
    });

    const res = verifySeriesShotCompatibility({
      baseRgba: shot1.rgba,
      baseWidth: shot1.width,
      baseHeight: shot1.height,
      candidateRgba: shot2.rgba,
      candidateWidth: shot2.width,
      candidateHeight: shot2.height,
      role: 'tilt_left',
      sharpnessOk: true,
      opticalFocusOk: true,
      manualTrigger: false,
      baseMedianLagPx: 5.5,
      candidateMedianLagPx: 5.9,
    });
    assert.equal(res.compatible, true);
    assert.equal(res.reason, 'ok');
  });

  it('ALWAYS accepts manual shutter shots even when unsharp or out of scale corridor', () => {
    const shot1 = createSyntheticFingerRgba({ rxNorm: 0.26 });
    const shot2 = createSyntheticFingerRgba({ rxNorm: 0.42 }); // ~1.6× scale
    const res = verifySeriesShotCompatibility({
      baseRgba: shot1.rgba,
      baseWidth: shot1.width,
      baseHeight: shot1.height,
      candidateRgba: shot2.rgba,
      candidateWidth: shot2.width,
      candidateHeight: shot2.height,
      role: 'tilt_left',
      sharpnessOk: false,
      opticalFocusOk: false,
      manualTrigger: true,
    });
    assert.equal(res.compatible, true);
    assert.equal(res.reason, 'ok');
    assert.ok(res.warningHint !== null, 'Manual shutter may attach non-blocking warningHint');
  });

  it('rejects auto-triggered shots ONLY when completely unsharp or completely empty', () => {
    const shot1 = createSyntheticFingerRgba();
    const unsharpRes = verifySeriesShotCompatibility({
      baseRgba: shot1.rgba,
      baseWidth: shot1.width,
      baseHeight: shot1.height,
      candidateRgba: shot1.rgba,
      candidateWidth: shot1.width,
      candidateHeight: shot1.height,
      role: 'tilt_left',
      sharpnessOk: false,
      opticalFocusOk: false,
      manualTrigger: false,
    });
    assert.equal(unsharpRes.compatible, false);
    assert.equal(unsharpRes.reason, 'not_sharp');

    const blank = new Uint8ClampedArray(shot1.width * shot1.height * 4);
    for (let i = 0; i < blank.length; i += 4) {
      blank[i] = 18;
      blank[i + 1] = 18;
      blank[i + 2] = 18;
      blank[i + 3] = 255;
    }
    const emptyRes = verifySeriesShotCompatibility({
      baseRgba: shot1.rgba,
      baseWidth: shot1.width,
      baseHeight: shot1.height,
      candidateRgba: blank,
      candidateWidth: shot1.width,
      candidateHeight: shot1.height,
      role: 'tilt_left',
      sharpnessOk: true,
      opticalFocusOk: true,
      manualTrigger: false,
    });
    assert.equal(emptyRes.compatible, false);
    assert.equal(emptyRes.reason, 'empty_frame');
  });
});

describe('seriesMatchGuard: relative view-change detection (camera OR finger movement)', () => {
  it('angle helpers compute shortest directed and undirected deltas accurately', () => {
    assert.equal(angularAxisDiffDeg(10, -10), 20);
    assert.equal(angularAxisDiffDeg(-85, 85), 10);
    assert.equal(shortestDirectedAngleDiffDeg(90, 0), 90);
    assert.equal(shortestDirectedAngleDiffDeg(-170, 170), 20);
  });

  it('tilt_left/right succeeds when phone stays still (gyro 0°) and finger tilts (glare cleared, luma bias, or glare shift)', () => {
    const ref = makeGeo({ leftRightLumaBias: -2, glareCenterX: -0.1 });

    // A) Glare cleared >= 0.25
    const byGlareClear = evaluateRelativeViewChange({
      role: 'tilt_left',
      ref,
      live: makeGeo({ leftRightLumaBias: -2, glareCenterX: -0.1 }),
      gyroRollDeltaDeg: 0,
      gyroYawDeltaDeg: 0,
      gyroAvailable: true,
      glareClearedRatio: 0.35,
    });
    assert.equal(byGlareClear.viewChangeOk, true);
    assert.equal(byGlareClear.fingerTiltedOk, true);
    assert.equal(byGlareClear.viewChangeProgress, 1);

    // B) L/R luma bias shift >= 6.5
    const byLumaBias = evaluateRelativeViewChange({
      role: 'tilt_right',
      ref,
      live: makeGeo({ leftRightLumaBias: 6.0, glareCenterX: -0.1 }), // delta = 8.0
      gyroRollDeltaDeg: 0,
      gyroYawDeltaDeg: 0,
      gyroAvailable: true,
      glareClearedRatio: 0,
    });
    assert.equal(byLumaBias.viewChangeOk, true);
    assert.equal(byLumaBias.fingerTiltedOk, true);

    // C) Glare centroid shift >= 0.08
    const byGlareShift = evaluateRelativeViewChange({
      role: 'tilt_left',
      ref,
      live: makeGeo({ leftRightLumaBias: -2, glareCenterX: 0.02 }), // delta = 0.12
      gyroRollDeltaDeg: 0,
      gyroYawDeltaDeg: 0,
      gyroAvailable: true,
      glareClearedRatio: 0,
    });
    assert.equal(byGlareShift.viewChangeOk, true);
    assert.equal(byGlareShift.fingerTiltedOk, true);
  });

  it('tilt_left duplicate guard blocks when BOTH phone (0°) and finger lighting/glare are unchanged', () => {
    const ref = makeGeo({ leftRightLumaBias: 1.5, glareCenterX: 0.05 });
    const same = makeGeo({ leftRightLumaBias: 2.0, glareCenterX: 0.06 });
    const res = evaluateRelativeViewChange({
      role: 'tilt_left',
      ref,
      live: same,
      gyroRollDeltaDeg: 1.2,
      gyroYawDeltaDeg: 0,
      gyroAvailable: true,
      glareClearedRatio: 0.05,
    });
    assert.equal(res.viewChangeOk, false);
    assert.equal(res.cameraTiltedOk, false);
    assert.equal(res.fingerTiltedOk, false);
    assert.equal(res.hint, 'Handy oder Finger leicht nach links kippen');
  });

  it('torch_rot90 succeeds when phone stays still (gyro 0°) and finger rotates 88° in image', () => {
    const ref = makeGeo({ axisAngleDeg: 0, directedAxisDeg: 0, directedAxisConfident: true });
    const rotatedFinger = makeGeo({
      axisAngleDeg: 88,
      directedAxisDeg: 88,
      directedAxisConfident: true,
    });
    const res = evaluateRelativeViewChange({
      role: 'torch_rot90',
      ref,
      live: rotatedFinger,
      gyroRollDeltaDeg: 0,
      gyroYawDeltaDeg: 0,
      gyroAvailable: true,
      glareClearedRatio: 0,
    });
    assert.equal(res.viewChangeOk, true);
    assert.equal(res.coRotatedWarning, false);
    assert.equal(res.visualRotDeltaDeg, 88);
  });

  it('torch_rot90 co-rotation guard catches phone+finger rotating together (gyro 90°, visual 5°)', () => {
    const ref = makeGeo({ axisAngleDeg: 0, directedAxisDeg: 0, directedAxisConfident: true });
    const unrotatedFinger = makeGeo({
      axisAngleDeg: 5,
      directedAxisDeg: 5,
      directedAxisConfident: true,
    });
    const res = evaluateRelativeViewChange({
      role: 'torch_rot90',
      ref,
      live: unrotatedFinger,
      gyroRollDeltaDeg: 0,
      gyroYawDeltaDeg: 90,
      gyroAvailable: true,
      glareClearedRatio: 0,
    });
    assert.equal(res.viewChangeOk, false);
    assert.equal(res.coRotatedWarning, true);
    assert.equal(res.hint, 'Handy gegen den Finger um 90° drehen');
  });
});

describe('seriesMatchGuard: 7-level guidance priority & calm camera-or-finger copy', () => {
  it('follows priority order and uses camera-or-finger copy for series steps', () => {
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
      angleInTarget: false,
      coRotatedWarning: false,
      steadyOk: true,
      autoTriggerEnabled: true,
    };

    assert.equal(resolveSeriesGuidanceLine(base), 'Handy oder Finger leicht nach links kippen');
    assert.equal(
      resolveSeriesGuidanceLine({ ...base, role: 'tilt_right' }),
      'Handy oder Finger leicht nach rechts kippen',
    );
    assert.equal(
      resolveSeriesGuidanceLine({ ...base, role: 'torch_rot90' }),
      'Handy oder Finger ca. 90° in den Umriss drehen',
    );
    assert.equal(
      resolveSeriesGuidanceLine({ ...base, role: 'torch_rot90', coRotatedWarning: true }),
      'Handy gegen den Finger um 90° drehen',
    );
    assert.equal(
      resolveSeriesGuidanceLine({ ...base, angleInTarget: true, steadyOk: false }),
      'Hand ruhig halten',
    );
    assert.equal(
      resolveSeriesGuidanceLine({ ...base, angleInTarget: true, steadyOk: true }),
      'Perfekt – wird aufgenommen…',
    );
    assert.equal(
      resolveSeriesGuidanceLine({
        ...base,
        angleInTarget: true,
        steadyOk: true,
        autoTriggerEnabled: false,
      }),
      'Perfekt – jetzt auslösen',
    );
  });
});
