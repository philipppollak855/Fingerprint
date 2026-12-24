import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMemorialCardLayout,
  DEFAULT_MEMORIAL_SUBTITLE,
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
