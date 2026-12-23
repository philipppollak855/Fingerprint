import type { StyleTemplateId } from '../types';
import { buildAuthHeaders } from './authTokenStore';

export interface AiProcessingResult {
  ok: boolean;
  processedDataUrl?: string;
  code?: string;
  message?: string;
}

/**
 * Calls the local backend endpoint which communicates securely with Gemini
 * using the configured style instruction.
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
      | { processedDataUrl?: string; code?: string; message?: string }
      | null;

    if (!response.ok || !data?.processedDataUrl) {
      return {
        ok: false,
        code: data?.code || 'REQUEST_FAILED',
        message:
          data?.message ||
          'Die automatische Freistellung ist gerade nicht erreichbar. Sie können sofort den „Direkt-Kontrast-Modus (ohne KI)“ nutzen.',
      };
    }

    return {
      ok: true,
      processedDataUrl: data.processedDataUrl,
    };
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      message:
        'Es besteht derzeit keine Verbindung zum Freistellungs-Dienst. Nutzen Sie gerne direkt den „Direkt-Kontrast-Modus (ohne KI)“.',
    };
  }
}
