import type { AdminSettings, CaseItem, StandardAttachment, StyleTemplateId } from '../types';
import { DEFAULT_ARCHIVE_SYNTAX, DEFAULT_FINE_TUNE, STYLE_TEMPLATES } from '../types';

export type FingerprintPattern = 'whorl' | 'loop-right' | 'loop-left' | 'arch';

/**
 * Generates a realistic, organic synthetic fingerprint impression photo on an offscreen canvas.
 * Includes authentic ridge spacing, subtle bifurcations, warm skin/paper lighting falloff,
 * and faint background imperfections so both extraction and 1:1 overlay verification are unmistakable.
 */
export function generateRealisticFingerprintPhoto(options: {
  pattern: FingerprintPattern;
  seed: number;
  width?: number;
  height?: number;
  tint?: 'warm-paper' | 'skin-macro' | 'ink-pad';
}): string {
  const width = options.width ?? 540;
  const height = options.height ?? 680;
  const { pattern, seed, tint = 'warm-paper' } = options;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const imgData = ctx.createImageData(width, height);
  const data = imgData.data;

  // Deterministic pseudo-random helper
  const hash = (x: number, y: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };

  // Smooth value noise for organic ridge distortion & paper/skin unevenness
  const valueNoise = (x: number, y: number) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy);
    const b = hash(ix + 1, iy);
    const c = hash(ix, iy + 1);
    const d = hash(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };

  const cx = width * 0.5;
  const cy = height * 0.48;
  const rx = width * 0.34;
  const ry = height * 0.41;

  // Base background RGB & ridge ink RGB depending on realistic capture style
  const palette =
    tint === 'skin-macro'
      ? { bgR: 229, bgG: 204, bgB: 186, ridgeR: 88, ridgeG: 62, ridgeB: 50 }
      : tint === 'ink-pad'
        ? { bgR: 236, bgG: 232, bgB: 222, ridgeR: 38, ridgeG: 39, ridgeB: 44 }
        : { bgR: 240, bgG: 235, bgB: 224, ridgeR: 52, ridgeG: 48, ridgeB: 44 };

  const ridgeFreq = 0.41 + (seed % 5) * 0.015;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Normalized finger oval coordinates
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;

      // Slight organic finger contour modulation
      const angle = Math.atan2(dy, dx);
      const contourJitter = 0.04 * Math.sin(angle * 3 + seed) + 0.025 * Math.cos(angle * 5 - seed);
      const radialDist = Math.sqrt(dx * dx + dy * dy * (dy > 0 ? 0.9 : 1.06)) + contourJitter;

      // Smooth fade at finger boundary
      const mask = Math.max(0, Math.min(1, (1.02 - radialDist) * 4.2));

      // Smooth organic warp
      const warpX = (valueNoise(x * 0.014, y * 0.014) - 0.5) * 18;
      const warpY = (valueNoise(x * 0.014 + 40, y * 0.014 + 40) - 0.5) * 18;
      const px = x - cx + warpX;
      const py = y - cy + warpY;

      let phase = 0;
      if (pattern === 'whorl') {
        const r = Math.sqrt(px * px * 1.15 + py * py * 0.82);
        const theta = Math.atan2(py, px);
        // Spiral whorl with natural double-loop twist
        phase = r * ridgeFreq + theta * 1.0 + Math.sin(theta * 2 + seed) * 0.8;
      } else if (pattern === 'loop-right' || pattern === 'loop-left') {
        const dir = pattern === 'loop-right' ? 1 : -1;
        // Branch-free smooth loop ridge field (continuous everywhere, zero seam)
        const lx = px * dir;
        const ly = py + 16;
        // Asymmetric teardrop/loop contour sweeping smoothly toward one side at the base
        const bend = Math.max(0, ly) * 0.42;
        const ux = lx - bend * 0.55;
        const uy = ly;
        const loopCore = Math.sqrt(ux * ux * 1.32 + Math.min(0, uy) * Math.min(0, uy) * 0.95);
        const lowerFlow = Math.max(0, uy) * 0.22;
        const ridgeAxis = Math.sqrt(
          (ux + Math.sin(uy * 0.012) * 14) ** 2 * 1.18 + (uy < 0 ? uy * uy * 0.85 : 0),
        );
        phase = (loopCore * 0.55 + ridgeAxis * 0.45 + lowerFlow) * ridgeFreq;
      } else {
        // Arch pattern
        const bell = Math.exp(-(px * px) / (width * width * 0.095)) * 125;
        phase = (py + bell) * ridgeFreq * 0.92;
      }

      // Add subtle realistic minutiae (bifurcation discontinuities)
      const minutiaeField = valueNoise(x * 0.028 + 11, y * 0.028 + 7);
      const ridgeWave = Math.sin(phase + minutiaeField * 2.4);

      // Sharpen wave into crisp ridges and valleys with subtle pore breaks
      const poreNoise = valueNoise(x * 0.16, y * 0.16);
      let ridgeStrength = ridgeWave > -0.05 ? Math.pow((ridgeWave + 0.05) / 1.05, 0.58) : 0;
      if (poreNoise > 0.86) {
        ridgeStrength *= 0.55;
      }

      // Realistic uneven outdoor illumination gradient + slight shadow in bottom-right
      const lighting =
        1.02 -
        ((x / width - 0.35) * 0.16 + (y / height - 0.3) * 0.19) +
        (valueNoise(x * 0.008, y * 0.008) - 0.5) * 0.09;

      // Subtle paper/camera grain
      const grain = (hash(x, y) - 0.5) * 10;

      // Slight smudge / skin tone warmth around the print
      const halo = Math.max(0, 1 - Math.abs(radialDist - 0.92) * 3.5) * 0.07;

      const inkAmount = ridgeStrength * mask * (0.88 - halo);

      const r = Math.max(
        0,
        Math.min(255, (palette.bgR * (1 - inkAmount) + palette.ridgeR * inkAmount) * lighting + grain),
      );
      const g = Math.max(
        0,
        Math.min(
          255,
          (palette.bgG * (1 - inkAmount) + palette.ridgeG * inkAmount) * lighting - halo * 18 + grain,
        ),
      );
      const b = Math.max(
        0,
        Math.min(
          255,
          (palette.bgB * (1 - inkAmount) + palette.ridgeB * inkAmount) * lighting - halo * 24 + grain,
        ),
      );

      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.92);
}

/**
 * Generates a genuinely valid minimal PDF-1.4 document encoded as a base64 Data URL.
 * Used for default standard handover attachments (Dankesschreiben, Hinweise für Schmuck & Gravur).
 */
export function generateValidPdfDataUrl(title: string, lines: string[]): {
  dataUrl: string;
  sizeBytes: number;
} {
  const escapePdfText = (input: string) =>
    input
      .replace(/Ä/g, 'Ae')
      .replace(/Ö/g, 'Oe')
      .replace(/Ü/g, 'Ue')
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .replace(/[()\\]/g, (m) => `\\${m}`);

  const streamCommands: string[] = [
    'BT',
    '/F1 18 Tf',
    '56 760 Td',
    `(${escapePdfText(title)}) Tj`,
    '/F1 11 Tf',
    '0 -32 Td',
  ];

  for (const line of lines) {
    streamCommands.push(`(${escapePdfText(line)}) Tj`);
    streamCommands.push('0 -18 Td');
  }
  streamCommands.push('ET');
  const streamContent = streamCommands.join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${streamContent.length} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  const bytes = new TextEncoder().encode(pdf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 = btoa(binary);
  return {
    dataUrl: `data:application/pdf;base64,${base64}`,
    sizeBytes: bytes.length,
  };
}

export function createDefaultStandardAttachments(): StandardAttachment[] {
  const thanksPdf = generateValidPdfDataUrl('Persoenliches Begleitschreiben', [
    'Sehr geehrte Angehoerige,',
    '',
    'auf diesem USB-Speicherstift erhalten Sie den behutsam aufbereiteten',
    'Fingerabdruck als bleibende persoenliche Erinnerung.',
    '',
    'Sie finden die Dateien in zwei Ausfuehrungen:',
    '- Als klassisches Bild (JPG) zum direkten Betrachten und Ausdrucken.',
    '- Als freigestellte Datei ohne Hintergrund (PNG) fuer Goldschmiede,',
    '  Gravurbetriebe und persoenliche Erinnerungsstuecke.',
    '',
    'Bei Fragen stehen wir Ihnen jederzeit einfuehlsam zur Seite.',
  ]);

  const guidePdf = generateValidPdfDataUrl('Hinweise fuer Schmuck und Gravur', [
    'Empfehlungen fuer Goldschmiede und Gravurbetriebe:',
    '',
    '1. Verwenden Sie fuer Laser- oder Handgravuren bevorzugt die Datei',
    '   mit dem Zusatz "_Transparent.png".',
    '2. Alle Papillarlinien wurden 1:1 originalgetreu uebernommen und',
    '   visuell auf vollstaendige Deckungsgleichheit geprueft.',
    '3. Die Dateien koennen ohne Qualitaetsverlust fuer Anhaenger, Ringe,',
    '   Gedenksteine oder gerahmte Drucke genutzt werden.',
  ]);

  return [
    {
      id: 'att-dankesschreiben',
      name: 'Dankesschreiben.pdf',
      description: 'Begleitbrief für Angehörige zur USB-Übergabe',
      enabledByDefault: true,
      mimeType: 'application/pdf',
      dataUrl: thanksPdf.dataUrl,
      sizeBytes: thanksPdf.sizeBytes,
    },
    {
      id: 'att-gravur-hinweise',
      name: 'Hinweise_fuer_Schmuck_und_Gravur.pdf',
      description: 'Kurzanleitung für Goldschmiede und Gravurbetriebe',
      enabledByDefault: true,
      mimeType: 'application/pdf',
      dataUrl: guidePdf.dataUrl,
      sizeBytes: guidePdf.sizeBytes,
    },
  ];
}

export function createDefaultAdminSettings(): AdminSettings {
  const byId = Object.fromEntries(STYLE_TEMPLATES.map((t) => [t.id, t.instruction])) as Record<
    StyleTemplateId,
    string
  >;
  const templateInstructions: Record<StyleTemplateId, string> = {
    'classic-white': byId['classic-white'],
    'engraving-transparent': byId['engraving-transparent'],
    'ink-handprint': byId['ink-handprint'],
    'memorial-card': byId['memorial-card'],
  };

  return {
    archivePathSyntax: DEFAULT_ARCHIVE_SYNTAX,
    usbFolderPrefix: 'Fingerabdruck',
    standardAttachments: createDefaultStandardAttachments(),
    templateInstructions,
  };
}

export function createInitialDemoCases(): CaseItem[] {
  return [
    {
      id: 'case-gruber',
      caseNumber: 'FA-2026-001',
      firstName: 'Johann',
      lastName: 'Gruber',
      capturedAt: '2026-12-22',
      status: 'neu',
      photos: [
        {
          id: 'photo-gruber-1',
          label: 'Daumen rechts',
          capturedAt: '2026-12-22',
          quality: 'Sehr scharf',
          originalDataUrl: generateRealisticFingerprintPhoto({
            pattern: 'whorl',
            seed: 14,
            tint: 'warm-paper',
          }),
          selectedForProcessing: true,
          fineTune: { ...DEFAULT_FINE_TUNE },
        },
        {
          id: 'photo-gruber-2',
          label: 'Zeigefinger rechts',
          capturedAt: '2026-12-22',
          quality: 'Gut geeignet',
          originalDataUrl: generateRealisticFingerprintPhoto({
            pattern: 'loop-right',
            seed: 29,
            tint: 'skin-macro',
          }),
          selectedForProcessing: false,
          fineTune: { ...DEFAULT_FINE_TUNE },
        },
      ],
    },
    {
      id: 'case-bauer',
      caseNumber: 'FA-2026-002',
      firstName: 'Maria',
      lastName: 'Bauer',
      capturedAt: '2026-12-21',
      status: 'in_bearbeitung',
      photos: [
        {
          id: 'photo-bauer-1',
          label: 'Daumen rechts',
          capturedAt: '2026-12-21',
          quality: 'Sehr scharf',
          originalDataUrl: generateRealisticFingerprintPhoto({
            pattern: 'loop-left',
            seed: 42,
            tint: 'ink-pad',
          }),
          selectedForProcessing: true,
          fineTune: { ...DEFAULT_FINE_TUNE },
        },
        {
          id: 'photo-bauer-2',
          label: 'Daumen links',
          capturedAt: '2026-12-21',
          quality: 'Sehr scharf',
          originalDataUrl: generateRealisticFingerprintPhoto({
            pattern: 'arch',
            seed: 55,
            tint: 'warm-paper',
          }),
          selectedForProcessing: false,
          fineTune: { ...DEFAULT_FINE_TUNE },
        },
      ],
    },
    {
      id: 'case-steiner',
      caseNumber: 'FA-2026-003',
      firstName: 'Franz',
      lastName: 'Steiner',
      capturedAt: '2026-12-19',
      status: 'erledigt',
      usbSaved: true,
      archiveSaved: true,
      handoverCompletedAt: '2026-12-19',
      photos: [
        {
          id: 'photo-steiner-1',
          label: 'Daumen rechts',
          capturedAt: '2026-12-19',
          quality: 'Sehr scharf',
          originalDataUrl: generateRealisticFingerprintPhoto({
            pattern: 'whorl',
            seed: 71,
            tint: 'warm-paper',
          }),
          selectedForProcessing: true,
          fineTune: { ...DEFAULT_FINE_TUNE },
          approvedForHandover: true,
        },
      ],
    },
  ];
}
