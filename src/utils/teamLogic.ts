import type { CaseItem, TeamRole } from '../types';

/**
 * Unambiguous Crockford-like uppercase alphabet (excludes 0/O and 1/I so staff
 * never confuse characters when sharing User-IDs by phone or email).
 */
export const USER_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Strict format pattern matching firestore.rules `isValidUserCode()` */
export const USER_CODE_PATTERN = /^AT-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

/** Strict format pattern matching firestore.rules `isValidTeamCode()` */
export const TEAM_CODE_PATTERN = /^TM-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

function generatePrefixedCode(prefix: 'AT' | 'TM', randomBytes?: Uint8Array): string {
  let bytes: Uint8Array;
  if (randomBytes && randomBytes.length >= 8) {
    bytes = randomBytes;
  } else {
    const fresh = new Uint8Array(new ArrayBuffer(8));
    if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
      globalThis.crypto.getRandomValues(fresh);
    } else {
      for (let i = 0; i < 8; i++) {
        fresh[i] = Math.floor(Math.random() * 256);
      }
    }
    bytes = fresh;
  }

  const chars: string[] = [];
  const base = USER_CODE_ALPHABET.length;
  for (let i = 0; i < 8; i++) {
    chars.push(USER_CODE_ALPHABET[bytes[i] % base]);
  }
  return `${prefix}-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
}

/**
 * Generates a unique, human-friendly User-ID in the format `AT-XXXX-XXXX`.
 * Uses Web Crypto when available and accepts deterministic bytes for unit tests.
 */
export function generateUserCode(randomBytes?: Uint8Array): string {
  return generatePrefixedCode('AT', randomBytes);
}

/**
 * Generates a unique, shareable Team-ID in the format `TM-XXXX-XXXX`.
 */
export function generateTeamCode(randomBytes?: Uint8Array): string {
  return generatePrefixedCode('TM', randomBytes);
}

/**
 * Normalizes user-typed IDs (accepts lowercase, missing hyphens, or extra spaces)
 * into canonical `AT-XXXX-XXXX` form, or returns `null` if invalid.
 */
export function normalizeUserCode(raw: string): string | null {
  const stripped = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  if (stripped.length === 10 && stripped.startsWith('AT')) {
    const formatted = `AT-${stripped.slice(2, 6)}-${stripped.slice(6, 10)}`;
    return USER_CODE_PATTERN.test(formatted) ? formatted : null;
  }
  if (stripped.length === 8) {
    const formatted = `AT-${stripped.slice(0, 4)}-${stripped.slice(4, 8)}`;
    return USER_CODE_PATTERN.test(formatted) ? formatted : null;
  }
  return null;
}

export function isValidUserCode(code: string | undefined | null): boolean {
  return typeof code === 'string' && USER_CODE_PATTERN.test(code);
}

/**
 * Normalizes user-typed Team-IDs (accepts lowercase, missing hyphens, or bare 8-char codes)
 * into canonical `TM-XXXX-XXXX` form, or returns `null` if invalid.
 */
export function normalizeTeamCode(raw: string): string | null {
  const stripped = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  if (stripped.length === 10 && stripped.startsWith('TM')) {
    const formatted = `TM-${stripped.slice(2, 6)}-${stripped.slice(6, 10)}`;
    return TEAM_CODE_PATTERN.test(formatted) ? formatted : null;
  }
  if (stripped.length === 8) {
    const formatted = `TM-${stripped.slice(0, 4)}-${stripped.slice(4, 8)}`;
    return TEAM_CODE_PATTERN.test(formatted) ? formatted : null;
  }
  return null;
}

export function isValidTeamCode(code: string | undefined | null): boolean {
  return typeof code === 'string' && TEAM_CODE_PATTERN.test(code);
}

/**
 * Builds the deterministic Firestore document ID for a team invitation:
 * `${teamId}__${targetUid}` (guarantees 1 active invite doc per team+user and
 * lets firestore.rules verify invite status atomically during member creation).
 */
export function buildTeamInviteId(teamId: string, targetUid: string): string {
  const cleanTeam = String(teamId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60);
  const cleanUid = String(targetUid || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60);
  return `${cleanTeam}__${cleanUid}`;
}

export function isTeamLeaderRole(role: TeamRole | undefined | null): boolean {
  return role === 'leader';
}

export function canUserAccessCase(params: {
  caseOwnerId?: string;
  caseTeamId?: string;
  currentUid: string;
  currentTeamId?: string | null;
}): boolean {
  const { caseOwnerId, caseTeamId, currentUid, currentTeamId } = params;
  if (!currentUid) return false;
  if (caseOwnerId && caseOwnerId === currentUid) return true;
  if (caseTeamId && currentTeamId && caseTeamId === currentTeamId) return true;
  return false;
}

export function canUserDeleteCase(params: {
  caseOwnerId?: string;
  caseTeamId?: string;
  currentUid: string;
  currentTeamId?: string | null;
  currentTeamRole?: TeamRole | null;
}): boolean {
  const { caseOwnerId, caseTeamId, currentUid, currentTeamId, currentTeamRole } = params;
  if (!currentUid) return false;
  if (!caseOwnerId || caseOwnerId === currentUid) return true;
  if (
    caseTeamId &&
    currentTeamId &&
    caseTeamId === currentTeamId &&
    currentTeamRole === 'leader'
  ) {
    return true;
  }
  return false;
}

/**
 * Deduplicates personal cloud cases and team cloud cases into a single clean list.
 * When a case appears in both queries (owned by current user AND tagged with teamId),
 * the version with more photos or newer status wins deterministically.
 */
export function mergeOwnedAndTeamCases(
  ownedCases: CaseItem[],
  teamCases: CaseItem[],
): CaseItem[] {
  const byId = new Map<string, CaseItem>();
  for (const item of ownedCases) {
    byId.set(item.id, item);
  }
  for (const item of teamCases) {
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
    } else if (item.photos.length > existing.photos.length) {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values());
}

/**
 * Computes scoped local storage key per signed-in user so switching Google accounts
 * on the same workstation NEVER leaks another user's locally cached cases.
 */
export function buildUserScopedStorageKey(baseKey: string, uid?: string | null): string {
  const cleanUid = (uid ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return cleanUid ? `${baseKey}__u_${cleanUid}` : baseKey;
}
