/**
 * Pure geometry and texture math for the 3D finger view (no DOM, no three.js).
 * The finger stands along +Y with its tip up; the volar pad faces +Z.
 */

export interface FingerMeshData {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /** Vertices per ring; first and last of a ring coincide at the seam on the back */
  columns: number;
  rows: number;
  /** Surface length from base to tip along the front */
  length: number;
  /** Surface distance from the base to the middle of the fingertip pad */
  padCenter: number;
}

export const FINGER_CIRCUMFERENCE = 5.6;
const BASE_Y = -3.1;
const SHOULDER_Y = 0.55;
const TIP_Y = 1.7;
const PAD_CENTER_Y = 0.25;

const bump = (v: number, center: number, width: number) => Math.exp(-(((v - center) / width) ** 2));

/** Height and half width of one cross section, t in [0, 1] from base to tip */
function section(t: number): { y: number; radius: number } {
  const shaftShare = 0.66;
  if (t <= shaftShare) {
    const y = BASE_Y + (t / shaftShare) * (SHOULDER_Y - BASE_Y);
    const taper = 1.02 - 0.08 * (t / shaftShare);
    // Knuckle below the crease of the end joint
    return { y, radius: taper + 0.07 * bump(y, -1.75, 0.4) - 0.035 * bump(y, -1.15, 0.18) };
  }
  const phi = ((t - shaftShare) / (1 - shaftShare)) * (Math.PI / 2);
  return { y: SHOULDER_Y + (TIP_Y - SHOULDER_Y) * Math.sin(phi), radius: 0.94 * Math.cos(phi) };
}

function surfacePoint(t: number, theta: number): [number, number, number] {
  const { y, radius } = section(t);
  const front = Math.cos(theta);
  // Fleshy pad in front, flatter nail side at the back
  const depth = front >= 0 ? 0.84 + 0.11 * bump(y, PAD_CENTER_Y, 0.75) : 0.74;
  return [radius * Math.sin(theta), y, radius * depth * front];
}

export function buildFingerMesh(columns = 193, rows = 221): FingerMeshData {
  const positions = new Float32Array(columns * rows * 3);
  const uvs = new Float32Array(columns * rows * 2);

  const meridian = new Float32Array(rows);
  let previous = surfacePoint(0, 0);
  let padCenter = 0;
  for (let i = 0; i < rows; i++) {
    const point = surfacePoint(i / (rows - 1), 0);
    if (i > 0) {
      meridian[i] =
        meridian[i - 1] + Math.hypot(point[1] - previous[1], point[2] - previous[2]);
    }
    if (point[1] <= PAD_CENTER_Y) padCenter = meridian[i];
    previous = point;
  }
  const length = meridian[rows - 1];

  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < columns; j++) {
      const u = j / (columns - 1);
      const k = i * columns + j;
      positions.set(surfacePoint(i / (rows - 1), (u - 0.5) * Math.PI * 2), k * 3);
      uvs.set([u, meridian[i] / length], k * 2);
    }
  }

  const indices = new Uint32Array((columns - 1) * (rows - 1) * 6);
  let n = 0;
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < columns - 1; j++) {
      const a = i * columns + j;
      indices.set([a, a + 1, a + columns + 1, a, a + columns + 1, a + columns], n);
      n += 6;
    }
  }
  return { positions, uvs, indices, columns, rows, length, padCenter };
}

/**
 * New view centre so that `point` stays under the cursor while the camera distance to it
 * changes by the factor `ratio`
 */
export function zoomAround(center: number, point: number, ratio: number) {
  return point - (point - center) * ratio;
}

/** Print on the scanned finger: reaches over the tip, keeping its aspect ratio */
export function printBox(radius: number, aspect: number, tipY: number) {
  const width = Math.min(2.5 * radius, 3.2 * radius * aspect);
  const height = width / aspect;
  return { width, height, centerY: tipY + 0.06 - height / 2 };
}

export interface InkMap {
  /** 0 = bare skin, 1 = ridge line */
  ink: Float32Array;
  /** Bounding box of the print, null when the image holds no lines */
  bounds: { x: number; y: number; width: number; height: number } | null;
}

/**
 * Reads ridge lines from a rendered print: transparent images carry them in the alpha channel,
 * opaque ones as dark pixels on a light ground.
 */
export function inkFromRgba(rgba: Uint8ClampedArray, width: number, height: number): InkMap {
  const total = width * height;
  let transparent = 0;
  for (let i = 0; i < total; i++) if (rgba[i * 4 + 3] < 16) transparent++;
  const useAlpha = transparent > total * 0.1;

  const ink = new Float32Array(total);
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const alpha = rgba[i * 4 + 3] / 255;
      const luma = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
      const value = useAlpha ? alpha : Math.min(1, Math.max(0, (225 - luma) / 160)) * alpha;
      ink[i] = value;
      if (value > 0.4) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }
  const bounds = x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  return { ink, bounds };
}

/** Where the print goes on the unrolled finger texture, keeping its aspect ratio */
export function padPlacement(
  mesh: Pick<FingerMeshData, 'length' | 'padCenter'>,
  textureWidth: number,
  textureHeight: number,
  printAspect: number,
): { x: number; y: number; width: number; height: number } {
  const unitsX = textureWidth / FINGER_CIRCUMFERENCE;
  const unitsY = textureHeight / mesh.length;
  const scale = Math.min(2.4, 2.7 * printAspect);
  const width = scale * unitsX;
  const height = (scale / printAspect) * unitsY;
  const centerY = textureHeight * (1 - mesh.padCenter / mesh.length);
  return { x: (textureWidth - width) / 2, y: centerY - height / 2, width, height };
}
