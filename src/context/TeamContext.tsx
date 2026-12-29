import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useFirebaseAuth } from './FirebaseAuthContext';
import type {
  TeamDirectoryEntry,
  TeamInfo,
  TeamInvite,
  TeamMember,
  UserDirectoryEntry,
  UserProfile,
} from '../types';
import {
  acceptTeamInvite,
  cancelTeamInvite,
  createTeam,
  declineTeamInvite,
  dissolveTeam,
  ensureTeamCode,
  ensureUserProfile,
  inviteUserByCode,
  joinTeamByCode,
  leaveTeam,
  lookupTeamByCode,
  lookupUserByCode,
  recoverPersistedTeamMembership,
  removeTeamMember,
  renameTeam,
  rotateTeamCode,
  subscribeIncomingTeamInvites,
  subscribeOutgoingTeamInvites,
  subscribeTeamDetails,
  subscribeUserProfile,
  syncOwnProfileTeamPointer,
  transferTeamLeadership,
} from '../services/teamService';
import {
  attachUserCasesToTeam,
  deletePersonalGeminiApiKey,
  deleteTeamGeminiApiKey,
  detachUserCasesFromTeam,
  savePersonalGeminiApiKey,
  saveTeamGeminiApiKey,
  subscribePersonalGeminiApiKey,
  subscribeTeamGeminiApiKey,
  type TeamSyncContext,
} from '../services/firebaseSyncService';
import {
  buildUserScopedStorageKey,
  isTeamLeaderRole,
  isWithinTeamJoinGraceWindow,
  shouldIgnoreStaleEmptyProfileTeamId,
  TEAM_JOIN_GRACE_MS,
  type TeamJoinGraceState,
} from '../utils/teamLogic';
import {
  normalizeGeminiApiKey,
  resolveEffectiveGeminiApiKey,
  type ActiveApiKeySource,
} from '../utils/aiKeyLogic';
import {
  loadLocalPersonalApiKey,
  saveLocalPersonalApiKey,
  syncActiveAiKeyMemory,
} from '../services/aiKeyStore';

interface TeamContextValue {
  profile: UserProfile | null;
  profileLoading: boolean;
  teamLoading: boolean;
  team: TeamInfo | null;
  members: TeamMember[];
  incomingInvites: TeamInvite[];
  outgoingInvites: TeamInvite[];
  isLeader: boolean;
  activeTeamId: string | undefined;
  teamSyncContext: TeamSyncContext | undefined;
  busyAction: string | null;
  createNewTeam: (teamName: string) => Promise<TeamInfo>;
  inviteByCode: (rawCode: string) => Promise<TeamInvite>;
  inviteByCodeWithAutoTeam: (
    rawCode: string,
    optionalTeamName?: string,
  ) => Promise<{ invite: TeamInvite; createdTeam?: TeamInfo }>;
  lookupCode: (rawCode: string) => Promise<UserDirectoryEntry | null>;
  lookupTeamCode: (rawTeamCode: string) => Promise<TeamDirectoryEntry | null>;
  joinByTeamCode: (rawTeamCode: string) => Promise<TeamDirectoryEntry>;
  regenerateTeamCode: () => Promise<string>;
  cancelInvite: (inviteId: string) => Promise<void>;
  acceptInvite: (invite: TeamInvite) => Promise<void>;
  declineInvite: (inviteId: string) => Promise<void>;
  renameCurrentTeam: (nextName: string) => Promise<void>;
  removeMember: (memberUid: string) => Promise<void>;
  transferLeadership: (nextLeader: TeamMember) => Promise<void>;
  leaveCurrentTeam: () => Promise<void>;
  dissolveCurrentTeam: () => Promise<void>;
  personalApiKey: string;
  teamApiKey: string;
  activeApiKeySource: ActiveApiKeySource;
  savePersonalApiKey: (rawKey: string) => Promise<void>;
  removePersonalApiKey: () => Promise<void>;
  saveTeamApiKey: (rawKey: string) => Promise<void>;
  removeTeamApiKey: () => Promise<void>;
}

const LAST_TEAM_BACKUP_KEY = 'abdruck_last_team_id_v1';

function readPersistedTeamBackup(uid: string): string {
  try {
    return (localStorage.getItem(buildUserScopedStorageKey(LAST_TEAM_BACKUP_KEY, uid)) || '').trim();
  } catch {
    return '';
  }
}

function savePersistedTeamBackup(uid: string, teamId: string): void {
  const clean = teamId.trim();
  if (!uid || !clean) return;
  try {
    localStorage.setItem(buildUserScopedStorageKey(LAST_TEAM_BACKUP_KEY, uid), clean);
  } catch {
    // ignore storage restrictions
  }
}

function clearPersistedTeamBackup(uid: string): void {
  if (!uid) return;
  try {
    localStorage.removeItem(buildUserScopedStorageKey(LAST_TEAM_BACKUP_KEY, uid));
  } catch {
    // ignore storage restrictions
  }
}

const TeamContext = createContext<TeamContextValue | null>(null);

export const TeamProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useFirebaseAuth();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [teamLoading, setTeamLoading] = useState(false);
  const [team, setTeam] = useState<TeamInfo | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [incomingInvites, setIncomingInvites] = useState<TeamInvite[]>([]);
  const [outgoingInvites, setOutgoingInvites] = useState<TeamInvite[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [personalApiKey, setPersonalApiKey] = useState<string>(() => loadLocalPersonalApiKey(null));
  const [teamApiKey, setTeamApiKey] = useState<string>('');

  const reconcilingLossRef = useRef<string | null>(null);
  const recentTeamJoinRef = useRef<TeamJoinGraceState | null>(null);

  // 1. Provision & live-subscribe to user's own profile (unique User-ID) + incoming invites
  useEffect(() => {
    if (!user) {
      setProfile(null);
      setTeam(null);
      setMembers([]);
      setIncomingInvites([]);
      setOutgoingInvites([]);
      setProfileLoading(false);
      setTeamLoading(false);
      reconcilingLossRef.current = null;
      recentTeamJoinRef.current = null;
      return;
    }

    let cancelled = false;
    setProfileLoading(true);

    ensureUserProfile(user)
      .then((initialProfile) => {
        if (!cancelled) {
          setProfile((prev) => {
            if (
              prev &&
              shouldIgnoreStaleEmptyProfileTeamId({
                nextTeamId: initialProfile.teamId,
                recentJoin: recentTeamJoinRef.current,
              })
            ) {
              return prev;
            }
            return initialProfile;
          });
        }
      })
      .catch((err) => {
        console.warn('[TeamContext] Konnte Benutzerprofil nicht initialisieren:', err);
      })
      .finally(() => {
        if (!cancelled) setProfileLoading(false);
      });

    const unsubProfile = subscribeUserProfile(user.uid, (next) => {
      if (!cancelled && next) {
        setProfile((prev) => {
          if (
            prev &&
            shouldIgnoreStaleEmptyProfileTeamId({
              nextTeamId: next.teamId,
              recentJoin: recentTeamJoinRef.current,
            })
          ) {
            return prev;
          }
          if (next.teamId && recentTeamJoinRef.current?.teamId === next.teamId) {
            // Server profile caught up with our newly created/joined team
            recentTeamJoinRef.current = null;
          }
          return next;
        });
      }
    });

    const unsubIncoming = subscribeIncomingTeamInvites(user.uid, (list) => {
      if (!cancelled) {
        setIncomingInvites(list);
      }
    });

    return () => {
      cancelled = true;
      unsubProfile();
      unsubIncoming();
    };
  }, [user]);

  // 2. Live-subscribe to active team & members when profile.teamId is set
  const profileTeamId = profile?.teamId || '';
  const profileTeamRole = profile?.teamRole || 'none';

  useEffect(() => {
    if (!user || !profileTeamId) {
      setTeam(null);
      setMembers([]);
      setOutgoingInvites([]);
      setTeamLoading(false);
      return;
    }

    let cancelled = false;
    reconcilingLossRef.current = null;
    setTeamLoading(true);
    const loadingGuard = window.setTimeout(() => {
      if (!cancelled) setTeamLoading(false);
    }, 5000);

    const unsubDetails = subscribeTeamDetails(
      profileTeamId,
      user.uid,
      (nextTeam) => {
        if (cancelled) return;
        if (nextTeam) {
          window.clearTimeout(loadingGuard);
          setTeam(nextTeam);
          setTeamLoading(false);
        }
      },
      (nextMembers) => {
        if (cancelled) return;
        setMembers(nextMembers);
      },
      () => {
        if (cancelled) return;
        if (isWithinTeamJoinGraceWindow(recentTeamJoinRef.current, profileTeamId)) {
          // Never wipe a team that this client just created or joined moments ago
          return;
        }
        if (reconcilingLossRef.current === profileTeamId) return;
        reconcilingLossRef.current = profileTeamId;
        clearPersistedTeamBackup(user.uid);
        window.clearTimeout(loadingGuard);
        setTeam(null);
        setMembers([]);
        setOutgoingInvites([]);
        setTeamLoading(false);
        // Automatically detach own cases & clear stale team pointer after double-confirmed server removal
        void detachUserCasesFromTeam(user, profileTeamId).catch(() => undefined);
        void syncOwnProfileTeamPointer(user.uid, '', 'none');
      },
    );

    return () => {
      cancelled = true;
      window.clearTimeout(loadingGuard);
      unsubDetails();
    };
  }, [user, profileTeamId]);

  // 3. Reconcile own profile role automatically if leadership was transferred to this user
  useEffect(() => {
    if (!user || !team || !profileTeamId || team.id !== profileTeamId) return;
    const expectedRole = team.leaderUid === user.uid ? 'leader' : 'member';
    if (profileTeamRole !== expectedRole) {
      void syncOwnProfileTeamPointer(user.uid, team.id, expectedRole);
    }
  }, [user, team, profileTeamId, profileTeamRole]);

  const isLeader = useMemo(() => {
    if (!user) return false;
    if (team && team.leaderUid === user.uid) return true;
    return isTeamLeaderRole(profile?.teamRole);
  }, [user, team, profile?.teamRole]);

  // 4. Live-subscribe to outgoing invites when user is Team Leader
  useEffect(() => {
    if (!user || !team || !isLeader) {
      setOutgoingInvites([]);
      return;
    }
    return subscribeOutgoingTeamInvites(user.uid, team.id, (list) => {
      setOutgoingInvites(list);
    });
  }, [user, team, isLeader]);

  // 5. Auto-backfill shareable Team-ID (TM-XXXX-XXXX) for teams created before Team-ID existed
  const backfilledTeamRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user || !team || !isLeader) return;
    if (team.teamCode) return;
    if (backfilledTeamRef.current === team.id) return;
    backfilledTeamRef.current = team.id;
    void ensureTeamCode(team, user.uid)
      .then((code) => {
        if (code) {
          setTeam((prev) => (prev && prev.id === team.id ? { ...prev, teamCode: code } : prev));
        }
      })
      .catch((err) => {
        console.warn('[TeamContext] Konnte Team-ID nicht nachtragen:', err);
      });
  }, [user, team, isLeader]);

  const activeTeamId = useMemo(() => {
    if (!profileTeamId || !team || team.id !== profileTeamId) return undefined;
    return team.id;
  }, [profileTeamId, team]);

  // 5b. Persist verified teamId locally per user & auto-attach unattached own cloud cases once per session
  const autoAttachedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user || !activeTeamId) {
      autoAttachedSessionRef.current = null;
      return;
    }
    savePersistedTeamBackup(user.uid, activeTeamId);
    const sessionKey = `${user.uid}::${activeTeamId}`;
    if (autoAttachedSessionRef.current === sessionKey) return;
    autoAttachedSessionRef.current = sessionKey;
    void attachUserCasesToTeam(user, activeTeamId).catch((err) => {
      console.warn('[TeamContext] Automatische Team-Zuordnung eigener Fälle fehlgeschlagen:', err);
    });
  }, [user, activeTeamId]);

  // 5c. Self-healing startup check: if profile.teamId was ever cleared while the user is still an
  // active member on the server, restore the team link automatically across app updates.
  const recoveryAttemptedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user || !profile || profileLoading || profile.teamId) return;
    const backupTeamId = readPersistedTeamBackup(user.uid);
    if (!backupTeamId) return;
    const attemptKey = `${user.uid}::${backupTeamId}`;
    if (recoveryAttemptedRef.current === attemptKey) return;
    recoveryAttemptedRef.current = attemptKey;

    let cancelled = false;
    void recoverPersistedTeamMembership(user, backupTeamId).then((res) => {
      if (cancelled) return;
      if (res.status === 'restored') {
        recentTeamJoinRef.current = {
          teamId: res.teamId,
          untilMs: Date.now() + TEAM_JOIN_GRACE_MS,
        };
        setProfile((prev) =>
          prev ? { ...prev, teamId: res.teamId, teamRole: res.role } : prev,
        );
      } else if (res.status === 'absent') {
        clearPersistedTeamBackup(user.uid);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [user, profile, profileLoading]);

  // 6. Live-sync personal Gemini API key (Firestore when signed in, local fallback when offline/unsigned)
  useEffect(() => {
    if (!user) {
      setPersonalApiKey(loadLocalPersonalApiKey(null));
      return;
    }
    const localCached = loadLocalPersonalApiKey(user.uid);
    if (localCached) {
      setPersonalApiKey(localCached);
    }
    return subscribePersonalGeminiApiKey(user.uid, (cloudKey) => {
      setPersonalApiKey(cloudKey);
      saveLocalPersonalApiKey(cloudKey, user.uid);
    });
  }, [user]);

  // 7. Live-sync shared Team Gemini API key strictly while activeTeamId is valid (never stored in localStorage)
  useEffect(() => {
    if (!user || !activeTeamId) {
      setTeamApiKey('');
      return;
    }
    return subscribeTeamGeminiApiKey(activeTeamId, (cloudTeamKey) => {
      setTeamApiKey(cloudTeamKey);
    });
  }, [user, activeTeamId]);

  const resolvedApiKey = useMemo(
    () =>
      resolveEffectiveGeminiApiKey({
        activeTeamId,
        teamApiKey,
        personalApiKey,
      }),
    [activeTeamId, teamApiKey, personalApiKey],
  );

  // Keep synchronous in-memory store updated for geminiService fetch calls
  useEffect(() => {
    syncActiveAiKeyMemory({
      activeTeamId,
      teamApiKey,
      personalApiKey,
    });
  }, [activeTeamId, teamApiKey, personalApiKey]);

  const teamSyncContext = useMemo<TeamSyncContext | undefined>(() => {
    if (!profile) return undefined;
    return {
      teamId: activeTeamId,
      userCode: profile.userCode,
      displayName: profile.displayName,
    };
  }, [profile, activeTeamId]);

  const createNewTeam = useCallback(
    async (teamName: string) => {
      if (!user || !profile) throw new Error('Bitte zuerst anmelden.');
      setBusyAction('create-team');
      try {
        const created = await createTeam(user, profile, teamName);
        recentTeamJoinRef.current = {
          teamId: created.id,
          untilMs: Date.now() + TEAM_JOIN_GRACE_MS,
        };
        const leaderMember: TeamMember = {
          uid: user.uid,
          userCode: profile.userCode,
          displayName: profile.displayName,
          role: 'leader',
          joinedAt: created.createdAt,
          updatedAt: created.updatedAt,
        };
        setTeam(created);
        setMembers([leaderMember]);
        setTeamLoading(false);
        setProfile((prev) => (prev ? { ...prev, teamId: created.id, teamRole: 'leader' } : prev));
        // Attach existing personal cloud cases best-effort so entering the Team View never fails
        void attachUserCasesToTeam(user, created.id).catch((err) => {
          console.warn('[TeamContext] Vorhandene Fälle konnten nicht sofort dem Team zugeordnet werden:', err);
        });
        return created;
      } finally {
        setBusyAction(null);
      }
    },
    [user, profile],
  );

  const inviteByCode = useCallback(
    async (rawCode: string) => {
      if (!user || !profile || !team) throw new Error('Kein aktives Team vorhanden.');
      if (!isLeader) throw new Error('Nur der Teamleader darf neue Mitglieder einladen.');
      setBusyAction('invite');
      try {
        return await inviteUserByCode(team, profile, rawCode, members);
      } finally {
        setBusyAction(null);
      }
    },
    [user, profile, team, isLeader, members],
  );

  const inviteByCodeWithAutoTeam = useCallback(
    async (rawCode: string, optionalTeamName?: string) => {
      if (!user || !profile) throw new Error('Bitte zuerst anmelden.');
      if (team && !isLeader) {
        throw new Error('Nur der Teamleader darf neue Mitglieder einladen.');
      }
      setBusyAction('invite');
      try {
        let targetTeam = team;
        let createdTeam: TeamInfo | undefined;
        let currentMembers = members;

        if (!targetTeam) {
          // Validate target code BEFORE auto-creating a team so typos never create empty teams
          const targetEntry = await lookupUserByCode(rawCode);
          if (!targetEntry || !targetEntry.uid) {
            throw new Error(
              'Kein Konto mit dieser Benutzer-ID gefunden. Erwartetes Format: AT-XXXX-XXXX.',
            );
          }
          if (targetEntry.uid === user.uid || targetEntry.userCode === profile.userCode) {
            throw new Error('Sie können sich nicht selbst einladen.');
          }

          const fallbackName = `Team ${profile.displayName || 'Bestattungshaus'}`.slice(0, 80);
          const chosenName = (optionalTeamName ?? '').trim().length >= 2
            ? (optionalTeamName ?? '').trim()
            : fallbackName;

          createdTeam = await createTeam(user, profile, chosenName);
          recentTeamJoinRef.current = {
            teamId: createdTeam.id,
            untilMs: Date.now() + TEAM_JOIN_GRACE_MS,
          };
          targetTeam = createdTeam;
          currentMembers = [
            {
              uid: user.uid,
              userCode: profile.userCode,
              displayName: profile.displayName,
              role: 'leader',
              joinedAt: createdTeam.createdAt,
              updatedAt: createdTeam.updatedAt,
            },
          ];
          setTeam(createdTeam);
          setMembers(currentMembers);
          setTeamLoading(false);
          setProfile((prev) =>
            prev ? { ...prev, teamId: createdTeam!.id, teamRole: 'leader' } : prev,
          );
          void attachUserCasesToTeam(user, createdTeam.id).catch((err) => {
            console.warn('[TeamContext] Vorhandene Fälle konnten nicht sofort dem Team zugeordnet werden:', err);
          });
        }

        const invite = await inviteUserByCode(targetTeam, profile, rawCode, currentMembers);
        return { invite, createdTeam };
      } finally {
        setBusyAction(null);
      }
    },
    [user, profile, team, isLeader, members],
  );

  const lookupCode = useCallback(async (rawCode: string) => {
    return lookupUserByCode(rawCode);
  }, []);

  const lookupTeamCode = useCallback(async (rawTeamCode: string) => {
    return lookupTeamByCode(rawTeamCode);
  }, []);

  const joinByTeamCode = useCallback(
    async (rawTeamCode: string) => {
      if (!user) throw new Error('Bitte zuerst anmelden.');
      setBusyAction('join-team-code');
      try {
        const activeProfile = profile ?? (await ensureUserProfile(user));
        const entry = await joinTeamByCode(user, activeProfile, rawTeamCode);
        const nowIso = new Date().toISOString();
        const role = entry.restoredRole;
        recentTeamJoinRef.current = {
          teamId: entry.teamId,
          untilMs: Date.now() + TEAM_JOIN_GRACE_MS,
        };
        savePersistedTeamBackup(user.uid, entry.teamId);
        setTeam({
          id: entry.teamId,
          name: entry.teamName,
          teamCode: entry.teamCode,
          leaderUid: entry.leaderUid,
          leaderCode: role === 'leader' ? activeProfile.userCode : '',
          leaderName: role === 'leader' ? activeProfile.displayName : 'Teamleader',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        setMembers([
          {
            uid: user.uid,
            userCode: activeProfile.userCode,
            displayName: activeProfile.displayName,
            role,
            joinedViaCode: entry.teamCode,
            joinedAt: nowIso,
            updatedAt: nowIso,
          },
        ]);
        setTeamLoading(false);
        setProfile((prev) =>
          prev
            ? { ...prev, teamId: entry.teamId, teamRole: role }
            : { ...activeProfile, teamId: entry.teamId, teamRole: role },
        );
        void attachUserCasesToTeam(user, entry.teamId).catch((err) => {
          console.warn('[TeamContext] Fälle konnten nach Beitritt nicht sofort zugeordnet werden:', err);
        });
        return entry;
      } finally {
        setBusyAction(null);
      }
    },
    [user, profile],
  );

  const regenerateTeamCode = useCallback(async () => {
    if (!user || !team || !isLeader) {
      throw new Error('Nur der Teamleader darf die Team-ID erneuern.');
    }
    setBusyAction('rotate-team-code');
    try {
      const nextCode = await rotateTeamCode(team, user.uid);
      setTeam((prev) => (prev ? { ...prev, teamCode: nextCode } : prev));
      return nextCode;
    } finally {
      setBusyAction(null);
    }
  }, [user, team, isLeader]);

  const cancelInvite = useCallback(async (inviteId: string) => {
    setBusyAction(`cancel-${inviteId}`);
    try {
      await cancelTeamInvite(inviteId);
    } finally {
      setBusyAction(null);
    }
  }, []);

  const acceptInvite = useCallback(
    async (invite: TeamInvite) => {
      if (!user) throw new Error('Bitte zuerst anmelden.');
      setBusyAction(`accept-${invite.id}`);
      try {
        const activeProfile = profile ?? (await ensureUserProfile(user));
        const role = await acceptTeamInvite(user, activeProfile, invite);
        const nowIso = new Date().toISOString();
        recentTeamJoinRef.current = {
          teamId: invite.teamId,
          untilMs: Date.now() + TEAM_JOIN_GRACE_MS,
        };
        savePersistedTeamBackup(user.uid, invite.teamId);
        setTeam({
          id: invite.teamId,
          name: invite.teamName,
          leaderUid: invite.invitedByUid,
          leaderCode: invite.invitedByCode,
          leaderName: invite.invitedByName,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        setMembers([
          {
            uid: user.uid,
            userCode: activeProfile.userCode,
            displayName: activeProfile.displayName,
            role,
            joinedAt: nowIso,
            updatedAt: nowIso,
          },
        ]);
        setTeamLoading(false);
        setProfile((prev) =>
          prev
            ? { ...prev, teamId: invite.teamId, teamRole: role }
            : { ...activeProfile, teamId: invite.teamId, teamRole: role },
        );
        void attachUserCasesToTeam(user, invite.teamId).catch((err) => {
          console.warn('[TeamContext] Fälle konnten nach Einladung nicht sofort zugeordnet werden:', err);
        });
      } finally {
        setBusyAction(null);
      }
    },
    [user, profile],
  );

  const declineInvite = useCallback(async (inviteId: string) => {
    setBusyAction(`decline-${inviteId}`);
    try {
      await declineTeamInvite(inviteId);
    } finally {
      setBusyAction(null);
    }
  }, []);

  const renameCurrentTeam = useCallback(
    async (nextName: string) => {
      if (!team || !isLeader) throw new Error('Nur der Teamleader kann das Team umbenennen.');
      setBusyAction('rename-team');
      try {
        const updatedName = await renameTeam(team.id, nextName, team.teamCode);
        setTeam((prev) => (prev ? { ...prev, name: updatedName } : prev));
      } finally {
        setBusyAction(null);
      }
    },
    [team, isLeader],
  );

  const removeMember = useCallback(
    async (memberUid: string) => {
      if (!team || !isLeader) throw new Error('Nur der Teamleader darf Mitglieder entfernen.');
      setBusyAction(`remove-${memberUid}`);
      try {
        await removeTeamMember(team.id, memberUid);
      } finally {
        setBusyAction(null);
      }
    },
    [team, isLeader],
  );

  const transferLeadership = useCallback(
    async (nextLeader: TeamMember) => {
      if (!user || !team || !isLeader) throw new Error('Nur der Teamleader darf die Leitung übertragen.');
      setBusyAction(`transfer-${nextLeader.uid}`);
      try {
        await transferTeamLeadership(team.id, user.uid, nextLeader, team.teamCode);
      } finally {
        setBusyAction(null);
      }
    },
    [user, team, isLeader],
  );

  const leaveCurrentTeam = useCallback(async () => {
    if (!user || !team) return;
    if (isLeader) {
      throw new Error('Als Teamleader übertragen Sie bitte zuerst die Leitung oder lösen Sie das Team auf.');
    }
    setBusyAction('leave-team');
    try {
      const oldTeamId = team.id;
      clearPersistedTeamBackup(user.uid);
      await detachUserCasesFromTeam(user, oldTeamId);
      await leaveTeam(user, oldTeamId);
      setTeam(null);
      setMembers([]);
      setProfile((prev) => (prev ? { ...prev, teamId: '', teamRole: 'none' } : prev));
    } finally {
      setBusyAction(null);
    }
  }, [user, team, isLeader]);

  const dissolveCurrentTeam = useCallback(async () => {
    if (!user || !team || !isLeader) return;
    setBusyAction('dissolve-team');
    try {
      const oldTeamId = team.id;
      clearPersistedTeamBackup(user.uid);
      await detachUserCasesFromTeam(user, oldTeamId);
      await deleteTeamGeminiApiKey(oldTeamId).catch(() => undefined);
      await dissolveTeam(user, oldTeamId, members, outgoingInvites, team.teamCode);
      setTeam(null);
      setTeamApiKey('');
      setMembers([]);
      setOutgoingInvites([]);
      setProfile((prev) => (prev ? { ...prev, teamId: '', teamRole: 'none' } : prev));
    } finally {
      setBusyAction(null);
    }
  }, [user, team, isLeader, members, outgoingInvites]);

  const savePersonalApiKey = useCallback(
    async (rawKey: string) => {
      const clean = normalizeGeminiApiKey(rawKey);
      if (!clean) {
        throw new Error(
          'Bitte geben Sie einen gültigen Gemini API-Schlüssel ein (ohne Leerzeichen, mind. 10 Zeichen).',
        );
      }
      setBusyAction('save-personal-api-key');
      try {
        if (user) {
          await savePersonalGeminiApiKey(user, clean);
        }
        saveLocalPersonalApiKey(clean, user?.uid ?? null);
        setPersonalApiKey(clean);
        syncActiveAiKeyMemory({ activeTeamId, teamApiKey, personalApiKey: clean });
      } finally {
        setBusyAction(null);
      }
    },
    [user, activeTeamId, teamApiKey],
  );

  const removePersonalApiKey = useCallback(async () => {
    setBusyAction('remove-personal-api-key');
    try {
      if (user) {
        await deletePersonalGeminiApiKey(user);
      }
      saveLocalPersonalApiKey('', user?.uid ?? null);
      setPersonalApiKey('');
      syncActiveAiKeyMemory({ activeTeamId, teamApiKey, personalApiKey: '' });
    } finally {
      setBusyAction(null);
    }
  }, [user, activeTeamId, teamApiKey]);

  const saveTeamApiKey = useCallback(
    async (rawKey: string) => {
      if (!user || !team || !isLeader) {
        throw new Error('Nur der Teamleader darf den gemeinsamen Team-API-Schlüssel festlegen.');
      }
      const clean = normalizeGeminiApiKey(rawKey);
      if (!clean) {
        throw new Error(
          'Bitte geben Sie einen gültigen Gemini API-Schlüssel ein (ohne Leerzeichen, mind. 10 Zeichen).',
        );
      }
      setBusyAction('save-team-api-key');
      try {
        await saveTeamGeminiApiKey(team.id, user, clean);
        setTeamApiKey(clean);
        syncActiveAiKeyMemory({ activeTeamId: team.id, teamApiKey: clean, personalApiKey });
      } finally {
        setBusyAction(null);
      }
    },
    [user, team, isLeader, personalApiKey],
  );

  const removeTeamApiKey = useCallback(async () => {
    if (!user || !team || !isLeader) {
      throw new Error('Nur der Teamleader darf den gemeinsamen Team-API-Schlüssel entfernen.');
    }
    setBusyAction('remove-team-api-key');
    try {
      await deleteTeamGeminiApiKey(team.id);
      setTeamApiKey('');
      syncActiveAiKeyMemory({ activeTeamId: team.id, teamApiKey: '', personalApiKey });
    } finally {
      setBusyAction(null);
    }
  }, [user, team, isLeader, personalApiKey]);

  const value = useMemo<TeamContextValue>(
    () => ({
      profile,
      profileLoading,
      teamLoading,
      team,
      members,
      incomingInvites,
      outgoingInvites,
      isLeader,
      activeTeamId,
      teamSyncContext,
      busyAction,
      createNewTeam,
      inviteByCode,
      inviteByCodeWithAutoTeam,
      lookupCode,
      lookupTeamCode,
      joinByTeamCode,
      regenerateTeamCode,
      cancelInvite,
      acceptInvite,
      declineInvite,
      renameCurrentTeam,
      removeMember,
      transferLeadership,
      leaveCurrentTeam,
      dissolveCurrentTeam,
      personalApiKey,
      teamApiKey,
      activeApiKeySource: resolvedApiKey.source,
      savePersonalApiKey,
      removePersonalApiKey,
      saveTeamApiKey,
      removeTeamApiKey,
    }),
    [
      profile,
      profileLoading,
      teamLoading,
      team,
      members,
      incomingInvites,
      outgoingInvites,
      isLeader,
      activeTeamId,
      teamSyncContext,
      busyAction,
      createNewTeam,
      inviteByCode,
      inviteByCodeWithAutoTeam,
      lookupCode,
      lookupTeamCode,
      joinByTeamCode,
      regenerateTeamCode,
      cancelInvite,
      acceptInvite,
      declineInvite,
      renameCurrentTeam,
      removeMember,
      transferLeadership,
      leaveCurrentTeam,
      dissolveCurrentTeam,
      personalApiKey,
      teamApiKey,
      resolvedApiKey.source,
      savePersonalApiKey,
      removePersonalApiKey,
      saveTeamApiKey,
      removeTeamApiKey,
    ],
  );

  return <TeamContext.Provider value={value}>{children}</TeamContext.Provider>;
};

export function useTeam(): TeamContextValue {
  const ctx = useContext(TeamContext);
  if (!ctx) {
    throw new Error('useTeam muss innerhalb von TeamProvider verwendet werden.');
  }
  return ctx;
}
