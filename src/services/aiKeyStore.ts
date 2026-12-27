import {
  normalizeGeminiApiKey,
  resolveEffectiveGeminiApiKey,
  type ActiveApiKeySource,
} from '../utils/aiKeyLogic';

const LS_PERSONAL_API_KEY_PREFIX = 'abdruckatelier_gemini_api_key_v1';

interface AiKeyMemoryState {
  activeTeamId: string;
  teamApiKey: string;
  personalApiKey: string;
}

const memoryState: AiKeyMemoryState = {
  activeTeamId: '',
  teamApiKey: '',
  personalApiKey: '',
};

function getLocalStorageKey(scopeUid?: string | null): string {
  const cleanUid = (scopeUid || '').trim();
  return cleanUid ? `${LS_PERSONAL_API_KEY_PREFIX}:${cleanUid}` : `${LS_PERSONAL_API_KEY_PREFIX}:local`;
}

/**
 * Loads a locally stored personal Gemini API key (used for offline/unsigned desktop sessions
 * and fast initial hydration before Firestore finishes loading).
 * Team API keys are NEVER written to localStorage — they stay strictly in memory from Firestore.
 */
export function loadLocalPersonalApiKey(scopeUid?: string | null): string {
  try {
    const raw = localStorage.getItem(getLocalStorageKey(scopeUid));
    return normalizeGeminiApiKey(raw);
  } catch {
    return '';
  }
}

export function saveLocalPersonalApiKey(apiKey: string, scopeUid?: string | null): void {
  const clean = normalizeGeminiApiKey(apiKey);
  try {
    if (clean) {
      localStorage.setItem(getLocalStorageKey(scopeUid), clean);
    } else {
      localStorage.removeItem(getLocalStorageKey(scopeUid));
    }
  } catch {
    // ignore private-browsing storage errors
  }
}

export function syncActiveAiKeyMemory(params: {
  activeTeamId?: string | null;
  teamApiKey?: string | null;
  personalApiKey?: string | null;
}): void {
  memoryState.activeTeamId = (params.activeTeamId ?? '').trim();
  memoryState.teamApiKey = normalizeGeminiApiKey(params.teamApiKey);
  memoryState.personalApiKey = normalizeGeminiApiKey(params.personalApiKey);
}

export function clearActiveAiKeyMemory(): void {
  memoryState.activeTeamId = '';
  memoryState.teamApiKey = '';
  memoryState.personalApiKey = '';
}

export function getActiveGeminiApiKeyInfo(): { apiKey: string; source: ActiveApiKeySource } {
  return resolveEffectiveGeminiApiKey({
    activeTeamId: memoryState.activeTeamId,
    teamApiKey: memoryState.teamApiKey,
    personalApiKey: memoryState.personalApiKey,
  });
}

export function getActiveGeminiApiKey(): string {
  return getActiveGeminiApiKeyInfo().apiKey;
}
