import assert from 'node:assert/strict';
import test from 'node:test';
import { nextSeriesInclusion } from './seriesInclusion';

test('chip cycle: rejected -> forced -> manually off -> automatic', () => {
  const forced = nextSeriesInclusion({}, 'excluded_alignment');
  assert.deepEqual(forced, { excludedFromFusion: false, forcedIntoFusion: true });
  const off = nextSeriesInclusion(forced, 'aligned');
  assert.deepEqual(off, { excludedFromFusion: true, forcedIntoFusion: false });
  assert.deepEqual(nextSeriesInclusion(off, 'excluded_user'), {
    excludedFromFusion: false,
    forcedIntoFusion: false,
  });
});

test('a forced frame that stays rejected can still be switched off', () => {
  assert.deepEqual(nextSeriesInclusion({ forcedIntoFusion: true }, 'excluded_alignment'), {
    excludedFromFusion: true,
    forcedIntoFusion: false,
  });
});
