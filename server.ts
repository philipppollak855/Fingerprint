import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { loadPersistentEnv } from './server/envLoader';
import {
  buildAllowedOrigins,
  isOriginAllowed,
  verifyBearerToken,
} from './server/security';
import {
  createDiskStore,
  type IncomingFieldCasePayload,
} from './server/store';
import {
  detectRemovableDrives,
  writeCaseToLocalArchive,
  writeHandoverToLocalUsb,
  type WritableFilePayload,
} from './server/localFs';
import {
  createDesktopAuthBridge,
  isLoopbackAddress,
} from './server/desktopAuthBridge';
import {
  buildInkPrintInteractionInput,
  extractGeneratedImageFromInteraction,
  parseBase64ImageDataUrl,
  type ParsedDataUrlImage,
} from './server/inkPrintPrompt';

const currentDir =
  typeof __dirname !== 'undefined'
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

const envLoad = loadPersistentEnv({ projectDir: currentDir });
if (envLoad.loadedFiles.length > 0) {
  console.log(`Konfiguration geladen aus: ${envLoad.loadedFiles.join(', ')}`);
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST?.trim() || '0.0.0.0';
const distDir = process.env.STATIC_DIR?.trim()
  ? path.resolve(process.env.STATIC_DIR.trim())
  : path.resolve(currentDir, 'dist');
const distIndexPath = path.join(distDir, 'index.html');
const cliArgs = new Set(process.argv.slice(2));
const isDevMode = cliArgs.has('--prod')
  ? false
  : cliArgs.has('--dev') ||
    process.env.DEV_MODE === 'true' ||
    (process.env.NODE_ENV !== 'production' && !fs.existsSync(distIndexPath));

const DATA_DIR = process.env.DATA_DIR?.trim() || path.resolve(currentDir, 'data');
const SYNC_API_TOKEN = process.env.SYNC_API_TOKEN?.trim() || '';
const ARCHIVE_BASE_DIR = process.env.ARCHIVE_BASE_DIR?.trim() || '';

const allowedOrigins = buildAllowedOrigins({
  allowedOriginsEnv: process.env.ALLOWED_ORIGINS,
  appUrl: process.env.APP_URL,
});

const store = createDiskStore(DATA_DIR);
const desktopAuthBridge = createDesktopAuthBridge();

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function classifyErrorToGerman(error: unknown): {
  status: number;
  code: string;
  message: string;
} {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();

  if (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('billing') ||
    lower.includes('paid')
  ) {
    return {
      status: 429,
      code: 'QUOTA_OR_BILLING',
      message:
        'Die automatische Bildfreistellung über den Cloud-Dienst erfordert aktuell ein freigeschaltetes Abrechnungskonto. Sie können jederzeit den „Direkt-Kontrast-Modus (ohne KI)“ nutzen – das Ergebnis ist sofort und ohne Wartezeit verfügbar.',
    };
  }

  if (
    lower.includes('403') ||
    lower.includes('permission_denied') ||
    lower.includes('api_key_invalid') ||
    lower.includes('unauthorized') ||
    lower.includes('invalid api key')
  ) {
    return {
      status: 403,
      code: 'KEY_INVALID',
      message:
        'Der hinterlegte Zugangsschlüssel für die automatische Freistellung konnte nicht bestätigt werden. Bitte prüfen Sie die Einstellungen oder verwenden Sie direkt den „Direkt-Kontrast-Modus (ohne KI)“.',
    };
  }

  if (lower.includes('timeout') || lower.includes('network') || lower.includes('fetch')) {
    return {
      status: 503,
      code: 'NETWORK',
      message:
        'Die Verbindung zur automatischen Freistellung wurde kurz unterbrochen. Bitte versuchen Sie es gleich noch einmal oder nutzen Sie den sofortigen „Direkt-Kontrast-Modus (ohne KI)“.',
    };
  }

  return {
    status: 502,
    code: 'PROCESSING_FAILED',
    message:
      'Die automatische Freistellung konnte dieses Bild gerade nicht verarbeiten. Nutzen Sie gerne direkt den „Direkt-Kontrast-Modus (ohne KI)“ für eine sofortige lokale Ausarbeitung.',
  };
}

function corsMiddleware(req: Request, res: Response, next: NextFunction) {
  const origin = req.headers.origin;
  const requestHost =
    (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
    req.headers.host;

  if (origin) {
    if (isOriginAllowed(origin, allowedOrigins, requestHost)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
    } else if (req.path.startsWith('/api/')) {
      res.status(403).json({
        ok: false,
        message: 'Zugriff von dieser Herkunft ist nicht freigegeben.',
      });
      return;
    }
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

function requireSyncAuth(req: Request, res: Response, next: NextFunction) {
  const check = verifyBearerToken(req.headers.authorization, SYNC_API_TOKEN);
  if (!check.ok) {
    res.status(401).json({
      ok: false,
      code: 'UNAUTHORIZED',
      message:
        'Zugriff geschützt: Bitte hinterlegen Sie den gültigen Geräte-Sicherheitsschlüssel in den Einstellungen.',
    });
    return;
  }
  next();
}

/**
 * Protects stateless Gemini AI endpoints (`/api/process-fingerprint`, `/api/generate-ink-print`):
 * - Permits requests carrying a valid `SYNC_API_TOKEN` Bearer token (e.g. native mobile clients).
 * - Permits verified same-origin browser requests from the hosted app itself so users signed in
 *   to the web/desktop app can run AI extraction and AI ink-print creation without manually
 *   configuring a separate local sync key.
 */
function requireAiEndpointAuth(req: Request, res: Response, next: NextFunction) {
  if (verifyBearerToken(req.headers.authorization, SYNC_API_TOKEN).ok) {
    next();
    return;
  }

  const requestHost =
    (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
    req.headers.host;
  const originHeader =
    (typeof req.headers.origin === 'string' && req.headers.origin) ||
    (typeof req.headers.referer === 'string' && req.headers.referer) ||
    undefined;

  if (originHeader && isOriginAllowed(originHeader, allowedOrigins, requestHost)) {
    next();
    return;
  }

  if (isLoopbackAddress(req.socket.remoteAddress)) {
    next();
    return;
  }

  res.status(401).json({
    ok: false,
    code: 'UNAUTHORIZED',
    message:
      'Zugriff geschützt: Bitte öffnen Sie die Anwendung direkt oder hinterlegen Sie den Geräte-Sicherheitsschlüssel.',
  });
}

async function startServer() {
  const app = express();
  app.use(corsMiddleware);
  // Generous 100mb limit as safety net while mobile clients already upload per-photo
  app.use(express.json({ limit: '100mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, tokenRequired: Boolean(SYNC_API_TOKEN) });
  });

  app.get('/api/auth/status', (_req, res) => {
    res.json({ tokenRequired: Boolean(SYNC_API_TOKEN) });
  });

  // ---------------------------------------------------------------------------
  // 0. Loopback-Only Desktop Electron -> System Browser Google Auth Handoff
  // ---------------------------------------------------------------------------
  function requireLoopback(req: Request, res: Response, next: NextFunction) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      res.status(403).json({ ok: false, message: 'Nur lokal auf diesem PC erlaubt.' });
      return;
    }
    next();
  }

  app.post('/api/desktop-auth/start', requireLoopback, (_req, res) => {
    const started = desktopAuthBridge.startSession();
    res.json({ ok: true, ...started });
  });

  app.post('/api/desktop-auth/complete', requireLoopback, (req, res) => {
    const body = req.body as { sessionId?: string; idToken?: string; accessToken?: string };
    const result = desktopAuthBridge.completeSession(body?.sessionId || '', {
      idToken: body?.idToken,
      accessToken: body?.accessToken,
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, message: result.error });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/desktop-auth/cancel', requireLoopback, (req, res) => {
    const body = req.body as { sessionId?: string; message?: string };
    desktopAuthBridge.failSession(body?.sessionId || '', body?.message || 'Anmeldung abgebrochen.');
    res.json({ ok: true });
  });

  app.post('/api/desktop-auth/poll', requireLoopback, (req, res) => {
    const body = req.body as { sessionId?: string; pollSecret?: string };
    const polled = desktopAuthBridge.pollSession(body?.sessionId || '', body?.pollSecret || '');
    res.json({ ok: true, ...polled });
  });

  // ---------------------------------------------------------------------------
  // 1. Persistent Field -> Office Sync API (Disk-backed, incremental finger merge)
  // ---------------------------------------------------------------------------
  app.get('/api/synced-cases', requireSyncAuth, (_req, res) => {
    const cases = store.listHydratedFieldCases();
    res.json({ cases });
  });

  app.post('/api/sync-case', requireSyncAuth, (req, res) => {
    const body = req.body as Partial<IncomingFieldCasePayload>;
    if (!body?.caseId || typeof body.caseId !== 'string' || !body?.lastName || typeof body.lastName !== 'string') {
      res.status(400).json({
        ok: false,
        message: 'Unvollständige Falldaten für die Büro-Übernahme.',
      });
      return;
    }

    try {
      const result = store.upsertSyncedFieldCase({
        caseId: body.caseId,
        lastName: body.lastName,
        firstName: typeof body.firstName === 'string' ? body.firstName : '',
        title: typeof body.title === 'string' ? body.title : undefined,
        createdAt: typeof body.createdAt === 'string' ? body.createdAt : undefined,
        captures: Array.isArray(body.captures) ? body.captures : [],
      });

      res.json({
        ok: true,
        caseId: result.caseId,
        totalCaptures: result.totalCaptures,
        addedCaptures: result.addedCaptures,
        receivedAt: result.updatedAt,
      });
    } catch {
      res.status(500).json({
        ok: false,
        message: 'Der Fall konnte auf dem Büro-Server nicht gespeichert werden.',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Multi-Seat Office Workspace Sync (Shared cases & admin settings across PCs)
  // ---------------------------------------------------------------------------
  app.get('/api/workspace/state', requireSyncAuth, (_req, res) => {
    const state = store.loadOfficeWorkspace();
    res.json({ ok: true, ...state });
  });

  app.put('/api/workspace/cases', requireSyncAuth, (req, res) => {
    const body = req.body as { cases?: unknown[] };
    if (!Array.isArray(body?.cases)) {
      res.status(400).json({ ok: false, message: 'Ungültige Fallliste.' });
      return;
    }
    const updatedAt = store.saveOfficeCases(body.cases);
    res.json({ ok: true, updatedAt });
  });

  app.put('/api/workspace/settings', requireSyncAuth, (req, res) => {
    const body = req.body as { settings?: Record<string, unknown> };
    if (!body?.settings || typeof body.settings !== 'object') {
      res.status(400).json({ ok: false, message: 'Ungültige Einstellungen.' });
      return;
    }
    const updatedAt = store.saveOfficeSettings(body.settings);
    res.json({ ok: true, updatedAt });
  });

  // ---------------------------------------------------------------------------
  // 3. Local Desktop OS USB Stick & Fixed Company Archive Endpoints
  // ---------------------------------------------------------------------------
  const getEffectiveArchiveBaseDir = (): string => {
    const workspace = store.loadOfficeWorkspace<unknown, { archiveBasePath?: string }>();
    const configured =
      typeof workspace.settings?.archiveBasePath === 'string'
        ? workspace.settings.archiveBasePath.trim()
        : '';
    return configured || ARCHIVE_BASE_DIR;
  };

  app.get('/api/local/capabilities', requireSyncAuth, async (_req, res) => {
    const removableDrives = await detectRemovableDrives();
    const effectiveArchiveDir = getEffectiveArchiveBaseDir();
    res.json({
      ok: true,
      removableDrives,
      archiveConfigured: Boolean(effectiveArchiveDir),
      archiveBasePath: effectiveArchiveDir,
    });
  });

  app.get('/api/local/usb-drives', requireSyncAuth, async (_req, res) => {
    const removableDrives = await detectRemovableDrives();
    res.json({ ok: true, removableDrives });
  });

  app.post('/api/local/write-usb', requireSyncAuth, async (req, res) => {
    const body = req.body as {
      drivePath?: string;
      folderName?: string;
      caseId?: string;
      caseNumber?: string;
      files?: WritableFilePayload[];
    };

    if (!body?.drivePath || !Array.isArray(body?.files)) {
      res.status(400).json({
        ok: false,
        message: 'Bitte wählen Sie einen erkannten USB-Stick aus.',
      });
      return;
    }

    try {
      const result = await writeHandoverToLocalUsb({
        drivePath: body.drivePath,
        folderName: typeof body.folderName === 'string' ? body.folderName : '',
        caseId: typeof body.caseId === 'string' ? body.caseId : undefined,
        caseNumber: typeof body.caseNumber === 'string' ? body.caseNumber : undefined,
        files: body.files,
      });
      res.json({
        ok: true,
        folderName: result.folderPath,
        fileCount: result.fileCount,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : 'Schreiben auf den USB-Stick fehlgeschlagen.',
      });
    }
  });

  app.post('/api/local/write-archive', requireSyncAuth, (req, res) => {
    const body = req.body as {
      segments?: string[];
      caseId?: string;
      caseNumber?: string;
      archiveBasePath?: string;
      originalFiles?: WritableFilePayload[];
      finishedFiles?: WritableFilePayload[];
    };

    const effectiveArchiveDir =
      (typeof body?.archiveBasePath === 'string' && body.archiveBasePath.trim()) ||
      getEffectiveArchiveBaseDir();

    if (!effectiveArchiveDir) {
      res.status(400).json({
        ok: false,
        message:
          'Bitte hinterlegen Sie zuerst den globalen Firmenarchiv-Pfad in den Einstellungen.',
      });
      return;
    }

    if (!Array.isArray(body?.segments)) {
      res.status(400).json({ ok: false, message: 'Ungültige Archiv-Ordnerstruktur.' });
      return;
    }

    try {
      const result = writeCaseToLocalArchive({
        archiveBaseDir: effectiveArchiveDir,
        segments: body.segments,
        caseId: typeof body.caseId === 'string' ? body.caseId : undefined,
        caseNumber: typeof body.caseNumber === 'string' ? body.caseNumber : undefined,
        originalFiles: Array.isArray(body.originalFiles) ? body.originalFiles : [],
        finishedFiles: Array.isArray(body.finishedFiles) ? body.finishedFiles : [],
      });
      res.json({
        ok: true,
        folderName: result.archivePath,
        fileCount: result.fileCount,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : 'Archivierung auf dem Firmenlaufwerk fehlgeschlagen.',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 4. Gemini Vision Fingertip-Pad Detection for 1:1 Forensic Ridge Extraction
  // ---------------------------------------------------------------------------
  // IMPORTANT: Never use generative image synthesis to redraw papillary ridges —
  // generative image models shift scale, invent fake whorls, and paint fake
  // checkerboards. Instead, Gemini Vision detects the EXACT normalized fingertip
  // pad ellipse & optimal extraction contrast/brightness on the real photograph,
  // and the client extracts 100% authentic ridges pixel-for-pixel from the photo.
  app.post('/api/process-fingerprint', requireAiEndpointAuth, async (req, res) => {
    try {
      const body = req.body as {
        imageDataUrl?: string;
        templateId?: string;
        customInstruction?: string;
      };

      if (!body?.imageDataUrl || typeof body.imageDataUrl !== 'string') {
        res.status(400).json({
          code: 'INVALID_IMAGE',
          message: 'Es wurde kein gültiges Fingerabdruck-Foto zur Bearbeitung übermittelt.',
        });
        return;
      }

      const dataUrlMatch = /^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i.exec(
        body.imageDataUrl.trim(),
      );
      if (!dataUrlMatch) {
        res.status(400).json({
          code: 'UNSUPPORTED_FORMAT',
          message:
            'Das Bildformat wird nicht unterstützt. Bitte verwenden Sie ein Foto im PNG- oder JPG-Format.',
        });
        return;
      }

      const mimeType =
        dataUrlMatch[1].toLowerCase() === 'image/jpg'
          ? 'image/jpeg'
          : dataUrlMatch[1].toLowerCase();
      const base64Data = dataUrlMatch[2];
      const templateId = body.templateId || 'classic-white';

      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          code: 'NOT_CONFIGURED',
          message:
            'Die automatische Cloud-Fingererkennung ist derzeit nicht aktiviert. Verwenden Sie einfach den „Direkt-Kontrast-Modus (ohne KI)“ – die Linien werden sofort 1:1 direkt auf diesem Computer freigestellt.',
        });
        return;
      }

      const systemRule =
        'Du bist ein präzises forensisches Bildanalyse-Werkzeug für Fingerabdruck-Fotos. ' +
        'Analysiere ausschließlich die exakte Position und Ausrichtung der Fingerkuppe (nur der Bereich mit sichtbaren Papillarlinien – OHNE Hintergrund, Tisch, Papier, Monitor und OHNE das untere glatte Fingerglied). ' +
        'Gib ausschließlich das angeforderte JSON-Objekt mit normalisierten Bildkoordinaten (0.0 bis 1.0) zurück.';

      const userPrompt =
        `Vermesse die Fingerkuppe mit dem Fingerabdruck in diesem Foto für die Vorlage "${templateId}". ` +
        'Bestimme: ' +
        '1) cx, cy: exakt der Mittelpunkt der Fingerkuppe (Bereich mit den Papillarlinien, 0..1 relativ zur Bildbreite/-höhe). ' +
        '2) rx, ry: die exakten Halbachsen der Ellipse, die eng um die Fingerkuppe liegt und KEINEN Hintergrund (Tisch/Papier) einschließt (0.08..0.48). ' +
        '3) angleDeg: Neigungswinkel der Fingerachse in Grad (-45 bis +45, 0 = senkrecht nach oben, positiv = nach rechts geneigt). ' +
        '4) recommendedContrast (45..80) und recommendedBrightness (42..64) für klare, originalgetreue Gravurlinien. ' +
        '5) qualityNote: ein kurzer, ruhiger deutscher Satz zur Sichtbarkeit der Papillarlinien im Foto.';

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemRule,
        input: [
          {
            type: 'image',
            data: base64Data,
            mime_type: mimeType,
          },
          {
            type: 'text',
            text: userPrompt,
          },
        ],
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              cx: { type: 'number', description: 'Normalized horizontal center of fingertip pad (0..1)' },
              cy: { type: 'number', description: 'Normalized vertical center of fingertip pad (0..1)' },
              rx: { type: 'number', description: 'Normalized horizontal semi-axis of fingertip pad (0.08..0.48)' },
              ry: { type: 'number', description: 'Normalized vertical semi-axis of fingertip pad (0.10..0.48)' },
              angleDeg: { type: 'number', description: 'Tilt angle of finger axis in degrees (-45..45)' },
              recommendedContrast: { type: 'number', description: 'Recommended ridge contrast 45..80' },
              recommendedBrightness: { type: 'number', description: 'Recommended background threshold 42..64' },
              qualityNote: { type: 'string', description: 'Short German assessment of ridge clarity' },
            },
            required: [
              'cx',
              'cy',
              'rx',
              'ry',
              'angleDeg',
              'recommendedContrast',
              'recommendedBrightness',
              'qualityNote',
            ],
          },
        },
        store: false,
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({
          code: 'EMPTY_OUTPUT',
          message:
            'Die Fingerkuppe konnte nicht automatisch vermessen werden. Bitte nutzen Sie alternativ den „Direkt-Kontrast-Modus (ohne KI)“.',
        });
        return;
      }

      const parsed = JSON.parse(rawText) as {
        cx?: number;
        cy?: number;
        rx?: number;
        ry?: number;
        angleDeg?: number;
        recommendedContrast?: number;
        recommendedBrightness?: number;
        qualityNote?: string;
      };

      const clamp = (val: unknown, min: number, max: number, fallback: number) =>
        typeof val === 'number' && Number.isFinite(val)
          ? Math.max(min, Math.min(max, val))
          : fallback;

      res.json({
        fingertipMask: {
          cx: clamp(parsed.cx, 0.18, 0.82, 0.5),
          cy: clamp(parsed.cy, 0.18, 0.82, 0.5),
          rx: clamp(parsed.rx, 0.10, 0.46, 0.28),
          ry: clamp(parsed.ry, 0.12, 0.46, 0.34),
          angleDeg: clamp(parsed.angleDeg, -45, 45, 0),
        },
        recommendedContrast: Math.round(clamp(parsed.recommendedContrast, 45, 80, 60)),
        recommendedBrightness: Math.round(clamp(parsed.recommendedBrightness, 40, 64, 52)),
        qualityNote:
          typeof parsed.qualityNote === 'string' && parsed.qualityNote.trim()
            ? parsed.qualityNote.trim()
            : 'Fingerkuppe automatisch erkannt und 1:1 freigestellt.',
        source: 'ai-vision-1to1',
      });
    } catch (error) {
      const translated = classifyErrorToGerman(error);
      res.status(translated.status).json({
        code: translated.code,
        message: translated.message,
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 4b. Gemini AI Realistic Hand-Stamped Ink-Pad Print (modeled on reference)
  // ---------------------------------------------------------------------------
  let cachedInkStyleRef: ParsedDataUrlImage | null | undefined;
  function loadInkStyleReference(): ParsedDataUrlImage | null {
    if (cachedInkStyleRef !== undefined) return cachedInkStyleRef;
    const candidates = [
      path.resolve(currentDir, 'server/assets/ink-style-reference.jpg'),
      path.resolve(currentDir, 'assets/ink-style-reference.jpg'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        try {
          const buf = fs.readFileSync(candidate);
          cachedInkStyleRef = {
            mimeType: 'image/jpeg',
            base64Data: buf.toString('base64'),
          };
          return cachedInkStyleRef;
        } catch {
          // try next candidate
        }
      }
    }
    cachedInkStyleRef = null;
    return null;
  }

  app.post('/api/generate-ink-print', requireAiEndpointAuth, async (req, res) => {
    try {
      const body = req.body as {
        extractedImageDataUrl?: string;
        originalImageDataUrl?: string;
        customInstruction?: string;
      };

      const extractedImage = parseBase64ImageDataUrl(body?.extractedImageDataUrl);
      const originalImage = parseBase64ImageDataUrl(body?.originalImageDataUrl);
      const primarySubject = extractedImage ?? originalImage;

      if (!primarySubject) {
        res.status(400).json({
          code: 'INVALID_IMAGE',
          message: 'Es wurde kein gültiges Fingerabdruck-Bild für den KI-Tintenabdruck übermittelt.',
        });
        return;
      }

      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          code: 'NOT_CONFIGURED',
          message:
            'Die KI-Bildgestaltung ist auf diesem Gerät derzeit nicht aktiviert. Bitte prüfen Sie die Einstellungen.',
        });
        return;
      }

      const styleReferenceImage = loadInkStyleReference();
      const inputBlocks = buildInkPrintInteractionInput({
        extractedImage: primarySubject,
        originalImage: extractedImage && originalImage ? originalImage : null,
        styleReferenceImage,
        customInstruction:
          typeof body?.customInstruction === 'string' ? body.customInstruction : undefined,
      });

      const interaction = await ai.interactions.create({
        model: 'gemini-nano-banana-3',
        input: inputBlocks,
        response_format: {
          type: 'image',
          aspect_ratio: '3:4',
          image_size: '2K',
        },
        store: false,
      });

      const generatedDataUrl = extractGeneratedImageFromInteraction(interaction);
      if (!generatedDataUrl) {
        res.status(502).json({
          code: 'EMPTY_OUTPUT',
          message:
            'Die KI konnte aus diesem Bild leider keinen Tintenabdruck erstellen. Bitte versuchen Sie es noch einmal.',
        });
        return;
      }

      res.json({
        ok: true,
        imageDataUrl: generatedDataUrl,
        source: 'ai-ink-handprint',
      });
    } catch (error) {
      const translated = classifyErrorToGerman(error);
      res.status(translated.status).json({
        code: translated.code,
        message: translated.message,
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 5. Frontend Serving (Vite dev middlewares in dev; static dist/ in production)
  // ---------------------------------------------------------------------------
  if (isDevMode) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      if (fs.existsSync(distIndexPath)) {
        res.sendFile(distIndexPath);
      } else {
        res.status(404).send('Anwendung wurde noch nicht gebaut (bitte npm run build ausführen).');
      }
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(
      `AbdruckAtelier Server läuft im ${isDevMode ? 'Entwicklungs' : 'Produktiv'}-Modus auf http://${HOST}:${PORT}`,
    );
  });
}

startServer();
