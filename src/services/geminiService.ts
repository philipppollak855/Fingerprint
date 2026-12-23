import type { FingertipMaskRect, StyleTemplateId } from '../types';
import { buildAuthHeaders } from './authTokenStore';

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

/**
 * Calls the local backend endpoint which uses Gemini Vision to detect the exact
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
      headers: buildAuthHeaders({
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify({
        imageDataUrl: params.imageDataUrl,
        templateId: params.templateId,
        customInstruction: params.customInstruction,
      }),
    });

    const data = (await response.json().catch(() => null)) as
      | {
          fingertipMask?: FingertipMaskRect;
          recommendedContrast?: number;
          recommendedBrightness?: number;
          qualityNote?: string;
          code?: string;
          message?: string;
        }
      | null;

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
