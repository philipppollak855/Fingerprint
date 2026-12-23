import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FINE_TUNE } from '../types';
import { extractForensicRidges } from './fingerprintExtractor';

test('extractForensicRidges extracts pixel-aligned 1:1 papillary ridges on pink skin and excludes table/paper background', () => {
  const width = 260;
  const height = 340;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.52;
  const cy = height * 0.54;
  const rx = width * 0.23;
  const ry = height * 0.30;
  const wavelength = 7.0;

  // Track ground-truth dark ridge peaks inside the fingertip pad
  const trueRidgePeak = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const inFinger = nx * nx + ny * ny <= 1;

      if (inFinger) {
        const shading = -18 * nx;
        const rDist = Math.hypot((x - cx) * 1.15, (y - cy) * 0.85);
        const wave = Math.sin((rDist * 2 * Math.PI) / wavelength);
        // Dark furrow/ridge when wave < 0
        if (wave < -0.55) {
          trueRidgePeak[idx] = 1;
        }
        const delta = wave * 7.5;
        rgba[p] = Math.max(0, Math.min(255, Math.round(202 + shading + delta * 0.5)));
        rgba[p + 1] = Math.max(0, Math.min(255, Math.round(138 + shading + delta * 1.1)));
        rgba[p + 2] = Math.max(0, Math.min(255, Math.round(122 + shading + delta * 1.1)));
      } else if (x < width * 0.25 && y < height * 0.35) {
        // Bright white paper corner (like user's photo!)
        rgba[p] = 242;
        rgba[p + 1] = 240;
        rgba[p + 2] = 235;
      } else {
        // Warm wooden desk background with subtle grain
        const wood = Math.sin(y * 0.12) * 5;
        rgba[p] = Math.round(166 + wood);
        rgba[p + 1] = Math.round(145 + wood);
        rgba[p + 2] = Math.round(120 + wood);
      }
      rgba[p + 3] = 255;
    }
  }

  const result = extractForensicRidges({
    rgba,
    width,
    height,
    fineTune: DEFAULT_FINE_TUNE,
  });

  // 1. Background (corners / table / white paper) must remain completely transparent!
  let bgOpaque = 0;
  let bgTotal = 0;
  let fingerOpaque = 0;
  let alignedHits = 0;
  let alignedMisses = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const a = result.alpha[idx];
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const dist2 = nx * nx + ny * ny;

      if (dist2 > 1.35) {
        bgTotal++;
        if (a > 20) bgOpaque++;
      } else if (dist2 < 0.72) {
        if (a > 120) {
          fingerOpaque++;
          if (trueRidgePeak[idx]) alignedHits++;
          else alignedMisses++;
        }
      }
    }
  }

  assert.ok(bgOpaque / Math.max(1, bgTotal) < 0.01, `Background leaked: ${bgOpaque}/${bgTotal}`);
  assert.ok(fingerOpaque > 1200, `Expected clear ridges inside fingertip, got ${fingerOpaque}`);

  // 2. Verify 1:1 zero-phase alignment: extracted ridge pixels must land predominantly on true ridge peaks!
  const alignmentPrecision = alignedHits / Math.max(1, alignedHits + alignedMisses);
  assert.ok(
    alignmentPrecision > 0.65,
    `Expected strong 1:1 pixel alignment (>0.65), got ${alignmentPrecision.toFixed(3)}`,
  );
});

test('extractForensicRidges honors explicit Gemini Vision fingertip mask', () => {
  const width = 200;
  const height = 240;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = Math.round(145 + Math.sin((x * 2 * Math.PI) / 6.5) * 18);
      const p = (y * width + x) * 4;
      rgba[p] = v;
      rgba[p + 1] = v;
      rgba[p + 2] = v;
      rgba[p + 3] = 255;
    }
  }

  const res = extractForensicRidges({
    rgba,
    width,
    height,
    fineTune: DEFAULT_FINE_TUNE,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.22, angleDeg: 0 },
  });

  // Corner (outside mask) must be 0; center (inside mask) must contain crisp ridges
  assert.equal(res.alpha[5 * width + 5], 0);
  let centerNonZero = 0;
  for (let y = 100; y < 140; y++) {
    for (let x = 85; x < 115; x++) {
      if (res.alpha[y * width + x] > 100) centerNonZero++;
    }
  }
  assert.ok(centerNonZero > 250, `Expected crisp ridges inside explicit mask, got ${centerNonZero}`);
});

test('extractForensicRidges responds visibly to contrast and brightness fine-tuning controls', () => {
  const width = 180;
  const height = 220;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = Math.round(148 + Math.sin((x * 2 * Math.PI) / 7.0) * 14);
      const p = (y * width + x) * 4;
      rgba[p] = v;
      rgba[p + 1] = v;
      rgba[p + 2] = v;
      rgba[p + 3] = 255;
    }
  }

  const mask = { cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.32, angleDeg: 0 };
  const sumAlpha = (contrast: number, brightness: number) => {
    const res = extractForensicRidges({
      rgba,
      width,
      height,
      fineTune: { ...DEFAULT_FINE_TUNE, contrast, brightness },
      explicitMask: mask,
    });
    let sum = 0;
    for (let i = 0; i < res.alpha.length; i++) sum += res.alpha[i];
    return sum;
  };

  const lowContrast = sumAlpha(20, 52);
  const highContrast = sumAlpha(90, 52);
  assert.ok(
    highContrast > lowContrast * 1.45,
    `Expected contrast 90 (${highContrast}) to produce substantially fuller lines than contrast 20 (${lowContrast})`,
  );

  const darkValleys = sumAlpha(55, 20);
  const openBrightValleys = sumAlpha(55, 85);
  assert.ok(
    darkValleys > openBrightValleys * 1.45,
    `Expected brightness 85 (${openBrightValleys}) to open valleys noticeably compared to brightness 20 (${darkValleys})`,
  );
});

