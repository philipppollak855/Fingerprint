/**
 * In-memory session store for the optional SYNC_API_TOKEN Bearer key.
 * Kept strictly in JS memory (never written to browser localStorage/sessionStorage).
 */
let sessionSyncToken = '';

export function getSessionSyncToken(): string {
  return sessionSyncToken;
}

export function setSessionSyncToken(token: string): void {
  sessionSyncToken = token.trim();
}

export function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (sessionSyncToken) {
    headers.Authorization = `Bearer ${sessionSyncToken}`;
  }
  return headers;
}
