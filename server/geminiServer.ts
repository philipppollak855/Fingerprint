import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import type { ParsedDataUrlImage } from './inkPrintPrompt';

const SAFE_API_KEY_REGEX = /^[A-Za-z0-9_\-.]{10,200}$/;

export interface ResolvedServerGeminiKey {
  apiKey: string;
  source: 'client' | 'env';
}

export function extractValidGeminiKey(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'MY_GEMINI_API_KEY') return null;
  if (!SAFE_API_KEY_REGEX.test(trimmed)) return null;
  return trimmed;
}

/**
 * Resolves the Gemini API key for an incoming server/Netlify request:
 * 1. Explicit per-user / per-team BYOK key passed in `X-Gemini-Api-Key` header.
 * 2. Fallback to `process.env.GEMINI_API_KEY` (when configured on the host server).
 */
export function resolveServerGeminiKey(
  headerValue: string | string[] | null | undefined,
  envKey: string | undefined = process.env.GEMINI_API_KEY,
): ResolvedServerGeminiKey | null {
  const firstHeader = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const clientKey = extractValidGeminiKey(firstHeader);
  if (clientKey) {
    return { apiKey: clientKey, source: 'client' };
  }
  const serverKey = extractValidGeminiKey(envKey);
  if (serverKey) {
    return { apiKey: serverKey, source: 'env' };
  }
  return null;
}

export function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function classifyGeminiErrorToGerman(
  error: unknown,
  usedCustomKey: boolean,
  context: 'image' | 'test' = 'image',
): {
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
      message: usedCustomKey
        ? 'Für Ihren hinterlegten Gemini API-Schlüssel ist aktuell kein Guthaben oder kein aktives Abrechnungskonto (Billing) für die Bildgenerierung freigeschaltet. Bitte prüfen Sie Ihr Google AI Studio Konto.'
        : 'Das Kontingent für die KI-Bildgestaltung ist aktuell erschöpft oder erfordert ein aktives Abrechnungskonto. Bitte tragen Sie Ihren eigenen Gemini API-Schlüssel in den Büro-Einstellungen (Reiter „KI-Schlüssel“) ein.',
    };
  }

  if (
    lower.includes('403') ||
    lower.includes('401') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthenticated') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('api key expired') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthorized') ||
    (lower.includes('api key') && (lower.includes('invalid') || lower.includes('not valid') || lower.includes('bad'))) ||
    (context === 'test' && (lower.includes('400') || lower.includes('invalid_argument')))
  ) {
    return {
      status: 403,
      code: 'KEY_INVALID',
      message: usedCustomKey
        ? 'Ihr hinterlegter Gemini API-Schlüssel wurde von Google abgelehnt. Bitte prüfen Sie den Schlüssel in den Büro-Einstellungen (Reiter „KI-Schlüssel“) oder in der Teamansicht auf Tippfehler.'
        : 'Der Zugangsschlüssel für den KI-Dienst wurde nicht bestätigt. Bitte tragen Sie Ihren eigenen Gemini API-Schlüssel in den Büro-Einstellungen (Reiter „KI-Schlüssel“) ein.',
    };
  }

  if (lower.includes('404') || lower.includes('not_found') || lower.includes('model')) {
    return {
      status: 502,
      code: 'MODEL_UNAVAILABLE',
      message:
        'Das KI-Bildmodell ist mit diesem API-Schlüssel derzeit nicht erreichbar. Bitte prüfen Sie Ihren Gemini API-Schlüssel und die Modell-Freigabe in Google AI Studio.',
    };
  }

  if (lower.includes('timeout') || lower.includes('network') || lower.includes('fetch')) {
    return {
      status: 503,
      code: 'NETWORK',
      message:
        'Die Verbindung zum KI-Dienst wurde kurz unterbrochen. Bitte versuchen Sie es gleich noch einmal.',
    };
  }

  return {
    status: 502,
    code: 'PROCESSING_FAILED',
    message:
      context === 'test'
        ? 'Die Verbindung konnte mit diesem Gemini API-Schlüssel nicht bestätigt werden. Bitte prüfen Sie den Schlüssel auf Tippfehler und versuchen Sie es erneut.'
        : 'Die KI konnte dieses Bild gerade nicht verarbeiten. Bitte prüfen Sie Ihren API-Schlüssel oder versuchen Sie es in einem Moment erneut.',
  };
}

let cachedStyleRef: ParsedDataUrlImage | null | undefined;

export function loadInkStyleReferenceFromDisk(baseDirs: string[]): ParsedDataUrlImage | null {
  if (cachedStyleRef !== undefined) return cachedStyleRef;
  const candidates: string[] = [];
  for (const dir of baseDirs) {
    if (!dir) continue;
    candidates.push(path.resolve(dir, 'server/assets/ink-style-reference.jpg'));
    candidates.push(path.resolve(dir, 'assets/ink-style-reference.jpg'));
    candidates.push(path.resolve(dir, '../server/assets/ink-style-reference.jpg'));
    candidates.push(path.resolve(dir, '../../server/assets/ink-style-reference.jpg'));
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const buf = fs.readFileSync(candidate);
        cachedStyleRef = {
          mimeType: 'image/jpeg',
          base64Data: buf.toString('base64'),
        };
        return cachedStyleRef;
      }
    } catch {
      // try next candidate
    }
  }

  cachedStyleRef = null;
  return null;
}
