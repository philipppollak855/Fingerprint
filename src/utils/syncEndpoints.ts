/**
 * Normalizes a user- or build-configured office server URL so that entering a plain host
 * (e.g. "https://abdruck.firma.de" or "https://abdruck.firma.de/") automatically resolves
 * to "https://abdruck.firma.de/api/sync-case".
 */
export function normalizeSyncEndpoint(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';

  // Allow relative local API paths cleanly
  if (trimmed.startsWith('/')) {
    const cleanRel = trimmed.replace(/\/+$/, '');
    return cleanRel.endsWith('/api/sync-case') ? cleanRel : `${cleanRel}/api/sync-case`;
  }

  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath || cleanPath === '') {
      parsed.pathname = '/api/sync-case';
    } else if (!cleanPath.endsWith('/api/sync-case')) {
      parsed.pathname = `${cleanPath}/api/sync-case`;
    }
    return parsed.toString();
  } catch {
    const clean = trimmed.replace(/\/+$/, '');
    return clean.endsWith('/api/sync-case') ? clean : `${clean}/api/sync-case`;
  }
}
