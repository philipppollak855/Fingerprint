import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFingerTag,
  formatSortedPersonName,
  parseFieldPersonName,
  swapFieldNameParts,
} from './nameParser';
import { analyzeOvalFrame } from './qualityAnalyzer';
import { pickRearCameraLenses, selectInitialRearLens } from './lensSelector';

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
  assert.equal(sharp2.qualityLevel, 'good');
  assert.equal(sharp2.guidanceText, 'Perfekt – wird aufgenommen…');

  // 4b. Realistic mild handheld micro-tremor (motionDelta > 6) still stays steadyOk true
  const mildTremor = analyzeOvalFrame({
    rgba: createSharpRidgeFrame(w, h, 0.25),
    width: w,
    height: h,
    prevLuma: sharp1.lumaFrame,
    sensitivity: 'normal',
  });
  assert.ok(mildTremor.motionDelta > 6, `Expected handheld tremor motionDelta > 6, got ${mildTremor.motionDelta}`);
  assert.equal(mildTremor.steadyOk, true);
  assert.equal(mildTremor.state, 'green');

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

test('analyzeOvalFrame rejects backlit dark finger silhouette in front of bright monitor with sharp background', () => {
  const w = 240;
  const h = 300;
  const buf = new Uint8ClampedArray(w * h * 4);
  const cx = w / 2;
  const cy = h / 2;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Dark smooth backlit finger in center (approx 30% width), bright sharp monitor background outside
      const inFinger = Math.abs(x - cx) < w * 0.16 && y > h * 0.25;
      let v: number;
      if (inFinger) {
        // Subtle smooth shading + slight ISO grain, ZERO fingerprint ridges
        const pseudoNoise = ((x * 73 + y * 137) % 13) - 6;
        v = Math.max(0, Math.min(255, 42 + pseudoNoise));
      } else {
        // High-contrast monitor text/edges in background
        v = (x + y) % 6 < 3 ? 250 : 185;
      }
      const p = (y * w + x) * 4;
      buf[p] = v;
      buf[p + 1] = v;
      buf[p + 2] = v;
      buf[p + 3] = 255;
    }
  }

  const res = analyzeOvalFrame({
    rgba: buf,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });

  assert.equal(res.state, 'red');
  assert.equal(res.backlightDetected, true);
  assert.equal(res.lightOk, false);
  assert.equal(res.sharpnessOk, false);
  assert.equal(res.qualityLevel, 'poor');
});

test('analyzeOvalFrame rejects high-ISO random noise and single silhouette step edges without parallel ridges', () => {
  const w = 240;
  const h = 300;

  // Case A: Mid-gray out-of-focus skin with heavy random ISO noise (no coherent parallel ridges)
  const noisy = new Uint8ClampedArray(w * h * 4);
  let seed = 1337;
  for (let i = 0; i < w * h; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = ((seed >>> 24) % 60) - 30;
    const v = Math.max(0, Math.min(255, 135 + noise));
    noisy[i * 4] = v;
    noisy[i * 4 + 1] = v;
    noisy[i * 4 + 2] = v;
    noisy[i * 4 + 3] = 255;
  }

  const noisyRes = analyzeOvalFrame({
    rgba: noisy,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  assert.equal(noisyRes.sharpnessOk, false);
  assert.equal(noisyRes.qualityLevel, 'poor');

  // Case B: Single crisp vertical silhouette boundary (half dark, half bright — no periodic ridges)
  const singleEdge = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = x < w / 2 ? 95 : 195;
      const p = (y * w + x) * 4;
      singleEdge[p] = v;
      singleEdge[p + 1] = v;
      singleEdge[p + 2] = v;
      singleEdge[p + 3] = 255;
    }
  }

  const edgeRes = analyzeOvalFrame({
    rgba: singleEdge,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  assert.equal(edgeRes.sharpnessOk, false);
  assert.equal(edgeRes.qualityLevel, 'poor');
});

test('pickRearCameraLenses excludes front cameras and defaults to sharp Hauptlinse unless user saved another lens', () => {
  const devices = [
    { kind: 'videoinput', deviceId: 'front-1', label: 'camera2 1, facing front' },
    { kind: 'videoinput', deviceId: 'back-0', label: 'camera2 0, facing back' },
    { kind: 'videoinput', deviceId: 'back-2', label: 'camera2 2, facing back (Macro)' },
    { kind: 'videoinput', deviceId: 'back-3', label: 'camera2 3, facing back' },
    { kind: 'audioinput', deviceId: 'mic-1', label: 'Microphone' },
  ];

  const lenses = pickRearCameraLenses(devices);
  assert.equal(lenses.length, 3);
  assert.equal(lenses[0].deviceId, 'back-0');
  assert.equal(lenses[1].deviceId, 'back-2');
  assert.equal(lenses[1].isMacroHint, true);
  assert.equal(lenses[1].displayLabel, 'Makro-Linse');

  // Defaults to high-res autofocus Hauptlinse (avoids auto-picking 2MP fixed-focus Macro sensor)
  assert.equal(selectInitialRearLens(lenses, null)?.deviceId, 'back-0');
  // Respects user's saved lens preference (including Macro if manually chosen)
  assert.equal(selectInitialRearLens(lenses, 'back-2')?.deviceId, 'back-2');
  assert.equal(selectInitialRearLens(lenses, 'back-3')?.deviceId, 'back-3');
});

test('analyzeOvalFrame recognizes realistic subtle pink-skin papillary ridges with 3D curved shading', () => {
  const w = 280;
  const h = 350;
  const buf = new Uint8ClampedArray(w * h * 4);
  const cx = w * 0.5;
  const cy = h * 0.5;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Realistic warm pink fingertip in center (~44% width) on neutral beige table
      const nx = (x - cx) / (w * 0.24);
      const ny = (y - cy) / (h * 0.34);
      const inFinger = nx * nx + ny * ny <= 1.0;
      const p = (y * w + x) * 4;

      if (inFinger) {
        // Curved 3D finger lighting gradient (strong side-to-side shading)
        const shading = -22 * nx - 12 * ny;
        // Subtle real human papillary ridges (~5.5px wavelength, only ±4.5 gray levels!)
        const dist = Math.hypot((x - cx) * 1.15, (y - cy) * 0.85);
        const ridge = Math.sin((dist * 2 * Math.PI) / 5.8) * 4.5;
        // Red channel has less ridge contrast (subsurface scattering), Green/Blue carry real ridges
        buf[p] = Math.max(0, Math.min(255, Math.round(205 + shading + ridge * 0.45)));
        buf[p + 1] = Math.max(0, Math.min(255, Math.round(145 + shading + ridge * 1.05)));
        buf[p + 2] = Math.max(0, Math.min(255, Math.round(128 + shading + ridge * 1.1)));
      } else {
        // Soft blurred beige wooden table background
        buf[p] = 178;
        buf[p + 1] = 160;
        buf[p + 2] = 138;
      }
      buf[p + 3] = 255;
    }
  }

  const res1 = analyzeOvalFrame({
    rgba: buf,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  const res2 = analyzeOvalFrame({
    rgba: buf,
    width: w,
    height: h,
    prevLuma: res1.lumaFrame,
    sensitivity: 'normal',
  });

  assert.equal(res2.lightOk, true);
  assert.equal(res2.sharpnessOk, true, `Expected real-skin sharpnessOk=true, got score=${res2.sharpnessScore} cov=${res2.ridgeCoverage}`);
  assert.equal(res2.state, 'green');
  assert.ok(res2.qualityLevel === 'good' || res2.qualityLevel === 'fair');
});

test('analyzeOvalFrame recognizes compressed smartphone video skin with subtle ±2.4 gray-level ridges', () => {
  const w = 280;
  const h = 350;
  const buf = new Uint8ClampedArray(w * h * 4);
  const cx = w * 0.5;
  const cy = h * 0.5;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / (w * 0.22);
      const ny = (y - cy) / (h * 0.30);
      const inFinger = nx * nx + ny * ny <= 1.0;
      const p = (y * w + x) * 4;

      if (inFinger) {
        const shading = -18 * nx - 10 * ny;
        const dist = Math.hypot((x - cx) * 1.1, (y - cy) * 0.9);
        // Very subtle smartphone-compressed ridge modulation (±2.4 levels)
        const ridge = Math.sin((dist * 2 * Math.PI) / 5.6) * 2.4;
        buf[p] = Math.max(0, Math.min(255, Math.round(196 + shading + ridge * 0.5)));
        buf[p + 1] = Math.max(0, Math.min(255, Math.round(142 + shading + ridge * 1.05)));
        buf[p + 2] = Math.max(0, Math.min(255, Math.round(126 + shading + ridge * 1.05)));
      } else {
        buf[p] = 165;
        buf[p + 1] = 152;
        buf[p + 2] = 136;
      }
      buf[p + 3] = 255;
    }
  }

  const res1 = analyzeOvalFrame({
    rgba: buf,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  const res2 = analyzeOvalFrame({
    rgba: buf,
    width: w,
    height: h,
    prevLuma: res1.lumaFrame,
    sensitivity: 'normal',
  });

  assert.equal(res2.lightOk, true);
  assert.equal(
    res2.sharpnessOk,
    true,
    `Expected subtle smartphone-video ridges to be recognized as sharp, got score=${res2.sharpnessScore} cov=${res2.ridgeCoverage}`,
  );
  assert.equal(res2.state, 'green');
});

test('analyzeOvalFrame strictly rejects side-lit textured plaster walls (Raufasertapete) and room corners with no finger', () => {
  const w = 280;
  const h = 350;
  const buf = new Uint8ClampedArray(w * h * 4);

  const heightMap = new Float32Array(w * h);
  let seed = 424242;
  for (let i = 0; i < w * h; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    heightMap[i] = (seed >>> 24) / 255 - 0.5;
  }

  const bumps = new Float32Array(w * h);
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      let s = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          s += heightMap[(y + dy) * w + (x + dx)];
        }
      }
      bumps[y * w + x] = s / 25;
    }
  }

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const sideLight =
        (bumps[idx + 1] - bumps[idx - 1]) * 95 + (bumps[idx + w] - bumps[idx - w]) * 25;
      const corner = x > y * 0.65 + 45 ? 16 : -14;
      const base = 165 + corner + sideLight;
      const p = idx * 4;
      buf[p] = Math.max(0, Math.min(255, Math.round(base + 22)));
      buf[p + 1] = Math.max(0, Math.min(255, Math.round(base - 8)));
      buf[p + 2] = Math.max(0, Math.min(255, Math.round(base)));
      buf[p + 3] = 255;
    }
  }

  const res = analyzeOvalFrame({
    rgba: buf,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });

  assert.equal(
    res.state,
    'red',
    `Wall must stay red, got state=${res.state} score=${res.sharpnessScore} cov=${res.ridgeCoverage}`,
  );
  assert.equal(res.sharpnessOk, false);
  assert.equal(res.qualityLevel, 'poor');
  assert.ok(res.sharpnessScore < 18, `Expected plaster wall score < 18, got ${res.sharpnessScore}`);
});

test('analyzeOvalFrame recognizes crisp fine ridges at farther distance and rejects too-close blurry ridges', () => {
  const w = 360;
  const h = 450;
  const cx = w * 0.5;
  const cy = h * 0.5;

  // 1. Farther-distance sharp finger: smaller in oval, fine 3.5px crisp ridges!
  const farSharp = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / (w * 0.17);
      const ny = (y - cy) / (h * 0.24);
      const p = (y * w + x) * 4;
      if (nx * nx + ny * ny <= 1) {
        const shading = -16 * nx;
        const dist = Math.hypot((x - cx) * 1.1, (y - cy) * 0.9);
        const ridge = Math.sin((dist * 2 * Math.PI) / 3.6) * 7.5;
        farSharp[p] = Math.max(0, Math.min(255, Math.round(200 + shading + ridge * 0.5)));
        farSharp[p + 1] = Math.max(0, Math.min(255, Math.round(145 + shading + ridge)));
        farSharp[p + 2] = Math.max(0, Math.min(255, Math.round(130 + shading + ridge)));
      } else {
        farSharp[p] = 175;
        farSharp[p + 1] = 160;
        farSharp[p + 2] = 142;
      }
      farSharp[p + 3] = 255;
    }
  }

  const farRes = analyzeOvalFrame({
    rgba: farSharp,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  assert.equal(
    farRes.sharpnessOk,
    true,
    `Expected sharp farther finger to pass, got state=${farRes.state} score=${farRes.sharpnessScore} cov=${farRes.ridgeCoverage}`,
  );
  assert.equal(farRes.state, 'green');

  // 2. Too-close blurry finger: fills entire oval with magnified 12px optically defocused waves
  const closeBlurry = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const dist = Math.hypot((x - cx) * 1.05, (y - cy) * 0.95);
      // Wide 12px wave smoothed heavily by optical defocus (low Laplacian acutance)
      const ridge = Math.sin((dist * 2 * Math.PI) / 12.5) * 8.0;
      closeBlurry[p] = Math.max(0, Math.min(255, Math.round(196 + ridge * 0.5)));
      closeBlurry[p + 1] = Math.max(0, Math.min(255, Math.round(145 + ridge)));
      closeBlurry[p + 2] = Math.max(0, Math.min(255, Math.round(132 + ridge)));
      closeBlurry[p + 3] = 255;
    }
  }

  const closeRes = analyzeOvalFrame({
    rgba: closeBlurry,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });
  assert.equal(
    closeRes.sharpnessOk,
    false,
    `Expected too-close blurry wide ridges to be rejected, got state=${closeRes.state} score=${closeRes.sharpnessScore} cov=${closeRes.ridgeCoverage}`,
  );
  assert.notEqual(closeRes.state, 'green');
});

test('analyzeOvalFrame triggers Highlight-Clipping-Gate when black gloves cause blown-out glare streak on fingertip', () => {
  const w = 280;
  const h = 350;
  const buf = new Uint8ClampedArray(w * h * 4);
  const cx = w * 0.5;
  const cy = h * 0.5;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / (w * 0.24);
      const ny = (y - cy) / (h * 0.34);
      const inFinger = nx * nx + ny * ny <= 1.0;
      const p = (y * w + x) * 4;

      if (inFinger) {
        // Blown-out specular glare stripe across upper/middle fingertip (~14% of core)
        const inGlare = Math.abs(x - cx) < w * 0.08 && Math.abs(y - (cy - h * 0.04)) < h * 0.14;
        if (inGlare) {
          buf[p] = 255;
          buf[p + 1] = 253;
          buf[p + 2] = 250;
        } else {
          const dist = Math.hypot((x - cx) * 1.1, (y - cy) * 0.9);
          const ridge = Math.sin((dist * 2 * Math.PI) / 5.8) * 6.0;
          buf[p] = Math.max(0, Math.min(255, Math.round(198 + ridge * 0.5)));
          buf[p + 1] = Math.max(0, Math.min(255, Math.round(145 + ridge)));
          buf[p + 2] = Math.max(0, Math.min(255, Math.round(130 + ridge)));
        }
      } else {
        // Black nitrile glove surround
        buf[p] = 18;
        buf[p + 1] = 20;
        buf[p + 2] = 22;
      }
      buf[p + 3] = 255;
    }
  }

  const res = analyzeOvalFrame({
    rgba: buf,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
  });

  assert.equal(res.highlightClippingDetected, true);
  assert.ok(res.highlightClipRatio > 0.05, `Expected clip ratio > 0.05, got ${res.highlightClipRatio}`);
  assert.equal(res.lightOk, false);
  assert.equal(res.state, 'red');
  assert.ok(res.guidanceText.includes('Spiegelung'));
});

test('analyzeOvalFrame seniorSkinMode rescues very faint elderly ridges (±1.6 levels) while still rejecting smooth skin', () => {
  const w = 280;
  const h = 350;
  const faintBuf = new Uint8ClampedArray(w * h * 4);
  const cx = w * 0.5;
  const cy = h * 0.5;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / (w * 0.23);
      const ny = (y - cy) / (h * 0.32);
      const inFinger = nx * nx + ny * ny <= 1.0;
      const p = (y * w + x) * 4;
      if (inFinger) {
        const shading = -14 * nx - 8 * ny;
        const dist = Math.hypot((x - cx) * 1.1, (y - cy) * 0.9);
        const ridge = Math.sin((dist * 2 * Math.PI) / 5.4) * 1.6;
        faintBuf[p] = Math.max(0, Math.min(255, Math.round(190 + shading + ridge * 0.4)));
        faintBuf[p + 1] = Math.max(0, Math.min(255, Math.round(140 + shading + ridge * 1.05)));
        faintBuf[p + 2] = Math.max(0, Math.min(255, Math.round(126 + shading + ridge * 1.05)));
      } else {
        faintBuf[p] = 155;
        faintBuf[p + 1] = 148;
        faintBuf[p + 2] = 140;
      }
      faintBuf[p + 3] = 255;
    }
  }

  const seniorRes = analyzeOvalFrame({
    rgba: faintBuf,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
    seniorSkinMode: true,
  });
  assert.equal(seniorRes.lightOk, true);
  assert.equal(
    seniorRes.sharpnessOk,
    true,
    `Expected seniorSkinMode to accept genuine faint ridges, got score=${seniorRes.sharpnessScore} cov=${seniorRes.ridgeCoverage}`,
  );
  assert.equal(seniorRes.state, 'green');

  // Smooth flat skin with zero ridges must STILL be strictly rejected even in seniorSkinMode
  const smoothRes = analyzeOvalFrame({
    rgba: createUniformFrame(w, h, 145),
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
    seniorSkinMode: true,
  });
  assert.equal(smoothRes.sharpnessOk, false);
  assert.equal(smoothRes.state, 'red');
});

test('analyzeOvalFrame does NOT falsely flag reddish elderly skin (R=253, G=160, B=150) as specular glare clipping', () => {
  const w = 280;
  const h = 350;
  const reddishBuf = new Uint8ClampedArray(w * h * 4);
  const cx = w * 0.5;
  const cy = h * 0.5;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - cx) / (w * 0.24);
      const ny = (y - cy) / (h * 0.34);
      const inFinger = nx * nx + ny * ny <= 1.0;
      const p = (y * w + x) * 4;
      if (inFinger) {
        const dist = Math.hypot((x - cx) * 1.1, (y - cy) * 0.9);
        const ridge = Math.sin((dist * 2 * Math.PI) / 5.6) * 5.5;
        // High Red channel (253) due to warm light / flushed elderly skin, clean Green (160) & Blue (148)
        reddishBuf[p] = 253;
        reddishBuf[p + 1] = Math.max(0, Math.min(255, Math.round(160 + ridge)));
        reddishBuf[p + 2] = Math.max(0, Math.min(255, Math.round(148 + ridge)));
      } else {
        reddishBuf[p] = 140;
        reddishBuf[p + 1] = 135;
        reddishBuf[p + 2] = 130;
      }
      reddishBuf[p + 3] = 255;
    }
  }

  const res = analyzeOvalFrame({
    rgba: reddishBuf,
    width: w,
    height: h,
    prevLuma: null,
    sensitivity: 'normal',
    seniorSkinMode: true,
  });

  assert.equal(res.highlightClippingDetected, false);
  assert.equal(res.highlightClipRatio, 0);
  assert.equal(res.lightOk, true);
  assert.equal(res.sharpnessOk, true);
  assert.equal(res.state, 'green');
});





