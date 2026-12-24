import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_FINE_TUNE } from '../types';
import {
  computeForensicRidgeField,
  renderHighResAlphaFromRidgeField,
} from './fingerprintExtractor';
import { encodeSvgToDataUrl, vectorizeRidgeFieldToSvg } from './svgVectorizer';

function buildSyntheticFingerprintRgba(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const rx = width * 0.34;
  const ry = height * 0.4;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      const d2 = dx * dx + dy * dy;

      if (d2 <= 1.05) {
        // Concentric fingerprint whorl with realistic 8.5px ridge wavelength
        const r = Math.hypot((x - cx) * 1.05, (y - cy) * 0.85);
        const wave = Math.sin((r * 2 * Math.PI) / 8.5);
        const ridgeDark = wave > 0 ? 1 : 0;
        const val = ridgeDark ? 45 : 225;
        rgba[idx] = val;
        rgba[idx + 1] = val;
        rgba[idx + 2] = val;
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = 248;
        rgba[idx + 1] = 248;
        rgba[idx + 2] = 248;
        rgba[idx + 3] = 255;
      }
    }
  }
  return rgba;
}

test('renderHighResAlphaFromRidgeField supersamples continuous Gabor field to >=2400px with exact aspect ratio', () => {
  const srcW = 240;
  const srcH = 300;
  const rgba = buildSyntheticFingerprintRgba(srcW, srcH);
  const field = computeForensicRidgeField({
    rgba,
    width: srcW,
    height: srcH,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.36, ry: 0.42, angleDeg: 0 },
  });

  const hi = renderHighResAlphaFromRidgeField(field, DEFAULT_FINE_TUNE, 2400);
  assert.equal(hi.height, 2400);
  assert.equal(hi.width, 1920);
  assert.equal(hi.alpha.length, 1920 * 2400);

  // Ensure ridges are crisp solid black (>=240) and valleys are pure empty (0)
  let solidRidgePixels = 0;
  let emptyPixels = 0;
  for (let i = 0; i < hi.alpha.length; i++) {
    if (hi.alpha[i] >= 240) solidRidgePixels++;
    else if (hi.alpha[i] === 0) emptyPixels++;
  }
  assert.ok(solidRidgePixels > 200_000, `Expected dense solid high-res ridges, got ${solidRidgePixels}`);
  assert.ok(emptyPixels > 1_000_000, `Expected clean pure-empty background/valleys, got ${emptyPixels}`);
});

test('vectorizeRidgeFieldToSvg generates valid smooth closed SVG Bezier contours without NaN', () => {
  const srcW = 240;
  const srcH = 300;
  const rgba = buildSyntheticFingerprintRgba(srcW, srcH);
  const field = computeForensicRidgeField({
    rgba,
    width: srcW,
    height: srcH,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.36, ry: 0.42, angleDeg: 0 },
  });

  const result = vectorizeRidgeFieldToSvg(field, DEFAULT_FINE_TUNE, {
    targetLongEdge: 2400,
    color: '#0E0E0E',
  });

  assert.ok(result.contourCount >= 4, `Expected multiple closed ridge contours, got ${result.contourCount}`);
  assert.equal(Math.max(result.width, result.height), 2400);
  assert.ok(result.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(result.svg.includes('fill-rule="evenodd"'));
  assert.ok(result.svg.includes('Q'), 'Expected smooth quadratic Bezier Q curves');
  assert.ok(result.svg.includes('Z'), 'Expected closed Z loops');
  assert.equal(result.svg.includes('NaN'), false, 'SVG must never contain NaN');
  assert.equal(result.svg.includes('Infinity'), false, 'SVG must never contain Infinity');

  // Verify base64 data URL round-trip
  assert.ok(result.dataUrl.startsWith('data:image/svg+xml;base64,'));
  const decoded = Buffer.from(
    result.dataUrl.replace('data:image/svg+xml;base64,', ''),
    'base64',
  ).toString('utf8');
  assert.equal(decoded, result.svg);
});

test('encodeSvgToDataUrl handles UTF-8 German metadata cleanly', () => {
  const sample = '<svg xmlns="http://www.w3.org/2000/svg"><title>Abdruck Müller</title></svg>';
  const url = encodeSvgToDataUrl(sample);
  assert.ok(url.startsWith('data:image/svg+xml;base64,'));
  const decoded = Buffer.from(url.split(',')[1], 'base64').toString('utf8');
  assert.equal(decoded, sample);
});
