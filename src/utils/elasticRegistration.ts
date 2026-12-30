/**
 * Elastic (non-rigid) registration of two normalized ridge fields.
 * ----------------------------------------------------------------------------
 * A finger tilted between two photos is distorted in a way no shift/rotation/scale
 * can express. Small patches are therefore matched individually, a region is grown
 * outward from each good match, and the best region is turned into a smooth warp.
 */

export interface RidgeSignal {
  norm: Float32Array;
  /** 1 = pixel carries a usable ridge signal */
  valid: Uint8Array;
}

/** Expected position in the moving image: q = [a b; c d]·p + [tx, ty] */
export interface AffinePrior {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export interface ElasticWarp {
  /** Moving-image position for every anchor pixel, -1 where the warp is undefined */
  mapX: Float32Array;
  mapY: Float32Array;
  /** Local anchor -> moving rotation in radians */
  rotation: Float32Array;
  /** Consistently matched area as a fraction of the anchor's usable area */
  coverage: number;
  matchedPatches: number;
  /** NCC between anchor and warped signal over the matched area */
  ncc: number;
  /** True when the matched area is large and consistent enough to be the same finger */
  accepted: boolean;
}

export const ELASTIC_MIN_COVERAGE = 0.18;
export const ELASTIC_MIN_PATCHES = 30;
export const ELASTIC_MIN_NCC = 0.22;
/**
 * Median distance (in ridge periods) of the patch matches from one global quadratic warp.
 * A tilted finger deforms smoothly; a different finger only matches by bending around each detail.
 */
export const ELASTIC_MAX_WARP_RESIDUAL = 0.43;
/**
 * A large, very consistent match may cover less: the anchor's usable area also holds skin
 * that another angle cannot show, and small differences in decoding shift the coverage.
 */
export const ELASTIC_STRONG_PATCHES = 60;
export const ELASTIC_STRONG_MAX_RESIDUAL = 0.33;
export const ELASTIC_STRONG_MIN_COVERAGE = 0.15;

const PATCH_MIN_NCC = 0.35;
const SEED_ROTATIONS_DEG = [-20, -15, -10, -5, 0, 5, 10, 15, 20];
const MAX_SEED_PATCHES = 28;
const MAX_REGIONS = 8;

interface Node {
  gx: number;
  gy: number;
  x: number;
  y: number;
  qx: number;
  qy: number;
  rot: number;
  score: number;
}

interface Template {
  x: number;
  y: number;
  dx: Float32Array;
  dy: Float32Array;
  values: Float32Array;
}

export function elasticRegister(params: {
  anchor: RidgeSignal;
  moving: RidgeSignal;
  width: number;
  height: number;
  ridgePeriodPx: number;
  prior: AffinePrior;
}): ElasticWarp | null {
  const { anchor, moving, width, height, prior } = params;
  const period = Math.min(14, Math.max(4, params.ridgePeriodPx));
  const step = Math.round(period * 2);
  const radius = Math.round(period * 2.8);
  const sampleStep = Math.max(2, Math.round(radius / 8));

  let validCount = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (anchor.valid[y * width + x] !== 1) continue;
      validCount++;
      sumX += x;
      sumY += y;
    }
  }
  if (validCount === 0) return null;

  const offsetsX: number[] = [];
  const offsetsY: number[] = [];
  for (let y = -radius; y <= radius; y += sampleStep) {
    for (let x = -radius; x <= radius; x += sampleStep) {
      offsetsX.push(x);
      offsetsY.push(y);
    }
  }
  const count = offsetsX.length;

  const template = (x: number, y: number): Template | null => {
    const values = new Float32Array(count);
    let usable = 0;
    let mean = 0;
    for (let i = 0; i < count; i++) {
      const px = Math.round(x + offsetsX[i]);
      const py = Math.round(y + offsetsY[i]);
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      const k = py * width + px;
      if (anchor.valid[k] !== 1) continue;
      usable++;
      values[i] = anchor.norm[k];
      mean += anchor.norm[k];
    }
    if (usable < count * 0.7) return null;
    mean /= usable;
    let energy = 0;
    for (let i = 0; i < count; i++) {
      const px = Math.round(x + offsetsX[i]);
      const py = Math.round(y + offsetsY[i]);
      const inside =
        px >= 0 && py >= 0 && px < width && py < height && anchor.valid[py * width + px] === 1;
      values[i] = inside ? values[i] - mean : 0;
      energy += values[i] * values[i];
    }
    if (energy < 1e-6) return null;
    const scale = 1 / Math.sqrt(energy);
    for (let i = 0; i < count; i++) values[i] *= scale;
    return { x, y, dx: Float32Array.from(offsetsX), dy: Float32Array.from(offsetsY), values };
  };

  const offsetCache = new Map<number, Int32Array>();
  const movingOffsets = (rot: number): Int32Array => {
    const key = Math.round(rot * 1000);
    let cached = offsetCache.get(key);
    if (!cached) {
      cached = new Int32Array(count * 2);
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      for (let i = 0; i < count; i++) {
        const rx = cos * offsetsX[i] - sin * offsetsY[i];
        const ry = sin * offsetsX[i] + cos * offsetsY[i];
        cached[i * 2] = Math.round(prior.a * rx + prior.b * ry);
        cached[i * 2 + 1] = Math.round(prior.c * rx + prior.d * ry);
      }
      offsetCache.set(key, cached);
    }
    return cached;
  };

  const score = (t: Template, offsets: Int32Array, qx: number, qy: number): number => {
    let dot = 0;
    let sum = 0;
    let sumSq = 0;
    let usable = 0;
    for (let i = 0; i < count; i++) {
      const px = qx + offsets[i * 2];
      const py = qy + offsets[i * 2 + 1];
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      const k = py * width + px;
      if (moving.valid[k] !== 1) continue;
      const v = moving.norm[k];
      usable++;
      dot += t.values[i] * v;
      sum += v;
      sumSq += v * v;
    }
    if (usable < count * 0.7) return -1;
    const variance = sumSq - (sum * sum) / usable;
    return variance > 1e-6 ? dot / Math.sqrt(variance) : -1;
  };

  const search = (
    t: Template,
    cx: number,
    cy: number,
    rotations: number[],
    span: number,
    stride: number,
  ) => {
    let best = { qx: cx, qy: cy, rot: rotations[0], score: -1 };
    for (const rot of rotations) {
      const offsets = movingOffsets(rot);
      for (let dy = -span; dy <= span; dy += stride) {
        for (let dx = -span; dx <= span; dx += stride) {
          const s = score(t, offsets, cx + dx, cy + dy);
          if (s > best.score) best = { qx: cx + dx, qy: cy + dy, rot, score: s };
        }
      }
    }
    return best;
  };

  const predict = (x: number, y: number) => ({
    x: Math.round(prior.a * x + prior.b * y + prior.tx),
    y: Math.round(prior.c * x + prior.d * y + prior.ty),
  });

  // Seeds: independent wide-range matches of patches spread over the usable area
  const spacing = Math.max(step, Math.round(Math.sqrt(validCount / MAX_SEED_PATCHES)));
  const candidates: Template[] = [];
  const centerX = sumX / validCount;
  const centerY = sumY / validCount;
  for (let y = radius; y < height - radius; y += spacing) {
    for (let x = radius; x < width - radius; x += spacing) {
      const t = template(x, y);
      if (t) candidates.push(t);
    }
  }
  candidates.sort(
    (a, b) => Math.hypot(a.x - centerX, a.y - centerY) - Math.hypot(b.x - centerX, b.y - centerY),
  );

  const searchSpan = Math.round(Math.min(width, height) * 0.12);
  const rotations = SEED_ROTATIONS_DEG.map((d) => (d * Math.PI) / 180);
  const seeds = candidates.slice(0, MAX_SEED_PATCHES).map((t) => {
    const expected = predict(t.x, t.y);
    const coarse = search(t, expected.x, expected.y, rotations, searchSpan, 2);
    return { t, ...search(t, coarse.qx, coarse.qy, [coarse.rot], 1, 1) };
  });
  seeds.sort((a, b) => b.score - a.score);

  const usableCells = validCount / (step * step);
  const rotStep = (3 * Math.PI) / 180;
  const neighbours = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  let bestRegion: Node[] = [];
  let bestSeed = { x: 0, y: 0 };
  let grown = 0;
  for (const seed of seeds) {
    if (grown >= MAX_REGIONS || bestRegion.length > usableCells * 0.5) break;
    if (seed.score < PATCH_MIN_NCC) break;
    const alreadyCovered = bestRegion.some(
      (n) =>
        Math.hypot(n.x - seed.t.x, n.y - seed.t.y) < step &&
        Math.hypot(n.qx - seed.qx - (n.x - seed.t.x), n.qy - seed.qy - (n.y - seed.t.y)) < period,
    );
    if (alreadyCovered) continue;
    grown++;

    const first: Node = {
      gx: 0,
      gy: 0,
      x: seed.t.x,
      y: seed.t.y,
      qx: seed.qx,
      qy: seed.qy,
      rot: seed.rot,
      score: seed.score,
    };
    const visited = new Set<string>(['0,0']);
    const region = [first];
    const queue = [first];
    while (queue.length > 0) {
      let top = 0;
      for (let i = 1; i < queue.length; i++) if (queue[i].score > queue[top].score) top = i;
      const node = queue[top];
      queue[top] = queue[queue.length - 1];
      queue.pop();
      const cos = Math.cos(node.rot);
      const sin = Math.sin(node.rot);
      for (const [ax, ay] of neighbours) {
        const gx = node.gx + ax;
        const gy = node.gy + ay;
        const key = `${gx},${gy}`;
        if (visited.has(key)) continue;
        const x = first.x + gx * step;
        const y = first.y + gy * step;
        const t = template(x, y);
        if (!t) continue;
        const rx = (cos * ax - sin * ay) * step;
        const ry = (sin * ax + cos * ay) * step;
        const match = search(
          t,
          Math.round(node.qx + prior.a * rx + prior.b * ry),
          Math.round(node.qy + prior.c * rx + prior.d * ry),
          [node.rot - rotStep, node.rot, node.rot + rotStep],
          3,
          1,
        );
        if (match.score < PATCH_MIN_NCC) continue;
        visited.add(key);
        const next = { gx, gy, x, y, ...match };
        region.push(next);
        queue.push(next);
      }
    }
    if (region.length > bestRegion.length) {
      bestRegion = region;
      bestSeed = { x: first.x, y: first.y };
    }
  }
  if (bestRegion.length < 6) return null;

  // Smooth warp: weighted local affine fit around every lattice point
  const lattice = new Map<string, Node>();
  for (const n of bestRegion) lattice.set(`${n.gx},${n.gy}`, n);

  const fitAt = (source: Map<string, Node>, gx: number, gy: number, reach: number) => {
    let s = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    const ru = [0, 0, 0];
    const rv = [0, 0, 0];
    let rot = 0;
    let used = 0;
    for (let j = -reach; j <= reach; j++) {
      for (let i = -reach; i <= reach; i++) {
        const n = source.get(`${gx + i},${gy + j}`);
        if (!n) continue;
        const w = n.score * Math.exp(-(i * i + j * j) / (reach * 1.5));
        const u = n.qx - (prior.a * n.x + prior.b * n.y);
        const v = n.qy - (prior.c * n.x + prior.d * n.y);
        s += w;
        sx += w * i;
        sy += w * j;
        sxx += w * i * i;
        sxy += w * i * j;
        syy += w * j * j;
        ru[0] += w * u;
        ru[1] += w * u * i;
        ru[2] += w * u * j;
        rv[0] += w * v;
        rv[1] += w * v * i;
        rv[2] += w * v * j;
        rot += w * n.rot;
        used++;
      }
    }
    if (used < 3) return null;
    // Ridge regularization on the slopes keeps collinear neighbourhoods solvable
    const xx = sxx + 0.05 * s;
    const yy = syy + 0.05 * s;
    const c0 = xx * yy - sxy * sxy;
    const c1 = sxy * sy - sx * yy;
    const c2 = sx * sxy - xx * sy;
    const det = s * c0 + sx * c1 + sy * c2;
    if (Math.abs(det) < 1e-9) return null;
    const x = first0(ru, c0, c1, c2, det);
    const y = first0(rv, c0, c1, c2, det);
    const px = bestSeed.x + gx * step;
    const py = bestSeed.y + gy * step;
    return {
      gx,
      gy,
      x: px,
      y: py,
      qx: prior.a * px + prior.b * py + x,
      qy: prior.c * px + prior.d * py + y,
      rot: rot / s,
      score: 1,
    };
  };

  const consistent = new Map<string, Node>();
  for (const [key, n] of lattice) {
    const fit = fitAt(lattice, n.gx, n.gy, 2);
    if (fit && Math.hypot(fit.qx - n.qx, fit.qy - n.qy) <= period * 0.6) consistent.set(key, n);
  }
  const smooth = new Map<string, Node>();
  for (const [key, n] of consistent) {
    const fit = fitAt(consistent, n.gx, n.gy, 2);
    if (fit) smooth.set(key, fit);
  }
  const matched = [...smooth.values()];
  if (matched.length < 6) return null;
  const smoothness = quadraticResidual([...consistent.values()]) / period;
  // Extrapolate two lattice rings so unreadable spots next to the match stay covered
  const extended = new Map(smooth);
  for (let ring = 0; ring < 2; ring++) {
    const added: Node[] = [];
    for (const n of extended.values()) {
      for (const [ax, ay] of neighbours) {
        if (extended.has(`${n.gx + ax},${n.gy + ay}`)) continue;
        const fit = fitAt(extended, n.gx + ax, n.gy + ay, 2);
        if (fit) added.push(fit);
      }
    }
    for (const n of added) extended.set(`${n.gx},${n.gy}`, n);
  }

  const total = width * height;
  const mapX = new Float32Array(total).fill(-1);
  const mapY = new Float32Array(total).fill(-1);
  const rotation = new Float32Array(total);
  const priorRotation = Math.atan2(prior.c - prior.b, prior.a + prior.d);
  let n = 0;
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  let sab = 0;
  for (let y = 0; y < height; y++) {
    const fy = (y - bestSeed.y) / step;
    const gy = Math.floor(fy);
    for (let x = 0; x < width; x++) {
      const fx = (x - bestSeed.x) / step;
      const gx = Math.floor(fx);
      let w = 0;
      let qx = 0;
      let qy = 0;
      let rot = 0;
      for (let j = 0; j <= 1; j++) {
        for (let i = 0; i <= 1; i++) {
          const node = extended.get(`${gx + i},${gy + j}`);
          if (!node) continue;
          const weight = (1 - Math.abs(fx - gx - i)) * (1 - Math.abs(fy - gy - j)) + 1e-6;
          // Carry each node's position over to this pixel before blending
          const ox = x - node.x;
          const oy = y - node.y;
          w += weight;
          qx += weight * (node.qx + prior.a * ox + prior.b * oy);
          qy += weight * (node.qy + prior.c * ox + prior.d * oy);
          rot += weight * node.rot;
        }
      }
      if (w <= 0) continue;
      const k = y * width + x;
      mapX[k] = qx / w;
      mapY[k] = qy / w;
      rotation[k] = rot / w + priorRotation;

      if (anchor.valid[k] !== 1 || !smooth.has(`${Math.round(fx)},${Math.round(fy)}`)) continue;
      const mx = Math.round(mapX[k]);
      const my = Math.round(mapY[k]);
      if (mx < 0 || my < 0 || mx >= width || my >= height) continue;
      const m = my * width + mx;
      if (moving.valid[m] !== 1) continue;
      const a = anchor.norm[k];
      const b = moving.norm[m];
      n++;
      sa += a;
      sb += b;
      saa += a * a;
      sbb += b * b;
      sab += a * b;
    }
  }

  const energy = (saa - (sa * sa) / n) * (sbb - (sb * sb) / n);
  const ncc = n > 0 && energy > 1e-9 ? (sab - (sa * sb) / n) / Math.sqrt(energy) : 0;
  const coverage = Math.min(1, matched.length / usableCells);
  const strong =
    matched.length >= ELASTIC_STRONG_PATCHES && smoothness <= ELASTIC_STRONG_MAX_RESIDUAL;
  return {
    mapX,
    mapY,
    rotation,
    coverage,
    matchedPatches: matched.length,
    ncc,
    accepted:
      coverage >= (strong ? ELASTIC_STRONG_MIN_COVERAGE : ELASTIC_MIN_COVERAGE) &&
      matched.length >= ELASTIC_MIN_PATCHES &&
      smoothness <= ELASTIC_MAX_WARP_RESIDUAL &&
      ncc >= ELASTIC_MIN_NCC,
  };
}

/** Median pixel error of a global quadratic warp fitted to the patch matches */
function quadraticResidual(nodes: Node[]): number {
  const basis = (n: Node) => {
    const u = n.x / 100;
    const v = n.y / 100;
    return [1, u, v, u * u, u * v, v * v];
  };
  const rows = nodes.map(basis);
  const solve = (target: number[]) => {
    const m = Array.from({ length: 6 }, () => new Array<number>(7).fill(0));
    rows.forEach((r, k) => {
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 6; j++) m[i][j] += r[i] * r[j];
        m[i][6] += r[i] * target[k];
      }
    });
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        const f = m[j][i] / (m[i][i] || 1e-9);
        for (let k = i; k < 7; k++) m[j][k] -= f * m[i][k];
      }
    }
    const c = new Array<number>(6).fill(0);
    for (let i = 5; i >= 0; i--) {
      let v = m[i][6];
      for (let j = i + 1; j < 6; j++) v -= m[i][j] * c[j];
      c[i] = v / (m[i][i] || 1e-9);
    }
    return c;
  };
  const cx = solve(nodes.map((n) => n.qx));
  const cy = solve(nodes.map((n) => n.qy));
  const errors = rows
    .map((r, k) => {
      const x = r.reduce((sum, v, i) => sum + v * cx[i], 0);
      const y = r.reduce((sum, v, i) => sum + v * cy[i], 0);
      return Math.hypot(x - nodes[k].qx, y - nodes[k].qy);
    })
    .sort((a, b) => a - b);
  return errors[errors.length >> 1];
}

/** Constant term of the 3x3 normal equations, given the first cofactor row */
function first0(r: number[], c0: number, c1: number, c2: number, det: number): number {
  return (r[0] * c0 + r[1] * c1 + r[2] * c2) / det;
}

/**
 * Per-pixel trust [0..1] in a warped frame. Where the anchor is readable the ridges
 * must agree locally; unreadable anchor spots are filled only next to agreeing areas.
 */
export function computeLocalTrust(params: {
  anchor: RidgeSignal;
  warped: RidgeSignal;
  width: number;
  height: number;
  ridgePeriodPx: number;
  /** Glare-clipped anchor pixels, which a registered frame may always fill */
  anchorGlare?: Uint8Array;
}): Float32Array {
  const { anchor, warped, width, height, anchorGlare } = params;
  const radius = Math.round(Math.min(14, Math.max(4, params.ridgePeriodPx)) * 1.5);
  const total = width * height;
  const both = new Float32Array(total);
  const a = new Float32Array(total);
  const b = new Float32Array(total);
  const aa = new Float32Array(total);
  const bb = new Float32Array(total);
  const ab = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    if (anchor.valid[i] !== 1 || warped.valid[i] !== 1) continue;
    both[i] = 1;
    a[i] = anchor.norm[i];
    b[i] = warped.norm[i];
    aa[i] = a[i] * a[i];
    bb[i] = b[i] * b[i];
    ab[i] = a[i] * b[i];
  }
  const [n, sa, sb, saa, sbb, sab] = [both, a, b, aa, bb, ab].map((v) =>
    boxSum(v, width, height, radius),
  );

  const trust = new Float32Array(total);
  const agreeing = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    if (both[i] !== 1 || n[i] < radius * radius) continue;
    const energy = (saa[i] - (sa[i] * sa[i]) / n[i]) * (sbb[i] - (sb[i] * sb[i]) / n[i]);
    if (energy <= 1e-9) continue;
    const ncc = (sab[i] - (sa[i] * sb[i]) / n[i]) / Math.sqrt(energy);
    trust[i] = Math.min(1, Math.max(0, (ncc - 0.2) / 0.3));
    if (trust[i] >= 0.5) agreeing[i] = 1;
  }

  const nearby = boxSum(agreeing, width, height, radius * 2);
  for (let i = 0; i < total; i++) {
    if (anchorGlare?.[i] === 1 || (anchor.valid[i] !== 1 && nearby[i] >= radius * radius)) {
      trust[i] = 1;
    }
  }
  return trust;
}

function boxSum(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += src[y * width + x];
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + row;
    }
  }
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width, x + radius + 1);
      out[y * width + x] =
        integral[y1 * stride + x1] -
        integral[y0 * stride + x1] -
        integral[y1 * stride + x0] +
        integral[y0 * stride + x0];
    }
  }
  return out;
}
