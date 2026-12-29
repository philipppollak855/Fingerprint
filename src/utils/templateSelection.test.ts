import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_STYLE_TEMPLATE_IDS,
  getPhotoSelectedTemplates,
  resolvePreviewTemplate,
  toggleTemplateSelection,
} from './templateSelection';
import {
  collectCaseExportFiles,
  selectExportFilesForHandover,
} from '../services/storageService';
import type { CaseItem } from '../types';
import { DEFAULT_FINE_TUNE } from '../types';

test('toggleTemplateSelection supports multi-select and keeps at least one template active', () => {
  let sel = getPhotoSelectedTemplates({ templateId: 'classic-white' });
  assert.deepEqual(sel, ['classic-white']);

  // Cannot deselect the last active template
  assert.deepEqual(toggleTemplateSelection(sel, 'classic-white'), ['classic-white']);

  // Add second & third templates
  sel = toggleTemplateSelection(sel, 'memorial-card');
  assert.deepEqual(sel, ['classic-white', 'memorial-card']);
  assert.equal(resolvePreviewTemplate(sel, 'classic-white', 'memorial-card'), 'memorial-card');

  sel = toggleTemplateSelection(sel, 'engraving-transparent');
  assert.equal(sel.length, 3);

  sel = toggleTemplateSelection(sel, 'ink-handprint');
  assert.equal(sel.length, 4);
  assert.deepEqual(new Set(sel), new Set(ALL_STYLE_TEMPLATE_IDS));

  // Uncheck one while keeping the other three
  sel = toggleTemplateSelection(sel, 'memorial-card');
  assert.deepEqual(sel, ['classic-white', 'engraving-transparent', 'ink-handprint']);
  assert.equal(resolvePreviewTemplate(sel, 'memorial-card', 'memorial-card'), 'classic-white');
});

test('collectCaseExportFiles exports all selected templates or a custom subset filter', () => {
  const demoCase: CaseItem = {
    id: 'case-1',
    caseNumber: 'FA-2026-001',
    firstName: 'Johann',
    lastName: 'Gruber',
    capturedAt: '2026-12-23',
    status: 'in_bearbeitung',
    photos: [
      {
        id: 'p1',
        label: 'Daumen rechts',
        capturedAt: '2026-12-23',
        quality: 'Sehr scharf',
        originalDataUrl: 'data:image/jpeg;base64,orig',
        selectedForProcessing: true,
        templateId: 'memorial-card',
        selectedTemplates: ['classic-white', 'engraving-transparent', 'ink-handprint', 'memorial-card'],
        fineTune: { ...DEFAULT_FINE_TUNE },
        finalPreviewDataUrl: 'data:image/png;base64,card',
        exportJpgDataUrl: 'data:image/jpeg;base64,jpg',
        exportInkJpgDataUrl: 'data:image/jpeg;base64,ink',
        exportTransparentPngDataUrl: 'data:image/png;base64,png',
        exportCardPngDataUrl: 'data:image/png;base64,card',
      },
    ],
  };

  const all = collectCaseExportFiles(demoCase);
  assert.equal(all.finishedFiles.length, 4);
  assert.deepEqual(
    all.finishedFiles.map((f) => f.templateId),
    ['classic-white', 'engraving-transparent', 'ink-handprint', 'memorial-card'],
  );
  assert.ok(all.finishedFiles[2].filename.includes('Tintenabdruck'));

  // Filter down to only 2 chosen files
  const subsetIds = [all.finishedFiles[0].id, all.finishedFiles[2].id];
  const subset = collectCaseExportFiles(demoCase, subsetIds);
  assert.equal(subset.finishedFiles.length, 2);
  assert.deepEqual(
    subset.finishedFiles.map((f) => f.templateId),
    ['classic-white', 'ink-handprint'],
  );

  // Optional original image toggle controls whether original photos are bundled into the export folder
  const withoutOriginals = selectExportFilesForHandover(demoCase, subsetIds, false);
  assert.equal(withoutOriginals.length, 2);
  assert.equal(
    withoutOriginals.some((f) => /Original/i.test(f.filename)),
    false,
  );

  const withOriginals = selectExportFilesForHandover(demoCase, subsetIds, true);
  assert.equal(withOriginals.length, 3);
  assert.equal(
    withOriginals.some((f) => /Original/i.test(f.filename)),
    true,
  );
});

test('shouldAutoGenerateAiInk triggers only once for a fresh ink-handprint without existing AI print', async () => {
  const { shouldAutoGenerateAiInk, resolveEffectiveAiInk } = await import('./templateSelection');

  // Fresh first selection with SVG -> auto-generate
  assert.equal(
    shouldAutoGenerateAiInk({
      templateId: 'ink-handprint',
      wasSelected: false,
      hasExistingAiInk: false,
      isAlreadyRunning: false,
      hasSvg: true,
    }),
    true,
  );

  // Already has a saved AI ink print -> NEVER auto-regenerate (even if toggled off and back on)
  assert.equal(
    shouldAutoGenerateAiInk({
      templateId: 'ink-handprint',
      wasSelected: false,
      hasExistingAiInk: true,
      isAlreadyRunning: false,
      hasSvg: true,
    }),
    false,
  );

  // Clicking an already-selected Tintenabdruck template again -> NEVER auto-regenerate
  assert.equal(
    shouldAutoGenerateAiInk({
      templateId: 'ink-handprint',
      wasSelected: true,
      hasExistingAiInk: false,
      isAlreadyRunning: false,
      hasSvg: true,
    }),
    false,
  );

  // Already running -> NEVER trigger duplicate request
  assert.equal(
    shouldAutoGenerateAiInk({
      templateId: 'ink-handprint',
      wasSelected: false,
      hasExistingAiInk: false,
      isAlreadyRunning: true,
      hasSvg: true,
    }),
    false,
  );

  // Other templates -> never auto-generate AI ink
  assert.equal(
    shouldAutoGenerateAiInk({
      templateId: 'memorial-card',
      wasSelected: false,
      hasExistingAiInk: false,
      isAlreadyRunning: false,
      hasSvg: true,
    }),
    false,
  );

  // resolveEffectiveAiInk preserves cached AI ink against stale photo closures
  assert.equal(
    resolveEffectiveAiInk(undefined, undefined, 'data:image/png;base64,CACHED'),
    'data:image/png;base64,CACHED',
  );
  assert.equal(
    resolveEffectiveAiInk('data:image/png;base64,NEW', 'data:image/png;base64,OLD', 'data:image/png;base64,CACHED'),
    'data:image/png;base64,NEW',
  );
  assert.equal(
    resolveEffectiveAiInk(null, 'data:image/png;base64,OLD', 'data:image/png;base64,CACHED'),
    undefined,
  );
});

test('collectCaseExportFiles and selectExportFilesForHandover emit strictly 1 fused _Klassisch.jpg for a 3-angle captureGroupId series', () => {
  const seriesCase: CaseItem = {
    id: 'case-series-1',
    caseNumber: 'FA-2026-099',
    firstName: 'Test',
    lastName: '1',
    capturedAt: '2026-12-29',
    status: 'bereit',
    photos: [
      {
        id: 's1',
        label: 'Fingerabdruck',
        capturedAt: '2026-12-29',
        quality: 'Sehr scharf',
        originalDataUrl: 'data:image/jpeg;base64,orig1',
        selectedForProcessing: true,
        captureGroupId: 'grp-3angles',
        seriesRole: 'base',
        seriesIndex: 0,
        isHardCaseSeries: true,
        templateId: 'classic-white',
        selectedTemplates: ['classic-white'],
        fineTune: { ...DEFAULT_FINE_TUNE },
        finalPreviewDataUrl: 'data:image/jpeg;base64,fused1',
        exportJpgDataUrl: 'data:image/jpeg;base64,fused-jpg',
      },
      {
        id: 's2',
        label: 'Fingerabdruck',
        capturedAt: '2026-12-29',
        quality: 'Sehr scharf',
        originalDataUrl: 'data:image/jpeg;base64,orig2',
        selectedForProcessing: true,
        captureGroupId: 'grp-3angles',
        seriesRole: 'tilt_left',
        seriesIndex: 1,
        isHardCaseSeries: true,
        templateId: 'classic-white',
        selectedTemplates: ['classic-white'],
        fineTune: { ...DEFAULT_FINE_TUNE },
        // Even if a stale individual export ever existed on member 2 or 3, 02_Fertig MUST still emit strictly ONE
        finalPreviewDataUrl: 'data:image/jpeg;base64,stale2',
        exportJpgDataUrl: 'data:image/jpeg;base64,stale2-jpg',
      },
      {
        id: 's3',
        label: 'Fingerabdruck',
        capturedAt: '2026-12-29',
        quality: 'Sehr scharf',
        originalDataUrl: 'data:image/jpeg;base64,orig3',
        selectedForProcessing: true,
        captureGroupId: 'grp-3angles',
        seriesRole: 'tilt_right',
        seriesIndex: 2,
        isHardCaseSeries: true,
        templateId: 'classic-white',
        selectedTemplates: ['classic-white'],
        fineTune: { ...DEFAULT_FINE_TUNE },
        finalPreviewDataUrl: 'data:image/jpeg;base64,stale3',
        exportJpgDataUrl: 'data:image/jpeg;base64,stale3-jpg',
      },
    ],
  };

  const { finishedFiles, originalFiles } = collectCaseExportFiles(seriesCase);
  assert.equal(
    finishedFiles.length,
    1,
    `Expected strictly 1 fused finished file for 3-angle series, got ${finishedFiles.length}: ${finishedFiles.map((f) => f.filename).join(', ')}`,
  );
  assert.equal(finishedFiles[0].filename, '1_Test_Fingerabdruck_Klassisch.jpg');
  assert.equal(finishedFiles[0].dataUrl, 'data:image/jpeg;base64,fused-jpg');
  assert.equal(
    finishedFiles.some((f) => /_Klassisch_2\.jpg|_Klassisch_3\.jpg/.test(f.filename)),
    false,
  );

  // All 3 angle originals are preserved cleanly in 01_Original
  assert.deepEqual(
    originalFiles.map((f) => f.filename),
    [
      '1_Test_Fingerabdruck_Original_Winkel1.jpg',
      '1_Test_Fingerabdruck_Original_Winkel2.jpg',
      '1_Test_Fingerabdruck_Original_Winkel3.jpg',
    ],
  );

  // Handover without originals -> strictly 1 fused print
  const handoverFinishedOnly = selectExportFilesForHandover(seriesCase, undefined, false);
  assert.equal(handoverFinishedOnly.length, 1);
  assert.equal(handoverFinishedOnly[0].filename, '1_Test_Fingerabdruck_Klassisch.jpg');

  // Handover WITH originals -> strictly 1 fused print + all 3 angle originals
  const handoverWithOriginals = selectExportFilesForHandover(seriesCase, undefined, true);
  assert.equal(handoverWithOriginals.length, 4);
  assert.equal(
    handoverWithOriginals.filter((f) => /_Klassisch/.test(f.filename)).length,
    1,
  );
  assert.equal(
    handoverWithOriginals.filter((f) => /_Original_Winkel/.test(f.filename)).length,
    3,
  );
});


