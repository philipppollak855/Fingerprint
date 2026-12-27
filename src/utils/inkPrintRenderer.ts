/**
 * Realistic Hand-Taken Ink Pad Fingerprint Renderer ("Tintenabdruck")
 * -------------------------------------------------------------------
 * Transforms the pixel-exact 1:1 papillary ridge alpha field into an authentic
 * hand-rolled black stamp-pad ink impression on a clean, pure white neutral ground:
 *
 * - 100% anatomical fidelity: ink is placed strictly on the real extracted ridges
 *   (never invents lines or smudges outside the real fingerprint).
 * - Pure crisp white neutral background (#FFFFFF), zero beige tint or muddy halo.
 * - High-contrast deep black stamp-pad ink (#050506..#161618) with organic rough
 *   edge granulation, realistic microscopic sweat-pore dropouts along ridges, and
 *   uneven finger-pad contact pressure that breaks outer/lighter ridges into crisp
 *   stippled black flecks rather than soft gray blur.
 */

export interface InkPrintRenderOptions {
  width: number;
  height: number;
  /** High-res 1:1 ridge alpha buffer (0..255, length = width * height) */
  alpha: Uint8ClampedArray;
  /** Optional deterministic seed for micro ink granulation and sweat pores */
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

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Pure RGBA buffer renderer (runs identically in browser Canvas and Node.js unit tests).
 */
export function renderRealisticInkPrintRgba(options: InkPrintRenderOptions): Uint8ClampedArray {
  const { width, height, alpha } = options;
  const seed = options.seed ?? 137;
  const total = width * height;
  const rgba = new Uint8ClampedArray(total * 4);

  // 1. Locate centroid & natural fingertip oval radii of the real extracted ridges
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
  const rx = hasRidges ? Math.max(12, (maxX - minX) * 0.52) : width * 0.36;
  const ry = hasRidges ? Math.max(12, (maxY - minY) * 0.52) : height * 0.42;

  // Resolution-invariant spatial frequencies so 400px previews & 2400px exports match identically
  const longEdge = Math.max(width, height);
  const scaleRef = Math.max(0.32, longEdge / 1200);

  const macroFreq = 0.011 / scaleRef; // Broad uneven hand-pressure zones
  const dryPatchFreq = 0.038 / scaleRef; // Medium ink-pad contact variations
  const poreFreq = 0.145 / scaleRef; // Microscopic skin sweat pores along ridges
  const grainFreq = 0.31 / scaleRef; // Crisp stamp-pad granulation along edges & dry areas
  const microSpeckFreq = 0.62 / scaleRef; // Fine dry-ink micro-stipple

  // Pure deep black stamp-pad ink
  const heavyInk = 6;
  const dryInk = 26;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    const dyPad = (y - cy) / ry;

    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const p4 = idx * 4;

      const rawA = alpha[idx] / 255;

      // Pure crisp white neutral background strictly outside real ridges
      if (rawA <= 0.03) {
        rgba[p4] = 255;
        rgba[p4 + 1] = 255;
        rgba[p4 + 2] = 255;
        rgba[p4 + 3] = 255;
        continue;
      }

      // Natural curved fingertip contact pressure (rich center pad, crisp stippled breakup near rim)
      const dxPad = (x - cx) / rx;
      const rPad = Math.sqrt(dxPad * dxPad + dyPad * dyPad);
      const rimFalloff =
        rPad <= 0.48
          ? 1.0
          : Math.max(0.22, 1.0 - Math.pow((rPad - 0.48) / 0.54, 1.35) * 0.72);

      // Uneven hand-pressure patches (natural firmer/lighter contact zones as when rolled by hand)
      const macroNoise = smoothNoise(x * macroFreq, y * macroFreq, seed + 17);
      const dryPatch = smoothNoise(x * dryPatchFreq, y * dryPatchFreq, seed + 43);
      const handPressure = (0.72 + macroNoise * 0.34) * (0.82 + dryPatch * 0.24);

      // Multi-scale crisp stamp-pad granulation (gives organic rough hand-stamped texture)
      const g1 = smoothNoise(x * grainFreq, y * grainFreq, seed + 79);
      const g2 = smoothNoise(x * microSpeckFreq, y * microSpeckFreq, seed + 131);
      const pixelJitter = hash2d(x, y, seed + 211);
      const granulation = g1 * 0.5 + g2 * 0.34 + pixelJitter * 0.16;

      // Microscopic sweat pores along ridges: isolated high peaks punch crisp white pinpricks
      const poreField = smoothNoise(x * poreFreq, y * poreFreq, seed + 97);
      const poreField2 = smoothNoise(x * (poreFreq * 1.42) + 13.7, y * (poreFreq * 1.42) + 7.3, seed + 163);
      const poreSignal = poreField * 0.65 + poreField2 * 0.35;
      const poreCut = poreSignal > 0.72 ? smoothstep(0.72, 0.86, poreSignal) * 0.68 : 0;

      // Local contact density: firm center holds strong black ink; lighter zones & edges break into crisp flecks
      const contactStrength = clamp01(Math.pow(rawA, 0.78) * rimFalloff * handPressure);

      // High-contrast ink-transfer threshold: turns dry regions & ridge edges into crisp black specks on pure white
      const dryBreakup = (1.0 - contactStrength) * 0.78 + 0.24;
      const inkScore = contactStrength - (1.0 - granulation) * dryBreakup - poreCut;

      // Steep crisp S-curve -> true jet-black stamp ink vs pure white (no mushy gray wash!)
      const inkCoverage = smoothstep(0.28, 0.52, inkScore);

      if (inkCoverage <= 0.004) {
        rgba[p4] = 255;
        rgba[p4 + 1] = 255;
        rgba[p4 + 2] = 255;
        rgba[p4 + 3] = 255;
        continue;
      }

      // Subtle pure-black ink density variation (still neutral achromatic black, zero color cast)
      const inkTone = heavyInk + (dryInk - heavyInk) * (1 - clamp01(contactStrength * 1.15));
      const gray = Math.round(255 * (1 - inkCoverage) + inkTone * inkCoverage);

      rgba[p4] = gray;
      rgba[p4 + 1] = gray;
      rgba[p4 + 2] = gray;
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
