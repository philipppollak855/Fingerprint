/**
 * Lightweight Live Glare-Gap Coverage Tracker (AbdruckMobil)
 * ----------------------------------------------------------------------------
 * Fast 16×20 oval-grid tracker (< 0.5 ms per live video frame) that maps initial
 * blown-out glare / unreadable cells from Shot 1 (`base`) and measures whether
 * subsequent tilted or 90°-LED frames fill those gaps with glare-free skin contrast.
 */

export const COVERAGE_GRID_COLS = 16;
export const COVERAGE_GRID_ROWS = 20;

export interface InitialGlareGrid {
  cols: number;
  rows: number;
  /** 1 = inside central fingertip oval, 0 = outside */
  ovalMask: Uint8Array;
  /** 1 = initial glare / unreadable gap in Shot 1 */
  initialGlare: Uint8Array;
  /** Accumulated 1 = gap has been closed by at least one subsequent frame */
  closedMask: Uint8Array;
  ovalCellCount: number;
  initialGlareCells: number;
}

export interface LiveCoverageGain {
  initialGlareCells: number;
  closedGlareCells: number;
  remainingGlareCells: number;
  remainingGlarePercent: number;
  combinedReadableEstimatePercent: number;
  /** Indices of cells closed specifically by the current frame (for calm green highlight) */
  newlyClosedCells: number[];
  /** Live cell states: 0 = outside/ok, 1 = still open glare gap, 2 = closed gap */
  cellStatus: Uint8Array;
  /** Mean brightness (0..255) inside the fingertip oval */
  ambientBrightnessMean: number;
}

function measureCellStats(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cols = COVERAGE_GRID_COLS,
  rows = COVERAGE_GRID_ROWS,
): {
  ovalMask: Uint8Array;
  glareFrac: Float32Array;
  contrastStd: Float32Array;
  meanLuma: Float32Array;
  ambientBrightnessMean: number;
} {
  const totalCells = cols * rows;
  const ovalMask = new Uint8Array(totalCells);
  const glareFrac = new Float32Array(totalCells);
  const contrastStd = new Float32Array(totalCells);
  const meanLuma = new Float32Array(totalCells);

  // Central fingertip oval matching CameraAssistantView overlay (~rx=0.34, ry=0.40)
  const roiX0 = Math.floor(width * 0.16);
  const roiX1 = Math.ceil(width * 0.84);
  const roiY0 = Math.floor(height * 0.10);
  const roiY1 = Math.ceil(height * 0.90);
  const roiW = Math.max(1, roiX1 - roiX0);
  const roiH = Math.max(1, roiY1 - roiY0);

  let ovalLumaSum = 0;
  let ovalLumaCount = 0;

  for (let r = 0; r < rows; r++) {
    const ny = ((r + 0.5) / rows - 0.5) * 2;
    const py0 = roiY0 + Math.floor((r / rows) * roiH);
    const py1 = Math.min(height, roiY0 + Math.ceil(((r + 1) / rows) * roiH));

    for (let c = 0; c < cols; c++) {
      const nx = ((c + 0.5) / cols - 0.5) * 2;
      const idx = r * cols + c;
      if (nx * nx + ny * ny > 1.0) continue;
      ovalMask[idx] = 1;

      const px0 = roiX0 + Math.floor((c / cols) * roiW);
      const px1 = Math.min(width, roiX0 + Math.ceil(((c + 1) / cols) * roiW));

      const stepX = Math.max(1, Math.floor((px1 - px0) / 4));
      const stepY = Math.max(1, Math.floor((py1 - py0) / 4));

      let sum = 0;
      let sumSq = 0;
      let glareHits = 0;
      let count = 0;

      for (let y = py0; y < py1; y += stepY) {
        const rowOff = y * width;
        for (let x = px0; x < px1; x += stepX) {
          const p = (rowOff + x) * 4;
          const rv = rgba[p];
          const gv = rgba[p + 1];
          const bv = rgba[p + 2];
          // Green+Blue ridge channel luma (avoids red flush distortion)
          const luma = gv * 0.6 + bv * 0.4;
          sum += luma;
          sumSq += luma * luma;
          const minC = rv < gv ? (rv < bv ? rv : bv) : gv < bv ? gv : bv;
          if (minC >= 238 || (gv >= 246 && bv >= 246)) {
            glareHits++;
          }
          count++;
        }
      }

      if (count > 0) {
        const mean = sum / count;
        const variance = Math.max(0, sumSq / count - mean * mean);
        meanLuma[idx] = mean;
        contrastStd[idx] = Math.sqrt(variance);
        glareFrac[idx] = glareHits / count;
        ovalLumaSum += mean;
        ovalLumaCount++;
      }
    }
  }

  return {
    ovalMask,
    glareFrac,
    contrastStd,
    meanLuma,
    ambientBrightnessMean: ovalLumaCount > 0 ? ovalLumaSum / ovalLumaCount : 120,
  };
}

/**
 * Builds the 16×20 initial glare/unreadable grid from Shot 1 (`base`).
 */
export function buildInitialGlareGrid(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): InitialGlareGrid {
  const cols = COVERAGE_GRID_COLS;
  const rows = COVERAGE_GRID_ROWS;
  const totalCells = cols * rows;
  const stats = measureCellStats(rgba, width, height, cols, rows);

  const initialGlare = new Uint8Array(totalCells);
  const closedMask = new Uint8Array(totalCells);
  let ovalCellCount = 0;
  let initialGlareCells = 0;

  for (let i = 0; i < totalCells; i++) {
    if (stats.ovalMask[i] !== 1) continue;
    ovalCellCount++;
    // Flag specularly clipped cells OR severely washed-out/flat dark cells as gaps
    const isGlare = stats.glareFrac[i] >= 0.16;
    const isFlatUnreadable = stats.contrastStd[i] < 3.2 && (stats.meanLuma[i] > 215 || stats.meanLuma[i] < 32);
    if (isGlare || isFlatUnreadable) {
      initialGlare[i] = 1;
      initialGlareCells++;
    }
  }

  return {
    cols,
    rows,
    ovalMask: stats.ovalMask,
    initialGlare,
    closedMask,
    ovalCellCount,
    initialGlareCells,
  };
}

/**
 * Evaluates live frame coverage against the Shot 1 glare grid without mutating `grid`.
 * Set `commitToGrid = true` when a step shot is captured so closed gaps accumulate across steps.
 */
export function evaluateLiveCoverageGain(
  grid: InitialGlareGrid,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  commitToGrid = false,
): LiveCoverageGain {
  const stats = measureCellStats(rgba, width, height, grid.cols, grid.rows);
  const totalCells = grid.cols * grid.rows;
  const cellStatus = new Uint8Array(totalCells);
  const newlyClosedCells: number[] = [];

  let closedGlareCells = 0;
  let readableOvalCells = 0;

  for (let i = 0; i < totalCells; i++) {
    if (grid.ovalMask[i] !== 1) continue;

    const liveGlareFree = stats.glareFrac[i] < 0.08 && stats.meanLuma[i] >= 30 && stats.meanLuma[i] <= 232;
    const liveHasTexture = stats.contrastStd[i] >= 3.4;

    if (grid.initialGlare[i] === 1) {
      if (grid.closedMask[i] === 1) {
        cellStatus[i] = 2;
        closedGlareCells++;
        readableOvalCells++;
      } else if (liveGlareFree && liveHasTexture) {
        cellStatus[i] = 2;
        closedGlareCells++;
        readableOvalCells++;
        newlyClosedCells.push(i);
        if (commitToGrid) {
          grid.closedMask[i] = 1;
        }
      } else {
        cellStatus[i] = 1;
      }
    } else {
      readableOvalCells++;
    }
  }

  const remainingGlareCells = Math.max(0, grid.initialGlareCells - closedGlareCells);
  const ovalDenom = Math.max(1, grid.ovalCellCount);
  const remainingGlarePercent = Math.round((remainingGlareCells / ovalDenom) * 100);
  const combinedReadableEstimatePercent = Math.min(
    98,
    Math.round((readableOvalCells / ovalDenom) * 100),
  );

  return {
    initialGlareCells: grid.initialGlareCells,
    closedGlareCells,
    remainingGlareCells,
    remainingGlarePercent,
    combinedReadableEstimatePercent,
    newlyClosedCells,
    cellStatus,
    ambientBrightnessMean: Math.round(stats.ambientBrightnessMean),
  };
}
