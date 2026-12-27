import {
  classifyGeminiErrorToGerman,
  createGeminiClient,
  resolveServerGeminiKey,
} from '../../server/geminiServer';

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
 * Netlify Functions v2 endpoint to validate a user- or team-entered Gemini API key.
 */
export default async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  if (req.method !== 'POST') {
    return jsonResponse(
      { ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Nur POST-Anfragen sind zulässig.' },
      405,
    );
  }

  const resolvedKey = resolveServerGeminiKey(req.headers.get('x-gemini-api-key'));
  if (!resolvedKey) {
    return jsonResponse(
      {
        ok: false,
        code: 'NOT_CONFIGURED',
        message: 'Bitte geben Sie zuerst einen gültigen Gemini API-Schlüssel ein.',
      },
      400,
    );
  }

  try {
    const ai = createGeminiClient(resolvedKey.apiKey);
    await ai.interactions.create({
      model: 'gemini-helium',
      input: 'Antworte nur mit OK.',
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
    });

    return jsonResponse({
      ok: true,
      message: 'Verbindung erfolgreich – Ihr Gemini API-Schlüssel ist gültig und einsatzbereit.',
    });
  } catch (err) {
    const translated = classifyGeminiErrorToGerman(err, resolvedKey.source === 'client', 'test');
    return jsonResponse(
      {
        ok: false,
        code: translated.code,
        message: translated.message,
      },
      translated.status,
    );
  }
}
