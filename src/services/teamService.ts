import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  TeamDirectoryEntry,
  TeamInfo,
  TeamInvite,
  TeamInviteStatus,
  TeamMember,
  TeamRole,
  UserDirectoryEntry,
  UserProfile,
} from '../types';
import {
  buildTeamInviteId,
  generateTeamCode,
  generateUserCode,
  isValidTeamCode,
  isValidUserCode,
  normalizeTeamCode,
  normalizeUserCode,
  shouldTreatSnapshotAsMembershipLoss,
} from '../utils/teamLogic';
import { sanitizeFirestoreId } from './firebaseSyncService';

function tsToIso(val: unknown): string {
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as Timestamp).toDate === 'function') {
    return (val as Timestamp).toDate().toISOString();
  }
  if (typeof val === 'string' && val.trim()) return val;
  return new Date().toISOString();
}

function clampDisplayName(user: User, fallback = 'Mitarbeiter'): string {
  const fromName = (user.displayName ?? '').trim();
  if (fromName) return fromName.slice(0, 80);
  const fromEmail = (user.email ?? '').split('@')[0]?.trim();
  if (fromEmail) return fromEmail.slice(0, 80);
  return fallback;
}

function clampTeamName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, 80);
}

function parseUserProfile(uid: string, d: Record<string, unknown>): UserProfile {
  const teamId = typeof d.teamId === 'string' ? d.teamId : '';
  const rawRole = d.teamRole as TeamRole | undefined;
  const teamRole: TeamRole =
    teamId && (rawRole === 'leader' || rawRole === 'member') ? rawRole : 'none';
  return {
    uid,
    userCode: String(d.userCode || ''),
    displayName: String(d.displayName || 'Mitarbeiter'),
    email: String(d.email || ''),
    teamId,
    teamRole,
    createdAt: tsToIso(d.createdAt),
    updatedAt: tsToIso(d.updatedAt),
  };
}

function parseTeamInfo(id: string, d: Record<string, unknown>): TeamInfo {
  const rawTeamCode = typeof d.teamCode === 'string' && isValidTeamCode(d.teamCode) ? d.teamCode : undefined;
  return {
    id,
    name: String(d.name || 'Team'),
    teamCode: rawTeamCode,
    leaderUid: String(d.leaderUid || ''),
    leaderCode: String(d.leaderCode || ''),
    leaderName: String(d.leaderName || 'Teamleader'),
    createdAt: tsToIso(d.createdAt),
    updatedAt: tsToIso(d.updatedAt),
  };
}

function parseTeamMember(uid: string, d: Record<string, unknown>): TeamMember {
  const joinedViaCode =
    typeof d.joinedViaCode === 'string' && isValidTeamCode(d.joinedViaCode)
      ? d.joinedViaCode
      : undefined;
  return {
    uid,
    userCode: String(d.userCode || ''),
    displayName: String(d.displayName || 'Mitarbeiter'),
    role: d.role === 'leader' ? 'leader' : 'member',
    joinedViaCode,
    joinedAt: tsToIso(d.joinedAt),
    updatedAt: tsToIso(d.updatedAt),
  };
}

function parseTeamInvite(id: string, d: Record<string, unknown>): TeamInvite {
  const status = (d.status as TeamInviteStatus) || 'pending';
  return {
    id,
    teamId: String(d.teamId || ''),
    teamName: String(d.teamName || 'Team'),
    invitedByUid: String(d.invitedByUid || ''),
    invitedByName: String(d.invitedByName || 'Teamleader'),
    invitedByCode: String(d.invitedByCode || ''),
    targetUid: String(d.targetUid || ''),
    targetCode: String(d.targetCode || ''),
    targetName: String(d.targetName || 'Mitarbeiter'),
    status,
    createdAt: tsToIso(d.createdAt),
    updatedAt: tsToIso(d.updatedAt),
  };
}

/**
 * Ensures the signed-in user has a permanent unique User-ID (`AT-XXXX-XXXX`) in
 * `/userProfiles/{uid}` and a matching exact-lookup entry in `/userDirectory/{userCode}`.
 */
export async function ensureUserProfile(user: User): Promise<UserProfile> {
  const profilePath = `userProfiles/${user.uid}`;
  const profileRef = doc(db, 'userProfiles', user.uid);
  const displayName = clampDisplayName(user);
  const email = (user.email ?? '').trim().slice(0, 160);

  let snap;
  try {
    snap = await getDoc(profileRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  if (snap.exists()) {
    const existing = parseUserProfile(user.uid, snap.data() as Record<string, unknown>);
    // Keep directory entry present if somehow missing (idempotent self-heal)
    if (isValidUserCode(existing.userCode)) {
      const dirRef = doc(db, 'userDirectory', existing.userCode);
      try {
        const dirSnap = await getDoc(dirRef);
        if (!dirSnap.exists()) {
          const batch = writeBatch(db);
          batch.set(dirRef, {
            uid: user.uid,
            userCode: existing.userCode,
            displayName: existing.displayName,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          await batch.commit();
        }
      } catch {
        // Non-fatal: directory lookup already exists or network temporarily hiccuped
      }
    }
    return existing;
  }

  // Generate an unused unique User-ID (`AT-XXXX-XXXX`)
  let chosenCode = '';
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = generateUserCode();
    const dirRef = doc(db, 'userDirectory', candidate);
    try {
      const existingDir = await getDoc(dirRef);
      if (!existingDir.exists()) {
        chosenCode = candidate;
        break;
      }
    } catch {
      // If lookup fails transiently, try another candidate
    }
  }
  if (!chosenCode) {
    chosenCode = generateUserCode();
  }

  const batch = writeBatch(db);
  batch.set(profileRef, {
    uid: user.uid,
    userCode: chosenCode,
    displayName,
    email,
    teamId: '',
    teamRole: 'none',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'userDirectory', chosenCode), {
    uid: user.uid,
    userCode: chosenCode,
    displayName,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, profilePath);
  }

  const nowIso = new Date().toISOString();
  return {
    uid: user.uid,
    userCode: chosenCode,
    displayName,
    email,
    teamId: '',
    teamRole: 'none',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Looks up a user by exact unique User-ID (`AT-XXXX-XXXX`).
 * Never exposes email or PII — returns only uid, userCode, and displayName.
 */
export async function lookupUserByCode(rawCode: string): Promise<UserDirectoryEntry | null> {
  const code = normalizeUserCode(rawCode);
  if (!code || !isValidUserCode(code)) return null;
  const path = `userDirectory/${code}`;
  try {
    const snap = await getDoc(doc(db, 'userDirectory', code));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      uid: String(d.uid || ''),
      userCode: String(d.userCode || code),
      displayName: String(d.displayName || 'Mitarbeiter'),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

async function pickUnusedTeamCode(): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = generateTeamCode();
    try {
      const snap = await getDoc(doc(db, 'teamDirectory', candidate));
      if (!snap.exists()) return candidate;
    } catch {
      // Transient lookup error — try next candidate
    }
  }
  return generateTeamCode();
}

/**
 * Looks up a team by exact shareable Team-ID (`TM-XXXX-XXXX`).
 * Never exposes member PII — returns only teamId, teamCode, teamName, and leaderUid.
 */
export async function lookupTeamByCode(rawTeamCode: string): Promise<TeamDirectoryEntry | null> {
  const code = normalizeTeamCode(rawTeamCode);
  if (!code || !isValidTeamCode(code)) return null;
  const path = `teamDirectory/${code}`;
  try {
    const snap = await getDoc(doc(db, 'teamDirectory', code));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      teamId: String(d.teamId || ''),
      teamCode: String(d.teamCode || code),
      teamName: String(d.teamName || 'Team'),
      leaderUid: String(d.leaderUid || ''),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Creates a new team with the current user as Team Leader (`role: 'leader'`)
 * and assigns a shareable Team-ID (`TM-XXXX-XXXX`) atomically.
 */
export async function createTeam(
  user: User,
  profile: UserProfile,
  rawTeamName: string,
): Promise<TeamInfo> {
  const name = clampTeamName(rawTeamName);
  if (name.length < 2) {
    throw new Error('Bitte geben Sie einen Teamnamen mit mindestens 2 Zeichen ein.');
  }
  if (profile.teamId) {
    throw new Error('Sie gehören bereits einem Team an. Bitte verlassen Sie zuerst Ihr aktuelles Team.');
  }

  const randomSuffix = Math.random().toString(36).slice(2, 8);
  const teamId = sanitizeFirestoreId(`team-${Date.now().toString(36)}-${randomSuffix}`, 'team');
  const teamCode = await pickUnusedTeamCode();
  const teamPath = `teams/${teamId}`;

  const batch = writeBatch(db);
  batch.set(doc(db, 'teams', teamId), {
    name,
    teamCode,
    leaderUid: user.uid,
    leaderCode: profile.userCode,
    leaderName: profile.displayName,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'teamDirectory', teamCode), {
    teamId,
    teamCode,
    teamName: name,
    leaderUid: user.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'teams', teamId, 'members', user.uid), {
    uid: user.uid,
    userCode: profile.userCode,
    displayName: profile.displayName,
    role: 'leader',
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'userProfiles', user.uid), {
    teamId,
    teamRole: 'leader',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, teamPath);
  }

  const nowIso = new Date().toISOString();
  return {
    id: teamId,
    name,
    teamCode,
    leaderUid: user.uid,
    leaderCode: profile.userCode,
    leaderName: profile.displayName,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Idempotent backfill: ensures an existing team created before Team-IDs existed gets a valid
 * `TM-XXXX-XXXX` code and matching `/teamDirectory/{teamCode}` entry when viewed by its Team Leader.
 */
export async function ensureTeamCode(team: TeamInfo, leaderUid: string): Promise<string> {
  if (team.leaderUid !== leaderUid) return team.teamCode ?? '';
  if (team.teamCode && isValidTeamCode(team.teamCode)) {
    const dirRef = doc(db, 'teamDirectory', team.teamCode);
    try {
      const snap = await getDoc(dirRef);
      if (!snap.exists()) {
        const batch = writeBatch(db);
        batch.set(dirRef, {
          teamId: team.id,
          teamCode: team.teamCode,
          teamName: team.name,
          leaderUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
      }
    } catch {
      // Non-fatal background self-heal
    }
    return team.teamCode;
  }

  const nextCode = await pickUnusedTeamCode();
  const batch = writeBatch(db);
  batch.update(doc(db, 'teams', team.id), {
    teamCode: nextCode,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'teamDirectory', nextCode), {
    teamId: team.id,
    teamCode: nextCode,
    teamName: team.name,
    leaderUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  try {
    await batch.commit();
    return nextCode;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `teams/${team.id}`);
  }
}

/**
 * Team Leader rotates the shareable Team-ID (`TM-XXXX-XXXX`), immediately invalidating the old ID.
 */
export async function rotateTeamCode(team: TeamInfo, leaderUid: string): Promise<string> {
  if (team.leaderUid !== leaderUid) {
    throw new Error('Nur der Teamleader darf die Team-ID erneuern.');
  }
  const nextCode = await pickUnusedTeamCode();
  const batch = writeBatch(db);
  batch.update(doc(db, 'teams', team.id), {
    teamCode: nextCode,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'teamDirectory', nextCode), {
    teamId: team.id,
    teamCode: nextCode,
    teamName: team.name,
    leaderUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  if (team.teamCode && isValidTeamCode(team.teamCode) && team.teamCode !== nextCode) {
    batch.delete(doc(db, 'teamDirectory', team.teamCode));
  }

  try {
    await batch.commit();
    return nextCode;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `teams/${team.id}`);
  }
}

/**
 * Colleague joins a team directly using its active shareable Team-ID (`TM-XXXX-XXXX`).
 */
export async function joinTeamByCode(
  user: User,
  profile: UserProfile,
  rawTeamCode: string,
): Promise<TeamDirectoryEntry> {
  if (profile.teamId) {
    throw new Error('Sie gehören bereits einem Team an. Bitte verlassen Sie zuerst Ihr aktuelles Team.');
  }
  const code = normalizeTeamCode(rawTeamCode);
  if (!code || !isValidTeamCode(code)) {
    throw new Error('Ungültige Team-ID. Erwartetes Format: TM-XXXX-XXXX.');
  }

  const entry = await lookupTeamByCode(code);
  if (!entry || !entry.teamId) {
    throw new Error(`Kein aktives Team mit der Team-ID ${code} gefunden. Bitte ID beim Teamleader prüfen.`);
  }

  const memberPath = `teams/${entry.teamId}/members/${user.uid}`;
  const batch = writeBatch(db);
  batch.set(doc(db, 'teams', entry.teamId, 'members', user.uid), {
    uid: user.uid,
    userCode: profile.userCode,
    displayName: profile.displayName,
    role: 'member',
    joinedViaCode: code,
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'userProfiles', user.uid), {
    teamId: entry.teamId,
    teamRole: 'member',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return entry;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, memberPath);
  }
}

/**
 * Team Leader invites a colleague by their unique User-ID (`AT-XXXX-XXXX`).
 */
export async function inviteUserByCode(
  team: TeamInfo,
  leaderProfile: UserProfile,
  rawTargetCode: string,
  existingMembers: TeamMember[],
): Promise<TeamInvite> {
  const code = normalizeUserCode(rawTargetCode);
  if (!code || !isValidUserCode(code)) {
    throw new Error('Ungültige Benutzer-ID. Erwartetes Format: AT-XXXX-XXXX');
  }
  if (code === leaderProfile.userCode) {
    throw new Error('Sie können sich nicht selbst einladen.');
  }

  const directoryEntry = await lookupUserByCode(code);
  if (!directoryEntry || !directoryEntry.uid) {
    throw new Error(`Kein Konto mit der Benutzer-ID ${code} gefunden. Bitte ID prüfen.`);
  }
  if (directoryEntry.uid === leaderProfile.uid) {
    throw new Error('Sie können sich nicht selbst einladen.');
  }
  if (existingMembers.some((m) => m.uid === directoryEntry.uid)) {
    throw new Error(`${directoryEntry.displayName} ist bereits Mitglied in diesem Team.`);
  }

  const inviteId = buildTeamInviteId(team.id, directoryEntry.uid);
  const invitePath = `teamInvites/${inviteId}`;
  const inviteRef = doc(db, 'teamInvites', inviteId);

  let existingSnap;
  try {
    existingSnap = await getDoc(inviteRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, invitePath);
  }

  if (existingSnap.exists()) {
    const prev = existingSnap.data();
    if (prev.status === 'pending') {
      throw new Error(`Für ${directoryEntry.displayName} (${code}) liegt bereits eine offene Einladung vor.`);
    }
    try {
      await updateDoc(inviteRef, {
        status: 'pending',
        teamName: team.name,
        invitedByUid: leaderProfile.uid,
        invitedByName: leaderProfile.displayName,
        invitedByCode: leaderProfile.userCode,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, invitePath);
    }
  } else {
    const batch = writeBatch(db);
    batch.set(inviteRef, {
      teamId: team.id,
      teamName: team.name,
      invitedByUid: leaderProfile.uid,
      invitedByName: leaderProfile.displayName,
      invitedByCode: leaderProfile.userCode,
      targetUid: directoryEntry.uid,
      targetCode: directoryEntry.userCode,
      targetName: directoryEntry.displayName,
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, invitePath);
    }
  }

  const nowIso = new Date().toISOString();
  return {
    id: inviteId,
    teamId: team.id,
    teamName: team.name,
    invitedByUid: leaderProfile.uid,
    invitedByName: leaderProfile.displayName,
    invitedByCode: leaderProfile.userCode,
    targetUid: directoryEntry.uid,
    targetCode: directoryEntry.userCode,
    targetName: directoryEntry.displayName,
    status: 'pending',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Team Leader cancels a pending invite.
 */
export async function cancelTeamInvite(inviteId: string): Promise<void> {
  const path = `teamInvites/${inviteId}`;
  try {
    await updateDoc(doc(db, 'teamInvites', inviteId), {
      status: 'cancelled',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Invitee declines a pending team invite.
 */
export async function declineTeamInvite(inviteId: string): Promise<void> {
  const path = `teamInvites/${inviteId}`;
  try {
    await updateDoc(doc(db, 'teamInvites', inviteId), {
      status: 'declined',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Invitee atomically accepts a pending team invite:
 * transitions invite -> 'accepted', adds member doc, and points userProfile to teamId.
 */
export async function acceptTeamInvite(
  user: User,
  profile: UserProfile,
  invite: TeamInvite,
): Promise<void> {
  if (profile.teamId) {
    throw new Error('Bitte verlassen Sie zuerst Ihr aktuelles Team, bevor Sie einer neuen Einladung beitreten.');
  }
  const invitePath = `teamInvites/${invite.id}`;
  const batch = writeBatch(db);
  batch.update(doc(db, 'teamInvites', invite.id), {
    status: 'accepted',
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'teams', invite.teamId, 'members', user.uid), {
    uid: user.uid,
    userCode: profile.userCode,
    displayName: profile.displayName,
    role: 'member',
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'userProfiles', user.uid), {
    teamId: invite.teamId,
    teamRole: 'member',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, invitePath);
  }
}

/**
 * Team Leader renames the team (and mirrors updated name to `/teamDirectory/{teamCode}`).
 */
export async function renameTeam(teamId: string, rawName: string, teamCode?: string): Promise<string> {
  const name = clampTeamName(rawName);
  if (name.length < 2) {
    throw new Error('Der Teamname muss mindestens 2 Zeichen lang sein.');
  }
  const path = `teams/${teamId}`;
  const batch = writeBatch(db);
  batch.update(doc(db, 'teams', teamId), {
    name,
    updatedAt: serverTimestamp(),
  });
  if (teamCode && isValidTeamCode(teamCode)) {
    batch.update(doc(db, 'teamDirectory', teamCode), {
      teamName: name,
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
    return name;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Team Leader removes a member from the team (instant Master Gate revocation in firestore.rules).
 */
export async function removeTeamMember(teamId: string, memberUid: string): Promise<void> {
  const path = `teams/${teamId}/members/${memberUid}`;
  try {
    await deleteDoc(doc(db, 'teams', teamId, 'members', memberUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Team Leader transfers leadership atomically to another team member.
 */
export async function transferTeamLeadership(
  teamId: string,
  currentLeaderUid: string,
  nextLeader: TeamMember,
  teamCode?: string,
): Promise<void> {
  if (nextLeader.uid === currentLeaderUid) return;
  const path = `teams/${teamId}`;
  const batch = writeBatch(db);
  batch.update(doc(db, 'teams', teamId), {
    leaderUid: nextLeader.uid,
    leaderCode: nextLeader.userCode,
    leaderName: nextLeader.displayName,
    updatedAt: serverTimestamp(),
  });
  if (teamCode && isValidTeamCode(teamCode)) {
    batch.update(doc(db, 'teamDirectory', teamCode), {
      leaderUid: nextLeader.uid,
      updatedAt: serverTimestamp(),
    });
  }
  batch.update(doc(db, 'teams', teamId, 'members', nextLeader.uid), {
    role: 'leader',
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'teams', teamId, 'members', currentLeaderUid), {
    role: 'member',
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'userProfiles', currentLeaderUid), {
    teamId,
    teamRole: 'member',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Regular member voluntarily leaves the team.
 */
export async function leaveTeam(user: User, teamId: string): Promise<void> {
  const path = `teams/${teamId}/members/${user.uid}`;
  const batch = writeBatch(db);
  batch.delete(doc(db, 'teams', teamId, 'members', user.uid));
  batch.update(doc(db, 'userProfiles', user.uid), {
    teamId: '',
    teamRole: 'none',
    updatedAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Team Leader dissolves the team completely (removes all members, cancels pending invites, deletes team + teamDirectory).
 */
export async function dissolveTeam(
  user: User,
  teamId: string,
  members: TeamMember[],
  outgoingInvites: TeamInvite[],
  teamCode?: string,
): Promise<void> {
  const path = `teams/${teamId}`;
  // 1. Cancel any pending outgoing invites first (while still leader)
  for (const inv of outgoingInvites) {
    if (inv.status === 'pending') {
      try {
        await updateDoc(doc(db, 'teamInvites', inv.id), {
          status: 'cancelled',
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-fatal
      }
    }
  }

  // 2. Delete all member records, teamDirectory entry, and team doc atomically
  const batch = writeBatch(db);
  for (const m of members) {
    batch.delete(doc(db, 'teams', teamId, 'members', m.uid));
  }
  if (teamCode && isValidTeamCode(teamCode)) {
    batch.delete(doc(db, 'teamDirectory', teamCode));
  }
  batch.delete(doc(db, 'teams', teamId));
  batch.update(doc(db, 'userProfiles', user.uid), {
    teamId: '',
    teamRole: 'none',
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Reconciles own `/userProfiles/{uid}` team pointer if the user was removed, promoted,
 * or the team was dissolved by the Team Leader.
 */
export async function syncOwnProfileTeamPointer(
  uid: string,
  nextTeamId: string,
  nextTeamRole: TeamRole,
): Promise<void> {
  const path = `userProfiles/${uid}`;
  try {
    await updateDoc(doc(db, 'userProfiles', uid), {
      teamId: nextTeamId,
      teamRole: nextTeamRole,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    // Non-fatal background reconciliation
    console.warn(`[TeamSync] Konnte Profil-Teamstatus unter ${path} nicht aktualisieren:`, error);
  }
}

/**
 * Live-subscribes to the user's own `/userProfiles/{uid}` document.
 */
export function subscribeUserProfile(
  uid: string,
  onChange: (profile: UserProfile | null) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'userProfiles', uid),
    (snap) => {
      if (!snap.exists()) {
        onChange(null);
        return;
      }
      onChange(parseUserProfile(uid, snap.data() as Record<string, unknown>));
    },
    (error) => {
      console.warn('[TeamSync] userProfile snapshot error:', error);
    },
  );
}

/**
 * Live-subscribes to incoming pending team invites addressed to the signed-in user.
 */
export function subscribeIncomingTeamInvites(
  uid: string,
  onChange: (invites: TeamInvite[]) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'teamInvites'),
    where('targetUid', '==', uid),
    limit(25),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => parseTeamInvite(d.id, d.data() as Record<string, unknown>))
        .filter((inv) => inv.status === 'pending')
        .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
      onChange(list);
    },
    (error) => {
      console.warn('[TeamSync] incoming invites snapshot error:', error);
    },
  );
}

/**
 * Live-subscribes to outgoing team invites created by the Team Leader.
 */
export function subscribeOutgoingTeamInvites(
  leaderUid: string,
  teamId: string,
  onChange: (invites: TeamInvite[]) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'teamInvites'),
    where('invitedByUid', '==', leaderUid),
    limit(40),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => parseTeamInvite(d.id, d.data() as Record<string, unknown>))
        .filter((inv) => inv.teamId === teamId && inv.status === 'pending')
        .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
      onChange(list);
    },
    (error) => {
      console.warn('[TeamSync] outgoing invites snapshot error:', error);
    },
  );
}

/**
 * Live-subscribes to a team document + its members subcollection.
 * Ignores initial empty local-cache snapshots (`fromCache: true`) and double-checks
 * with a direct server `getDoc` before ever reporting membership loss so a newly
 * created or joined team is NEVER wiped by a Firestore cache/propagation race.
 */
export function subscribeTeamDetails(
  teamId: string,
  currentUid: string,
  onTeamUpdate: (team: TeamInfo | null) => void,
  onMembersUpdate: (members: TeamMember[]) => void,
  onMembershipLost: () => void,
): Unsubscribe {
  let active = true;
  let verifyingLoss = false;
  let reportedLoss = false;

  const verifyMembershipLossBeforeReporting = async () => {
    if (!active || verifyingLoss || reportedLoss) return;
    verifyingLoss = true;
    try {
      // Check own membership document directly first (allowed by rules even if team query raced)
      const memberSnap = await getDoc(doc(db, 'teams', teamId, 'members', currentUid));
      if (!active) return;

      if (memberSnap.exists()) {
        // User IS still a member! Hydrate team doc directly instead of falsely revoking.
        const teamSnap = await getDoc(doc(db, 'teams', teamId));
        if (!active) return;
        if (teamSnap.exists()) {
          onTeamUpdate(parseTeamInfo(teamSnap.id, teamSnap.data() as Record<string, unknown>));
          return;
        }
      }

      // Confirmed absent on server: genuine removal or team dissolution
      reportedLoss = true;
      onTeamUpdate(null);
      onMembersUpdate([]);
      onMembershipLost();
    } catch (err) {
      if (!active) return;
      const msg = String((err as { message?: string })?.message ?? '').toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        reportedLoss = true;
        onTeamUpdate(null);
        onMembersUpdate([]);
        onMembershipLost();
      }
      // Transient offline / network errors are ignored so team state stays intact
    } finally {
      verifyingLoss = false;
    }
  };

  const unsubTeam = onSnapshot(
    doc(db, 'teams', teamId),
    (snap) => {
      if (!active) return;
      if (!snap.exists()) {
        if (
          shouldTreatSnapshotAsMembershipLoss({
            fromCache: snap.metadata.fromCache,
            hasPendingWrites: snap.metadata.hasPendingWrites,
            isPresent: false,
          })
        ) {
          void verifyMembershipLossBeforeReporting();
        }
        return;
      }
      onTeamUpdate(parseTeamInfo(snap.id, snap.data() as Record<string, unknown>));
    },
    (error) => {
      if (!active) return;
      const msg = String(error?.message ?? '').toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        void verifyMembershipLossBeforeReporting();
      }
    },
  );

  const unsubMembers = onSnapshot(
    query(collection(db, 'teams', teamId, 'members'), limit(50)),
    (snap) => {
      if (!active) return;
      const members = snap.docs
        .map((d) => parseTeamMember(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => {
          if (a.role !== b.role) return a.role === 'leader' ? -1 : 1;
          return a.displayName.localeCompare(b.displayName, 'de');
        });
      const stillMember = members.some((m) => m.uid === currentUid);
      if (!stillMember) {
        if (
          shouldTreatSnapshotAsMembershipLoss({
            fromCache: snap.metadata.fromCache,
            hasPendingWrites: snap.metadata.hasPendingWrites,
            isPresent: false,
          })
        ) {
          void verifyMembershipLossBeforeReporting();
        }
        return;
      }
      onMembersUpdate(members);
    },
    (error) => {
      if (!active) return;
      const msg = String(error?.message ?? '').toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        void verifyMembershipLossBeforeReporting();
      }
    },
  );

  return () => {
    active = false;
    unsubTeam();
    unsubMembers();
  };
}

/**
 * Fetches current member count for quick checks if needed.
 */
export async function fetchTeamMembersOnce(teamId: string): Promise<TeamMember[]> {
  const snap = await getDocs(query(collection(db, 'teams', teamId, 'members'), limit(50)));
  return snap.docs.map((d) => parseTeamMember(d.id, d.data() as Record<string, unknown>));
}
