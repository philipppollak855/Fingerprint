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

test('renderRealisticInkPrintRgba produces clean neutral paper ground outside fingerprint with zero hallucinated ridges', () => {
  const w = 120;
  const h = 160;
  const alpha = buildSyntheticRidgeAlpha(w, h);
  const rgba = renderRealisticInkPrintRgba({ width: w, height: h, alpha, seed: 42 });

  assert.equal(rgba.length, w * h * 4);

  // Check corners (far outside fingerprint): must be clean neutral archival paper (~240..248, neutral RGB balance)
  const cornerPixels = [
    [4, 4],
    [w - 5, 4],
    [4, h - 5],
    [w - 5, h - 5],
  ];
  for (const [x, y] of cornerPixels) {
    const idx = (y * w + x) * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const a = rgba[idx + 3];
    assert.equal(a, 255);
    assert.ok(r >= 230 && r <= 250, `Expected neutral paper R near 240, got ${r}`);
    assert.ok(Math.abs(r - b) <= 8, `Expected neutral paper without color cast, got RGB(${r},${g},${b})`);
  }
});

test('renderRealisticInkPrintRgba renders dark authentic ink ridges with natural center-to-edge pressure falloff and deterministic output', () => {
  const w = 120;
  const h = 160;
  const alpha = buildSyntheticRidgeAlpha(w, h);
  const rgba1 = renderRealisticInkPrintRgba({ width: w, height: h, alpha, seed: 99 });
  const rgba2 = renderRealisticInkPrintRgba({ width: w, height: h, alpha, seed: 99 });

  // Deterministic output
  assert.deepEqual(rgba1, rgba2);

  // Measure average darkness of strong ridge pixels near center vs outer perimeter
  let centerSum = 0;
  let centerCount = 0;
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
      const lum = (rgba1[idx] + rgba1[idx + 1] + rgba1[idx + 2]) / 3;
      const rNorm = Math.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2);
      if (rNorm < 0.35) {
        centerSum += lum;
        centerCount++;
      } else if (rNorm > 0.72) {
        outerSum += lum;
        outerCount++;
      }
    }
  }

  assert.ok(centerCount > 20, 'Should have central ridge pixels');
  assert.ok(outerCount > 20, 'Should have outer ridge pixels');
  const avgCenter = centerSum / centerCount;
  const avgOuter = outerSum / outerCount;

  // Center ink ridges should be dark stamp-pad ink (< 105 lum) and darker than outer tapered ridges
  assert.ok(avgCenter < 105, `Expected rich dark center ink (<105), got ${avgCenter}`);
  assert.ok(
    avgOuter > avgCenter,
    `Expected natural pressure falloff (outer ${avgOuter.toFixed(1)} lighter than center ${avgCenter.toFixed(1)})`,
  );
});
