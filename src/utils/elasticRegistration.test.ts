import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeLocalTrust,
  elasticRegister,
  type AffinePrior,
  type RidgeSignal,
} from './elasticRegistration';

const W = 240;
const H = 300;
const PERIOD = 7;
const identity: AffinePrior = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** Ridge pattern with seeded minutiae (phase spirals), which make each finger unique */
function ridges(seed: number, warp: (x: number, y: number) => [number, number]): RidgeSignal {
  let state = seed * 7919;
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const minutiae = Array.from({ length: 70 }, () => ({
    x: 25 + random() * 190,
    y: 25 + random() * 250,
    sign: random() < 0.5 ? -1 : 1,
  }));
  const norm = new Float32Array(W * H);
  const valid = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (((x - 120) / 95) ** 2 + ((y - 150) / 125) ** 2 > 1) continue;
      const [u, v] = warp(x, y);
      let phase = (Math.hypot(u - 112, v - 215) / PERIOD) * Math.PI * 2;
      for (const m of minutiae) phase += m.sign * Math.atan2(v - m.y, u - m.x);
      norm[y * W + x] = Math.sin(phase);
      valid[y * W + x] = 1;
    }
  }
  return { norm, valid };
}

const flat = (x: number, y: number): [number, number] => [x, y];
/** Curved distortion of a tilted finger: several ridge periods, not affine */
const bent = (x: number, y: number): [number, number] => [
  x + 6 + 7 * ((y - 150) / 125) ** 2,
  y - 4 + 6 * ((x - 120) / 95) ** 2,
];

const register = (moving: RidgeSignal) =>
  elasticRegister({
    anchor: ridges(1, flat),
    moving,
    width: W,
    height: H,
    ridgePeriodPx: PERIOD,
    prior: identity,
  });

test('curved distortion is matched over a large area', () => {
  const warp = register(ridges(1, bent));
  assert.ok(warp?.accepted);
  assert.ok(warp.coverage > 0.5, `coverage ${warp.coverage}`);
  assert.ok(warp.ncc > 0.7, `ncc ${warp.ncc}`);
});

test('mirrored and foreign ridge patterns are rejected', () => {
  const mirrored = ridges(1, (x, y) => bent(W - 1 - x, y));
  for (const moving of [mirrored, ridges(3, flat)]) {
    assert.ok(!register(moving)?.accepted);
  }
});

test('trust is high only where ridges agree, and fills unreadable anchor spots nearby', () => {
  const anchor = ridges(1, flat);
  const warped = ridges(1, flat);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (y > 190) warped.norm[y * W + x] *= -1;
      if (Math.hypot(x - 120, y - 110) < 10) anchor.valid[y * W + x] = 0;
    }
  }
  const trust = computeLocalTrust({ anchor, warped, width: W, height: H, ridgePeriodPx: PERIOD });
  assert.equal(trust[80 * W + 120], 1);
  assert.equal(trust[110 * W + 120], 1);
  assert.equal(trust[240 * W + 120], 0);
});
