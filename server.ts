import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const distDir = path.resolve(__dirname, 'dist');
const distIndexPath = path.join(distDir, 'index.html');
const cliArgs = new Set(process.argv.slice(2));
const isDevMode = cliArgs.has('--prod')
  ? false
  : cliArgs.has('--dev') ||
    process.env.DEV_MODE === 'true' ||
    (process.env.NODE_ENV !== 'production' && !fs.existsSync(distIndexPath));

const DATA_DIR = process.env.DATA_DIR?.trim() || path.resolve(__dirname, 'data');
const SYNC_API_TOKEN = process.env.SYNC_API_TOKEN?.trim() || '';
const ARCHIVE_BASE_DIR = process.env.ARCHIVE_BASE_DIR?.trim() || '';

const allowedOrigins = buildAllowedOrigins({
  allowedOriginsEnv: process.env.ALLOWED_ORIGINS,
  appUrl: process.env.APP_URL,
});

const store = createDiskStore(DATA_DIR);

const DEFAULT_PROMPTS: Record<string, string> = {
  'classic-white':
    'Extrahiere den Fingerabdruck aus diesem Foto auf einen absolut reinweißen Hintergrund (#FFFFFF) mit tiefschwarzen, gestochen scharfen Linien. WICHTIGSTE REGEL: Bewahre die exakte Anatomie, jeden Wirbel, jede Gabelung, jedes Linienende und den exakten Verlauf aller Papillarlinien zu 100 % unverändert an derselben Position und im selben Maßstab. Entferne ausschließlich Hintergrund, Hautrötungen, Schatten, Poren-Rauschen und grobe Verunreinigungen. Erfinde keine neuen Linien und verändere keine bestehende Linie.',
  'engraving-transparent':
    'Stelle die Papillarlinien dieses Fingerabdrucks als hochkontrastige, saubere schwarze Linien auf reinweißem/freigestelltem Hintergrund für Schmuck- und Lasergravur frei. WICHTIGSTE REGEL: Bewahre die exakte Anatomie, jeden Wirbel, jede Gabelung und den exakten Verlauf aller Papillarlinien zu 100 % unverändert an derselben Position und im selben Maßstab. Entferne ausschließlich Hintergrund, Hauttöne, Schatten und Verunreinigungen. Erfinde keine neuen Linien.',
  'memorial-card':
    'Bereite den Fingerabdruck aus diesem Foto als tiefschwarze, klare Linien auf reinweißem Hintergrund für eine edle Erinnerungskarte auf. WICHTIGSTE REGEL: Bewahre die exakte Anatomie, jeden Wirbel, jede Gabelung und den exakten Verlauf aller Papillarlinien zu 100 % unverändert an derselben Position und im selben Maßstab. Entferne ausschließlich Hintergrund, Hautrötungen, Schatten und grobe Verunreinigungen. Füge keinen Text und keinen Rahmen hinzu, diese werden präzise ergänzt. Erfinde keine neuen Linien.',
};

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
  app.get('/api/local/capabilities', requireSyncAuth, async (_req, res) => {
    const removableDrives = await detectRemovableDrives();
    res.json({
      ok: true,
      removableDrives,
      archiveConfigured: Boolean(ARCHIVE_BASE_DIR),
      archiveBasePath: ARCHIVE_BASE_DIR,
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
      files?: WritableFilePayload[];
    };

    if (!body?.drivePath || !body?.folderName || !Array.isArray(body?.files)) {
      res.status(400).json({
        ok: false,
        message: 'Bitte wählen Sie einen erkannten USB-Stick aus.',
      });
      return;
    }

    try {
      const result = await writeHandoverToLocalUsb({
        drivePath: body.drivePath,
        folderName: body.folderName,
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
      originalFiles?: WritableFilePayload[];
      finishedFiles?: WritableFilePayload[];
    };

    if (!ARCHIVE_BASE_DIR) {
      res.status(400).json({
        ok: false,
        message:
          'Im Büro-Server ist noch kein fester Archiv-Pfad (ARCHIVE_BASE_DIR) hinterlegt.',
      });
      return;
    }

    if (!Array.isArray(body?.segments)) {
      res.status(400).json({ ok: false, message: 'Ungültige Archiv-Ordnerstruktur.' });
      return;
    }

    try {
      const result = writeCaseToLocalArchive({
        archiveBaseDir: ARCHIVE_BASE_DIR,
        segments: body.segments,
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
  // 4. Gemini AI Fingerprint Extraction Proxy
  // ---------------------------------------------------------------------------
  app.post('/api/process-fingerprint', requireSyncAuth, async (req, res) => {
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
            'Die automatische Cloud-Freistellung ist derzeit nicht aktiviert. Verwenden Sie einfach den „Direkt-Kontrast-Modus (ohne KI)“ – die Linien werden sofort direkt auf diesem Computer freigestellt.',
        });
        return;
      }

      const instruction =
        (typeof body.customInstruction === 'string' && body.customInstruction.trim()) ||
        DEFAULT_PROMPTS[templateId] ||
        DEFAULT_PROMPTS['classic-white'];

      const systemStrictRule =
        'Du bist ein präzises forensisches Bildaufbereitungs-Werkzeug für Fingerabdrücke. ' +
        'Bewahre die exakte Anatomie, jeden Wirbel, jede Gabelung und den exakten Verlauf aller Papillarlinien zu 100 % unverändert an derselben Pixelposition. ' +
        'Entferne ausschließlich Hintergrund, Hautrötungen, Schatten und grobe Verunreinigungen. Erfinde niemals neue Linien und verändere keine bestehende Linie.';

      const interaction = await ai.interactions.create({
        model: 'gemini-3.1-flash-lite-image',
        system_instruction: systemStrictRule,
        input: [
          {
            type: 'image',
            data: base64Data,
            mime_type: mimeType,
          },
          {
            type: 'text',
            text: instruction,
          },
        ],
        response_format: {
          type: 'image',
        },
        store: false,
      });

      const outImage = interaction.output_image;
      if (!outImage?.data) {
        res.status(502).json({
          code: 'EMPTY_OUTPUT',
          message:
            'Es konnte kein freigestelltes Bild zurückgegeben werden. Bitte nutzen Sie alternativ den „Direkt-Kontrast-Modus (ohne KI)“.',
        });
        return;
      }

      const outMime = outImage.mime_type || 'image/png';
      res.json({
        processedDataUrl: `data:${outMime};base64,${outImage.data}`,
        source: 'ai',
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `AbdruckAtelier Server läuft im ${isDevMode ? 'Entwicklungs' : 'Produktiv'}-Modus auf http://0.0.0.0:${PORT}`,
    );
  });
}

startServer();
