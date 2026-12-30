/**
 * Local, deterministic minutiae matching. It only proposes where a frame lies relative to the
 * anchor; whether the frame may be fused is still decided by the dense elastic registration.
 */
import type { AffinePrior, RidgeSignal } from './elasticRegistration';

export interface Minutia {
  x: number;
  y: number;
  /** Local ridge orientation in radians, modulo PI */
  angle: number;
  type: 'ending' | 'bifurcation';
}

export interface MinutiaeHypothesis {
  /** Similarity transform anchor -> moving */
  prior: AffinePrior;
  inliers: number;
  /** [anchor index, moving index] */
  pairs: Array<[number, number]>;
}

const NEIGHBOURS = 8;
const MIN_DESCRIPTOR_VOTES = 3;
const MAX_CANDIDATES = 400;
const MAX_PAIRING_CANDIDATES = 160;
const MAX_MINUTIAE = 600;
const MIN_COHERENCE = 0.45;
const MIN_INLIERS = 5;
const ANGLE_TOLERANCE = 0.35;

/** Difference of two undirected orientations, in [0, PI/2] */
function orientationDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % Math.PI;
  return Math.min(d, Math.PI - d);
}

function angleDiff(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

function integral(src: Float32Array, width: number, height: number) {
  const sum = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += src[y * width + x];
      sum[(y + 1) * (width + 1) + x + 1] = sum[y * (width + 1) + x + 1] + row;
    }
  }
  return (x: number, y: number, r: number) => {
    const x0 = Math.max(0, x - r);
    const y0 = Math.max(0, y - r);
    const x1 = Math.min(width, x + r + 1);
    const y1 = Math.min(height, y + r + 1);
    const w = width + 1;
    return sum[y1 * w + x1] - sum[y0 * w + x1] - sum[y1 * w + x0] + sum[y0 * w + x0];
  };
}

/** Zhang-Suen thinning, in place */
function skeletonize(img: Uint8Array, width: number, height: number): void {
  let active: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) if (img[y * width + x]) active.push(y * width + x);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      const remove: number[] = [];
      for (const i of active) {
        if (!img[i]) continue;
        const p2 = img[i - width];
        const p3 = img[i - width + 1];
        const p4 = img[i + 1];
        const p5 = img[i + width + 1];
        const p6 = img[i + width];
        const p7 = img[i + width - 1];
        const p8 = img[i - 1];
        const p9 = img[i - width - 1];
        const count = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (count < 2 || count > 6) continue;
        const transitions =
          (~p2 & p3) + (~p3 & p4) + (~p4 & p5) + (~p5 & p6) +
          (~p6 & p7) + (~p7 & p8) + (~p8 & p9) + (~p9 & p2);
        if (transitions !== 1) continue;
        if (pass === 0 ? p2 & p4 & p6 || p4 & p6 & p8 : p2 & p4 & p8 || p2 & p6 & p8) continue;
        remove.push(i);
      }
      for (const i of remove) img[i] = 0;
      if (remove.length > 0) changed = true;
    }
    active = active.filter((i) => img[i]);
  }
}

export function extractMinutiae(params: {
  signal: RidgeSignal;
  width: number;
  height: number;
  ridgePeriodPx: number;
}): Minutia[] {
  const { signal, width, height } = params;
  const period = Math.min(14, Math.max(4, params.ridgePeriodPx));
  const total = width * height;

  const valid = Float32Array.from(signal.valid);
  const validSum = integral(valid, width, height);
  const normSum = integral(signal.norm, width, height);

  const binary = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (signal.valid[i] === 1 && normSum(x, y, 1) > 0) binary[i] = 1;
    }
  }
  skeletonize(binary, width, height);

  const gxx = new Float32Array(total);
  const gyy = new Float32Array(total);
  const gxy = new Float32Array(total);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const gx = signal.norm[i + 1] - signal.norm[i - 1];
      const gy = signal.norm[i + width] - signal.norm[i - width];
      gxx[i] = gx * gx;
      gyy[i] = gy * gy;
      gxy[i] = gx * gy;
    }
  }
  const sxx = integral(gxx, width, height);
  const syy = integral(gyy, width, height);
  const sxy = integral(gxy, width, height);

  // Ridges cut off at the segmentation border would all look like endings
  const margin = Math.round(period * 1.5);
  const full = (2 * margin + 1) ** 2;
  const window = Math.round(period * 1.5);
  const found: Array<Minutia & { coherence: number }> = [];
  for (let y = margin; y < height - margin; y++) {
    for (let x = margin; x < width - margin; x++) {
      const i = y * width + x;
      if (!binary[i] || validSum(x, y, margin) < full * 0.97) continue;
      const ring = [
        binary[i - width], binary[i - width + 1], binary[i + 1], binary[i + width + 1],
        binary[i + width], binary[i + width - 1], binary[i - 1], binary[i - width - 1],
      ];
      let crossings = 0;
      for (let k = 0; k < 8; k++) crossings += Math.abs(ring[k] - ring[(k + 1) % 8]);
      crossings /= 2;
      if (crossings !== 1 && crossings !== 3) continue;

      const a = sxx(x, y, window);
      const b = syy(x, y, window);
      const c = sxy(x, y, window);
      const coherence = Math.hypot(a - b, 2 * c) / (a + b + 1e-9);
      if (coherence < MIN_COHERENCE) continue;
      found.push({
        x,
        y,
        angle: 0.5 * Math.atan2(2 * c, a - b) + Math.PI / 2,
        type: crossings === 1 ? 'ending' : 'bifurcation',
        coherence,
      });
    }
  }

  // Spurs and broken ridges show up as tight clusters; none of their points is trustworthy
  const minDistance = period * 0.8;
  const isolated = found.filter((m) =>
    found.every((o) => o === m || Math.hypot(o.x - m.x, o.y - m.y) >= minDistance),
  );
  isolated.sort((a, b) => b.coherence - a.coherence);
  return isolated.slice(0, MAX_MINUTIAE).map(({ coherence: _, ...m }) => m);
}

interface Neighbour {
  distance: number;
  bearing: number;
  orientation: number;
}

function describe(minutiae: Minutia[], period: number): Neighbour[][] {
  return minutiae.map((m) =>
    minutiae
      .filter((o) => o !== m)
      .map((o) => ({ o, d: Math.hypot(o.x - m.x, o.y - m.y) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, NEIGHBOURS)
      .map(({ o, d }) => ({
        distance: d / period,
        bearing: Math.atan2(o.y - m.y, o.x - m.x) - m.angle,
        orientation: o.angle - m.angle,
      })),
  );
}

/** Number of neighbours that agree; `flip` resolves the 180° ambiguity of an orientation */
function votes(a: Neighbour[], b: Neighbour[], flip: number): number {
  const used = new Array<boolean>(b.length).fill(false);
  let count = 0;
  for (const n of a) {
    for (let k = 0; k < b.length; k++) {
      if (used[k]) continue;
      const o = b[k];
      if (Math.abs(Math.log(o.distance / n.distance)) > 0.22) continue;
      if (angleDiff(o.bearing - flip, n.bearing) > 0.3) continue;
      if (orientationDiff(o.orientation, n.orientation) > ANGLE_TOLERANCE) continue;
      used[k] = true;
      count++;
      break;
    }
  }
  return count;
}

/** Least-squares similarity q = [a -b; b a] p + t over the paired points */
function fitSimilarity(pairs: Array<[number, number]>, from: Minutia[], to: Minutia[]): AffinePrior {
  let px = 0;
  let py = 0;
  let qx = 0;
  let qy = 0;
  for (const [i, j] of pairs) {
    px += from[i].x;
    py += from[i].y;
    qx += to[j].x;
    qy += to[j].y;
  }
  px /= pairs.length;
  py /= pairs.length;
  qx /= pairs.length;
  qy /= pairs.length;
  let dot = 0;
  let cross = 0;
  let norm = 0;
  for (const [i, j] of pairs) {
    const ux = from[i].x - px;
    const uy = from[i].y - py;
    const vx = to[j].x - qx;
    const vy = to[j].y - qy;
    dot += ux * vx + uy * vy;
    cross += ux * vy - uy * vx;
    norm += ux * ux + uy * uy;
  }
  const a = dot / (norm || 1);
  const b = cross / (norm || 1);
  return { a, b: -b, c: b, d: a, tx: qx - a * px + b * py, ty: qy - b * px - a * py };
}

/**
 * Proposes similarity transforms anchor -> moving, best supported first. Rotation, scale and
 * translation come from the matched points alone, so no starting position is needed.
 */
export function matchMinutiae(params: {
  anchor: Minutia[];
  moving: Minutia[];
  ridgePeriodPx: number;
  movingRidgePeriodPx?: number;
  maxHypotheses?: number;
}): MinutiaeHypothesis[] {
  const { anchor, moving, maxHypotheses = 3 } = params;
  const period = Math.min(14, Math.max(4, params.ridgePeriodPx));
  if (anchor.length < MIN_INLIERS || moving.length < MIN_INLIERS) return [];

  const anchorDesc = describe(anchor, period);
  const movingDesc = describe(moving, params.movingRidgePeriodPx ?? period);
  const candidates: Array<{ i: number; j: number; score: number }> = [];
  for (let i = 0; i < anchor.length; i++) {
    let best: Array<{ i: number; j: number; score: number }> = [];
    for (let j = 0; j < moving.length; j++) {
      const count = Math.max(
        votes(anchorDesc[i], movingDesc[j], 0),
        votes(anchorDesc[i], movingDesc[j], Math.PI),
      );
      if (count < MIN_DESCRIPTOR_VOTES) continue;
      const score = count + (anchor[i].type === moving[j].type ? 0.5 : 0);
      best.push({ i, j, score });
      best = best.sort((a, b) => b.score - a.score).slice(0, 3);
    }
    candidates.push(...best);
  }
  candidates.sort((a, b) => b.score - a.score);
  candidates.length = Math.min(candidates.length, MAX_CANDIDATES);

  const tolerance = period * 1.5;
  const cells = new Map<string, number[]>();
  moving.forEach((m, j) => {
    const key = `${Math.floor(m.x / tolerance)},${Math.floor(m.y / tolerance)}`;
    const cell = cells.get(key);
    if (cell) cell.push(j);
    else cells.set(key, [j]);
  });

  const evaluate = (t: AffinePrior) => {
    const rotation = Math.atan2(t.c, t.a);
    const used = new Set<number>();
    const pairs: Array<[number, number]> = [];
    let score = 0;
    anchor.forEach((m, i) => {
      const x = t.a * m.x + t.b * m.y + t.tx;
      const y = t.c * m.x + t.d * m.y + t.ty;
      const cx = Math.floor(x / tolerance);
      const cy = Math.floor(y / tolerance);
      let best = -1;
      let bestDistance = tolerance;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          for (const j of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
            const d = Math.hypot(moving[j].x - x, moving[j].y - y);
            if (d >= bestDistance || used.has(j)) continue;
            if (orientationDiff(moving[j].angle, m.angle + rotation) > ANGLE_TOLERANCE) continue;
            best = j;
            bestDistance = d;
          }
        }
      }
      if (best < 0) return;
      used.add(best);
      pairs.push([i, best]);
      score += 1 - (bestDistance / tolerance) ** 2;
    });
    return { pairs, score };
  };

  const top = candidates.slice(0, MAX_PAIRING_CANDIDATES);
  const hypotheses: Array<{ prior: AffinePrior; pairs: Array<[number, number]>; score: number }> = [];
  for (let k = 0; k < top.length; k++) {
    for (let l = k + 1; l < top.length; l++) {
      const p = anchor[top[k].i];
      const q = anchor[top[l].i];
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      // Two nearby points define rotation and scale too poorly to extrapolate from
      if (length < period * 4 || length > period * 30) continue;
      const u = moving[top[k].j];
      const v = moving[top[l].j];
      const scale = Math.hypot(v.x - u.x, v.y - u.y) / length;
      if (scale < 0.65 || scale > 1.55) continue;
      const rotation = Math.atan2(v.y - u.y, v.x - u.x) - Math.atan2(q.y - p.y, q.x - p.x);
      if (orientationDiff(u.angle, p.angle + rotation) > ANGLE_TOLERANCE) continue;
      if (orientationDiff(v.angle, q.angle + rotation) > ANGLE_TOLERANCE) continue;
      const a = scale * Math.cos(rotation);
      const b = scale * Math.sin(rotation);
      const prior = {
        a,
        b: -b,
        c: b,
        d: a,
        tx: u.x - a * p.x + b * p.y,
        ty: u.y - b * p.x - a * p.y,
      };
      const result = evaluate(prior);
      if (result.pairs.length >= MIN_INLIERS) hypotheses.push({ prior, ...result });
    }
  }
  hypotheses.sort((a, b) => b.score - a.score);

  const meanX = anchor.reduce((s, m) => s + m.x, 0) / anchor.length;
  const meanY = anchor.reduce((s, m) => s + m.y, 0) / anchor.length;
  const at = (t: AffinePrior) => [t.a * meanX + t.b * meanY + t.tx, t.c * meanX + t.d * meanY + t.ty];
  const chosen: MinutiaeHypothesis[] = [];
  for (const h of hypotheses) {
    if (chosen.length >= maxHypotheses) break;
    let { prior, pairs } = h;
    for (let round = 0; round < 2; round++) {
      const refined = fitSimilarity(pairs, anchor, moving);
      const result = evaluate(refined);
      if (result.pairs.length < pairs.length) break;
      prior = refined;
      pairs = result.pairs;
    }
    const [x, y] = at(prior);
    const duplicate = chosen.some((c) => {
      const [ox, oy] = at(c.prior);
      return (
        Math.hypot(ox - x, oy - y) < period * 4 &&
        angleDiff(Math.atan2(c.prior.c, c.prior.a), Math.atan2(prior.c, prior.a)) < 0.26
      );
    });
    if (!duplicate) chosen.push({ prior, inliers: pairs.length, pairs });
  }
  return chosen;
}
