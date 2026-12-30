import assert from 'node:assert/strict';
import test from 'node:test';
import { elasticRegister, type AffinePrior, type RidgeSignal } from './elasticRegistration';
import { extractMinutiae, matchMinutiae } from './minutiaeMatching';

const W = 360;
const H = 420;
const PERIOD = 8;

/** Ridge pattern with seeded minutiae, photographed rotated, scaled and shifted about the centre */
function finger(seed: number, deg = 0, scale = 1, dx = 0, dy = 0) {
  let state = seed * 7919;
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const seeds = Array.from({ length: 45 }, () => ({
    x: 105 + random() * 150,
    y: 115 + random() * 190,
    sign: random() < 0.5 ? -1 : 1,
  }));
  const rad = (deg * Math.PI) / 180;
  const a = scale * Math.cos(rad);
  const b = scale * Math.sin(rad);
  /** canonical -> photo */
  const truth: AffinePrior = {
    a,
    b: -b,
    c: b,
    d: a,
    tx: W / 2 + dx - a * (W / 2) + b * (H / 2),
    ty: H / 2 + dy - b * (W / 2) - a * (H / 2),
  };
  const signal: RidgeSignal = { norm: new Float32Array(W * H), valid: new Uint8Array(W * H) };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = x - truth.tx;
      const py = y - truth.ty;
      const u = (a * px + b * py) / (scale * scale);
      const v = (a * py - b * px) / (scale * scale);
      if (((u - W / 2) / 110) ** 2 + ((v - H / 2) / 140) ** 2 > 1) continue;
      let phase = (Math.hypot(u - 170, v - 300) / PERIOD) * Math.PI * 2;
      for (const m of seeds) phase += m.sign * Math.atan2(v - m.y, u - m.x);
      signal.norm[y * W + x] = Math.sin(phase);
      signal.valid[y * W + x] = 1;
    }
  }
  const minutiae = extractMinutiae({ signal, width: W, height: H, ridgePeriodPx: PERIOD * scale });
  return { signal, minutiae, truth };
}

const anchor = finger(1);
const match = (moving: ReturnType<typeof finger>) =>
  matchMinutiae({ anchor: anchor.minutiae, moving: moving.minutiae, ridgePeriodPx: PERIOD });

const apply = (t: AffinePrior, x: number, y: number) => [
  t.a * x + t.b * y + t.tx,
  t.c * x + t.d * y + t.ty,
];

test('parallel stripes without breaks have no minutiae', () => {
  const signal: RidgeSignal = { norm: new Float32Array(W * H), valid: new Uint8Array(W * H).fill(1) };
  for (let i = 0; i < W * H; i++) signal.norm[i] = Math.sin(((i % W) / PERIOD) * Math.PI * 2);
  assert.deepEqual(extractMinutiae({ signal, width: W, height: H, ridgePeriodPx: PERIOD }), []);
});

test('rotation, scale and shift are recovered without any starting position', () => {
  for (const [deg, scale, dx, dy] of [
    [0, 1, 45, -35],
    [37, 1, -20, 25],
    [90, 1, 10, 15],
    [180, 1, -15, 10],
    [-60, 0.8, 25, 20],
    [15, 1.25, -10, -15],
  ]) {
    const moving = finger(1, deg, scale, dx, dy);
    const [best] = match(moving);
    const label = `rot ${deg} scale ${scale}`;
    assert.ok(best, label);
    for (const [x, y] of [[120, 140], [180, 210], [240, 280]]) {
      const [ex, ey] = apply(moving.truth, x, y);
      const [px, py] = apply(best.prior, x, y);
      assert.ok(Math.hypot(px - ex, py - ey) < PERIOD, `${label}: ${Math.hypot(px - ex, py - ey)} px`);
    }
    const warp = elasticRegister({
      anchor: anchor.signal,
      moving: moving.signal,
      width: W,
      height: H,
      ridgePeriodPx: PERIOD,
      prior: best.prior,
    });
    assert.ok(warp?.accepted, `${label}: not accepted`);
  }
});

test('a mirrored finger gets no hypothesis that the elastic match accepts', () => {
  const signal: RidgeSignal = { norm: new Float32Array(W * H), valid: new Uint8Array(W * H) };
  for (let i = 0; i < W * H; i++) {
    const mirrored = i - (i % W) + W - 1 - (i % W);
    signal.norm[i] = anchor.signal.norm[mirrored];
    signal.valid[i] = anchor.signal.valid[mirrored];
  }
  const minutiae = extractMinutiae({ signal, width: W, height: H, ridgePeriodPx: PERIOD });
  for (const { prior } of matchMinutiae({ anchor: anchor.minutiae, moving: minutiae, ridgePeriodPx: PERIOD })) {
    const warp = elasticRegister({
      anchor: anchor.signal,
      moving: signal,
      width: W,
      height: H,
      ridgePeriodPx: PERIOD,
      prior,
    });
    assert.ok(!warp?.accepted);
  }
});

test('six shared points are too few for a hypothesis', () => {
  assert.deepEqual(
    matchMinutiae({ anchor: anchor.minutiae, moving: anchor.minutiae.slice(0, 6), ridgePeriodPx: PERIOD }),
    [],
  );
});
