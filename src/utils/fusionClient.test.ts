import test from 'node:test';
import assert from 'node:assert/strict';
import { fuseSeriesInBackground, subscribeFusionProgress } from './fusionClient';
import type { FusionProgress } from './multiViewFusion';

test('without Worker the fusion runs in this thread and reports progress until done', async () => {
  const width = 96;
  const height = 128;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const v = 140 + 70 * Math.sin(Math.hypot((i % width) - 48, Math.floor(i / width) - 64) / 1.4);
    rgba.set([v, v, v, 255], i * 4);
  }
  const seen: (FusionProgress | null)[] = [];
  const unsubscribe = subscribeFusionProgress((progress) => seen.push(progress));
  const result = await fuseSeriesInBackground(
    ['a', 'b'].map((photoId) => ({ photoId, rgba, width, height })),
    {},
  );
  unsubscribe();

  assert.equal(result.members.length, 2);
  assert.ok(seen.some((progress) => progress?.phase === 'align' && progress.totalFrames === 2));
  assert.equal(seen.at(-1), null);
});
