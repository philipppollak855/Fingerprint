import type { FineTuneSettings } from '../types';
import {
  computeFineTuneThresholdParams,
  renderAlphaFromRidgeField,
  type CachedRidgeField,
} from './fingerprintExtractor';

export interface SvgVectorizeOptions {
  /** Fill color for ridge contours (default deep engraving charcoal #0E0E0E) */
  color?: string;
  /** Target longest edge in SVG viewBox units (default 2400 for 300-DPI print/CAD parity) */
  targetLongEdge?: number;
  /** Crop tightly around extracted ridge bounds with clean margin (default true) */
  cropToContent?: boolean;
  /** Douglas-Peucker simplification tolerance in source-grid pixels (default 0.26) */
  simplifyTolerance?: number;
  /** Minimum closed contour area in source-grid px^2 to discard micro-dust (default 1.6) */
  minLoopArea?: number;
}

export interface SvgVectorizeResult {
  svg: string;
  dataUrl: string;
  width: number;
  height: number;
  contourCount: number;
  pathLength: number;
}

interface Pt {
  x: number;
  y: number;
}

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * UTF-8 safe base64 encoder for SVG XML strings that works identically in
 * browsers (`btoa`) and Node.js (`Buffer.from`, used by unit tests).
 */
export function encodeSvgToDataUrl(svgXml: string): string {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return `data:image/svg+xml;base64,${Buffer.from(svgXml, 'utf8').toString('base64')}`;
  }
  const bytes = new TextEncoder().encode(svgXml);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

/**
 * Signed polygon area via shoelace formula (used to discard sub-pixel dust loops).
 */
function polygonAreaAbs(pts: Pt[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

function pointToSegmentDistSq(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    const ex = p.x - a.x;
    const ey = p.y - a.y;
    return ex * ex + ey * ey;
  }
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  const ex = p.x - projX;
  const ey = p.y - projY;
  return ex * ex + ey * ey;
}

function simplifyOpenPolyline(pts: Pt[], tolSq: number): Pt[] {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxDistSq = -1;
    let maxIdx = -1;
    const a = pts[start];
    const b = pts[end];
    for (let i = start + 1; i < end; i++) {
      const dSq = pointToSegmentDistSq(pts[i], a, b);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }
    if (maxDistSq > tolSq && maxIdx > start && maxIdx < end) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

/**
 * Simplifies a closed contour loop cleanly by splitting at the two farthest vertices
 * so start/end seam points never create flat spots or spikes.
 */
function simplifyClosedLoop(pts: Pt[], tolerance: number): Pt[] {
  const n = pts.length;
  if (n <= 4 || tolerance <= 0) return pts;

  const anchor = pts[0];
  let farIdx = Math.floor(n / 2);
  let farDistSq = -1;
  for (let i = 1; i < n; i++) {
    const dx = pts[i].x - anchor.x;
    const dy = pts[i].y - anchor.y;
    const dSq = dx * dx + dy * dy;
    if (dSq > farDistSq) {
      farDistSq = dSq;
      farIdx = i;
    }
  }

  const tolSq = tolerance * tolerance;
  const half1 = simplifyOpenPolyline(pts.slice(0, farIdx + 1), tolSq);
  const half2 = simplifyOpenPolyline([...pts.slice(farIdx), anchor], tolSq);
  const combined = [...half1.slice(0, -1), ...half2.slice(0, -1)];
  return combined.length >= 3 ? combined : pts;
}

/**
 * Formats a coordinate with 1-decimal precision (strips trailing .0 for compact SVG paths).
 */
function fmtCoord(v: number): string {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/**
 * Builds a C1-smooth closed quadratic Bézier SVG path (`M ... Q ... Z`) using midpoint
 * spline interpolation. Guaranteed smooth tangents, zero ringing/overshoot, and 100%
 * compatible with Illustrator, CorelDRAW, Inkscape, and laser-engraving software.
 */
function closedLoopToSmoothSvgPath(pts: Pt[], scale: number, offsetX: number, offsetY: number): string {
  const n = pts.length;
  if (n < 3) return '';

  const sx = (p: Pt) => (p.x + offsetX) * scale;
  const sy = (p: Pt) => (p.y + offsetY) * scale;

  const last = pts[n - 1];
  const first = pts[0];
  const startMx = (sx(last) + sx(first)) * 0.5;
  const startMy = (sy(last) + sy(first)) * 0.5;

  const parts: string[] = [`M${fmtCoord(startMx)} ${fmtCoord(startMy)}`];
  for (let i = 0; i < n; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const cx = sx(curr);
    const cy = sy(curr);
    const mx = (cx + sx(next)) * 0.5;
    const my = (cy + sy(next)) * 0.5;
    parts.push(`Q${fmtCoord(cx)} ${fmtCoord(cy)} ${fmtCoord(mx)} ${fmtCoord(my)}`);
  }
  parts.push('Z');
  return parts.join('');
}

/**
 * Quantizes an edge crossing coordinate to an exact integer key so adjacent Marching Squares
 * cells share identical endpoint keys for O(N) closed-loop stitching.
 */
function edgePointKey(x: number, y: number): string {
  return `${Math.round(x * 32)},${Math.round(y * 32)}`;
}

function interpEdge(v0: number, v1: number, iso: number): number {
  const denom = v1 - v0;
  if (Math.abs(denom) < 1e-6) return 0.5;
  const t = (iso - v0) / denom;
  return Math.max(0.02, Math.min(0.98, t));
}

/**
 * Runs Marching Squares with sub-pixel linear interpolation on a 0-padded scalar field
 * and stitches all iso-contours into clean closed loops.
 */
function extractClosedIsoContours(
  scalar: Float32Array,
  pw: number,
  ph: number,
  iso: number,
): Pt[][] {
  const segments: Segment[] = [];

  for (let y = 0; y < ph - 1; y++) {
    const row0 = y * pw;
    const row1 = (y + 1) * pw;
    for (let x = 0; x < pw - 1; x++) {
      const tl = scalar[row0 + x];
      const tr = scalar[row0 + x + 1];
      const br = scalar[row1 + x + 1];
      const bl = scalar[row1 + x];

      const idx =
        (tl >= iso ? 8 : 0) |
        (tr >= iso ? 4 : 0) |
        (br >= iso ? 2 : 0) |
        (bl >= iso ? 1 : 0);

      if (idx === 0 || idx === 15) continue;

      // Edge crossing points (top=0, right=1, bottom=2, left=3)
      const topX = x + interpEdge(tl, tr, iso);
      const topY = y;
      const rightX = x + 1;
      const rightY = y + interpEdge(tr, br, iso);
      const bottomX = x + interpEdge(bl, br, iso);
      const bottomY = y + 1;
      const leftX = x;
      const leftY = y + interpEdge(tl, bl, iso);

      // Consistent winding: filled ridge interior stays on the right of each directed segment
      switch (idx) {
        case 1: // bl
          segments.push({ x1: leftX, y1: leftY, x2: bottomX, y2: bottomY });
          break;
        case 2: // br
          segments.push({ x1: bottomX, y1: bottomY, x2: rightX, y2: rightY });
          break;
        case 3: // bl + br
          segments.push({ x1: leftX, y1: leftY, x2: rightX, y2: rightY });
          break;
        case 4: // tr
          segments.push({ x1: rightX, y1: rightY, x2: topX, y2: topY });
          break;
        case 5: {
          // Saddle: bl + tr
          const center = (tl + tr + br + bl) * 0.25;
          if (center >= iso) {
            segments.push({ x1: leftX, y1: leftY, x2: topX, y2: topY });
            segments.push({ x1: rightX, y1: rightY, x2: bottomX, y2: bottomY });
          } else {
            segments.push({ x1: leftX, y1: leftY, x2: bottomX, y2: bottomY });
            segments.push({ x1: rightX, y1: rightY, x2: topX, y2: topY });
          }
          break;
        }
        case 6: // tr + br
          segments.push({ x1: bottomX, y1: bottomY, x2: topX, y2: topY });
          break;
        case 7: // all except tl
          segments.push({ x1: leftX, y1: leftY, x2: topX, y2: topY });
          break;
        case 8: // tl
          segments.push({ x1: topX, y1: topY, x2: leftX, y2: leftY });
          break;
        case 9: // tl + bl
          segments.push({ x1: topX, y1: topY, x2: bottomX, y2: bottomY });
          break;
        case 10: {
          // Saddle: tl + br
          const center = (tl + tr + br + bl) * 0.25;
          if (center >= iso) {
            segments.push({ x1: topX, y1: topY, x2: rightX, y2: rightY });
            segments.push({ x1: bottomX, y1: bottomY, x2: leftX, y2: leftY });
          } else {
            segments.push({ x1: topX, y1: topY, x2: leftX, y2: leftY });
            segments.push({ x1: bottomX, y1: bottomY, x2: rightX, y2: rightY });
          }
          break;
        }
        case 11: // all except tr
          segments.push({ x1: topX, y1: topY, x2: rightX, y2: rightY });
          break;
        case 12: // tl + tr
          segments.push({ x1: rightX, y1: rightY, x2: leftX, y2: leftY });
          break;
        case 13: // all except br
          segments.push({ x1: rightX, y1: rightY, x2: bottomX, y2: bottomY });
          break;
        case 14: // all except bl
          segments.push({ x1: bottomX, y1: bottomY, x2: leftX, y2: leftY });
          break;
      }
    }
  }

  // Build adjacency map from start-key -> list of segment indices
  const startMap = new Map<string, number[]>();
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const k = edgePointKey(seg.x1, seg.y1);
    const list = startMap.get(k);
    if (list) list.push(i);
    else startMap.set(k, [i]);
  }

  const used = new Uint8Array(segments.length);
  const loops: Pt[][] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const first = segments[i];
    const startKey = edgePointKey(first.x1, first.y1);
    const pts: Pt[] = [
      { x: first.x1, y: first.y1 },
      { x: first.x2, y: first.y2 },
    ];

    let currKey = edgePointKey(first.x2, first.y2);
    let safety = 0;
    const maxSteps = segments.length + 2;

    while (currKey !== startKey && safety < maxSteps) {
      safety++;
      const candidates = startMap.get(currKey);
      if (!candidates) break;
      let nextIdx = -1;
      for (let c = 0; c < candidates.length; c++) {
        if (!used[candidates[c]]) {
          nextIdx = candidates[c];
          break;
        }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      const seg = segments[nextIdx];
      currKey = edgePointKey(seg.x2, seg.y2);
      if (currKey !== startKey) {
        pts.push({ x: seg.x2, y: seg.y2 });
      }
    }

    if (pts.length >= 3) {
      loops.push(pts);
    }
  }

  return loops;
}

/**
 * Vectorizes a forensic Gabor ridge field into a razor-sharp, infinitely scalable
 * SVG graphic (`<svg>` + `data:image/svg+xml;base64,...`) suitable for goldsmiths,
 * laser engraving, large-format printing, and CorelDRAW/Illustrator workflows.
 */
export function vectorizeRidgeFieldToSvg(
  field: CachedRidgeField,
  fineTune: FineTuneSettings,
  options: SvgVectorizeOptions = {},
): SvgVectorizeResult {
  const {
    color = '#0E0E0E',
    targetLongEdge = 2400,
    cropToContent = true,
    simplifyTolerance = 0.26,
    minLoopArea = 1.6,
  } = options;

  const { width, height, response, confidence, mask } = field;
  const { threshold, gain, cosA, sinA, fadeStart, fadeEnd, fadeSpan } =
    computeFineTuneThresholdParams(fineTune, mask);

  // Use native despeckled alpha as a fast 1px-dilated support gate so isolated noise never becomes SVG specks
  const nativeAlpha = renderAlphaFromRidgeField(field, fineTune);

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let hasContent = false;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (nativeAlpha[row + x] > 32) {
        hasContent = true;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (!hasContent || maxX <= minX + 4 || maxY <= minY + 4) {
    const emptyW = Math.round(targetLongEdge * (width / Math.max(width, height)));
    const emptyH = Math.round(targetLongEdge * (height / Math.max(width, height)));
    const emptySvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${emptyW} ${emptyH}" width="${emptyW}" height="${emptyH}"></svg>`;
    return {
      svg: emptySvg,
      dataUrl: encodeSvgToDataUrl(emptySvg),
      width: emptyW,
      height: emptyH,
      contourCount: 0,
      pathLength: 0,
    };
  }

  const padMargin = cropToContent ? Math.max(6, Math.round(Math.min(width, height) * 0.035)) : 0;
  const bx0 = cropToContent ? Math.max(0, minX - padMargin) : 0;
  const by0 = cropToContent ? Math.max(0, minY - padMargin) : 0;
  const bx1 = cropToContent ? Math.min(width - 1, maxX + padMargin) : width - 1;
  const by1 = cropToContent ? Math.min(height - 1, maxY + padMargin) : height - 1;

  const bw = bx1 - bx0 + 1;
  const bh = by1 - by0 + 1;

  // 1-pixel zero-padded continuous scalar field guarantees all contours close cleanly
  const pw = bw + 2;
  const ph = bh + 2;
  const scalar = new Float32Array(pw * ph);

  for (let ly = 0; ly < bh; ly++) {
    const sy = by0 + ly;
    const ny = sy / height - mask.cy;
    const srcRow = sy * width;
    const dstRow = (ly + 1) * pw + 1;

    for (let lx = 0; lx < bw; lx++) {
      const sx = bx0 + lx;
      const idx = srcRow + sx;

      // Support check: keep continuous values around real despeckled ridges so sub-pixel edges stay smooth
      const hasSupport =
        nativeAlpha[idx] > 0 ||
        (sx > 0 && nativeAlpha[idx - 1] > 0) ||
        (sx + 1 < width && nativeAlpha[idx + 1] > 0) ||
        (sy > 0 && nativeAlpha[idx - width] > 0) ||
        (sy + 1 < height && nativeAlpha[idx + width] > 0);
      if (!hasSupport) continue;

      const conf = confidence[idx];
      if (conf <= 0.05) continue;

      const nx = sx / width - mask.cx;
      const rxLoc = (nx * cosA + ny * sinA) / mask.rx;
      const ryLoc = (-nx * sinA + ny * cosA) / mask.ry;
      const dist = Math.sqrt(rxLoc * rxLoc + ryLoc * ryLoc);
      if (dist >= fadeEnd) continue;

      let maskWeight = 1;
      if (dist > fadeStart) {
        const t = Math.max(0, Math.min(1, (fadeEnd - dist) / fadeSpan));
        maskWeight = t * t * (3 - 2 * t);
      }

      const delta = response[idx] - threshold;
      if (delta <= 0) continue;

      const confWeight = conf < 0.3 ? conf / 0.3 : 1;
      const raw = Math.min(1, (delta * gain * maskWeight * confWeight) / 255);
      // Smooth continuous scalar in [0..1] for sub-pixel Marching Squares interpolation
      scalar[dstRow + lx] = raw * raw * (3 - 2 * raw);
    }
  }

  const rawLoops = extractClosedIsoContours(scalar, pw, ph, 0.46);

  const scale = targetLongEdge / Math.max(bw, bh);
  const outW = Math.max(64, Math.round(bw * scale));
  const outH = Math.max(64, Math.round(bh * scale));

  const pathFragments: string[] = [];
  for (let i = 0; i < rawLoops.length; i++) {
    const loop = rawLoops[i];
    if (polygonAreaAbs(loop) < minLoopArea) continue;
    const simplified = simplifyClosedLoop(loop, simplifyTolerance);
    if (simplified.length < 3) continue;
    // Subtract 1 from padded coordinates to align cleanly with (0..bw, 0..bh)
    const frag = closedLoopToSmoothSvgPath(simplified, scale, -1, -1);
    if (frag) pathFragments.push(frag);
  }

  const combinedPath = pathFragments.join('');
  const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : '#0E0E0E';

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${outW} ${outH}" width="${outW}" height="${outH}" shape-rendering="geometricPrecision">`,
    combinedPath
      ? `  <path fill="${safeColor}" fill-rule="evenodd" d="${combinedPath}"/>`
      : '',
    `</svg>`,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    svg,
    dataUrl: encodeSvgToDataUrl(svg),
    width: outW,
    height: outH,
    contourCount: pathFragments.length,
    pathLength: combinedPath.length,
  };
}
