import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCardPrintDrawBox,
  computeMemorialCardLayout,
  DEFAULT_CARD_PRINT_ROTATION,
  DEFAULT_CARD_PRINT_SCALE,
  DEFAULT_MEMORIAL_SUBTITLE,
  MAX_CARD_PRINT_SCALE,
  MIN_CARD_PRINT_SCALE,
  normalizeCardRotationDeg,
  resolveCardPrintTransform,
  resolveEffectiveCardText,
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
