import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFingerMesh, inkFromRgba, padPlacement, printBox, zoomAround } from './finger3d';

const mesh = buildFingerMesh(49, 61);
const point = (k: number) => Array.from(mesh.positions.subarray(k * 3, k * 3 + 3));

test('faces point outwards and the print side is not mirrored', () => {
  const row = 30 * mesh.columns;
  const front = row + (mesh.columns - 1) / 2;
  assert.ok(point(front)[2] > 0.5);
  assert.ok(point(front + 1)[0] > point(front - 1)[0], 'u must grow towards +x in front');

  // Signed volume is positive only for outward facing triangles
  let volume = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((i) => point(mesh.indices[t + i]));
    volume +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) -
      a[1] * (b[0] * c[2] - b[2] * c[0]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  assert.ok(volume > 0);
});

test('mesh is closed at seam and tip with texture coordinates inside the unit square', () => {
  for (let i = 0; i < mesh.rows; i++) {
    const first = point(i * mesh.columns);
    const last = point(i * mesh.columns + mesh.columns - 1);
    first.forEach((value, k) => assert.ok(Math.abs(value - last[k]) < 1e-5));
  }
  const tip = point((mesh.rows - 1) * mesh.columns + 7);
  assert.ok(Math.hypot(tip[0], tip[2]) < 1e-5);
  assert.ok(mesh.uvs.every((v) => v >= 0 && v <= 1));
});

test('ridge lines are read from transparent and from opaque prints', () => {
  const image = (background: number[]) => {
    const rgba = new Uint8ClampedArray(20 * 10 * 4);
    for (let i = 0; i < 200; i++) rgba.set(background, i * 4);
    for (let y = 2; y < 7; y++) rgba.set([0, 0, 0, 255], (y * 20 + 5) * 4);
    return inkFromRgba(rgba, 20, 10);
  };
  for (const result of [image([0, 0, 0, 0]), image([255, 255, 255, 255])]) {
    assert.deepEqual(result.bounds, { x: 5, y: 2, width: 1, height: 5 });
    assert.equal(result.ink[0], 0);
    assert.equal(result.ink[2 * 20 + 5], 1);
  }
  assert.equal(inkFromRgba(new Uint8ClampedArray(16), 2, 2).bounds, null);
});

test('the print is centred on the pad and keeps its proportions', () => {
  for (const aspect of [0.6, 1, 1.5]) {
    const box = padPlacement(mesh, 2048, 2048, aspect);
    const physical = (box.width / box.height) * (2048 / mesh.length / (2048 / 5.6));
    assert.ok(Math.abs(physical - aspect) < 1e-6);
    assert.ok(Math.abs(box.x + box.width / 2 - 1024) < 1e-6);
    assert.ok(box.y > 0 && box.y + box.height < 2048);
  }
});

test('the print on the scanned finger reaches the tip and keeps its shape', () => {
  for (const aspect of [0.5, 0.8, 1.4]) {
    const box = printBox(0.5, aspect, 1.7);
    assert.ok(Math.abs(box.width / box.height - aspect) < 1e-9);
    assert.ok(Math.abs(box.centerY + box.height / 2 - 1.76) < 1e-9);
    assert.ok(box.width <= 1.25 + 1e-9 && box.height <= 1.6 + 1e-9);
  }
});

test('zooming keeps the point under the cursor in place', () => {
  // Screen position is (point - centre) / distance
  const center = zoomAround(0.2, 1, 0.5);
  assert.ok(Math.abs((1 - center) / (0.5 * 6) - (1 - 0.2) / 6) < 1e-9);
});
