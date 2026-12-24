import crypto from 'node:crypto';
import path from 'node:path';

/**
 * Builds an explicit CORS origin allowlist for:
 * - Local desktop browser & Vite dev server
 * - Native Capacitor Android/iOS WebView origins (`https://localhost`, `capacitor://localhost`)
 * - Configured APP_URL and comma-separated ALLOWED_ORIGINS from .env
 * Never permits wildcard `*` on authenticated endpoints.
 */
export function buildAllowedOrigins(params: {
  allowedOriginsEnv?: string;
  appUrl?: string;
}): Set<string> {
  const origins = new Set<string>([
    'https://localhost',
    'capacitor://localhost',
    'http://localhost',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);

  const addOrigin = (raw?: string) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'capacitor:') {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed URLs in env
    }
  };

  addOrigin(params.appUrl);

  if (params.allowedOriginsEnv) {
    for (const part of params.allowedOriginsEnv.split(',')) {
      addOrigin(part);
    }
  }

  return origins;
}

export function isOriginAllowed(
  origin: string | undefined,
  allowlist: Set<string>,
  requestHost?: string,
): boolean {
  if (!origin) return true; // Non-browser CLI/health requests
  if (allowlist.has(origin)) return true;

  // Always allow exact same-origin browser requests (e.g. Cloudflare Tunnel, LAN IP, reverse proxy)
  if (requestHost) {
    try {
      const parsed = new URL(origin);
      const primaryHost = requestHost.split(',')[0]?.trim().toLowerCase();
      if (primaryHost && parsed.host.toLowerCase() === primaryHost) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Timing-safe Bearer token verification against `SYNC_API_TOKEN`.
 * - When `expectedToken` is unset/empty (local dev / preview), allows requests without blocking.
 * - When `expectedToken` is configured, strictly enforces `Authorization: Bearer <token>`.
 */
export function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string | undefined,
): { ok: boolean; tokenRequired: boolean } {
  const expected = expectedToken?.trim() ?? '';
  if (!expected) {
    return { ok: true, tokenRequired: false };
  }

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, tokenRequired: true };
  }

  const provided = authHeader.slice('Bearer '.length).trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    return { ok: false, tokenRequired: true };
  }

  return {
    ok: crypto.timingSafeEqual(a, b),
    tokenRequired: true,
  };
}

/**
 * Sanitizes a single folder or filename segment to prevent path traversal and invalid OS characters.
 */
export function sanitizeFsSegment(input: string, fallback = 'Unbenannt'): string {
  const mapped = input
    .trim()
    .replace(/Ä/g, 'Ae')
    .replace(/Ö/g, 'Oe')
    .replace(/Ü/g, 'Ue')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss');

  const cleaned = mapped
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '');

  return cleaned || fallback;
}

/**
 * Sanitizes a filename while preserving a safe extension (e.g. `.jpg`, `.png`, `.pdf`).
 */
export function sanitizeFilename(filename: string, fallbackBase = 'Datei'): string {
  const base = path.basename(filename || '').trim();
  const ext = path.extname(base).toLowerCase().replace(/[^.a-z0-9]/g, '');
  const stem = ext ? base.slice(0, -ext.length) : base;
  const safeStem = sanitizeFsSegment(stem, fallbackBase);
  const allowedExts = new Set(['.jpg', '.jpeg', '.png', '.svg', '.webp', '.pdf', '.txt', '.json']);
  const safeExt = allowedExts.has(ext) ? ext : '';
  return `${safeStem}${safeExt}`;
}

/**
 * Resolves a path strictly inside `baseDir`, throwing if traversal escapes `baseDir`.
 */
export function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  const boundary = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;

  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(boundary)) {
    throw new Error('Ungültiger Zielpfad außerhalb des erlaubten Verzeichnisses.');
  }
  return resolvedTarget;
}

/**
 * Hard blocklist preventing accidental writes to OS system drives or system directories
 * (explicitly blocking Windows C:\ and POSIX root/system paths).
 */
export function isBlockedSystemDrive(targetPath: string): boolean {
  const raw = (targetPath || '').trim();
  if (!raw) return true;

  // Block Windows system drive C: in any form ("C:", "C:\", "c:/", "C:\Windows", etc.)
  if (/^[cC]:([\\/]|$)/.test(raw)) {
    return true;
  }

  const normalized = path.resolve(raw).replace(/\\/g, '/').toLowerCase();
  const blockedExact = new Set([
    '/',
    '/bin',
    '/boot',
    '/dev',
    '/etc',
    '/lib',
    '/lib64',
    '/proc',
    '/root',
    '/sbin',
    '/sys',
    '/usr',
    '/var',
    '/system',
    '/library',
    '/applications',
    '/volumes',
    '/volumes/macintosh hd',
  ]);

  if (blockedExact.has(normalized)) return true;

  for (const prefix of ['/etc/', '/usr/', '/bin/', '/sbin/', '/system/', '/windows/']) {
    if (normalized.startsWith(prefix)) return true;
  }

  return false;
}
