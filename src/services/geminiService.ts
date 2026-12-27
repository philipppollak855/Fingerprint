import type { FingertipMaskRect, StyleTemplateId } from '../types';
import { buildAuthHeaders } from './authTokenStore';
import { getActiveGeminiApiKey } from './aiKeyStore';
import { normalizeGeminiApiKey } from '../utils/aiKeyLogic';

export interface AiProcessingResult {
  ok: boolean;
  /** Exact normalized fingertip pad ellipse detected by Gemini Vision (never redraws pixels) */
  fingertipMask?: FingertipMaskRect;
  recommendedContrast?: number;
  recommendedBrightness?: number;
  qualityNote?: string;
  code?: string;
  message?: string;
}

export interface AiKeyTestResult {
  ok: boolean;
  source?: 'client' | 'env';
  code?: string;
  message: string;
}

function buildAiHeaders(overrideKey?: string): Record<string, string> {
  const effectiveKey = normalizeGeminiApiKey(overrideKey) || getActiveGeminiApiKey();
  const base: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (effectiveKey) {
    base['X-Gemini-Api-Key'] = effectiveKey;
  }
  return buildAuthHeaders(base);
}

async function parseJsonApiResponse<T>(
  response: Response,
): Promise<{ isNonJson: boolean; data: T | null }> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return { isNonJson: true, data: null };
  }
  const data = (await response.json().catch(() => null)) as T | null;
  return { isNonJson: false, data };
}

/**
 * Calls the backend endpoint which uses Gemini Vision to detect the exact
 * fingertip pad contour & optimal ridge parameters on the original photograph.
 * Ridges are then extracted 1:1 pixel-exact directly from the real photo so
 * every whorl and minutia matches 100% in Deckungs-Prüfung.
 */
export async function requestAutomaticExtraction(params: {
  imageDataUrl: string;
  templateId: StyleTemplateId;
  customInstruction?: string;
}): Promise<AiProcessingResult> {
  try {
    const response = await fetch('/api/process-fingerprint', {
      method: 'POST',
      headers: buildAiHeaders(),
      body: JSON.stringify({
        imageDataUrl: params.imageDataUrl,
        templateId: params.templateId,
        customInstruction: params.customInstruction,
      }),
    });

    const parsed = await parseJsonApiResponse<{
      fingertipMask?: FingertipMaskRect;
      recommendedContrast?: number;
      recommendedBrightness?: number;
      qualityNote?: string;
      code?: string;
      message?: string;
    }>(response);

    if (parsed.isNonJson) {
      return {
        ok: false,
        code: 'ENDPOINT_UNREACHABLE',
        message:
          'Der KI-Server-Endpunkt ist auf dieser Adresse nicht erreichbar. Bitte prüfen Sie die Server-Bereitstellung oder nutzen Sie den lokalen Direkt-Kontrast-Modus.',
      };
    }

    const data = parsed.data;
    if (!response.ok || !data?.fingertipMask) {
      return {
        ok: false,
        code: data?.code || 'REQUEST_FAILED',
        message:
          data?.message ||
          'Die automatische Finger-Erkennung ist gerade nicht erreichbar. Sie können sofort den „Direkt-Kontrast-Modus (ohne KI)“ nutzen.',
      };
    }

    return {
      ok: true,
      fingertipMask: data.fingertipMask,
      recommendedContrast: data.recommendedContrast,
      recommendedBrightness: data.recommendedBrightness,
      qualityNote: data.qualityNote,
    };
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message:
        'Es besteht derzeit keine Verbindung zum Erkennungs-Dienst. Nutzen Sie gerne direkt den „Direkt-Kontrast-Modus (ohne KI)“.',
    };
  }
}

export interface AiInkHandprintResult {
  ok: boolean;
  imageDataUrl?: string;
  code?: string;
  message?: string;
}

/**
 * Calls the server-side Gemini image generation endpoint (`gemini-nano-banana-3`)
 * to render an authentic hand-stamped black ink-pad fingerprint from the clean
 * rasterized SVG ridge lines modeled after the user's reference style.
 */
export async function requestAiInkHandprint(params: {
  svgLinesImageDataUrl: string;
  customInstruction?: string;
}): Promise<AiInkHandprintResult> {
  try {
    const response = await fetch('/api/generate-ink-print', {
      method: 'POST',
      headers: buildAiHeaders(),
      body: JSON.stringify({
        svgLinesImageDataUrl: params.svgLinesImageDataUrl,
        customInstruction: params.customInstruction,
      }),
    });

    const parsed = await parseJsonApiResponse<{
      ok?: boolean;
      imageDataUrl?: string;
      code?: string;
      message?: string;
    }>(response);

    if (parsed.isNonJson) {
      return {
        ok: false,
        code: 'ENDPOINT_UNREACHABLE',
        message:
          'Der KI-Bilddienst (/api/generate-ink-print) ist auf diesem Hosting derzeit nicht erreichbar. Bitte aktualisieren Sie das Deployment oder starten Sie die Desktop-App neu.',
      };
    }

    const data = parsed.data;
    if (!response.ok || !data?.imageDataUrl) {
      return {
        ok: false,
        code: data?.code || 'INK_GENERATION_FAILED',
        message:
          data?.message ||
          'Der KI-Tintenabdruck konnte gerade nicht erstellt werden. Bitte prüfen Sie Ihren Gemini API-Schlüssel oder versuchen Sie es noch einmal.',
      };
    }

    return {
      ok: true,
      imageDataUrl: data.imageDataUrl,
    };
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message:
        'Die Verbindung zum KI-Dienst für den Tintenabdruck wurde unterbrochen. Bitte versuchen Sie es erneut.',
    };
  }
}

/**
 * Tests a candidate (or currently active) Gemini API key against the server endpoint
 * without exposing the key in URLs or logs.
 */
export async function testGeminiApiKey(overrideKey?: string): Promise<AiKeyTestResult> {
  try {
    const response = await fetch('/api/test-gemini-key', {
      method: 'POST',
      headers: buildAiHeaders(overrideKey),
      body: JSON.stringify({}),
    });

    const parsed = await parseJsonApiResponse<{
      ok?: boolean;
      source?: 'client' | 'env';
      code?: string;
      message?: string;
    }>(response);

    if (parsed.isNonJson) {
      return {
        ok: false,
        code: 'ENDPOINT_UNREACHABLE',
        message:
          'Der Prüf-Endpunkt (/api/test-gemini-key) ist auf diesem Hosting derzeit nicht erreichbar.',
      };
    }

    const data = parsed.data;
    if (!response.ok || !data?.ok) {
      return {
        ok: false,
        code: data?.code || 'KEY_INVALID',
        message:
          data?.message ||
          'Der Gemini API-Schlüssel konnte nicht bestätigt werden. Bitte prüfen Sie Ihre Eingabe.',
      };
    }

    return {
      ok: true,
      source: data.source,
      message:
        data.message ||
        'Verbindung erfolgreich bestätigt. Ihr Gemini API-Schlüssel ist einsatzbereit.',
    };
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message: 'Die Verbindung zum Prüf-Dienst konnte nicht hergestellt werden.',
    };
  }
}


