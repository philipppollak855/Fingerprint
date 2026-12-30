import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialSeriesWorkflowState, reduceSeriesWorkflow } from './seriesWorkflow';
import { selectInitialRearLens } from './lensSelector';

const started = () => {
  let s = createInitialSeriesWorkflowState<string>();
  s = reduceSeriesWorkflow(s, { type: 'FREEZE_BASE_SHOT', shot: 'base' });
  s = reduceSeriesWorkflow(s, { type: 'OFFER_SERIES_AFTER_BASE' });
  return reduceSeriesWorkflow(s, {
    type: 'ACCEPT_SERIES',
    currentZoom: 2.4,
    autoZoomEnabled: true,
    groupId: 'grp-test',
  });
};

test('a series takes any number of photos without guided steps until the user finishes', () => {
  let s = started();
  assert.equal(s.phase, 'series_extra');
  assert.equal(s.lockedZoom, 2.4);
  for (let i = 1; i <= 9; i++) {
    s = reduceSeriesWorkflow(s, { type: 'RECORD_STEP_SHOT', shot: `shot-${i}` });
    assert.equal(s.phase, 'series_extra');
    assert.equal(s.shots.length, i + 1);
  }
  s = reduceSeriesWorkflow(s, { type: 'FINISH_WITH_COLLECTED' });
  assert.equal(s.phase, 'series_complete');
  assert.equal(s.lockedZoom, null);
  assert.deepEqual(
    s.shots.map((e) => [e.seriesRole, e.seriesIndex]),
    Array.from({ length: 10 }, (_, i) => [i === 0 ? 'base' : 'extra', i]),
  );
});

test('cancel and decline keep Shot 1', () => {
  const cancelled = reduceSeriesWorkflow(started(), { type: 'CANCEL_SERIES' });
  assert.equal(cancelled.phase, 'series_complete');
  assert.equal(cancelled.shots[0].shot, 'base');

  let s = createInitialSeriesWorkflowState<string>();
  s = reduceSeriesWorkflow(s, { type: 'FREEZE_BASE_SHOT', shot: 'base' });
  s = reduceSeriesWorkflow(s, { type: 'DECLINE_SERIES_KEEP_BASE' });
  assert.equal(s.phase, 'series_complete');
  assert.equal(s.shots.length, 1);
});

test('the saved lens is restored by id, or by label when the id changed', () => {
  const lens = (deviceId: string, rawLabel: string) => ({
    deviceId,
    rawLabel,
    displayLabel: rawLabel,
    isMacroHint: false,
  });
  const lenses = [lens('n1', 'camera2 0'), lens('n2', 'camera2 2')];
  assert.equal(selectInitialRearLens(lenses, 'n2', 'camera2 0')?.deviceId, 'n2');
  assert.equal(selectInitialRearLens(lenses, 'old', 'camera2 2')?.deviceId, 'n2');
  assert.equal(selectInitialRearLens(lenses, 'old', 'gone')?.deviceId, 'n1');
});
