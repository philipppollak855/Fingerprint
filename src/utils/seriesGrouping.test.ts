import assert from 'node:assert/strict';
import test from 'node:test';
import { getSeriesMembersForPhoto, getSeriesRoleLabel } from './seriesGrouping';
import type { FingerprintPhoto } from '../types';

test('extra shots are numbered by their position', () => {
  assert.equal(getSeriesRoleLabel('extra', 3), 'Winkel 4');
  assert.equal(getSeriesRoleLabel('extra', 11), 'Winkel 12');
  assert.equal(getSeriesRoleLabel('extra'), 'Zusatzbild');
  assert.equal(getSeriesRoleLabel('tilt_left', 1), 'Links');
});

test('a member without stored index never displaces the base shot', () => {
  const photo = (id: string, seriesIndex?: number) =>
    ({ id, captureGroupId: 'grp-1', seriesIndex }) as FingerprintPhoto;
  const photos = [photo('cloud-extra'), photo('second', 1), photo('base', 0)];
  assert.deepEqual(
    getSeriesMembersForPhoto(photos, photos[0]).map((p) => p.id),
    ['base', 'second', 'cloud-extra'],
  );
});
