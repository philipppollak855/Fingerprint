export type ActiveApiKeySource = 'team' | 'user' | 'none';

export interface ResolvedApiKey {
  apiKey: string;
  source: ActiveApiKeySource;
}

const MAX_API_KEY_LENGTH = 200;
const MIN_API_KEY_LENGTH = 10;
const SAFE_API_KEY_REGEX = /^[A-Za-z0-9_\-.]+$/;

/**
 * Normalizes and validates a user-entered Gemini API key string.
 * Rejects whitespace, control chars, placeholder strings, or implausible lengths.
 */
export function normalizeGeminiApiKey(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'MY_GEMINI_API_KEY') return '';
  if (trimmed.length < MIN_API_KEY_LENGTH || trimmed.length > MAX_API_KEY_LENGTH) return '';
  if (!SAFE_API_KEY_REGEX.test(trimmed)) return '';
  return trimmed;
}

export function isValidGeminiApiKeyFormat(raw: string | null | undefined): boolean {
  return normalizeGeminiApiKey(raw).length > 0;
}

/**
 * Masks an API key for safe display in the UI (never reveals the full secret).
 */
export function maskGeminiApiKey(raw: string | null | undefined): string {
  const clean = normalizeGeminiApiKey(raw);
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  const prefix = clean.slice(0, 4);
  const suffix = clean.slice(-4);
  return `${prefix}••••••••••••${suffix}`;
}

/**
 * Resolves which BYOK Gemini API key should be sent with AI requests:
 * 1. If the user is in an active team and that team has a configured Team API key -> Team key.
 * 2. Otherwise, if the user has a configured personal API key -> Personal key.
 * 3. Otherwise -> empty string (server may fall back to its own environment variable if present).
 */
export function resolveEffectiveGeminiApiKey(params: {
  activeTeamId?: string | null;
  teamApiKey?: string | null;
  personalApiKey?: string | null;
}): ResolvedApiKey {
  const inTeam = Boolean(params.activeTeamId && params.activeTeamId.trim().length > 0);
  const cleanTeamKey = inTeam ? normalizeGeminiApiKey(params.teamApiKey) : '';
  if (cleanTeamKey) {
    return { apiKey: cleanTeamKey, source: 'team' };
  }

  const cleanPersonalKey = normalizeGeminiApiKey(params.personalApiKey);
  if (cleanPersonalKey) {
    return { apiKey: cleanPersonalKey, source: 'user' };
  }

  return { apiKey: '', source: 'none' };
}
