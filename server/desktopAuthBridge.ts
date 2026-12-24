import crypto from 'node:crypto';

export const DESKTOP_AUTH_TTL_MS = 5 * 60 * 1000;
const MAX_ACTIVE_SESSIONS = 24;
const MAX_TOKEN_LEN = 16_384;

export interface DesktopAuthSession {
  sessionId: string;
  pollSecret: string;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'completed' | 'failed';
  idToken?: string;
  accessToken?: string;
  error?: string;
}

export type DesktopAuthPollResult =
  | { status: 'pending' }
  | { status: 'completed'; idToken?: string; accessToken?: string }
  | { status: 'failed'; error: string }
  | { status: 'expired' };

/**
 * Accepts only strict local loopback IP addresses (IPv4 127.0.0.1, IPv6 ::1, or IPv4-mapped ::ffff:127.0.0.1).
 */
export function isLoopbackAddress(remoteAddress: string | undefined | null): boolean {
  const raw = (remoteAddress || '').trim().toLowerCase();
  return raw === '127.0.0.1' || raw === '::1' || raw === '::ffff:127.0.0.1';
}

export function isValidSessionId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-f0-9]{32,128}$/i.test(raw.trim());
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * In-memory, single-use OAuth credential handoff bridge between the user's trusted
 * system browser (Chrome / Edge / Firefox) and the local Electron Desktop app.
 *
 * Security properties:
 * - Only accessible on loopback (127.0.0.1 / ::1).
 * - `sessionId` goes to the system browser URL; `pollSecret` stays exclusively inside Electron.
 * - Completing stores Google OAuth tokens briefly in RAM; polling consumes and immediately deletes them.
 * - Hard 5-minute TTL and bounded max session count.
 */
export function createDesktopAuthBridge() {
  const sessions = new Map<string, DesktopAuthSession>();

  function pruneExpired(nowMs: number) {
    for (const [id, s] of sessions.entries()) {
      if (s.expiresAt <= nowMs) {
        sessions.delete(id);
      }
    }
  }

  return {
    startSession(nowMs = Date.now()): { sessionId: string; pollSecret: string; expiresAt: number } {
      pruneExpired(nowMs);

      if (sessions.size >= MAX_ACTIVE_SESSIONS) {
        const oldestKey = sessions.keys().next().value;
        if (oldestKey) sessions.delete(oldestKey);
      }

      const sessionId = crypto.randomBytes(24).toString('hex');
      const pollSecret = crypto.randomBytes(32).toString('hex');
      const expiresAt = nowMs + DESKTOP_AUTH_TTL_MS;

      sessions.set(sessionId, {
        sessionId,
        pollSecret,
        createdAt: nowMs,
        expiresAt,
        status: 'pending',
      });

      return { sessionId, pollSecret, expiresAt };
    },

    completeSession(
      sessionId: string,
      payload: { idToken?: string; accessToken?: string },
      nowMs = Date.now(),
    ): { ok: boolean; error?: string } {
      pruneExpired(nowMs);
      if (!isValidSessionId(sessionId)) {
        return { ok: false, error: 'Ungültige Anmelde-Sitzung.' };
      }

      const session = sessions.get(sessionId);
      if (!session || session.expiresAt <= nowMs) {
        sessions.delete(sessionId);
        return { ok: false, error: 'Anmelde-Sitzung ist abgelaufen. Bitte in der App erneut starten.' };
      }
      if (session.status !== 'pending') {
        return { ok: false, error: 'Diese Anmelde-Sitzung wurde bereits verwendet.' };
      }

      const idToken =
        typeof payload.idToken === 'string' && payload.idToken.trim()
          ? payload.idToken.trim()
          : undefined;
      const accessToken =
        typeof payload.accessToken === 'string' && payload.accessToken.trim()
          ? payload.accessToken.trim()
          : undefined;

      if (!idToken && !accessToken) {
        return { ok: false, error: 'Google-Anmeldedaten wurden nicht übermittelt.' };
      }
      if ((idToken && idToken.length > MAX_TOKEN_LEN) || (accessToken && accessToken.length > MAX_TOKEN_LEN)) {
        return { ok: false, error: 'Ungültige Token-Größe.' };
      }

      session.status = 'completed';
      session.idToken = idToken;
      session.accessToken = accessToken;
      return { ok: true };
    },

    failSession(
      sessionId: string,
      errorMessage: string,
      nowMs = Date.now(),
    ): { ok: boolean } {
      pruneExpired(nowMs);
      if (!isValidSessionId(sessionId)) return { ok: false };
      const session = sessions.get(sessionId);
      if (!session || session.status !== 'pending') return { ok: false };
      session.status = 'failed';
      session.error = (errorMessage || 'Anmeldung wurde abgebrochen.').slice(0, 300);
      return { ok: true };
    },

    pollSession(
      sessionId: string,
      pollSecret: string,
      nowMs = Date.now(),
    ): DesktopAuthPollResult {
      pruneExpired(nowMs);
      if (!isValidSessionId(sessionId) || typeof pollSecret !== 'string' || !pollSecret) {
        return { status: 'expired' };
      }

      const session = sessions.get(sessionId);
      if (!session || session.expiresAt <= nowMs) {
        sessions.delete(sessionId);
        return { status: 'expired' };
      }

      if (!timingSafeStringEqual(session.pollSecret, pollSecret)) {
        return { status: 'expired' };
      }

      if (session.status === 'pending') {
        return { status: 'pending' };
      }

      // Single-use: consume and immediately wipe from RAM
      sessions.delete(sessionId);

      if (session.status === 'failed') {
        return {
          status: 'failed',
          error: session.error || 'Anmeldung wurde abgebrochen.',
        };
      }

      return {
        status: 'completed',
        idToken: session.idToken,
        accessToken: session.accessToken,
      };
    },
  };
}
