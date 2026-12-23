import { GoogleGenAI } from '@google/genai';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val)
    ? Math.max(min, Math.min(max, val))
    : fallback;
}

/**
 * Netlify Functions v2 handler (free tier: 125,000 requests/month, €0).
 * Performs pure Gemini Vision fingertip-pad bounding ellipse detection so the
 * browser extracts 100% pixel-exact authentic ridges locally without hallucinations.
 */
export default async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  if (req.method !== 'POST') {
    return jsonResponse(
      { code: 'METHOD_NOT_ALLOWED', message: 'Nur POST-Anfragen sind zulässig.' },
      405,
    );
  }

  try {
    const body = (await req.json()) as {
      imageDataUrl?: string;
      templateId?: string;
    };

    if (!body?.imageDataUrl || typeof body.imageDataUrl !== 'string') {
      return jsonResponse(
        {
          code: 'INVALID_IMAGE',
          message: 'Es wurde kein gültiges Fingerabdruck-Foto zur Bearbeitung übermittelt.',
        },
        400,
      );
    }

    const dataUrlMatch = /^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i.exec(
      body.imageDataUrl.trim(),
    );
    if (!dataUrlMatch) {
      return jsonResponse(
        {
          code: 'UNSUPPORTED_FORMAT',
          message:
            'Das Bildformat wird nicht unterstützt. Bitte verwenden Sie ein Foto im PNG- oder JPG-Format.',
        },
        400,
      );
    }

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return jsonResponse(
        {
          code: 'NOT_CONFIGURED',
          message:
            'Die automatische Cloud-Fingererkennung ist auf diesem Server noch nicht aktiviert. Nutzen Sie einfach den „Direkt-Kontrast-Modus (ohne KI)“ – die Linien werden sofort 1:1 direkt im Browser freigestellt.',
        },
        503,
      );
    }

    const mimeType =
      dataUrlMatch[1].toLowerCase() === 'image/jpg'
        ? 'image/jpeg'
        : dataUrlMatch[1].toLowerCase();
    const base64Data = dataUrlMatch[2];
    const templateId = body.templateId || 'classic-white';

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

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
      return jsonResponse(
        {
          code: 'EMPTY_OUTPUT',
          message:
            'Die Fingerkuppe konnte nicht automatisch vermessen werden. Bitte nutzen Sie alternativ den „Direkt-Kontrast-Modus (ohne KI)“.',
        },
        502,
      );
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

    return jsonResponse({
      fingertipMask: {
        cx: clampNumber(parsed.cx, 0.15, 0.85, 0.5),
        cy: clampNumber(parsed.cy, 0.15, 0.85, 0.5),
        rx: clampNumber(parsed.rx, 0.08, 0.48, 0.34),
        ry: clampNumber(parsed.ry, 0.1, 0.48, 0.4),
        angleDeg: clampNumber(parsed.angleDeg, -45, 45, 0),
      },
      recommendedContrast: Math.round(clampNumber(parsed.recommendedContrast, 45, 82, 62)),
      recommendedBrightness: Math.round(clampNumber(parsed.recommendedBrightness, 42, 66, 52)),
      qualityNote:
        typeof parsed.qualityNote === 'string' && parsed.qualityNote.trim()
          ? parsed.qualityNote.trim().slice(0, 220)
          : 'Fingerkuppe erkannt – Linien 1:1 aus dem Originalfoto freigestellt.',
    });
  } catch (err) {
    console.error('Netlify process-fingerprint error:', err);
    return jsonResponse(
      {
        code: 'AI_ERROR',
        message:
          'Die automatische Fingererkennung ist kurzzeitig nicht erreichbar. Verwenden Sie einfach den „Direkt-Kontrast-Modus (ohne KI)“.',
      },
      502,
    );
  }
}
