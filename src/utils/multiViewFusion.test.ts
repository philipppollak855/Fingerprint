import assert from 'node:assert/strict';
import test from 'node:test';
import {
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
function generateSyntheticFingerRgba(opts: SyntheticRidgeOptions = {}): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(W * H * 4);
  const cx = W * 0.5;
  const cy = H * 0.5;
  const shiftX = opts.shiftX ?? 0;
  const shiftY = opts.shiftY ?? 0;
  const rad = ((opts.rotDeg ?? 0) * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const sign = opts.invertPolarity ? -1 : 1;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Map screen pixel back to canonical finger coordinates
      const dx = x - cx - shiftX;
      const dy = y - cy - shiftY;
      const fx = cx + dx * cosR + dy * sinR;
      const fy = cy - dx * sinR + dy * cosR;

      const nx = (fx - cx) / (W * 0.36);
      const ny = (fy - cy) / (H * 0.42);
      const dist2 = nx * nx + ny * ny;

      const p = (y * W + x) * 4;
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
