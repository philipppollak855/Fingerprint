import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FINE_TUNE } from '../types';
import {
  AI_POST_MASK_STRICT_MIN_CONFIDENCE,
  applyConfidenceMaskToAiInkRgba,
  computeForensicRidgeField,
  evaluateSilhouetteAlignment,
  extractForensicRidges,
  READABLE_CONFIDENCE_THRESHOLD,
  renderConfidenceOverlayRgba,
  selectOptimalRidgeChannel,
  suppressDeepCreases,
  type CachedRidgeField,
} from './fingerprintExtractor';

test('extractForensicRidges extracts pixel-aligned 1:1 papillary ridges on pink skin and excludes table/paper background', () => {
  const width = 260;
  const height = 340;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.52;
  const cy = height * 0.54;
  const rx = width * 0.23;
  const ry = height * 0.30;
  const wavelength = 7.0;

  // Track ground-truth dark ridge peaks inside the fingertip pad
  const trueRidgePeak = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const inFinger = nx * nx + ny * ny <= 1;

      if (inFinger) {
        const shading = -18 * nx;
        const rDist = Math.hypot((x - cx) * 1.15, (y - cy) * 0.85);
        const wave = Math.sin((rDist * 2 * Math.PI) / wavelength);
        // Dark furrow/ridge when wave < 0
        if (wave < -0.55) {
          trueRidgePeak[idx] = 1;
        }
        const delta = wave * 7.5;
        rgba[p] = Math.max(0, Math.min(255, Math.round(202 + shading + delta * 0.5)));
        rgba[p + 1] = Math.max(0, Math.min(255, Math.round(138 + shading + delta * 1.1)));
        rgba[p + 2] = Math.max(0, Math.min(255, Math.round(122 + shading + delta * 1.1)));
      } else if (x < width * 0.25 && y < height * 0.35) {
        // Bright white paper corner (like user's photo!)
        rgba[p] = 242;
        rgba[p + 1] = 240;
        rgba[p + 2] = 235;
      } else {
        // Warm wooden desk background with subtle grain
        const wood = Math.sin(y * 0.12) * 5;
        rgba[p] = Math.round(166 + wood);
        rgba[p + 1] = Math.round(145 + wood);
        rgba[p + 2] = Math.round(120 + wood);
      }
      rgba[p + 3] = 255;
    }
  }

  const result = extractForensicRidges({
    rgba,
    width,
    height,
    fineTune: DEFAULT_FINE_TUNE,
  });

  // 1. Background (corners / table / white paper) must remain completely transparent!
  let bgOpaque = 0;
  let bgTotal = 0;
  let fingerOpaque = 0;
  let alignedHits = 0;
  let alignedMisses = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const a = result.alpha[idx];
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const dist2 = nx * nx + ny * ny;

      if (dist2 > 1.35) {
        bgTotal++;
        if (a > 20) bgOpaque++;
      } else if (dist2 < 0.72) {
        if (a > 120) {
          fingerOpaque++;
          if (trueRidgePeak[idx]) alignedHits++;
          else alignedMisses++;
        }
      }
    }
  }

  assert.ok(bgOpaque / Math.max(1, bgTotal) < 0.01, `Background leaked: ${bgOpaque}/${bgTotal}`);
  assert.ok(fingerOpaque > 1200, `Expected clear ridges inside fingertip, got ${fingerOpaque}`);

  // 2. Verify 1:1 zero-phase alignment: extracted ridge pixels must land predominantly on true ridge peaks!
  const alignmentPrecision = alignedHits / Math.max(1, alignedHits + alignedMisses);
  assert.ok(
    alignmentPrecision > 0.65,
    `Expected strong 1:1 pixel alignment (>0.65), got ${alignmentPrecision.toFixed(3)}`,
  );
});

test('extractForensicRidges honors explicit Gemini Vision fingertip mask', () => {
  const width = 200;
  const height = 240;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = Math.round(145 + Math.sin((x * 2 * Math.PI) / 6.5) * 18);
      const p = (y * width + x) * 4;
      rgba[p] = v;
      rgba[p + 1] = v;
      rgba[p + 2] = v;
      rgba[p + 3] = 255;
    }
  }

  const res = extractForensicRidges({
    rgba,
    width,
    height,
    fineTune: DEFAULT_FINE_TUNE,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.22, angleDeg: 0 },
  });

  // Corner (outside mask) must be 0; center (inside mask) must contain crisp ridges
  assert.equal(res.alpha[5 * width + 5], 0);
  let centerNonZero = 0;
  for (let y = 100; y < 140; y++) {
    for (let x = 85; x < 115; x++) {
      if (res.alpha[y * width + x] > 100) centerNonZero++;
    }
  }
  assert.ok(centerNonZero > 250, `Expected crisp ridges inside explicit mask, got ${centerNonZero}`);
});

test('extractForensicRidges responds visibly to contrast and brightness fine-tuning controls', () => {
  const width = 180;
  const height = 220;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = Math.round(148 + Math.sin((x * 2 * Math.PI) / 7.0) * 14);
      const p = (y * width + x) * 4;
      rgba[p] = v;
      rgba[p + 1] = v;
      rgba[p + 2] = v;
      rgba[p + 3] = 255;
    }
  }

  const mask = { cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.32, angleDeg: 0 };
  const sumAlpha = (contrast: number, brightness: number) => {
    const res = extractForensicRidges({
      rgba,
      width,
      height,
      fineTune: { ...DEFAULT_FINE_TUNE, contrast, brightness },
      explicitMask: mask,
    });
    let sum = 0;
    for (let i = 0; i < res.alpha.length; i++) sum += res.alpha[i];
    return sum;
  };

  const lowContrast = sumAlpha(20, 52);
  const highContrast = sumAlpha(90, 52);
  assert.ok(
    highContrast > lowContrast * 1.45,
    `Expected contrast 90 (${highContrast}) to produce substantially fuller lines than contrast 20 (${lowContrast})`,
  );

  const darkValleys = sumAlpha(55, 20);
  const openBrightValleys = sumAlpha(55, 85);
  assert.ok(
    darkValleys > openBrightValleys * 1.45,
    `Expected brightness 85 (${openBrightValleys}) to open valleys noticeably compared to brightness 20 (${darkValleys})`,
  );
});

test('selectOptimalRidgeChannel picks Green on reddened skin and Blue when superficial blue ridges dominate', () => {
  const width = 160;
  const height = 160;

  // Case A: Reddened blotchy skin where Green carries clean ridges while Blue is noisy
  const redBlotch = new Uint8ClampedArray(width * height * 4);
  let seed = 999;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const blueNoise = (((seed >>> 22) & 0xff) / 255 - 0.5) * 32;
      const ridge = Math.sin((x * 2 * Math.PI) / 6.5) * 14;
      const p = (y * width + x) * 4;
      redBlotch[p] = 225; // flat washed-out red
      redBlotch[p + 1] = Math.max(0, Math.min(255, Math.round(135 + ridge)));
      redBlotch[p + 2] = Math.max(0, Math.min(255, Math.round(120 + ridge * 0.25 + blueNoise)));
      redBlotch[p + 3] = 255;
    }
  }
  const resGreen = selectOptimalRidgeChannel(redBlotch, width, height, 'auto');
  assert.equal(
    resGreen.selectedChannel,
    'green',
    `Expected 'green' to beat noisy blue/gb, got ${resGreen.selectedChannel} (${JSON.stringify(resGreen.scores)})`,
  );

  // Case B: Superficial dry skin where Blue carries strong ridges while Green is flat/overexposed
  const blueStrong = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ridge = Math.sin((x * 2 * Math.PI) / 6.5) * 15;
      const p = (y * width + x) * 4;
      blueStrong[p] = 250;
      blueStrong[p + 1] = 249;
      blueStrong[p + 2] = Math.max(0, Math.min(255, Math.round(145 + ridge)));
      blueStrong[p + 3] = 255;
    }
  }
  const resBlue = selectOptimalRidgeChannel(blueStrong, width, height, 'auto');
  assert.equal(
    resBlue.selectedChannel,
    'blue',
    `Expected 'blue' to win when Green is clipped/flat, got ${resBlue.selectedChannel}`,
  );
});

test('suppressDeepCreases attenuates wide deep vertical aging trenches without erasing fine periodic ridges', () => {
  const width = 160;
  const height = 160;
  const norm = new Float32Array(width * height);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Fine horizontal periodic ridges (wavelength 6px, amplitude ±0.9)
      let val = Math.sin((y * 2 * Math.PI) / 6.0) * 0.9;
      // Add a deep wide vertical aging crease (10px wide, amplitude +2.7) at x = 75..85
      if (Math.abs(x - 80) <= 5) {
        val = Math.min(3.0, val + 2.5);
      }
      norm[y * width + x] = val;
    }
  }

  const res = suppressDeepCreases(norm, width, height);
  assert.ok(res.creaseRatio > 0.03, `Expected creaseRatio > 0.03, got ${res.creaseRatio}`);

  // Inside the vertical crease trench (x=80), extreme outlier value must be strongly reduced
  const origCrease = norm[80 * width + 80];
  const cleanCrease = res.cleanedNorm[80 * width + 80];
  assert.ok(
    cleanCrease < origCrease * 0.65,
    `Expected deep crease peak (${origCrease.toFixed(2)}) to be attenuated (<65%), got ${cleanCrease.toFixed(2)}`,
  );

  // Away from the crease (x=30), periodic papillary ridges must remain virtually untouched
  const origRidge = norm[80 * width + 30];
  const cleanRidge = res.cleanedNorm[80 * width + 30];
  assert.ok(
    Math.abs(cleanRidge - origRidge) < 0.1,
    `Expected normal ridge (${origRidge.toFixed(2)}) to stay intact, got ${cleanRidge.toFixed(2)}`,
  );
});

test('computeForensicRidgeField marks specular glare regions as unreadable and raises aiHallucinationRisk', () => {
  const width = 180;
  const height = 220;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      // 40% of fingertip center blown out white by frontal flash glare
      const inGlare = Math.abs(x - width * 0.5) < width * 0.18 && Math.abs(y - height * 0.5) < height * 0.2;
      if (inGlare) {
        rgba[p] = 255;
        rgba[p + 1] = 255;
        rgba[p + 2] = 254;
      } else {
        const v = Math.round(145 + Math.sin((x * 2 * Math.PI) / 6.5) * 14);
        rgba[p] = v;
        rgba[p + 1] = v;
        rgba[p + 2] = v;
      }
      rgba[p + 3] = 255;
    }
  }

  const field = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.32, angleDeg: 0 },
  });

  assert.ok(
    field.diagnostics.clippedPercent >= 15,
    `Expected clippedPercent >= 15, got ${field.diagnostics.clippedPercent}`,
  );
  assert.equal(field.diagnostics.aiHallucinationRisk, 'high');

  // Center glare pixel must have 0 confidence and paint crimson red in confidence overlay
  const centerIdx = Math.floor(height * 0.5) * width + Math.floor(width * 0.5);
  assert.equal(field.confidence[centerIdx], 0);
  const overlay = renderConfidenceOverlayRgba(field);
  assert.equal(overlay[centerIdx * 4], 220);
  assert.equal(overlay[centerIdx * 4 + 1], 38);
  assert.ok(overlay[centerIdx * 4 + 3] >= 120);
});

test('computeForensicRidgeField preserves reddish elderly skin (R=253, G=160, B=150) without false glare clipping', () => {
  const width = 180;
  const height = 220;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const ridge = Math.sin((x * 2 * Math.PI) / 6.5) * 10;
      rgba[p] = 253; // high Red channel from warm flush, NOT specular white glare
      rgba[p + 1] = Math.max(0, Math.min(255, Math.round(160 + ridge)));
      rgba[p + 2] = Math.max(0, Math.min(255, Math.round(150 + ridge)));
      rgba[p + 3] = 255;
    }
  }

  const field = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.32, angleDeg: 0 },
  });

  assert.equal(field.diagnostics.clippedPercent, 0);
  assert.ok(
    field.diagnostics.readablePercent >= 80,
    `Expected reddish skin to stay readable (>=80%), got ${field.diagnostics.readablePercent}%`,
  );
  assert.ok(
    field.diagnostics.largestCorePercent >= 75,
    `Expected large contiguous core (>=75%), got ${field.diagnostics.largestCorePercent}%`,
  );
  assert.equal(field.diagnostics.aiHallucinationRisk, 'low');
});

test('inkpadMode preserves dark ink ridges on pure #FFFFFF white paper with zero glare clipping and zero crease loss', () => {
  const width = 180;
  const height = 220;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const wave = Math.sin((x * 2 * Math.PI) / 7.0);
      // Pure black ink ridges on pure #FFFFFF paper background
      const v = wave < -0.15 ? 25 : 255;
      rgba[p] = v;
      rgba[p + 1] = v;
      rgba[p + 2] = v;
      rgba[p + 3] = 255;
    }
  }

  const field = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.32, ry: 0.34, angleDeg: 0 },
    inkpadMode: true,
  });

  assert.equal(field.diagnostics.captureProfile, 'inkpad');
  assert.equal(field.diagnostics.clippedPercent, 0);
  assert.equal(field.diagnostics.creasePercent, 0);
  assert.ok(
    field.diagnostics.readablePercent >= 80,
    `Expected crisp inkpad scan to be readable (>=80%), got ${field.diagnostics.readablePercent}%`,
  );
  assert.equal(field.diagnostics.aiHallucinationRisk, 'low');
});

test('suppressDeepCreases handles parallel vertical aging trenches using scale-relative ridge period', () => {
  const width = 180;
  const height = 160;
  const norm = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Fine horizontal ridges (period 6px)
      let v = Math.sin((y * 2 * Math.PI) / 6.0) * 0.85;
      // Three parallel broad vertical aging trenches (each 9px wide, spaced 32px apart)
      if (Math.abs(x - 50) <= 4 || Math.abs(x - 90) <= 4 || Math.abs(x - 130) <= 4) {
        v = Math.min(3.0, v + 2.2);
      }
      norm[y * width + x] = v;
    }
  }

  const res = suppressDeepCreases(norm, width, height, 6.0);
  for (const cx of [50, 90, 130]) {
    const orig = norm[80 * width + cx];
    const clean = res.cleanedNorm[80 * width + cx];
    assert.ok(
      clean < orig * 0.65,
      `Expected parallel trench at x=${cx} (${orig.toFixed(2)}) to be damped <65%, got ${clean.toFixed(2)}`,
    );
  }
});

test('applyConfidenceMaskToAiInkRgba mathematically erases hallucinated AI ink inside glare/unreadable zones', () => {
  const width = 180;
  const height = 220;
  const orig = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const inGlare =
        Math.abs(x - width * 0.5) < width * 0.14 && Math.abs(y - height * 0.5) < height * 0.14;
      if (inGlare) {
        orig[p] = 255;
        orig[p + 1] = 255;
        orig[p + 2] = 255;
      } else {
        const v = Math.round(145 + Math.sin((x * 2 * Math.PI) / 6.5) * 14);
        orig[p] = v;
        orig[p + 1] = v;
        orig[p + 2] = v;
      }
      orig[p + 3] = 255;
    }
  }

  const field = computeForensicRidgeField({
    rgba: orig,
    width,
    height,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.34, ry: 0.36, angleDeg: 0 },
  });

  // Simulate an AI ink image that hallucinated dark black ink lines everywhere (even inside the glare hole!)
  const aiWidth = 360;
  const aiHeight = 440;
  const fakeAiRgba = new Uint8ClampedArray(aiWidth * aiHeight * 4);
  for (let y = 0; y < aiHeight; y++) {
    for (let x = 0; x < aiWidth; x++) {
      const p = (y * aiWidth + x) * 4;
      const isFakeInk = Math.sin((x * 2 * Math.PI) / 13.0) > 0;
      const v = isFakeInk ? 18 : 255;
      fakeAiRgba[p] = v;
      fakeAiRgba[p + 1] = v;
      fakeAiRgba[p + 2] = v;
      fakeAiRgba[p + 3] = 255;
    }
  }

  const masked = applyConfidenceMaskToAiInkRgba({
    aiRgba: fakeAiRgba,
    aiWidth,
    aiHeight,
    field,
  });

  assert.ok(
    masked.erasedPixels > 500,
    `Expected >500 hallucinated AI pixels erased, got ${masked.erasedPixels}`,
  );

  // Center pixel (inside blown-out glare hole) MUST now be forced back to bright white (>230)
  const centerP = (Math.floor(aiHeight * 0.5) * aiWidth + Math.floor(aiWidth * 0.5)) * 4;
  assert.ok(
    masked.rgba[centerP] >= 225,
    `Expected center glare pixel to be mathematically wiped to white, got R=${masked.rgba[centerP]}`,
  );

  // Verified ridge area away from glare (e.g. x=30%, y=50%) must still preserve dark AI ink
  let darkVerifiedCount = 0;
  for (let y = Math.floor(aiHeight * 0.45); y < Math.floor(aiHeight * 0.55); y++) {
    for (let x = Math.floor(aiWidth * 0.24); x < Math.floor(aiWidth * 0.34); x++) {
      if (masked.rgba[(y * aiWidth + x) * 4] < 80) darkVerifiedCount++;
    }
  }
  assert.ok(
    darkVerifiedCount > 150,
    `Expected verified ridge zone to keep real AI ink lines, got ${darkVerifiedCount}`,
  );
});

test('Paket 1: strict AI post-masking erases uncertain intermediate zone (<0.28), forces glare strictly #FFFFFF, and emits erased overlay', () => {
  const fW = 160;
  const fH = 200;
  const total = fW * fH;
  const confidence = new Float32Array(total);
  const clippedMask = new Uint8Array(total);
  const creaseMask = new Float32Array(total);
  const response = new Float32Array(total);

  // Left third: verified green ridge zone (conf = 0.65)
  // Middle third: uncertain intermediate zone (conf = 0.20, between old 0.14 and new strict 0.28!)
  // Right third: blown-out specular glare (clippedMask = 1)
  for (let y = 0; y < fH; y++) {
    for (let x = 0; x < fW; x++) {
      const i = y * fW + x;
      if (x < fW * 0.42) {
        confidence[i] = 0.65;
      } else if (x < fW * 0.60) {
        confidence[i] = 0.20;
      } else {
        confidence[i] = 0;
        clippedMask[i] = 1;
      }
    }
  }

  const syntheticField: CachedRidgeField = {
    width: fW,
    height: fH,
    response,
    confidence,
    clippedMask,
    creaseMask,
    mask: { cx: 0.5, cy: 0.5, rx: 0.42, ry: 0.42, angleDeg: 0 },
    ridgeWavelengthPx: 6.5,
    ridgeCoverage: 0.4,
    diagnostics: {
      readablePercent: 40,
      largestCorePercent: 35,
      clippedPercent: 35,
      creasePercent: 0,
      ridgeWavelengthPx: 6.5,
      selectedChannel: 'gb',
      captureProfile: 'skin',
      aiHallucinationRisk: 'high',
    },
  };

  // Build AI ink image matching the fingertip ellipse filled with black ink lines
  const aiW = 320;
  const aiH = 400;
  const aiRgba = new Uint8ClampedArray(aiW * aiH * 4);
  for (let y = 0; y < aiH; y++) {
    for (let x = 0; x < aiW; x++) {
      const p = (y * aiW + x) * 4;
      const nx = (x / aiW - 0.5) / 0.42;
      const ny = (y / aiH - 0.5) / 0.42;
      const inOval = nx * nx + ny * ny <= 1.0;
      const isInk = inOval && (x + y) % 4 < 2;
      const v = isInk ? 12 : 255;
      aiRgba[p] = v;
      aiRgba[p + 1] = v;
      aiRgba[p + 2] = v;
      aiRgba[p + 3] = 255;
    }
  }

  const aiBounds = {
    x: Math.round(aiW * 0.08),
    y: Math.round(aiH * 0.08),
    width: Math.round(aiW * 0.84),
    height: Math.round(aiH * 0.84),
  };
  const fieldBounds = {
    x: Math.round(fW * 0.08),
    y: Math.round(fH * 0.08),
    width: Math.round(fW * 0.84),
    height: Math.round(fH * 0.84),
  };

  const masked = applyConfidenceMaskToAiInkRgba({
    aiRgba,
    aiWidth: aiW,
    aiHeight: aiH,
    field: syntheticField,
    aiBounds,
    fieldBounds,
  });

  assert.equal(AI_POST_MASK_STRICT_MIN_CONFIDENCE, 0.28);
  assert.equal(READABLE_CONFIDENCE_THRESHOLD, 0.32);
  assert.equal(masked.alignmentStatus, 'ok');
  assert.ok(
    masked.alignmentIou >= 0.8,
    `Expected aligned oval IoU >= 0.80, got ${masked.alignmentIou}`,
  );
  assert.ok(masked.erasedOverlayRgba, 'Expected diagnostic erasedOverlayRgba to be returned');

  // 1. Verified green zone (x=28%, y=50%) keeps dark AI ink
  let verifiedDark = 0;
  for (let y = 180; y < 220; y++) {
    for (let x = 75; x < 115; x++) {
      if (masked.rgba[(y * aiW + x) * 4] < 40) verifiedDark++;
    }
  }
  assert.ok(verifiedDark > 400, `Expected verified zone ink preserved, got ${verifiedDark}`);

  // 2. Uncertain intermediate zone (conf=0.20, x=51%, y=50%) MUST be wiped cleanly to pure white
  const midP = (200 * aiW + 164) * 4;
  assert.equal(
    masked.rgba[midP],
    255,
    `Expected uncertain zone (conf=0.20 < 0.28) wiped to #FFFFFF, got R=${masked.rgba[midP]}`,
  );

  // 3. Glare zone (x=72%, y=50%) MUST be strictly #FFFFFF (255,255,255 — zero 12% ghosting!)
  const glareP = (200 * aiW + 230) * 4;
  assert.equal(masked.rgba[glareP], 255);
  assert.equal(masked.rgba[glareP + 1], 255);
  assert.equal(masked.rgba[glareP + 2], 255);

  // 4. Erased overlay must highlight the glare/uncertain region with non-zero alpha
  assert.ok(
    (masked.erasedOverlayRgba?.[glareP + 3] ?? 0) > 60,
    'Expected erasedOverlayRgba to visibly mark glare-protected zone',
  );
  assert.ok(
    (masked.erasedOverlayRgba?.[midP + 3] ?? 0) > 50,
    'Expected erasedOverlayRgba to visibly mark uncertain-confidence erased zone',
  );
});

test('Paket 1: silhouette alignment check rejects squashed or rotated AI prints without blind mask shifting', () => {
  const fW = 160;
  const fH = 220;
  const total = fW * fH;
  const confidence = new Float32Array(total).fill(0.7);
  const clippedMask = new Uint8Array(total);
  // Put glare in center
  for (let y = 90; y < 130; y++) {
    for (let x = 60; x < 100; x++) {
      clippedMask[y * fW + x] = 1;
      confidence[y * fW + x] = 0;
    }
  }
  const field: CachedRidgeField = {
    width: fW,
    height: fH,
    response: new Float32Array(total),
    confidence,
    clippedMask,
    creaseMask: new Float32Array(total),
    // Tall upright fingertip oval (aspect ~ 0.62)
    mask: { cx: 0.5, cy: 0.5, rx: 0.28, ry: 0.42, angleDeg: 0 },
    ridgeWavelengthPx: 6.5,
    ridgeCoverage: 0.8,
    diagnostics: {
      readablePercent: 75,
      largestCorePercent: 70,
      clippedPercent: 12,
      creasePercent: 0,
      ridgeWavelengthPx: 6.5,
      selectedChannel: 'gb',
      captureProfile: 'skin',
      aiHallucinationRisk: 'high',
    },
  };

  // Distorted/squashed wide horizontal AI oval (aspect ~ 1.65 vs original 0.48 -> >20% diff & low IoU)
  const aiW = 320;
  const aiH = 320;
  const badAiRgba = new Uint8ClampedArray(aiW * aiH * 4);
  for (let y = 0; y < aiH; y++) {
    for (let x = 0; x < aiW; x++) {
      const p = (y * aiW + x) * 4;
      const nx = (x / aiW - 0.5) / 0.42;
      const ny = (y / aiH - 0.5) / 0.22;
      const inWideOval = nx * nx + ny * ny <= 1.0;
      const v = inWideOval && x % 4 < 2 ? 15 : 255;
      badAiRgba[p] = v;
      badAiRgba[p + 1] = v;
      badAiRgba[p + 2] = v;
      badAiRgba[p + 3] = 255;
    }
  }

  const aiBounds = { x: 26, y: 90, width: 268, height: 140 };
  const fieldBounds = {
    x: Math.round(fW * 0.22),
    y: Math.round(fH * 0.08),
    width: Math.round(fW * 0.56),
    height: Math.round(fH * 0.84),
  };

  const align = evaluateSilhouetteAlignment({
    aiRgba: badAiRgba,
    aiWidth: aiW,
    aiHeight: aiH,
    aiBounds,
    field,
    fieldBounds,
  });
  assert.equal(align.status, 'mismatch_warning');
  assert.ok(align.aspectRatioDiff > 0.20, `Expected aspectRatioDiff > 0.20, got ${align.aspectRatioDiff}`);

  const masked = applyConfidenceMaskToAiInkRgba({
    aiRgba: badAiRgba,
    aiWidth: aiW,
    aiHeight: aiH,
    field,
    aiBounds,
    fieldBounds,
  });

  assert.equal(masked.alignmentStatus, 'mismatch_warning');
  assert.equal(masked.erasedPixels, 0, 'Must NOT blindly erase/shift mask on silhouette mismatch');
  assert.equal(masked.erasedOverlayRgba, undefined);
  // Original AI dark ink pixel at center must remain untouched (15)
  const centerP = (160 * aiW + 160) * 4;
  assert.equal(masked.rgba[centerP], badAiRgba[centerP]);
});

test('Paket 2 (a): parallel wide longitudinal aging creases ONLY (no papillary ridges) are NEVER green and trigger high risk', () => {
  const width = 260;
  const height = 300;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const creaseCenters = [75, 102, 130, 158, 185];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      let darkCrease = 0;
      for (const cx of creaseCenters) {
        const dx = Math.abs(x - cx);
        if (dx <= 5.5) {
          // Broad 11px dark longitudinal aging crease with smooth walls
          darkCrease = Math.max(darkCrease, 42 * Math.cos((dx / 6.0) * (Math.PI / 2)));
        }
      }
      rgba[p] = Math.max(20, Math.round(196 - darkCrease * 0.9));
      rgba[p + 1] = Math.max(20, Math.round(150 - darkCrease));
      rgba[p + 2] = Math.max(20, Math.round(134 - darkCrease));
      rgba[p + 3] = 255;
    }
  }

  const field = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.34, ry: 0.38, angleDeg: 0 },
    suppressCreases: true,
  });

  assert.ok(
    field.diagnostics.creasePercent >= 12,
    `Expected parallel aging creases detected (>=12%), got ${field.diagnostics.creasePercent}%`,
  );
  assert.ok(
    field.diagnostics.readablePercent < 25,
    `Parallel creases with NO real ridges must NOT inflate readablePercent (<25%), got ${field.diagnostics.readablePercent}%`,
  );
  assert.equal(
    field.diagnostics.aiHallucinationRisk,
    'high',
    `Expected high AI risk on crease-only elderly skin, got ${field.diagnostics.aiHallucinationRisk} (readable=${field.diagnostics.readablePercent}%, core=${field.diagnostics.largestCorePercent}%)`,
  );

  // Verify zero crease pixels render emerald green in Prüf-Karte overlay
  const overlay = renderConfidenceOverlayRgba(field);
  let greenOnCrease = 0;
  for (let i = 0; i < width * height; i++) {
    if (field.creaseMask[i] > 0.35) {
      const p = i * 4;
      if (overlay[p] === 22 && overlay[p + 1] === 163 && overlay[p + 2] === 74) {
        greenOnCrease++;
      }
    }
  }
  assert.equal(greenOnCrease, 0, 'Aging crease pixels must NEVER be rendered green in Prüf-Karte');
});

test('Paket 2 (b): parallel longitudinal creases overlaid on fine perpendicular ridges damp creases, preserve ridges, and keep λ accurate', () => {
  const width = 260;
  const height = 300;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const trueLambda = 6.5;
  const creaseCenters = [88, 130, 172];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      // Fine horizontal papillary ridges (perpendicular to vertical creases)
      const fineRidge = Math.sin((y * 2 * Math.PI) / trueLambda) * 14;
      let darkCrease = 0;
      for (const cx of creaseCenters) {
        const dx = Math.abs(x - cx);
        if (dx <= 5.0) {
          darkCrease = Math.max(darkCrease, 46 * Math.cos((dx / 5.5) * (Math.PI / 2)));
        }
      }
      rgba[p] = Math.max(20, Math.min(240, Math.round(196 + fineRidge * 0.6 - darkCrease * 0.9)));
      rgba[p + 1] = Math.max(20, Math.min(240, Math.round(148 + fineRidge - darkCrease)));
      rgba[p + 2] = Math.max(20, Math.min(240, Math.round(132 + fineRidge - darkCrease)));
      rgba[p + 3] = 255;
    }
  }

  const field = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.34, ry: 0.38, angleDeg: 0 },
    suppressCreases: true,
  });

  assert.ok(
    field.diagnostics.creasePercent >= 5,
    `Expected vertical creases to be detected (>=5%), got ${field.diagnostics.creasePercent}%`,
  );
  assert.ok(
    field.diagnostics.readablePercent >= 40,
    `Expected fine perpendicular papillary ridges to survive (>=40% readable), got ${field.diagnostics.readablePercent}%`,
  );
  assert.ok(
    field.diagnostics.ridgeWavelengthPx >= 5.3 && field.diagnostics.ridgeWavelengthPx <= 7.8,
    `Expected weighted-median ridgeWavelengthPx near ${trueLambda}px (not distorted by 42px crease spacing), got ${field.diagnostics.ridgeWavelengthPx}px`,
  );
});

test('Paket 2 (c): tightly spaced fine ridges in the fingertip center are NOT flattened by crease suppression', () => {
  const width = 240;
  const height = 280;
  const tightLambda = 5.5;

  // Direct unit check on suppressDeepCreases with tight 5.5px periodic ridges
  const norm = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dist = Math.hypot((x - width * 0.5) * 1.08, (y - height * 0.5) * 0.92);
      norm[y * width + x] = Math.sin((dist * 2 * Math.PI) / tightLambda) * 1.25;
    }
  }
  const sup = suppressDeepCreases(norm, width, height, tightLambda);
  assert.ok(
    sup.creaseRatio < 0.03,
    `Tight 5.5px real ridges must NOT trigger crease suppression (<3%), got ${(sup.creaseRatio * 100).toFixed(1)}%`,
  );

  let origEnergy = 0;
  let cleanEnergy = 0;
  for (let y = 60; y < height - 60; y++) {
    for (let x = 50; x < width - 50; x++) {
      const idx = y * width + x;
      origEnergy += Math.abs(norm[idx]);
      cleanEnergy += Math.abs(sup.cleanedNorm[idx]);
    }
  }
  const retention = cleanEnergy / Math.max(1e-6, origEnergy);
  assert.ok(
    retention >= 0.92,
    `Expected tight center ridge amplitude retention >=92%, got ${(retention * 100).toFixed(1)}%`,
  );

  // Full pipeline check on skin-tone tight center whorl
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const dist = Math.hypot((x - width * 0.5) * 1.08, (y - height * 0.5) * 0.92);
      const ridge = Math.sin((dist * 2 * Math.PI) / tightLambda) * 16;
      rgba[p] = Math.round(196 + ridge * 0.6);
      rgba[p + 1] = Math.round(148 + ridge);
      rgba[p + 2] = Math.round(132 + ridge);
      rgba[p + 3] = 255;
    }
  }

  const field = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: { cx: 0.5, cy: 0.5, rx: 0.34, ry: 0.38, angleDeg: 0 },
    suppressCreases: true,
  });

  assert.ok(
    field.diagnostics.creasePercent <= 3,
    `Expected <=3% false crease detection on tight real center ridges, got ${field.diagnostics.creasePercent}%`,
  );
  assert.ok(
    field.diagnostics.readablePercent >= 70,
    `Expected >=70% readable on tight real center ridges, got ${field.diagnostics.readablePercent}%`,
  );
  assert.ok(
    field.diagnostics.ridgeWavelengthPx >= 4.5 && field.diagnostics.ridgeWavelengthPx <= 6.8,
    `Expected tight center wavelength near ${tightLambda}px, got ${field.diagnostics.ridgeWavelengthPx}px`,
  );
});

test('Finger outer contour masking: bright skin on black background with ridge-free rim produces 0 black contour lines', () => {
  const width = 280;
  const height = 360;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.56;
  const rx = width * 0.32; // ~180px wide finger
  const ry = height * 0.42;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const r2 = nx * nx + ny * ny;
      if (r2 > 1.0) {
        // Dark black background outside finger
        rgba[p] = 12;
        rgba[p + 1] = 12;
        rgba[p + 2] = 14;
        rgba[p + 3] = 255;
      } else {
        // Authentic ridges ONLY in inner 62% core; outer 38% rim is smooth ridge-free skin
        let ridge = 0;
        if (r2 < 0.38) {
          const dist = Math.hypot((x - cx) * 1.05, (y - cy) * 0.92);
          const fade = Math.max(0, Math.min(1, (0.38 - r2) / 0.12));
          ridge = Math.sin((dist * 2 * Math.PI) / 6.0) * 16 * fade;
        }
        rgba[p] = Math.max(0, Math.min(255, Math.round(192 + ridge * 0.6)));
        rgba[p + 1] = Math.max(0, Math.min(255, Math.round(150 + ridge)));
        rgba[p + 2] = Math.max(0, Math.min(255, Math.round(130 + ridge)));
        rgba[p + 3] = 255;
      }
    }
  }

  const field = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: { cx: 0.5, cy: 0.56, rx: 0.38, ry: 0.45, angleDeg: 0 },
    suppressCreases: true,
  });

  const extracted = extractForensicRidges({
    rgba,
    width,
    height,
    fineTune: { ...DEFAULT_FINE_TUNE, contrast: 10, brightness: 0, edgeSoftness: 30 },
    explicitMask: { cx: 0.5, cy: 0.56, rx: 0.38, ry: 0.45, angleDeg: 0 },
  });

  // Check entire finger<->background boundary band (0.78 <= r2 <= 1.25): MUST have 0 black contour pixels!
  let boundaryDarkPixels = 0;
  let boundaryNonZeroConf = 0;
  let interiorDarkPixels = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const r2 = nx * nx + ny * ny;
      const idx = y * width + x;
      const a = extracted.alpha[idx];

      if (r2 >= 0.78 && r2 <= 1.25) {
        if (a > 12) boundaryDarkPixels++;
        if (r2 >= 0.96 && field.confidence[idx] > 0) boundaryNonZeroConf++;
      } else if (r2 < 0.25) {
        if (a > 120) interiorDarkPixels++;
      }
    }
  }

  assert.equal(
    boundaryDarkPixels,
    0,
    `Expected 0 black contour outline pixels along bright-skin/black-background finger edge, got ${boundaryDarkPixels}`,
  );
  assert.equal(
    boundaryNonZeroConf,
    0,
    `Expected confidence === 0 along outer skin silhouette rim, got ${boundaryNonZeroConf} non-zero pixels`,
  );
  assert.ok(
    interiorDarkPixels > 400,
    `Expected genuine interior papillary ridges to remain intact (>400 ink pixels), got ${interiorDarkPixels}`,
  );
});

test('Paket 1: wood background + long finger with middle phalanx trims phalanx, excludes wood (<2%), and leaves 0 black contour lines', () => {
  const width = 260;
  const height = 360;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const apexY = 34;
  const fingerHalfW = 54; // finger width W ≈ 108 px -> 1.32 * W ≈ 143 px -> pad ends around y ≈ 177

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const dx = x - cx;
      // Rounded fingertip dome at top (y in [apexY .. apexY + fingerHalfW]), then straight finger shaft down to bottom edge
      let inFinger = false;
      let edgeDistPx = 999;
      if (y >= apexY) {
        if (y < apexY + fingerHalfW) {
          const dy = y - (apexY + fingerHalfW);
          const rad = Math.hypot(dx, dy);
          inFinger = rad <= fingerHalfW;
          edgeDistPx = Math.abs(rad - fingerHalfW);
        } else {
          inFinger = Math.abs(dx) <= fingerHalfW;
          edgeDistPx = Math.abs(Math.abs(dx) - fingerHalfW);
        }
      }

      if (inFinger) {
        // Papillary ridges in upper fingertip pad; smooth skin with subtle joint crease on lower middle phalanx
        const padProgress = (y - apexY) / (fingerHalfW * 2);
        let ridge = 0;
        if (padProgress > 0.12 && padProgress < 1.15 && edgeDistPx > 8) {
          const rDist = Math.hypot(dx * 1.08, (y - (apexY + fingerHalfW * 1.1)) * 0.92);
          ridge = Math.sin((rDist * 2 * Math.PI) / 6.2) * 15;
        }
        rgba[p] = Math.max(0, Math.min(255, Math.round(196 + ridge * 0.55)));
        rgba[p + 1] = Math.max(0, Math.min(255, Math.round(148 + ridge)));
        rgba[p + 2] = Math.max(0, Math.min(255, Math.round(128 + ridge)));
      } else {
        // Warm brown wood desk background (historically triggered skin-like YCbCr false positives!)
        const grain = Math.sin(y * 0.14 + Math.sin(x * 0.04) * 2.0) * 6;
        rgba[p] = Math.round(118 + grain);
        rgba[p + 1] = Math.round(78 + grain * 0.7);
        rgba[p + 2] = Math.round(52 + grain * 0.5);
      }
      rgba[p + 3] = 255;
    }
  }

  const field = computeForensicRidgeField({
    rgba,
    width,
    height,
    suppressCreases: true,
  });
  const extracted = extractForensicRidges({
    rgba,
    width,
    height,
    fineTune: DEFAULT_FINE_TUNE,
  });
  const overlay = renderConfidenceOverlayRgba(field);

  let woodTotal = 0;
  let woodOverlayHit = 0;
  let woodInkHit = 0;
  let edgeDarkContour = 0;
  let lowerPhalanxOverlay = 0;
  let lowerPhalanxTotal = 0;
  let padCoreInk = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const dx = x - cx;
      const inFinger =
        y >= apexY &&
        (y < apexY + fingerHalfW
          ? Math.hypot(dx, y - (apexY + fingerHalfW)) <= fingerHalfW
          : Math.abs(dx) <= fingerHalfW);
      const edgeDist =
        y < apexY
          ? Math.hypot(dx, y - apexY)
          : y < apexY + fingerHalfW
            ? Math.abs(Math.hypot(dx, y - (apexY + fingerHalfW)) - fingerHalfW)
            : Math.abs(Math.abs(dx) - fingerHalfW);

      const a = extracted.alpha[idx];
      const ovA = overlay[idx * 4 + 3];

      if (!inFinger && edgeDist > 6) {
        woodTotal++;
        if (ovA > 20) woodOverlayHit++;
        if (a > 20) woodInkHit++;
      }
      if (edgeDist <= 3 && y >= apexY + 8 && y <= apexY + 170) {
        if (a > 25) edgeDarkContour++;
      }
      // Deep middle phalanx zone (well below apex + 1.55 * W ≈ 201 px)
      if (inFinger && y >= apexY + 185 && Math.abs(dx) < fingerHalfW - 8) {
        lowerPhalanxTotal++;
        if (ovA > 20 || a > 20) lowerPhalanxOverlay++;
      }
      // Upper fingertip pad core
      if (inFinger && y >= apexY + 25 && y <= apexY + 135 && Math.abs(dx) < fingerHalfW - 14) {
        if (a > 100) padCoreInk++;
      }
    }
  }

  assert.ok(
    woodOverlayHit / Math.max(1, woodTotal) < 0.02,
    `Expected <2% Prüf-Bereiche overlay on wood background, got ${((woodOverlayHit / woodTotal) * 100).toFixed(2)}%`,
  );
  assert.ok(
    woodInkHit / Math.max(1, woodTotal) < 0.02,
    `Expected <2% ink leakage on wood background, got ${((woodInkHit / woodTotal) * 100).toFixed(2)}%`,
  );
  assert.equal(
    edgeDarkContour,
    0,
    `Expected 0 black outer contour outline pixels on skin/wood edge, got ${edgeDarkContour}`,
  );
  assert.ok(
    lowerPhalanxOverlay / Math.max(1, lowerPhalanxTotal) < 0.05,
    `Expected lower middle phalanx trimmed (<5% leakage), got ${((lowerPhalanxOverlay / Math.max(1, lowerPhalanxTotal)) * 100).toFixed(1)}%`,
  );
  assert.ok(
    padCoreInk > 450,
    `Expected crisp ridges preserved inside fingertip pad (>450 ink pixels), got ${padCoreInk}`,
  );
});

test('Paket 1: bright flash-lit fingertip (Y > 242) with crisp ridge troughs is preserved and not rejected as glare', () => {
  const width = 220;
  const height = 280;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.52;
  const rx = width * 0.30;
  const ry = height * 0.36;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      if (nx * nx + ny * ny <= 1.0) {
        // Bright flash-lit skin: ridge crests at RGB(248, 243, 238) (Y≈244), troughs down to RGB(224, 214, 206)
        const rDist = Math.hypot((x - cx) * 1.05, (y - cy) * 0.92);
        const wave = Math.sin((rDist * 2 * Math.PI) / 6.5); // [-1..1]
        const trough = (1 - wave) * 0.5; // [0..1]
        rgba[p] = Math.round(249 - trough * 24);
        rgba[p + 1] = Math.round(244 - trough * 28);
        rgba[p + 2] = Math.round(238 - trough * 30);
      } else {
        rgba[p] = 28;
        rgba[p + 1] = 28;
        rgba[p + 2] = 32;
      }
      rgba[p + 3] = 255;
    }
  }

  const field = computeForensicRidgeField({
    rgba,
    width,
    height,
    suppressCreases: true,
  });

  assert.ok(
    field.diagnostics.clippedPercent <= 5,
    `Bright flash-lit skin with intact ridge troughs must NOT trigger false glare clipping (<=5%), got ${field.diagnostics.clippedPercent}%`,
  );
  assert.ok(
    field.diagnostics.readablePercent >= 60,
    `Expected bright flash-lit fingertip to remain well-readable (>=60%), got ${field.diagnostics.readablePercent}%`,
  );
});

test('Paket 3: live channel switching (green vs blue vs inkpad) updates selectedChannel, diagnostics, and Prüf-Bereiche overlay', () => {
  const width = 180;
  const height = 220;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const mask = { cx: 0.5, cy: 0.5, rx: 0.34, ry: 0.38, angleDeg: 0 };

  // Construct synthetic skin where Green has clear ridges across the whole pad,
  // while Blue only carries ridges on the left half and is flat/noisy on the right half
  let seed = 4242;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = (((seed >>> 22) & 0xff) / 255 - 0.5) * 18;
      const p = (y * width + x) * 4;
      const ridge = Math.sin((x * 2 * Math.PI) / 6.5) * 16;
      rgba[p] = 210;
      rgba[p + 1] = Math.max(0, Math.min(255, Math.round(145 + ridge)));
      rgba[p + 2] =
        x < width * 0.48
          ? Math.max(0, Math.min(255, Math.round(135 + ridge)))
          : Math.max(0, Math.min(255, Math.round(135 + noise)));
      rgba[p + 3] = 255;
    }
  }

  const greenField = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: mask,
    channelMode: 'green',
  });
  const blueField = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: mask,
    channelMode: 'blue',
  });
  const inkpadField = computeForensicRidgeField({
    rgba,
    width,
    height,
    explicitMask: mask,
    inkpadMode: true,
  });

  assert.equal(greenField.diagnostics.selectedChannel, 'green');
  assert.equal(blueField.diagnostics.selectedChannel, 'blue');
  assert.equal(inkpadField.diagnostics.captureProfile, 'inkpad');
  assert.ok(
    greenField.diagnostics.readablePercent > blueField.diagnostics.readablePercent + 10,
    `Expected Green channel (${greenField.diagnostics.readablePercent}%) to visibly outperform half-noisy Blue channel (${blueField.diagnostics.readablePercent}%)`,
  );

  const greenOverlay = renderConfidenceOverlayRgba(greenField);
  const blueOverlay = renderConfidenceOverlayRgba(blueField);
  let diffPixels = 0;
  for (let i = 0; i < greenOverlay.length; i += 4) {
    if (
      greenOverlay[i] !== blueOverlay[i] ||
      greenOverlay[i + 1] !== blueOverlay[i + 1] ||
      greenOverlay[i + 3] !== blueOverlay[i + 3]
    ) {
      diffPixels++;
    }
  }
  assert.ok(
    diffPixels > 400,
    `Expected Prüf-Bereiche overlay to update visibly when switching channels (>400 differing pixels), got ${diffPixels}`,
  );
});

test('ink-pad card: wooden table and printed header are removed, only the ink print remains', () => {
  const width = 360;
  const height = 440;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const inPrint = (x: number, y: number, grow = 0) =>
    Math.hypot((x - 180) / (75 + grow), (y - 260) / (90 + grow)) <= 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const card = x >= 60 && x < 300 && y >= 50 && y < 400;
      const header = card && y >= 75 && y < 110 && x >= 80 && x < 280;
      let rgb = [150, 112, 80].map((v) => v + 30 * Math.sin((y + 6 * Math.sin(x / 40)) / 1.6));
      if (card) rgb = [218, 214, 210];
      // Magenta lettering
      if (header && x % 9 < 4) rgb = [150, 40, 80];
      if (inPrint(x, y) && Math.sin((Math.hypot(x - 170, y - 280) / 8) * Math.PI * 2) > 0) {
        rgb = [50, 48, 48];
      }
      rgba.set([...rgb, 255], (y * width + x) * 4);
    }
  }

  for (const inkpadMode of [true, false]) {
    const { alpha } = extractForensicRidges({
      rgba,
      width,
      height,
      fineTune: DEFAULT_FINE_TUNE,
      inkpadMode,
    });
    let inside = 0;
    let outside = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (alpha[y * width + x] <= 96) continue;
        if (inPrint(x, y, 12)) inside++;
        else outside++;
      }
    }
    assert.ok(inside > 3000, `ridges kept (inkpadMode=${inkpadMode}): ${inside}`);
    assert.equal(outside, 0, `nothing around the print (inkpadMode=${inkpadMode})`);
  }
});
