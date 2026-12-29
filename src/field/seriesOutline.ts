import { extractSeriesReferenceGeometry, type SeriesContourPoint } from './seriesMatchGuard';

/** Silhouette of the first series shot, in normalized coordinates of the whole captured frame */
export interface SeriesFrameOutline {
  points: SeriesContourPoint[];
  frameWidth: number;
  frameHeight: number;
}

const ROI_FRACTION = 0.7;

/**
 * Traces the fingertip in the central region of the first shot.
 * Returns null when no real silhouette was found (never a placeholder ellipse).
 */
export function extractSeriesFrameOutline(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): SeriesFrameOutline | null {
  const roiW = Math.round(width * ROI_FRACTION);
  const roiH = Math.round(height * ROI_FRACTION);
  const offX = Math.round((width - roiW) / 2);
  const offY = Math.round((height - roiH) / 2);
  const roi = new Uint8ClampedArray(roiW * roiH * 4);
  for (let y = 0; y < roiH; y++) {
    const start = ((y + offY) * width + offX) * 4;
    roi.set(rgba.subarray(start, start + roiW * 4), y * roiW * 4);
  }

  const geo = extractSeriesReferenceGeometry(roi, roiW, roiH, 0);
  if (!geo.valid || geo.usedFallbackContour) return null;

  return {
    points: geo.contourPoints.map((p) => ({
      x: (offX + p.x * roiW) / width,
      y: (offY + p.y * roiH) / height,
    })),
    frameWidth: width,
    frameHeight: height,
  };
}

/** Places the outline where the frame appears in a viewport that shows it with `object-fit: cover`. */
export function mapOutlineToViewport(
  outline: SeriesFrameOutline,
  viewWidth: number,
  viewHeight: number,
): SeriesContourPoint[] {
  const scale = Math.max(viewWidth / outline.frameWidth, viewHeight / outline.frameHeight);
  const drawnW = outline.frameWidth * scale;
  const drawnH = outline.frameHeight * scale;
  return outline.points.map((p) => ({
    x: (viewWidth - drawnW) / 2 + p.x * drawnW,
    y: (viewHeight - drawnH) / 2 + p.y * drawnH,
  }));
}
