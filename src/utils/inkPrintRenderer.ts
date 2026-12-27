/**
 * Realistic Hand-Taken Ink Pad Fingerprint Renderer ("Tintenabdruck (Handabnahme)")
 * ----------------------------------------------------------------------------
 * Transforms the pixel-exact 1:1 papillary ridge alpha field into an authentic
 * hand-rolled stamp-pad ink impression on a clean neutral archival paper ground.
 *
 * Key properties:
 * - 100% anatomical fidelity: strictly derived from the real extracted ridge alpha
 *   (never invents lines or smudges outside the real fingerprint).
 * - Neutral archival paper ground (#F4F3F0) with ultra-subtle micro paper grain.
 * - Realistic finger-pad pressure falloff (fuller center, soft natural outer edge).
 * - Authentic stamp-pad ink transfer texture (micro ink density variation + subtle
 *   capillary paper absorption along dense ridges).
 */

export interface InkPrintRenderOptions {
  width: number;
  height: number;
  /** High-res 1:1 ridge alpha buffer (0..255, length = width * height) */
  alpha: Uint8ClampedArray;
  /** Optional deterministic seed for micro ink/paper grain */
  seed?: number;
}

/** Fast deterministic 2D hash in [0, 1) */
function hash2d(ix: number, iy: number, seed: number): number {
  let n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  n = (n ^ (n >>> 13)) * 1274126177;
  n = n ^ (n >>> 16);
  return (n >>> 0) / 4294967296;
}

/** Smooth bilinear value noise in [0, 1] */
function smoothNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hash2d(ix, iy, seed);
  const b = hash2d(ix + 1, iy, seed);
  const c = hash2d(ix, iy + 1, seed);
  const d = hash2d(ix + 1, iy + 1, seed);

  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * Separable box blur on ridge alpha to simulate subtle capillary ink absorption
 * into neutral paper fibers directly adjacent to ink ridges.
 */
function computeCapillaryHalo(
  alpha: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  const len = width * height;
  const tmp = new Float32Array(len);
  const out = new Float32Array(len);
  const r = Math.max(1, Math.min(4, Math.round(radius)));
  const invSpan = 1 / (2 * r + 1);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      const cx = k < 0 ? 0 : k >= width ? width - 1 : k;
      sum += alpha[row + cx];
    }
    for (let x = 0; x < width; x++) {
      tmp[row + x] = sum * invSpan;
      const removeX = x - r < 0 ? 0 : x - r;
      const addX = x + r + 1 >= width ? width - 1 : x + r + 1;
      sum += alpha[row + addX] - alpha[row + removeX];
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      const cy = k < 0 ? 0 : k >= height ? height - 1 : k;
      sum += tmp[cy * width + x];
    }
    for (let y = 0; y < height; y++) {
      out[y * width + x] = (sum * invSpan) / 255;
      const removeY = y - r < 0 ? 0 : y - r;
      const addY = y + r + 1 >= height ? height - 1 : y + r + 1;
      sum += tmp[addY * width + x] - tmp[removeY * width + x];
    }
  }

  return out;
}

/**
 * Pure RGBA buffer renderer (runs identically in browser Canvas and Node.js unit tests).
 */
export function renderRealisticInkPrintRgba(options: InkPrintRenderOptions): Uint8ClampedArray {
  const { width, height, alpha } = options;
  const seed = options.seed ?? 137;
  const total = width * height;
  const rgba = new Uint8ClampedArray(total * 4);

  // 1. Find centroid and natural pad radii of the real fingerprint ridges
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let sumX = 0;
  let sumY = 0;
  let sumW = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const a = alpha[row + x];
      if (a > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sumX += x * a;
        sumY += y * a;
        sumW += a;
      }
    }
  }

  const hasRidges = sumW > 0 && maxX > minX && maxY > minY;
  const cx = hasRidges ? sumX / sumW : width * 0.5;
  const cy = hasRidges ? sumY / sumW : height * 0.5;
  const rx = hasRidges ? Math.max(12, (maxX - minX) * 0.54) : width * 0.36;
  const ry = hasRidges ? Math.max(12, (maxY - minY) * 0.54) : height * 0.42;

  // Scale noise frequencies to resolution so 400px tests & 2400px exports look identical
  const longEdge = Math.max(width, height);
  const scaleRef = Math.max(0.35, longEdge / 1200);
  const haloRadius = Math.max(1, Math.min(3, Math.round(scaleRef * 1.4)));
  const halo = hasRidges ? computeCapillaryHalo(alpha, width, height, haloRadius) : new Float32Array(total);

  // Neutral archival stationery paper (#F4F3F0) — calm, completely neutral ground
  const paperBaseR = 244;
  const paperBaseG = 243;
  const paperBaseB = 240;

  // Authentic stamp-pad ink tone: deep graphite / subtle blue-black (like classic black ink pad)
  const heavyInkR = 24;
  const heavyInkG = 26;
  const heavyInkB = 31;
  const lightInkR = 56;
  const lightInkG = 58;
  const lightInkB = 64;

  const macroFreq = 0.011 / scaleRef;
  const midFreq = 0.055 / scaleRef;
  const fineFreq = 0.24 / scaleRef;
  const paperFreq = 0.14 / scaleRef;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    const nyPaper = (y - height * 0.5) / Math.max(1, height * 0.5);
    const dyPad = (y - cy) / ry;

    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const p4 = idx * 4;

      // Subtle neutral paper texture (extremely restrained ±2.5 RGB, zero color cast)
      const nxPaper = (x - width * 0.5) / Math.max(1, width * 0.5);
      const subtleVignette = (nxPaper * nxPaper + nyPaper * nyPaper) * 2.2;
      const paperGrain =
        (smoothNoise(x * paperFreq, y * paperFreq, seed + 19) - 0.5) * 4.2 +
        (hash2d(x, y, seed + 7) - 0.5) * 1.6;

      const bgR = Math.max(228, Math.min(250, paperBaseR - subtleVignette + paperGrain));
      const bgG = Math.max(227, Math.min(249, paperBaseG - subtleVignette + paperGrain));
      const bgB = Math.max(224, Math.min(246, paperBaseB - subtleVignette + paperGrain * 0.95));

      const rawA = alpha[idx] / 255;
      const hA = halo[idx];

      if (rawA <= 0.002 && hA <= 0.02) {
        rgba[p4] = Math.round(bgR);
        rgba[p4 + 1] = Math.round(bgG);
        rgba[p4 + 2] = Math.round(bgB);
        rgba[p4 + 3] = 255;
        continue;
      }

      // Natural finger-pad pressure distribution (richer in the fleshy center, gently tapering toward the curved edge)
      const dxPad = (x - cx) / rx;
      const rPad = Math.sqrt(dxPad * dxPad + dyPad * dyPad);
      const edgePressure =
        rPad <= 0.35
          ? 1.0
          : Math.max(0.46, 1.0 - Math.pow((rPad - 0.35) / 0.72, 1.35) * 0.48);

      // Organic hand-pressure mottling (broad gentle variation like real hand-rolled ink pad)
      const macroPressure = 0.88 + smoothNoise(x * macroFreq, y * macroFreq, seed + 31) * 0.18;

      // Micro ink-pad transfer texture & microscopic sweat-pore / fiber stipple strictly inside ridge
      const midInk = smoothNoise(x * midFreq, y * midFreq, seed + 53);
      const finePore = smoothNoise(x * fineFreq, y * fineFreq, seed + 97);

      // Keep ridge core solid while letting tiny natural dry-ink micro-variations breathe
      const inkTransfer = Math.max(
        0.44,
        Math.min(1.02, edgePressure * macroPressure * (0.85 + midInk * 0.19) * (0.88 + finePore * 0.15)),
      );

      // Effective ridge coverage + subtle capillary ink-into-paper bleed
      const ridgeCov = Math.min(1, Math.pow(rawA, 0.92) * inkTransfer);
      const capillaryCov = Math.min(0.2, hA * 0.2 * edgePressure * (0.8 + midInk * 0.25));
      const combinedInk = Math.min(1, ridgeCov + capillaryCov * (1 - ridgeCov));

      // Blend ink tone between dense stamp-pad black and slightly lighter graphite ink
      const densityTone = Math.min(1, Math.max(0, (inkTransfer - 0.52) / 0.48));
      const inkR = lightInkR + (heavyInkR - lightInkR) * densityTone;
      const inkG = lightInkG + (heavyInkG - lightInkG) * densityTone;
      const inkB = lightInkB + (heavyInkB - lightInkB) * densityTone;

      rgba[p4] = Math.round(bgR * (1 - combinedInk) + inkR * combinedInk);
      rgba[p4 + 1] = Math.round(bgG * (1 - combinedInk) + inkG * combinedInk);
      rgba[p4 + 2] = Math.round(bgB * (1 - combinedInk) + inkB * combinedInk);
      rgba[p4 + 3] = 255;
    }
  }

  return rgba;
}

/**
 * Browser Canvas wrapper producing a 300-DPI hand-taken ink-pad fingerprint canvas.
 */
export function renderRealisticInkPrintCanvas(
  width: number,
  height: number,
  alpha: Uint8ClampedArray,
  seed?: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(width, height);
  const rgba = renderRealisticInkPrintRgba({ width, height, alpha, seed });
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  return canvas;
}
