/** Helpers for a fusion canvas that reaches beyond the anchor photo */
import type { PreGaborRidgeComponents } from './fingerprintExtractor';
import type { ElasticWarp } from './elasticRegistration';

export type PixelMap = Pick<ElasticWarp, 'mapX' | 'mapY' | 'rotation'>;

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Plane = Float32Array | Uint8Array;

/** Places a plane at `rect` inside a larger canvas */
export function padPlane<T extends Plane>(src: T, rect: CanvasRect, width: number, height: number, fill = 0): T {
  const out = new (src.constructor as new (n: number) => T)(width * height);
  if (fill !== 0) out.fill(fill);
  for (let y = 0; y < rect.height; y++) {
    out.set(src.subarray(y * rect.width, (y + 1) * rect.width), (rect.y + y) * width + rect.x);
  }
  return out;
}

export function cropPlane<T extends Plane>(src: T, width: number, rect: CanvasRect): T {
  const out = new (src.constructor as new (n: number) => T)(rect.width * rect.height);
  for (let y = 0; y < rect.height; y++) {
    const from = (rect.y + y) * width + rect.x;
    out.set(src.subarray(from, from + rect.width), y * rect.width);
  }
  return out;
}

/** Fingertip pixels of one frame: the detected silhouette inside the mask ellipse */
export function fingertipShape(comp: PreGaborRidgeComponents): Uint8Array {
  const { width, height, mask, singleField } = comp;
  const sil = singleField.silhouetteMask;
  const rad = (mask.angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const ny = y / height - mask.cy;
    for (let x = 0; x < width; x++) {
      const nx = x / width - mask.cx;
      const u = (nx * cos + ny * sin) / mask.rx;
      const v = (-nx * sin + ny * cos) / mask.ry;
      const i = y * width + x;
      if (u * u + v * v <= 1 && (!sil || sil[i] > 0.25)) out[i] = 1;
    }
  }
  return out;
}

/**
 * Moves a map onto a canvas whose origin lies `offset` left of and above its own, and continues
 * it where it is undefined with the affine transform that fits its defined part best
 */
export function extendMap(
  map: PixelMap,
  mapWidth: number,
  mapHeight: number,
  offsetX: number,
  offsetY: number,
  width: number,
  height: number,
): PixelMap {
  const defined = (i: number) => map.mapX[i] !== -1 || map.mapY[i] !== -1;
  let n = 0;
  let sx = 0;
  let sy = 0;
  let su = 0;
  let sv = 0;
  let sr = 0;
  for (let y = 0; y < mapHeight; y += 4) {
    for (let x = 0; x < mapWidth; x += 4) {
      const i = y * mapWidth + x;
      if (!defined(i)) continue;
      n++;
      sx += x;
      sy += y;
      su += map.mapX[i];
      sv += map.mapY[i];
      sr += map.rotation[i];
    }
  }
  const mx = sx / n;
  const my = sy / n;
  let xx = 0;
  let xy = 0;
  let yy = 0;
  let xu = 0;
  let yu = 0;
  let xv = 0;
  let yv = 0;
  for (let y = 0; y < mapHeight; y += 4) {
    for (let x = 0; x < mapWidth; x += 4) {
      const i = y * mapWidth + x;
      if (!defined(i)) continue;
      const dx = x - mx;
      const dy = y - my;
      xx += dx * dx;
      xy += dx * dy;
      yy += dy * dy;
      xu += dx * map.mapX[i];
      yu += dy * map.mapX[i];
      xv += dx * map.mapY[i];
      yv += dy * map.mapY[i];
    }
  }
  const det = xx * yy - xy * xy;
  const usable = n >= 3 && det > 1e-6;
  const a = usable ? (xu * yy - yu * xy) / det : 0;
  const b = usable ? (yu * xx - xu * xy) / det : 0;
  const c = usable ? (xv * yy - yv * xy) / det : 0;
  const d = usable ? (yv * xx - xv * xy) / det : 0;

  const mapX = new Float32Array(width * height).fill(-1);
  const mapY = new Float32Array(width * height).fill(-1);
  const rotation = new Float32Array(width * height);
  for (let Y = 0; Y < height; Y++) {
    const y = Y - offsetY;
    for (let X = 0; X < width; X++) {
      const x = X - offsetX;
      const k = Y * width + X;
      const i = y * mapWidth + x;
      if (x >= 0 && y >= 0 && x < mapWidth && y < mapHeight && defined(i)) {
        mapX[k] = map.mapX[i];
        mapY[k] = map.mapY[i];
        rotation[k] = map.rotation[i];
      } else if (usable) {
        mapX[k] = su / n + a * (x - mx) + b * (y - my);
        mapY[k] = sv / n + c * (x - mx) + d * (y - my);
        rotation[k] = sr / n;
      }
    }
  }
  return { mapX, mapY, rotation };
}

/** Candidate pixels connected to the core; returns only the added ones */
export function connectedExtension(core: Uint8Array, candidate: Uint8Array, width: number): Uint8Array {
  const added = new Uint8Array(core.length);
  const queue: number[] = [];
  const visit = (i: number) => {
    if (i < 0 || i >= core.length || core[i] === 1 || added[i] === 1 || candidate[i] !== 1) return;
    added[i] = 1;
    queue.push(i);
  };
  const neighbours = (i: number) => {
    if (i % width > 0) visit(i - 1);
    if (i % width < width - 1) visit(i + 1);
    visit(i - width);
    visit(i + width);
  };
  for (let i = 0; i < core.length; i++) if (core[i] === 1) neighbours(i);
  for (let head = 0; head < queue.length; head++) neighbours(queue[head]);
  return added;
}
