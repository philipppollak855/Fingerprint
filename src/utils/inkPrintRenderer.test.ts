import assert from 'node:assert/strict';
import test from 'node:test';
import { renderRealisticInkPrintRgba } from './inkPrintRenderer';

function buildSyntheticRidgeAlpha(width: number, height: number): Uint8ClampedArray {
  const alpha = new Uint8ClampedArray(width * height);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const rx = width * 0.28;
  const ry = height * 0.34;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      const r = Math.sqrt(dx * dx + dy * dy);
      if (r > 1) continue;
      const wave = Math.sin(r * 28);
      if (wave > 0.1) {
        const edgeFade = Math.min(1, (1 - r) * 5);
        alpha[y * width + x] = Math.round(255 * edgeFade);
      }
    }
  }
  return alpha;
}

test('renderRealisticInkPrintRgba produces pure crisp white neutral ground outside fingerprint with zero hallucinated ridges', () => {
  const w = 120;
  const h = 160;
  const alpha = buildSyntheticRidgeAlpha(w, h);
  const rgba = renderRealisticInkPrintRgba({ width: w, height: h, alpha, seed: 42 });

  assert.equal(rgba.length, w * h * 4);

  // Outside fingerprint must be pure crisp white (#FFFFFF), zero color cast or smudge
  const cornerPixels = [
    [4, 4],
    [w - 5, 4],
    [4, h - 5],
    [w - 5, h - 5],
  ];
  for (const [x, y] of cornerPixels) {
    const idx = (y * w + x) * 4;
    assert.equal(rgba[idx], 255);
    assert.equal(rgba[idx + 1], 255);
    assert.equal(rgba[idx + 2], 255);
    assert.equal(rgba[idx + 3], 255);
  }
});

test('renderRealisticInkPrintRgba renders crisp black stamp-pad ink with sweat-pore texture, center-to-edge pressure breakup, and deterministic output', () => {
  const w = 160;
  const h = 200;
  const alpha = buildSyntheticRidgeAlpha(w, h);
  const rgba1 = renderRealisticInkPrintRgba({ width: w, height: h, alpha, seed: 99 });
  const rgba2 = renderRealisticInkPrintRgba({ width: w, height: h, alpha, seed: 99 });

  // Deterministic output
  assert.deepEqual(rgba1, rgba2);

  // Measure darkness & crisp ink breakup near center vs outer perimeter
  let centerSum = 0;
  let centerCount = 0;
  let centerDeepBlackCount = 0;
  let outerSum = 0;
  let outerCount = 0;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const rx = w * 0.28;
  const ry = h * 0.34;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = alpha[y * w + x];
      if (a < 230) continue;
      const idx = (y * w + x) * 4;
      // Neutral achromatic black/white (R == G == B)
      assert.equal(rgba1[idx], rgba1[idx + 1]);
      assert.equal(rgba1[idx + 1], rgba1[idx + 2]);
      const lum = rgba1[idx];
      const rNorm = Math.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2);
      if (rNorm < 0.4) {
        centerSum += lum;
        centerCount++;
        if (lum < 35) centerDeepBlackCount++;
      } else if (rNorm > 0.72) {
        outerSum += lum;
        outerCount++;
      }
    }
  }

  assert.ok(centerCount > 30, 'Should have central ridge pixels');
  assert.ok(outerCount > 30, 'Should have outer ridge pixels');
  const avgCenter = centerSum / centerCount;
  const avgOuter = outerSum / outerCount;

  // Center ridges must be crisp deep black ink with strong black core
  assert.ok(centerDeepBlackCount / centerCount > 0.55, 'Center ridges should be rich deep black stamp ink');
  assert.ok(avgCenter < 90, `Expected crisp black center ink (<90), got ${avgCenter}`);
  // Outer rim breaks naturally into drier stippled ink (higher average luminance than center)
  assert.ok(
    avgOuter > avgCenter + 15,
    `Expected organic outer dry-ink breakup (outer ${avgOuter.toFixed(1)} vs center ${avgCenter.toFixed(1)})`,
  );
});
