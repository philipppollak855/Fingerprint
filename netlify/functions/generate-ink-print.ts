import {
  classifyGeminiErrorToGerman,
  createGeminiClient,
  loadInkStyleReferenceFromDisk,
  resolveServerGeminiKey,
} from '../../server/geminiServer';
import {
  buildInkPrintInteractionInput,
  extractGeneratedImageFromInteraction,
  parseBase64ImageDataUrl,
} from '../../server/inkPrintPrompt';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * Netlify Functions v2 handler for AI Hand-Stamped Ink-Pad Print generation.
 * Accepts per-user or per-team BYOK Gemini API key via `X-Gemini-Api-Key` header
 * (falling back to `process.env.GEMINI_API_KEY` if configured on Netlify).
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

  const resolvedKey = resolveServerGeminiKey(req.headers.get('x-gemini-api-key'));
  if (!resolvedKey) {
    return jsonResponse(
      {
        code: 'NOT_CONFIGURED',
        message:
          'Kein Gemini API-Schlüssel hinterlegt. Bitte tragen Sie Ihren persönlichen oder gemeinsamen Team-API-Schlüssel in den Büro-Einstellungen (Reiter „KI-Schlüssel“) oder in der Teamansicht ein.',
      },
      503,
    );
  }

  try {
    const body = (await req.json()) as {
      svgLinesImageDataUrl?: string;
      extractedImageDataUrl?: string;
      customInstruction?: string;
    };

    const svgLinesImage =
      parseBase64ImageDataUrl(body?.svgLinesImageDataUrl) ??
      parseBase64ImageDataUrl(body?.extractedImageDataUrl);

    if (!svgLinesImage) {
      return jsonResponse(
        {
          code: 'INVALID_IMAGE',
          message:
            'Es wurden keine gültigen SVG-Abdrucklinien für den KI-Tintenabdruck übermittelt.',
        },
        400,
      );
    }

    const ai = createGeminiClient(resolvedKey.apiKey);
    const styleReferenceImage = loadInkStyleReferenceFromDisk([
      process.cwd(),
      typeof __dirname !== 'undefined' ? __dirname : '',
    ]);

    const inputBlocks = buildInkPrintInteractionInput({
      svgLinesImage,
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
      return jsonResponse(
        {
          code: 'EMPTY_OUTPUT',
          message:
            'Die KI konnte aus diesem Bild leider keinen Tintenabdruck erstellen. Bitte versuchen Sie es noch einmal.',
        },
        502,
      );
    }

    return jsonResponse({
      ok: true,
      imageDataUrl: generatedDataUrl,
      source: 'ai-ink-handprint',
    });
  } catch (err) {
    const translated = classifyGeminiErrorToGerman(err, resolvedKey.source === 'client');
    return jsonResponse(
      {
        code: translated.code,
        message: translated.message,
      },
      translated.status,
    );
  }
}
