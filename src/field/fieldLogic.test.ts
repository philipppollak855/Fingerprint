import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFingerTag,
  formatSortedPersonName,
  parseFieldPersonName,
  swapFieldNameParts,
} from './nameParser';
import { analyzeOvalFrame } from './qualityAnalyzer';

function createUniformFrame(w: number, h: number, value: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = value;
    buf[i * 4 + 1] = value;
    buf[i * 4 + 2] = value;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

function createSharpRidgeFrame(w: number, h: number, phaseShift = 0): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  const cx = w / 2;
  const cy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const r = Math.hypot(x - cx, y - cy);
      const wave = Math.sin((r + phaseShift) * 1.15);
      const v = wave > 0 ? 205 : 75;
      const p = (y * w + x) * 4;
      buf[p] = v;
      buf[p + 1] = v;
      buf[p + 2] = v;
      buf[p + 3] = 255;
    }
  }
  return buf;
}

test('parseFieldPersonName handles standard, comma, titles (Dr., Ing., Prof.), and particles', () => {
  assert.deepEqual(parseFieldPersonName('Max Mustermann'), {
    title: '',
    firstName: 'Max',
    lastName: 'Mustermann',
  });
  assert.deepEqual(parseFieldPersonName('Mustermann, Max'), {
    title: '',
    firstName: 'Max',
    lastName: 'Mustermann',
  });
  assert.deepEqual(parseFieldPersonName('Dr. Max Mustermann'), {
    title: 'Dr.',
    firstName: 'Max',
    lastName: 'Mustermann',
  });
  assert.deepEqual(parseFieldPersonName('Prof. Dr. Anna-Lena von Berg'), {
    title: 'Prof. Dr.',
    firstName: 'Anna-Lena',
    lastName: 'von Berg',
  });
  assert.deepEqual(parseFieldPersonName('Gruber, Ing. Franz'), {
    title: 'Ing.',
    firstName: 'Franz',
    lastName: 'Gruber',
  });
});

test('swapFieldNameParts preserves academic title while swapping first and last names', () => {
  const parsed = parseFieldPersonName('Dr. Mustermann Max');
  const swapped = swapFieldNameParts(parsed);
  assert.deepEqual(swapped, {
    title: 'Dr.',
    firstName: 'Max',
    lastName: 'Mustermann',
  });
  assert.equal(formatSortedPersonName(swapped), 'Mustermann, Max');
  assert.equal(formatFingerTag('Daumen', 'Rechts'), 'Daumen rechts');
});

test('analyzeOvalFrame classifies dark, bright, blurry, moving, and crisp steady frames accurately', () => {
  const w = 120;
  const h = 150;

  // 1. Too dark -> red + light guidance
  const darkRes = analyzeOvalFrame({
    rgba: createUniformFrame(w, h, 25),
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  assert.equal(darkRes.state, 'red');
  assert.equal(darkRes.lightOk, false);
  assert.equal(darkRes.guidanceText, 'Mehr Licht einschalten');

  // 2. Too bright -> red + overexposure guidance
  const brightRes = analyzeOvalFrame({
    rgba: createUniformFrame(w, h, 248),
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  assert.equal(brightRes.state, 'red');
  assert.equal(brightRes.lightOk, false);

  // 3. Flat / blurry mid-gray -> red (sharpnessOk: false)
  const flatRes = analyzeOvalFrame({
    rgba: createUniformFrame(w, h, 150),
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  assert.equal(flatRes.state, 'red');
  assert.equal(flatRes.lightOk, true);
  assert.equal(flatRes.sharpnessOk, false);

  // 4. Crisp ridges held steady across two frames -> green!
  const sharp1 = analyzeOvalFrame({
    rgba: createSharpRidgeFrame(w, h, 0),
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  const sharp2 = analyzeOvalFrame({
    rgba: createSharpRidgeFrame(w, h, 0),
    width: w,
    height: h,
    prevLuma: sharp1.lumaFrame,
    sensitivity: 'normal',
  });
  assert.equal(sharp2.state, 'green');
  assert.equal(sharp2.sharpnessOk, true);
  assert.equal(sharp2.lightOk, true);
  assert.equal(sharp2.steadyOk, true);
  assert.equal(sharp2.guidanceText, 'Perfekt – wird aufgenommen…');

  // 5. Crisp ridges moving strongly -> steadyOk false
  const moving = analyzeOvalFrame({
    rgba: createSharpRidgeFrame(w, h, 2.6),
    width: w,
    height: h,
    prevLuma: sharp1.lumaFrame,
    sensitivity: 'normal',
  });
  assert.equal(moving.steadyOk, false);
  assert.equal(moving.guidanceText, 'Etwas ruhiger halten');
});
