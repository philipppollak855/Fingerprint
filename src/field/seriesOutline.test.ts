import assert from 'node:assert/strict';
import test from 'node:test';
import { extractSeriesFrameOutline, mapOutlineToViewport } from './seriesOutline';

function frame(W: number, H: number, finger: { cx: number; cy: number } | null) {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const inside =
        finger && ((x - finger.cx) / (W * 0.18)) ** 2 + ((y - finger.cy) / (H * 0.22)) ** 2 <= 1;
      const ridge = inside ? Math.sin(y / 1.2) * 18 : 0;
      rgba.set(inside ? [190 + ridge, 140 + ridge, 120 + ridge, 255] : [30, 30, 32, 255], (y * W + x) * 4);
    }
  }
  return rgba;
}

test('outline follows the fingertip position of the first shot', () => {
  const outline = extractSeriesFrameOutline(frame(300, 400, { cx: 165, cy: 190 }), 300, 400);
  assert.ok(outline);
  const xs = outline.points.map((p) => p.x * 300);
  const ys = outline.points.map((p) => p.y * 400);
  assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - 165) < 10);
  // the outline covers the distal pad, so only its apex is fixed vertically
  assert.ok(Math.abs(Math.min(...ys) - 102) < 10);
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - 108) < 24);
});

test('no outline is invented for an empty frame', () => {
  assert.equal(extractSeriesFrameOutline(frame(300, 400, null), 300, 400), null);
});

test('mapping matches object-fit: cover cropping', () => {
  const outline = {
    frameWidth: 300,
    frameHeight: 400,
    points: [{ x: 0.5, y: 0.5 }, { x: 0, y: 0 }],
  };
  const [center, corner] = mapOutlineToViewport(outline, 390, 800);
  assert.deepEqual(center, { x: 195, y: 400 });
  assert.deepEqual(corner, { x: -105, y: 0 });
});
