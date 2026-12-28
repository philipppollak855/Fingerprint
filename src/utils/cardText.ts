import type {
  MemorialCardBackground,
  MemorialCardPrintSource,
  MemorialCardText,
} from '../types';

export const DEFAULT_MEMORIAL_SUBTITLE = 'In liebevoller Erinnerung';
export const DEFAULT_CARD_PRINT_SCALE = 100;
export const MIN_CARD_PRINT_SCALE = 60;
export const MAX_CARD_PRINT_SCALE = 180;
export const DEFAULT_CARD_PRINT_ROTATION = 0;
export const MIN_CARD_PRINT_ROTATION = -180;
export const MAX_CARD_PRINT_ROTATION = 180;

export interface ResolvedCardPrintTransform {
  scalePercent: number;
  scaleFactor: number;
  rotationDeg: number;
  rotationRad: number;
}

export interface CardPrintDrawBox {
  centerX: number;
  centerY: number;
  drawW: number;
  drawH: number;
  rotationRad: number;
}

/**
 * Wraps any angle cleanly into the canonical (-180, 180] range so repeated ±90° steps
 * cycle naturally back to 0° without hitting a hard clamp wall.
 */
export function normalizeCardRotationDeg(rawDeg: number): number {
  if (!Number.isFinite(rawDeg)) return DEFAULT_CARD_PRINT_ROTATION;
  let deg = Math.round(rawDeg) % 360;
  if (deg > 180) deg -= 360;
  if (deg < -180) deg += 360;
  if (Object.is(deg, -0) || deg === -180) return deg === -180 ? 180 : 0;
  return deg;
}

export function resolveCardPrintTransform(
  cardText: MemorialCardText | undefined,
): ResolvedCardPrintTransform {
  const rawScale = cardText?.printScale;
  const scalePercent =
    typeof rawScale === 'number' && Number.isFinite(rawScale)
      ? Math.max(MIN_CARD_PRINT_SCALE, Math.min(MAX_CARD_PRINT_SCALE, Math.round(rawScale)))
      : DEFAULT_CARD_PRINT_SCALE;

  const rawRot = cardText?.printRotationDeg;
  const rotationDeg =
    typeof rawRot === 'number' && Number.isFinite(rawRot)
      ? Math.max(MIN_CARD_PRINT_ROTATION, Math.min(MAX_CARD_PRINT_ROTATION, Math.round(rawRot)))
      : DEFAULT_CARD_PRINT_ROTATION;

  return {
    scalePercent,
    scaleFactor: scalePercent / 100,
    rotationDeg,
    rotationRad: (rotationDeg * Math.PI) / 180,
  };
}

export function computeCardPrintDrawBox(params: {
  cardW: number;
  cardH: number;
  trimmedW: number;
  trimmedH: number;
  maxPrintRatio: number;
  printCenterY: number;
  scaleFactor: number;
  rotationDeg: number;
}): CardPrintDrawBox {
  const safeW = Math.max(1, params.trimmedW);
  const safeH = Math.max(1, params.trimmedH);
  const maxPrintW = params.cardW * params.maxPrintRatio;
  const maxPrintH = params.cardH * params.maxPrintRatio;
  const baseScale = Math.min(maxPrintW / safeW, maxPrintH / safeH);
  const effectiveScale = baseScale * Math.max(0.4, Math.min(2.2, params.scaleFactor));
  return {
    centerX: params.cardW / 2,
    centerY: params.printCenterY,
    drawW: safeW * effectiveScale,
    drawH: safeH * effectiveScale,
    rotationRad: (params.rotationDeg * Math.PI) / 180,
  };
}

export interface ResolvedMemorialCardText {
  topLine: string;
  title: string;
  subtitle: string;
  footerLine: string;
}

export interface CardSubtitlePreset {
  id: string;
  label: string;
  subtitle: string;
  footerLine?: string;
}

export const MEMORIAL_CARD_SUBTITLE_PRESETS: CardSubtitlePreset[] = [
  {
    id: 'liebevoll',
    label: 'In liebevoller Erinnerung',
    subtitle: 'In liebevoller Erinnerung',
  },
  {
    id: 'lebensdaten',
    label: '* … † …',
    subtitle: '* 01.01.1940  † 20.12.2026',
  },
  {
    id: 'unvergessen',
    label: 'Unvergessen',
    subtitle: 'Unvergessen',
  },
  {
    id: 'herzen',
    label: 'Für immer im Herzen',
    subtitle: 'Für immer in unseren Herzen',
  },
  {
    id: 'leer',
    label: 'Ohne Unterzeile',
    subtitle: '',
    footerLine: '',
  },
];

/**
 * Resolves the effective text lines to render on the decorative memorial card.
 * - `title === undefined`: defaults to the case's `fallbackFullName`
 * - `title === ""`: explicitly hidden by the user
 * - `subtitle === undefined`: defaults to "In liebevoller Erinnerung"
 * - `subtitle === ""`: explicitly hidden by the user
 */
export function resolveEffectiveCardText(
  cardText: MemorialCardText | undefined,
  fallbackFullName: string,
): ResolvedMemorialCardText {
  const topLine = (cardText?.topLine ?? '').trim().slice(0, 80);
  const title =
    cardText?.title !== undefined
      ? cardText.title.trim().slice(0, 90)
      : fallbackFullName.trim().slice(0, 90);
  const subtitle =
    cardText?.subtitle !== undefined
      ? cardText.subtitle.trim().slice(0, 100)
      : DEFAULT_MEMORIAL_SUBTITLE;
  const footerLine = (cardText?.footerLine ?? '').trim().slice(0, 140);

  return {
    topLine,
    title,
    subtitle,
    footerLine,
  };
}

/**
 * Splits a text line into up to `maxLines` balanced lines based on a custom measure function
 * (canvas `measureText` width or character length in unit tests).
 */
export function wrapCardLines(
  text: string,
  maxWidth: number,
  measureWidth: (s: string) => number,
  maxLines = 2,
): string[] {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (!clean) return [];
  if (measureWidth(clean) <= maxWidth || maxLines <= 1) {
    return [clean];
  }

  const words = clean.split(' ');
  if (words.length <= 1) return [clean];

  // For 2 lines, choose the split point that balances line widths best while fitting maxWidth
  if (maxLines === 2) {
    let bestSplit = -1;
    let bestDiff = Infinity;
    for (let i = 1; i < words.length; i++) {
      const l1 = words.slice(0, i).join(' ');
      const l2 = words.slice(i).join(' ');
      const w1 = measureWidth(l1);
      const w2 = measureWidth(l2);
      if (w1 <= maxWidth && w2 <= maxWidth) {
        const diff = Math.abs(w1 - w2);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestSplit = i;
        }
      }
    }
    if (bestSplit > 0) {
      return [words.slice(0, bestSplit).join(' '), words.slice(bestSplit).join(' ')];
    }
  }

  // Greedy fallback
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && measureWidth(candidate) > maxWidth && lines.length < maxLines - 1) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export interface MemorialCardVerticalLayout {
  topLineY: number | null;
  printCenterY: number;
  haloRx: number;
  haloRy: number;
  maxPrintRatio: number;
  dividerY: number | null;
  titleY: number | null;
  subtitleY: number | null;
  footerStartY: number | null;
  footerLineStep: number;
}

/**
 * Computes harmonious vertical placement for the 1080×1440 decorative memorial card
 * depending on which optional lines (topLine, title, subtitle, footerLine) are filled.
 */
export function computeMemorialCardLayout(params: {
  hasTopLine: boolean;
  hasTitle: boolean;
  hasSubtitle: boolean;
  footerLineCount: number;
}): MemorialCardVerticalLayout {
  const { hasTopLine, hasTitle, hasSubtitle, footerLineCount } = params;
  const hasFooter = footerLineCount > 0;
  const hasAnyBottom = hasTitle || hasSubtitle || hasFooter;

  // Fingerprint-only card (user cleared all bottom text)
  if (!hasAnyBottom) {
    return {
      topLineY: hasTopLine ? 148 : null,
      printCenterY: hasTopLine ? 755 : 720,
      haloRx: 350,
      haloRy: 445,
      maxPrintRatio: 0.52,
      dividerY: null,
      titleY: null,
      subtitleY: null,
      footerStartY: null,
      footerLineStep: 36,
    };
  }

  const extraBottomWeight =
    (hasTitle ? 1 : 0) + (hasSubtitle ? 1 : 0) + Math.min(2, footerLineCount);

  // Give generous breathing room when both top line and rich bottom lines are active
  const dividerY = extraBottomWeight >= 4 ? 1005 : extraBottomWeight === 3 ? 1030 : 1068;
  const topLineY = hasTopLine ? 132 : null;
  const topBound = hasTopLine ? 180 : 112;
  const bottomBound = dividerY - 40;
  const printCenterY = Math.round((topBound + bottomBound) / 2);
  const availH = bottomBound - topBound;
  const haloRy = Math.min(410, Math.round(availH * 0.48));
  const haloRx = Math.min(330, Math.round(haloRy * 0.8));
  const maxPrintRatio = availH < 810 ? 0.41 : 0.46;

  // Stack active bottom blocks cleanly and center them between dividerY + 34 and y = 1340
  const blocks: { kind: 'title' | 'subtitle' | 'footer'; height: number; centerOffset: number }[] =
    [];
  if (hasTitle) blocks.push({ kind: 'title', height: 64, centerOffset: 32 });
  if (hasSubtitle) blocks.push({ kind: 'subtitle', height: 40, centerOffset: 20 });
  const footerLineStep = 34;
  if (hasFooter) {
    const fh = Math.max(1, Math.min(2, footerLineCount)) * footerLineStep;
    blocks.push({ kind: 'footer', height: fh, centerOffset: footerLineStep / 2 });
  }

  const gap = blocks.length >= 3 ? 16 : 22;
  const totalBlockH =
    blocks.reduce((sum, b) => sum + b.height, 0) + Math.max(0, blocks.length - 1) * gap;

  const zoneTop = dividerY + 34;
  const zoneBottom = 1344;
  let cursorY = Math.round(zoneTop + Math.max(0, (zoneBottom - zoneTop - totalBlockH) / 2));

  let titleY: number | null = null;
  let subtitleY: number | null = null;
  let footerStartY: number | null = null;

  for (const block of blocks) {
    if (block.kind === 'title') titleY = cursorY + block.centerOffset;
    if (block.kind === 'subtitle') subtitleY = cursorY + block.centerOffset;
    if (block.kind === 'footer') footerStartY = cursorY + block.centerOffset;
    cursorY += block.height + gap;
  }

  return {
    topLineY,
    printCenterY,
    haloRx,
    haloRy,
    maxPrintRatio,
    dividerY,
    titleY,
    subtitleY,
    footerStartY,
    footerLineStep,
  };
}

export interface ResolvedMemorialCardAppearance {
  printSource: MemorialCardPrintSource;
  cardBackground: MemorialCardBackground;
  useAiInkPrint: boolean;
  effectiveBackground: 'white' | 'ivory';
}

/**
 * Resolves whether the memorial card should display the AI-generated ink print
 * and whether the card ground should be crisp pure white (#FFFFFF) or warm ivory.
 * By default ('auto'), whenever an AI ink print exists, the card automatically uses
 * it on a pure white card background so the raster ink print blends seamlessly.
 */
export function resolveMemorialCardAppearance(
  cardText: MemorialCardText | undefined,
  hasAiInkPrint: boolean,
): ResolvedMemorialCardAppearance {
  const printSource: MemorialCardPrintSource =
    cardText?.printSource === 'vector' || cardText?.printSource === 'ai-ink'
      ? cardText.printSource
      : 'auto';

  const cardBackground: MemorialCardBackground =
    cardText?.cardBackground === 'white' || cardText?.cardBackground === 'ivory'
      ? cardText.cardBackground
      : 'auto';

  const useAiInkPrint = printSource !== 'vector' && hasAiInkPrint;

  const effectiveBackground: 'white' | 'ivory' =
    cardBackground === 'white'
      ? 'white'
      : cardBackground === 'ivory'
        ? 'ivory'
        : useAiInkPrint
          ? 'white'
          : 'ivory';

  return {
    printSource,
    cardBackground,
    useAiInkPrint,
    effectiveBackground,
  };
}

export interface RasterTrimBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Finds the tight bounding box around dark ink pixels on a white-ground raster image
 * (e.g. an AI-generated ink-pad fingerprint), preserving a small breathing margin.
 */
export function computeDarkInkTrimBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  whiteThreshold = 236,
  marginPx = 10,
): RasterTrimBounds {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = (row + x) * 4;
      const a = rgba[idx + 3];
      if (a < 24) continue;
      const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      if (luma < whiteThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) };
  }

  const x = Math.max(0, minX - marginPx);
  const y = Math.max(0, minY - marginPx);
  const right = Math.min(width - 1, maxX + marginPx);
  const bottom = Math.min(height - 1, maxY + marginPx);

  return {
    x,
    y,
    width: Math.max(1, right - x + 1),
    height: Math.max(1, bottom - y + 1),
  };
}

