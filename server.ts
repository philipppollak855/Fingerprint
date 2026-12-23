import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  const syncedCases: Array<{
    caseId: string;
    lastName: string;
    firstName: string;
    title?: string;
    createdAt: string;
    captures: unknown[];
    receivedAt: string;
  }> = [];

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/synced-cases', (_req, res) => {
    res.json({ cases: syncedCases });
  });

  app.post('/api/sync-case', (req, res) => {
    const body = req.body as {
      caseId?: string;
      lastName?: string;
      firstName?: string;
      title?: string;
      createdAt?: string;
      captures?: unknown[];
    };
    if (!body?.caseId || typeof body.caseId !== 'string' || !body?.lastName) {
      res.status(400).json({
        ok: false,
        message: 'Unvollständige Falldaten für die Büro-Übernahme.',
      });
      return;
    }

    const receivedAt = new Date().toISOString();
    const record = {
      caseId: body.caseId,
      lastName: body.lastName,
      firstName: body.firstName || '',
      title: body.title,
      createdAt: body.createdAt || receivedAt,
      captures: Array.isArray(body.captures) ? body.captures : [],
      receivedAt,
    };

    const existingIdx = syncedCases.findIndex((c) => c.caseId === record.caseId);
    if (existingIdx >= 0) {
      syncedCases[existingIdx] = record;
    } else {
      syncedCases.unshift(record);
      if (syncedCases.length > 50) syncedCases.pop();
    }

    res.json({
      ok: true,
      caseId: record.caseId,
      receivedCaptures: record.captures.length,
      receivedAt,
    });
  });

  app.post('/api/process-fingerprint', async (req, res) => {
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

      const mimeType = dataUrlMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataUrlMatch[1].toLowerCase();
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

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Anwendung wurde noch nicht gebaut.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AbdruckAtelier läuft auf http://0.0.0.0:${PORT}`);
  });
}

startServer();
