import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fitRgbaToCanvas,
  affineMap,
  composeMaps,
  twoPointPrior,
  antialiasRgba,
  fuseFingerprintSeries,
  renderSourceOwnerOverlayRgba,
  type FusionInputFrame,
} from './multiViewFusion';

const W = 180;
const H = 220;

interface SyntheticRidgeOptions {
  shiftX?: number;
  shiftY?: number;
  rotDeg?: number;
  invertPolarity?: boolean;
  glareRect?: { x0: number; x1: number; y0: number; y1: number };
  flatRect?: { x0: number; x1: number; y0: number; y1: number };
  differentPattern?: boolean;
}

/**
 * Generates a realistic curved synthetic fingertip skin photograph (YCbCr warm skin tone
 * + clear periodic papillary ridge whorls/arches with λ ≈ 7.2 px) so alignment, glare closing,
 * 90° LED rotation, polarity inversion, foreign rejection, and shared blind zones can be
 * tested deterministically in pure Node.js.
 */
function generateSyntheticFingerRgba(
  opts: SyntheticRidgeOptions = {},
  [width, height]: [number, number] = [W, H],
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const shiftX = opts.shiftX ?? 0;
  const shiftY = opts.shiftY ?? 0;
  const rad = ((opts.rotDeg ?? 0) * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const sign = opts.invertPolarity ? -1 : 1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Map screen pixel back to canonical finger coordinates
      const dx = x - cx - shiftX;
      const dy = y - cy - shiftY;
      const fx = cx + dx * cosR + dy * sinR;
      const fy = cy - dx * sinR + dy * cosR;

      const nx = (fx - cx) / (width * 0.36);
      const ny = (fy - cy) / (height * 0.42);
      const dist2 = nx * nx + ny * ny;

      const p = (y * width + x) * 4;
      if (dist2 > 1.05) {
        // Soft dark glove/background outside fingertip
        rgba[p] = 34;
        rgba[p + 1] = 34;
        rgba[p + 2] = 36;
        rgba[p + 3] = 255;
        continue;
      }

      // Check flat unreadable zone (zero ridge amplitude)
      const inFlat =
        opts.flatRect &&
        x >= opts.flatRect.x0 &&
        x <= opts.flatRect.x1 &&
        y >= opts.flatRect.y0 &&
        y <= opts.flatRect.y1;

      let ridgeWave = 0;
      if (!inFlat) {
        if (opts.differentPattern) {
          // Completely unrelated diagonal grid / foreign finger pattern
          const p1 = ((fx * 0.72 - fy * 0.69) / 11.5) * Math.PI * 2;
          const p2 = ((fx * 0.69 + fy * 0.72) / 11.5) * Math.PI * 2;
          ridgeWave = Math.sin(p1) * Math.cos(p2);
        } else {
          // Distinct curved whorl/loop papillary ridge field with unique spatial phase
          const r = Math.hypot((fx - (cx - 6)) * 1.05, (fy - (cy + 8)) * 0.92);
          const swirl = Math.atan2(fy - (cy + 8), fx - (cx - 6)) * 0.55;
          const warp = Math.sin(fx * 0.035) * 1.4 + Math.cos(fy * 0.028) * 1.2;
          const phase = ((r + warp) / 7.2) * Math.PI * 2 + swirl;
          ridgeWave = Math.sin(phase) * sign;
        }
      }

      // Warm realistic skin tone with subtle ridge contrast on Green/Blue channels
      const amp = inFlat ? 0 : 24;
      const rVal = Math.max(40, Math.min(235, Math.round(188 - ridgeWave * (amp * 0.55))));
      const gVal = Math.max(40, Math.min(235, Math.round(142 - ridgeWave * amp)));
      const bVal = Math.max(40, Math.min(235, Math.round(124 - ridgeWave * (amp * 0.95))));

      // Apply blown-out specular glare stripe if requested
      const inGlare =
        opts.glareRect &&
        x >= opts.glareRect.x0 &&
        x <= opts.glareRect.x1 &&
        y >= opts.glareRect.y0 &&
        y <= opts.glareRect.y1;

      if (inGlare) {
        rgba[p] = 254;
        rgba[p + 1] = 254;
        rgba[p + 2] = 254;
        rgba[p + 3] = 255;
      } else {
        rgba[p] = rVal;
        rgba[p + 1] = gVal;
        rgba[p + 2] = bVal;
        rgba[p + 3] = 255;
      }
    }
  }
  return rgba;
}

const FIXED_MASK = { cx: 0.5, cy: 0.5, rx: 0.34, ry: 0.40, angleDeg: 0 };

test('1. Glare gap closed: left-glare and right-glare shifted shots fuse into higher readability & lower residual glare', () => {
  const frameLeftGlare: FusionInputFrame = {
    photoId: 'p-base',
    rgba: generateSyntheticFingerRgba({
      glareRect: { x0: 36, x1: 86, y0: 42, y1: 178 },
    }),
    width: W,
    height: H,
    seriesRole: 'base',
    seriesIndex: 0,
    angleDeltaDeg: 0,
  };

  const frameRightGlare: FusionInputFrame = {
    photoId: 'p-right',
    rgba: generateSyntheticFingerRgba({
      shiftX: 4,
      shiftY: -3,
      glareRect: { x0: 94, x1: 146, y0: 42, y1: 178 },
    }),
    width: W,
    height: H,
    seriesRole: 'tilt_right',
    seriesIndex: 1,
    angleDeltaDeg: 12,
  };

  const fused = fuseFingerprintSeries([frameLeftGlare, frameRightGlare], {
    explicitMask: FIXED_MASK,
    suppressCreases: false,
  });

  const movingReport = fused.members.find((m) => m.photoId === 'p-right');
  assert.equal(movingReport?.status, 'aligned');
  assert.ok(
    fused.fusedReadablePercent > fused.bestSingleReadablePercent + 10,
    `Expected fused readable (${fused.fusedReadablePercent}%) to significantly beat best single (${fused.bestSingleReadablePercent}%)`,
  );
  assert.ok(
    fused.residualClippedPercent < 6,
    `Expected residual glare to drop near 0%, got ${fused.residualClippedPercent}%`,
  );

  // Source owner overlay renders valid RGBA buffer
  const overlay = renderSourceOwnerOverlayRgba(fused);
  assert.equal(overlay.length, W * H * 4);
});

test('2. 90° LED rotation: torch_rot90 shot rotated by 90° aligns cleanly and contributes', () => {
  const baseFrame: FusionInputFrame = {
    photoId: 'p-base',
    rgba: generateSyntheticFingerRgba({
      glareRect: { x0: 42, x1: 92, y0: 48, y1: 172 },
    }),
    width: W,
    height: H,
    seriesRole: 'base',
    seriesIndex: 0,
    angleDeltaDeg: 0,
  };

  // Rotated 90° with clean ridges covering the base glare zone
  const rot90Frame: FusionInputFrame = {
    photoId: 'p-torch',
    rgba: generateSyntheticFingerRgba({
      rotDeg: 90,
      shiftX: 2,
      shiftY: -2,
    }),
    width: W,
    height: H,
    seriesRole: 'torch_rot90',
    seriesIndex: 1,
    angleDeltaDeg: 90,
    torchUsed: true,
  };

  const fused = fuseFingerprintSeries([baseFrame, rot90Frame], {
    explicitMask: FIXED_MASK,
    suppressCreases: false,
  });

  const torchMember = fused.members.find((m) => m.photoId === 'p-torch');
  assert.equal(
    torchMember?.status,
    'aligned',
    `Expected 90° LED frame to align, got ${JSON.stringify(torchMember)}`,
  );
  assert.ok(
    Math.abs(Math.abs(torchMember!.estimatedRotationDeg) - 90) <= 6,
    `Expected estimated rotation near ±90°, got ${torchMember!.estimatedRotationDeg}°`,
  );
  assert.ok(
    fused.fusedReadablePercent > fused.bestSingleReadablePercent - 5,
    `Expected clean fusion without degrading readability (${fused.fusedReadablePercent}% vs ${fused.bestSingleReadablePercent}%)`,
  );
});

test('3. Polarity inversion: inverted-contrast oblique lighting detects polarityInverted=true without canceling ridges', () => {
  const baseFrame: FusionInputFrame = {
    photoId: 'p-base',
    rgba: generateSyntheticFingerRgba({
      glareRect: { x0: 46, x1: 72, y0: 55, y1: 165 },
    }),
    width: W,
    height: H,
    seriesRole: 'base',
    seriesIndex: 0,
  };

  const invertedFrame: FusionInputFrame = {
    photoId: 'p-inv',
    rgba: generateSyntheticFingerRgba({
      invertPolarity: true,
      glareRect: { x0: 112, x1: 146, y0: 50, y1: 170 },
      shiftX: 3,
      shiftY: 2,
    }),
    width: W,
    height: H,
    seriesRole: 'tilt_left',
    seriesIndex: 1,
    angleDeltaDeg: -12,
  };

  const fused = fuseFingerprintSeries([baseFrame, invertedFrame], {
    explicitMask: FIXED_MASK,
    suppressCreases: false,
  });

  const invMember = fused.members.find((m) => m.photoId === 'p-inv');
  assert.equal(invMember?.status, 'aligned');
  assert.equal(invMember?.polarityInverted, true);
  assert.ok(
    fused.fusedReadablePercent >= 70,
    `Expected strong fused readability after polarity inversion, got ${fused.fusedReadablePercent}%`,
  );
});

test('4. Foreign/shaken frame rejected: unrelated pattern is excluded via alignment quality gate', () => {
  const baseFrame: FusionInputFrame = {
    photoId: 'p-base',
    rgba: generateSyntheticFingerRgba(),
    width: W,
    height: H,
    seriesRole: 'base',
    seriesIndex: 0,
  };

  const foreignFrame: FusionInputFrame = {
    photoId: 'p-foreign',
    rgba: generateSyntheticFingerRgba({ differentPattern: true }),
    width: W,
    height: H,
    seriesRole: 'tilt_right',
    seriesIndex: 1,
    angleDeltaDeg: 14,
  };

  const fused = fuseFingerprintSeries([baseFrame, foreignFrame], {
    explicitMask: FIXED_MASK,
    suppressCreases: false,
  });

  const foreignMember = fused.members.find((m) => m.photoId === 'p-foreign');
  assert.equal(
    foreignMember?.status,
    'excluded_alignment',
    `Expected foreign frame to be excluded_alignment, got ${JSON.stringify(foreignMember)}`,
  );
  assert.equal(foreignMember?.contributedAreaPercent, 0);
});

test('5. Shared blind zone stays empty: blown-out zone present in ALL shots stays preGaborConfidence===0 and residualUnreadableMask===1', () => {
  const sharedGlare = { x0: 76, x1: 108, y0: 90, y1: 130 };
  const f1: FusionInputFrame = {
    photoId: 'p-1',
    rgba: generateSyntheticFingerRgba({ glareRect: sharedGlare }),
    width: W,
    height: H,
    seriesRole: 'base',
    seriesIndex: 0,
  };
  const f2: FusionInputFrame = {
    photoId: 'p-2',
    rgba: generateSyntheticFingerRgba({ glareRect: sharedGlare }),
    width: W,
    height: H,
    seriesRole: 'tilt_left',
    seriesIndex: 1,
    angleDeltaDeg: -11,
  };

  const fused = fuseFingerprintSeries([f1, f2], {
    explicitMask: FIXED_MASK,
    suppressCreases: false,
  });

  // Check interior of the shared blind zone (with 3px margin from border)
  let checked = 0;
  for (let y = sharedGlare.y0 + 3; y <= sharedGlare.y1 - 3; y++) {
    for (let x = sharedGlare.x0 + 3; x <= sharedGlare.x1 - 3; x++) {
      const idx = y * W + x;
      assert.equal(fused.preGaborConfidence[idx], 0);
      assert.equal(fused.residualUnreadableMask[idx], 1);
      assert.equal(fused.field.response[idx], 0);
      assert.equal(fused.sourceOwnerMap[idx], 255);
      checked++;
    }
  }
  assert.ok(checked > 200);
});

test('6. Single-frame fallback: 1 input frame returns clean anchor result without error', () => {
  const single: FusionInputFrame = {
    photoId: 'p-solo',
    rgba: generateSyntheticFingerRgba(),
    width: W,
    height: H,
    seriesRole: 'base',
    seriesIndex: 0,
  };

  const res = fuseFingerprintSeries([single], {
    explicitMask: FIXED_MASK,
    suppressCreases: false,
  });

  assert.equal(res.anchorPhotoId, 'p-solo');
  assert.equal(res.members.length, 1);
  assert.equal(res.members[0].status, 'anchor');
  assert.equal(res.readableGainPercent, 0);
  assert.ok(res.fusedReadablePercent >= 70);
});

test('7. Paket 4: geometric pre-alignment fuses frames with 30° rotation and 1.5x scale difference', () => {
  const geoW = 240;
  const geoH = 300;
  const makeScaledRotatedFinger = (opts: {
    scale: number;
    rotDeg: number;
    glareSide?: 'left' | 'right';
  }): Uint8ClampedArray => {
    const rgba = new Uint8ClampedArray(geoW * geoH * 4);
    const cx = geoW * 0.5;
    const cy = geoH * 0.5;
    const rad = (opts.rotDeg * Math.PI) / 180;
    const cosR = Math.cos(rad);
    const sinR = Math.sin(rad);

    for (let y = 0; y < geoH; y++) {
      for (let x = 0; x < geoW; x++) {
        // Screen pixel (x,y) -> canonical upright fingertip coordinates (fx, fy)
        const dx = (x - cx) / opts.scale;
        const dy = (y - cy) / opts.scale;
        const fx = cx + dx * cosR + dy * sinR;
        const fy = cy - dx * sinR + dy * cosR;

        const nx = (fx - cx) / (geoW * 0.27);
        const ny = (fy - cy) / (geoH * 0.34);
        const p = (y * geoW + x) * 4;

        if (nx * nx + ny * ny > 1.0) {
          rgba[p] = 28;
          rgba[p + 1] = 28;
          rgba[p + 2] = 32;
          rgba[p + 3] = 255;
          continue;
        }

        const r = Math.hypot((fx - (cx - 5)) * 1.05, (fy - (cy + 6)) * 0.92);
        const swirl = Math.atan2(fy - (cy + 6), fx - (cx - 5)) * 0.55;
        const warp = Math.sin(fx * 0.032) * 1.4 + Math.cos(fy * 0.026) * 1.2;
        const wave = Math.sin(((r + warp) / 7.0) * Math.PI * 2 + swirl);

        const inLeftGlare = opts.glareSide === 'left' && nx >= -0.82 && nx <= -0.15 && Math.abs(ny) < 0.72;
        const inRightGlare = opts.glareSide === 'right' && nx >= 0.15 && nx <= 0.82 && Math.abs(ny) < 0.72;

        if (inLeftGlare || inRightGlare) {
          rgba[p] = 254;
          rgba[p + 1] = 254;
          rgba[p + 2] = 254;
        } else {
          rgba[p] = Math.max(40, Math.min(235, Math.round(190 - wave * 14)));
          rgba[p + 1] = Math.max(40, Math.min(235, Math.round(142 - wave * 24)));
          rgba[p + 2] = Math.max(40, Math.min(235, Math.round(124 - wave * 22)));
        }
        rgba[p + 3] = 255;
      }
    }
    return rgba;
  };

  // Frame 1: scale 0.76, upright (0°), left glare; Frame 2: scale 1.14 (1.5x larger!), rotated +30°, right glare
  const f1: FusionInputFrame = {
    photoId: 'p-geo-1',
    rgba: makeScaledRotatedFinger({ scale: 0.76, rotDeg: 0, glareSide: 'left' }),
    width: geoW,
    height: geoH,
    seriesRole: 'base',
    seriesIndex: 0,
    angleDeltaDeg: 0,
  };
  const f2: FusionInputFrame = {
    photoId: 'p-geo-2',
    rgba: makeScaledRotatedFinger({ scale: 1.14, rotDeg: 30, glareSide: 'right' }),
    width: geoW,
    height: geoH,
    seriesRole: 'tilt_right',
    seriesIndex: 1,
    angleDeltaDeg: 14,
  };

  const fused = fuseFingerprintSeries([f1, f2], {
    suppressCreases: false,
  });

  const moving = fused.members.find((m) => m.status !== 'anchor');
  assert.equal(
    moving?.status,
    'aligned',
    `Expected 30° rotated + 1.5x scaled frame to align via geometric pre-alignment seed, got ${JSON.stringify(moving)}`,
  );
  assert.equal(fused.fusionFallbackUsed, false);
  assert.ok(fused.fusedAdditionalCount >= 1);
  assert.ok(
    fused.fusedReadablePercent >= fused.bestSingleReadablePercent,
    `Expected non-degraded readability (${fused.fusedReadablePercent}% >= ${fused.bestSingleReadablePercent}%)`,
  );
});

test('8. Paket 4: hard non-degradation guarantee falls back 1:1 to best single shot when no extra view aligns (readableGainPercent === 0, never negative)', () => {
  const baseFrame: FusionInputFrame = {
    photoId: 'p-best',
    rgba: generateSyntheticFingerRgba({
      glareRect: { x0: 45, x1: 68, y0: 65, y1: 145 },
    }),
    width: W,
    height: H,
    seriesRole: 'base',
    seriesIndex: 0,
  };

  const incompatibleFrame: FusionInputFrame = {
    photoId: 'p-bad',
    rgba: generateSyntheticFingerRgba({ differentPattern: true }),
    width: W,
    height: H,
    seriesRole: 'tilt_left',
    seriesIndex: 1,
  };

  const fused = fuseFingerprintSeries([baseFrame, incompatibleFrame], {
    explicitMask: FIXED_MASK,
    suppressCreases: false,
  });

  assert.equal(fused.fusionFallbackUsed, true);
  assert.equal(fused.fusedAdditionalCount, 0);
  assert.equal(fused.readableGainPercent, 0);
  assert.equal(fused.fusedReadablePercent, fused.bestSingleReadablePercent);
  assert.equal(fused.field.diagnostics.readablePercent, fused.bestSingleReadablePercent);
});


const threeFrames = (moved: SyntheticRidgeOptions, extra: Partial<FusionInputFrame> = {}) =>
  [{}, moved].map((opts, i) => ({
    photoId: `p${i}`,
    rgba: generateSyntheticFingerRgba(opts),
    width: W,
    height: H,
    seriesRole: i === 0 ? ('base' as const) : ('tilt_left' as const),
    ...(i === 1 ? extra : {}),
  }));

function zoomRgba(src: Uint8ClampedArray, s: number, dx: number, dy: number) {
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sx = Math.round((x - W / 2 - dx) / s + W / 2);
      const sy = Math.round((y - H / 2 - dy) / s + H / 2);
      const p = (y * W + x) * 4;
      if (sx < 0 || sy < 0 || sx >= W || sy >= H) out.set([34, 34, 36, 255], p);
      else out.set(src.subarray((sy * W + sx) * 4, (sy * W + sx) * 4 + 4), p);
    }
  }
  return out;
}

test('independent photo with other distance and offset is found by the wide search', () => {
  const [base, second] = threeFrames({});
  const result = fuseFingerprintSeries(
    [base, { ...second, rgba: zoomRgba(second.rgba, 1.25, 40, 30) }],
    { explicitMask: FIXED_MASK, suppressCreases: false },
  );
  assert.ok(result.members.every((m) => m.status === 'anchor' || m.status === 'aligned'));
  assert.ok(result.members.every((m) => m.alignmentNcc > 0.6));
});

test('foreign finger is rejected and cannot be forced in without a plausible alignment', () => {
  const foreign = { differentPattern: true, shiftX: 30, rotDeg: 20 };
  for (const forceIncluded of [false, true]) {
    const result = fuseFingerprintSeries(threeFrames(foreign, { forceIncluded }), {
      suppressCreases: false,
    });
    assert.equal(result.members[1].status, 'excluded_alignment');
  }
});

test('frames with another aspect ratio are padded, not stretched', () => {
  const [base] = threeFrames({});
  const wideW = H;
  const wide = fitRgbaToCanvas(base.rgba, W, H, wideW, H);
  const result = fuseFingerprintSeries(
    [base, { photoId: 'p1', rgba: wide, width: wideW, height: H, seriesRole: 'tilt_left' }],
    { suppressCreases: false },
  );
  assert.equal(result.members[1].status === 'excluded_alignment', false);
  assert.ok(Math.abs(result.members[1].estimatedScale - 1) < 0.35);
  assert.equal(result.width * result.height, result.sourceOwnerMap.length);
});

/** Curved distortion as caused by tilting the finger: no shift, rotation or scale undoes it */
function bendRgba(src: Uint8ClampedArray) {
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sx = Math.round(x + 28 * ((y - H / 2) / (H / 2)) ** 2 - 9);
      const sy = Math.round(y + 24 * ((x - W / 2) / (W / 2)) ** 2 - 8);
      const p = (y * W + x) * 4;
      if (sx < 0 || sy < 0 || sx >= W || sy >= H) out.set([34, 34, 36, 255], p);
      else out.set(src.subarray((sy * W + sx) * 4, (sy * W + sx) * 4 + 4), p);
    }
  }
  return out;
}

test('a bent view of the same finger is fused through the elastic warp', () => {
  const [base, second] = threeFrames({});
  const result = fuseFingerprintSeries([base, { ...second, rgba: bendRgba(base.rgba) }], {
    suppressCreases: false,
  });
  assert.equal(result.members[1].status, 'aligned');
  assert.equal(result.members[1].elasticWarp, true);
  assert.ok(result.members[1].alignmentNcc > 0.6);
});

test('chained maps lead through the intermediate frame and drop pixels outside it', () => {
  const size = 20;
  const shift = (tx: number, ty: number) => affineMap({ a: 1, b: 0, c: 0, d: 1, tx, ty }, size, size);
  const chained = composeMaps(shift(5.25, 0), shift(2, 3), size, size);
  const i = 4 * size + 6;
  assert.equal(chained.mapX[i], 13.25);
  assert.equal(chained.mapY[i], 7);
  assert.equal(chained.mapX[4 * size + 18], -1);
});

test('views are chained: a shot without any overlap with the anchor joins through the shot in between', () => {
  const size: [number, number] = [360, 260];
  const [width, height] = size;
  /** The same finger with ridges readable only between the columns x0 and x1 */
  const view = (x0: number, x1: number) => {
    const rgba = generateSyntheticFingerRgba({ flatRect: { x0: 0, x1: x0 - 1, y0: 0, y1: height } }, size);
    const rest = generateSyntheticFingerRgba({ flatRect: { x0: x1, x1: width, y0: 0, y1: height } }, size);
    for (let y = 0; y < height; y++) {
      const row = y * width * 4;
      rgba.set(rest.subarray(row + x1 * 4, row + width * 4), row + x1 * 4);
    }
    return rgba;
  };
  const frame = (photoId: string, rgba: Uint8ClampedArray, seriesIndex: number): FusionInputFrame => ({
    photoId,
    rgba,
    width,
    height,
    seriesRole: seriesIndex === 0 ? 'base' : 'extra',
    seriesIndex,
    angleDeltaDeg: 0,
  });
  const result = fuseFingerprintSeries(
    [
      frame('anchor', view(0, 195), 0),
      frame('middle', view(140, 240), 1),
      frame('far', view(200, width), 2),
      frame('foreign', generateSyntheticFingerRgba({ differentPattern: true }, size), 3),
    ],
    { explicitMask: { cx: 0.5, cy: 0.5, rx: 0.34, ry: 0.4, angleDeg: 0 } },
  );

  assert.deepEqual(
    result.members.map((m) => m.status),
    ['anchor', 'aligned', 'aligned', 'excluded_alignment'],
  );
  // The far view fills pixels although the anchor shows no ridges there
  assert.ok(result.members[2].contributedAreaPercent > 0);
  assert.equal(result.members[3].contributedAreaPercent, 0);
});

test('series of any length: every usable extra shot is fused and unusable ones are dropped', () => {
  const frame = (seriesIndex: number, opts: SyntheticRidgeOptions = {}): FusionInputFrame => ({
    photoId: `p-${seriesIndex}`,
    rgba: generateSyntheticFingerRgba(opts),
    width: W,
    height: H,
    seriesRole: seriesIndex === 0 ? 'base' : 'extra',
    seriesIndex,
  });
  const frames = [0, 1, 2, 3, 4, 5, 6].map((i) => frame(i, { shiftX: i % 3, shiftY: -(i % 2) }));
  frames.push(frame(7, { differentPattern: true }));

  const res = fuseFingerprintSeries(frames, { explicitMask: FIXED_MASK, suppressCreases: false });

  assert.equal(res.members.length, 8);
  assert.deepEqual(
    res.members.map((m) => m.seriesIndex),
    [0, 1, 2, 3, 4, 5, 6, 7],
  );
  const statuses = res.members.map((m) => m.status);
  assert.equal(statuses.filter((s) => s === 'aligned' || s === 'anchor').length, 7);
  assert.ok(statuses[7].startsWith('excluded'));
});

test('an anchor that connects to nothing is replaced by the best connected image', () => {
  // Straight diagonal ridges of normal spacing: readable, but from no finger in the series
  const stripes = () => {
    const out = generateSyntheticFingerRgba();
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = (y * W + x) * 4;
        if (out[p] === 34) continue;
        const shade = 40 * Math.sin(((x * 0.72 - y * 0.69) / 7.2) * Math.PI * 2);
        out.set([190 + shade, 140 + shade, 115 + shade], p);
      }
    }
    return out;
  };
  const images = [
    stripes(),
    generateSyntheticFingerRgba(),
    generateSyntheticFingerRgba({ shiftX: 2 }),
    generateSyntheticFingerRgba({ shiftY: -2 }),
  ];
  const frames = images.map(
    (rgba, i): FusionInputFrame => ({
      photoId: `p-${i}`,
      rgba,
      width: W,
      height: H,
      seriesRole: i === 0 ? 'base' : 'extra',
      seriesIndex: i,
    }),
  );

  const res = fuseFingerprintSeries(frames, { suppressCreases: false });

  assert.equal(res.members[0].status, 'excluded_alignment');
  assert.equal(res.members.filter((m) => m.status === 'aligned').length, 2);
});

test('anti-aliasing softens single-pixel detail and keeps flat areas and alpha', () => {
  const rgba = new Uint8ClampedArray(5 * 5 * 4).fill(100);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const centre = (2 * 5 + 2) * 4;
  rgba[centre] = 200;

  const out = antialiasRgba(rgba, 5, 5);

  assert.equal(out[centre], 170);
  assert.equal(out[centre + 1], 100);
  assert.equal(out[centre + 3], 255);
  assert.equal(rgba[centre], 200);
});

test('chained maps continue the first map affinely where it is undefined', () => {
  const size = 20;
  const shift = (tx: number, ty: number) => affineMap({ a: 1, b: 0, c: 0, d: 1, tx, ty }, size, size);
  const first = shift(5, 1);
  first.mapX[4 * size + 9] += 0.5; // local warp detail that must survive
  for (let y = 0; y < size; y++) {
    for (let x = 12; x < size; x++) first.mapX[y * size + x] = first.mapY[y * size + x] = -1;
  }
  const chained = composeMaps(first, shift(0, 2), size, size);
  assert.equal(chained.mapX[4 * size + 9], 14.5);
  assert.ok(Math.abs(chained.mapX[4 * size + 13] - 18) < 0.2);
  assert.ok(Math.abs(chained.mapY[4 * size + 13] - 7) < 0.2);
});

test('two marked point pairs give the similarity transform between the photos', () => {
  const truth = { a: 1.1, b: -0.4, c: 0.4, d: 1.1, tx: 12, ty: -7 };
  const size = { width: 400, height: 500 };
  const anchorPoints: [[number, number], [number, number]] = [[0.3, 0.4], [0.7, 0.6]];
  const movingPoints = anchorPoints.map(([x, y]) => [
    (truth.a * x * 400 + truth.b * y * 500 + truth.tx) / 400,
    (truth.c * x * 400 + truth.d * y * 500 + truth.ty) / 500,
  ]) as typeof anchorPoints;
  const prior = twoPointPrior({ anchorPoints, movingPoints }, size, size, 400, 500)!;
  for (const key of ['a', 'b', 'c', 'd', 'tx', 'ty'] as const) {
    assert.ok(Math.abs(prior[key] - truth[key]) < 1e-9, key);
  }
  // A moving photo of another shape is letterboxed, and so are its points
  const centre: typeof anchorPoints = [[0.25, 0.5], [0.75, 0.5]];
  const boxed = twoPointPrior(
    { anchorPoints: centre, movingPoints: centre },
    size,
    { width: 200, height: 500 },
    400,
    500,
  )!;
  assert.deepEqual([boxed.a, boxed.c, boxed.tx, boxed.ty], [0.5, 0, 100, 125]);
  const tooClose: typeof anchorPoints = [[0.5, 0.5], [0.5, 0.5]];
  assert.equal(twoPointPrior({ anchorPoints: tooClose, movingPoints: centre }, size, size, 400, 500), null);
});

test('marked points pin the anchor and place the frame without a search', () => {
  const [base, second] = threeFrames({});
  const spots: [[number, number], [number, number]] = [[0.4, 0.4], [0.6, 0.6]];
  const result = fuseFingerprintSeries([base, { ...second, rgba: base.rgba }], {
    suppressCreases: false,
    manualAnchors: {
      [second.photoId]: { anchorPhotoId: base.photoId, anchorPoints: spots, movingPoints: spots },
    },
  });
  assert.equal(result.anchorPhotoId, base.photoId);
  assert.equal(result.members[1].status, 'aligned');
  assert.equal(result.members[1].estimatedScale, 1);
});
