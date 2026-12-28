import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCardPrintDrawBox,
  computeDarkInkTrimBounds,
  computeMemorialCardLayout,
  DEFAULT_CARD_PRINT_ROTATION,
  DEFAULT_CARD_PRINT_SCALE,
  DEFAULT_MEMORIAL_SUBTITLE,
  MAX_CARD_PRINT_SCALE,
  MIN_CARD_PRINT_SCALE,
  normalizeCardRotationDeg,
  resolveCardPrintTransform,
  resolveEffectiveCardText,
  resolveMemorialCardAppearance,
  wrapCardLines,
} from './cardText';

test('resolveEffectiveCardText uses case name and default subtitle when cardText is undefined', () => {
  const res = resolveEffectiveCardText(undefined, 'Johann Gruber');
  assert.equal(res.topLine, '');
  assert.equal(res.title, 'Johann Gruber');
  assert.equal(res.subtitle, DEFAULT_MEMORIAL_SUBTITLE);
  assert.equal(res.footerLine, '');
});

test('resolveEffectiveCardText honors custom lines and explicitly cleared fields', () => {
  const custom = resolveEffectiveCardText(
    {
      topLine: 'In stiller Trauer',
      title: 'Unser geliebter Vater',
      subtitle: '* 14.03.1942  † 18.12.2026',
      footerLine: 'Für immer in unseren Herzen',
    },
    'Johann Gruber',
  );
  assert.equal(custom.topLine, 'In stiller Trauer');
  assert.equal(custom.title, 'Unser geliebter Vater');
  assert.equal(custom.subtitle, '* 14.03.1942  † 18.12.2026');
  assert.equal(custom.footerLine, 'Für immer in unseren Herzen');

  const cleared = resolveEffectiveCardText(
    { title: '', subtitle: '', topLine: '', footerLine: '' },
    'Johann Gruber',
  );
  assert.equal(cleared.title, '');
  assert.equal(cleared.subtitle, '');
});

test('wrapCardLines balances long German memorial quotes cleanly across 2 lines', () => {
  const quote = 'Was man tief in seinem Herzen besitzt, kann man nicht durch den Tod verlieren.';
  const lines = wrapCardLines(quote, 46, (s) => s.length, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].length <= 46);
  assert.ok(lines[1].length <= 46);
  assert.equal(lines.join(' '), quote);
});

test('computeMemorialCardLayout adapts cleanly for full 4-zone text vs fingerprint-only card', () => {
  const full = computeMemorialCardLayout({
    hasTopLine: true,
    hasTitle: true,
    hasSubtitle: true,
    footerLineCount: 2,
  });
  assert.ok(full.topLineY !== null && full.topLineY < 160);
  assert.ok(full.dividerY !== null);
  assert.ok(full.titleY !== null && full.subtitleY !== null && full.footerStartY !== null);
  assert.ok(full.titleY < full.subtitleY && full.subtitleY < full.footerStartY);
  // Final footer baseline must stay comfortably above inner gold border (1440 - 72 = 1368)
  assert.ok(full.footerStartY + full.footerLineStep < 1355);

  const printOnly = computeMemorialCardLayout({
    hasTopLine: false,
    hasTitle: false,
    hasSubtitle: false,
    footerLineCount: 0,
  });
  assert.equal(printOnly.dividerY, null);
  assert.equal(printOnly.titleY, null);
  assert.equal(printOnly.printCenterY, 720);
});

test('resolveCardPrintTransform clamps scale and rotation safely and normalizeCardRotationDeg wraps cleanly', () => {
  const defaults = resolveCardPrintTransform(undefined);
  assert.equal(defaults.scalePercent, DEFAULT_CARD_PRINT_SCALE);
  assert.equal(defaults.scaleFactor, 1);
  assert.equal(defaults.rotationDeg, DEFAULT_CARD_PRINT_ROTATION);
  assert.equal(defaults.rotationRad, 0);

  const clamped = resolveCardPrintTransform({ printScale: 999, printRotationDeg: -400 });
  assert.equal(clamped.scalePercent, MAX_CARD_PRINT_SCALE);
  assert.equal(clamped.rotationDeg, -180);

  const minScaled = resolveCardPrintTransform({ printScale: 10, printRotationDeg: 90 });
  assert.equal(minScaled.scalePercent, MIN_CARD_PRINT_SCALE);
  assert.equal(minScaled.rotationDeg, 90);
  assert.ok(Math.abs(minScaled.rotationRad - Math.PI / 2) < 1e-6);

  // Repeated +90° steps wrap around smoothly: 0 -> 90 -> 180 -> -90 -> 0
  assert.equal(normalizeCardRotationDeg(0 + 90), 90);
  assert.equal(normalizeCardRotationDeg(90 + 90), 180);
  assert.equal(normalizeCardRotationDeg(180 + 90), -90);
  assert.equal(normalizeCardRotationDeg(-90 + 90), 0);
  assert.equal(normalizeCardRotationDeg(-180 - 90), 90);
});

test('computeCardPrintDrawBox scales fingerprint dimensions proportionally around card print center', () => {
  const base = computeCardPrintDrawBox({
    cardW: 1080,
    cardH: 1440,
    trimmedW: 500,
    trimmedH: 700,
    maxPrintRatio: 0.46,
    printCenterY: 570,
    scaleFactor: 1,
    rotationDeg: 0,
  });
  const enlarged = computeCardPrintDrawBox({
    cardW: 1080,
    cardH: 1440,
    trimmedW: 500,
    trimmedH: 700,
    maxPrintRatio: 0.46,
    printCenterY: 570,
    scaleFactor: 1.5,
    rotationDeg: 45,
  });

  assert.equal(base.centerX, 540);
  assert.equal(base.centerY, 570);
  assert.ok(Math.abs(enlarged.drawW - base.drawW * 1.5) < 1e-6);
  assert.ok(Math.abs(enlarged.drawH - base.drawH * 1.5) < 1e-6);
  assert.ok(Math.abs(enlarged.rotationRad - Math.PI / 4) < 1e-6);
});

test('resolveMemorialCardAppearance automatically picks AI ink print on pure white card when available', () => {
  const autoWithAi = resolveMemorialCardAppearance(undefined, true);
  assert.equal(autoWithAi.useAiInkPrint, true);
  assert.equal(autoWithAi.effectiveBackground, 'white');

  const autoWithoutAi = resolveMemorialCardAppearance(undefined, false);
  assert.equal(autoWithoutAi.useAiInkPrint, false);
  assert.equal(autoWithoutAi.effectiveBackground, 'ivory');

  // Explicit vector override keeps ivory in auto mode, or white when explicitly requested
  const forcedVector = resolveMemorialCardAppearance({ printSource: 'vector' }, true);
  assert.equal(forcedVector.useAiInkPrint, false);
  assert.equal(forcedVector.effectiveBackground, 'ivory');

  const aiOnIvory = resolveMemorialCardAppearance({ printSource: 'ai-ink', cardBackground: 'ivory' }, true);
  assert.equal(aiOnIvory.useAiInkPrint, true);
  assert.equal(aiOnIvory.effectiveBackground, 'ivory');

  const vectorOnWhite = resolveMemorialCardAppearance({ printSource: 'vector', cardBackground: 'white' }, false);
  assert.equal(vectorOnWhite.useAiInkPrint, false);
  assert.equal(vectorOnWhite.effectiveBackground, 'white');
});

test('computeDarkInkTrimBounds tightly crops white whitespace around dark ink pixels with margin', () => {
  const w = 100;
  const h = 100;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  // Draw a 20x30 dark ink rectangle from (35,25) to (54,54)
  for (let y = 25; y <= 54; y++) {
    for (let x = 35; x <= 54; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 18;
      rgba[i + 1] = 18;
      rgba[i + 2] = 20;
      rgba[i + 3] = 255;
    }
  }
  const bounds = computeDarkInkTrimBounds(rgba, w, h, 236, 5);
  assert.equal(bounds.x, 30);
  assert.equal(bounds.y, 20);
  assert.equal(bounds.width, 30);
  assert.equal(bounds.height, 40);
});

