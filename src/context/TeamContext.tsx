import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useFirebaseAuth } from './FirebaseAuthContext';
import type { TeamInfo, TeamInvite, TeamMember, UserDirectoryEntry, UserProfile } from '../types';
import {
  acceptTeamInvite,
  cancelTeamInvite,
  createTeam,
  declineTeamInvite,
  dissolveTeam,
  ensureUserProfile,
  inviteUserByCode,
  leaveTeam,
  lookupUserByCode,
  removeTeamMember,
  renameTeam,
  subscribeIncomingTeamInvites,
  subscribeOutgoingTeamInvites,
  subscribeTeamDetails,
  subscribeUserProfile,
  syncOwnProfileTeamPointer,
  transferTeamLeadership,
} from '../services/teamService';
import {
  attachUserCasesToTeam,
  detachUserCasesFromTeam,
  type TeamSyncContext,
} from '../services/firebaseSyncService';
import { isTeamLeaderRole } from '../utils/teamLogic';

interface TeamContextValue {
  profile: UserProfile | null;
  profileLoading: boolean;
  team: TeamInfo | null;
  members: TeamMember[];
  incomingInvites: TeamInvite[];
  outgoingInvites: TeamInvite[];
  isLeader: boolean;
  activeTeamId: string | undefined;
  teamSyncContext: TeamSyncContext | undefined;
  busyAction: string | null;
  createNewTeam: (teamName: string) => Promise<void>;
  inviteByCode: (rawCode: string) => Promise<TeamInvite>;
  lookupCode: (rawCode: string) => Promise<UserDirectoryEntry | null>;
  cancelInvite: (inviteId: string) => Promise<void>;
  acceptInvite: (invite: TeamInvite) => Promise<void>;
  declineInvite: (inviteId: string) => Promise<void>;
  renameCurrentTeam: (nextName: string) => Promise<void>;
  removeMember: (memberUid: string) => Promise<void>;
  transferLeadership: (nextLeader: TeamMember) => Promise<void>;
  leaveCurrentTeam: () => Promise<void>;
  dissolveCurrentTeam: () => Promise<void>;
}

const TeamContext = createContext<TeamContextValue | null>(null);

export const TeamProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useFirebaseAuth();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [team, setTeam] = useState<TeamInfo | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [incomingInvites, setIncomingInvites] = useState<TeamInvite[]>([]);
  const [outgoingInvites, setOutgoingInvites] = useState<TeamInvite[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const reconcilingLossRef = useRef<string | null>(null);

  // 1. Provision & live-subscribe to user's own profile (unique User-ID) + incoming invites
  useEffect(() => {
    if (!user) {
      setProfile(null);
      setTeam(null);
      setMembers([]);
      setIncomingInvites([]);
      setOutgoingInvites([]);
      setProfileLoading(false);
      reconcilingLossRef.current = null;
      return;
    }

    let cancelled = false;
    setProfileLoading(true);

    ensureUserProfile(user)
      .then((initialProfile) => {
        if (!cancelled) {
          setProfile(initialProfile);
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
        setProfile(next);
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
      return;
    }

    let cancelled = false;
    reconcilingLossRef.current = null;

    const unsubDetails = subscribeTeamDetails(
      profileTeamId,
      user.uid,
      (nextTeam) => {
        if (!cancelled) setTeam(nextTeam);
      },
      (nextMembers) => {
        if (!cancelled) setMembers(nextMembers);
      },
      () => {
        if (cancelled) return;
        if (reconcilingLossRef.current === profileTeamId) return;
        reconcilingLossRef.current = profileTeamId;
        setTeam(null);
        setMembers([]);
        setOutgoingInvites([]);
        // Automatically detach own cases & clear stale team pointer after removal/dissolution
        void detachUserCasesFromTeam(user, profileTeamId).catch(() => undefined);
        void syncOwnProfileTeamPointer(user.uid, '', 'none');
      },
    );

    return () => {
      cancelled = true;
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

  const activeTeamId = useMemo(() => {
    if (!profileTeamId || !team || team.id !== profileTeamId) return undefined;
    return team.id;
  }, [profileTeamId, team]);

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
        setTeam(created);
        setProfile((prev) => (prev ? { ...prev, teamId: created.id, teamRole: 'leader' } : prev));
        // Attach existing personal cloud cases so teammates can see them once invited
        await attachUserCasesToTeam(user, created.id);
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

  const lookupCode = useCallback(async (rawCode: string) => {
    return lookupUserByCode(rawCode);
  }, []);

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
      if (!user || !profile) throw new Error('Bitte zuerst anmelden.');
      setBusyAction(`accept-${invite.id}`);
      try {
        await acceptTeamInvite(user, profile, invite);
        setProfile((prev) => (prev ? { ...prev, teamId: invite.teamId, teamRole: 'member' } : prev));
        await attachUserCasesToTeam(user, invite.teamId);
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
        const updatedName = await renameTeam(team.id, nextName);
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
        await transferTeamLeadership(team.id, user.uid, nextLeader);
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
      await detachUserCasesFromTeam(user, oldTeamId);
      await dissolveTeam(user, oldTeamId, members, outgoingInvites);
      setTeam(null);
      setMembers([]);
      setOutgoingInvites([]);
      setProfile((prev) => (prev ? { ...prev, teamId: '', teamRole: 'none' } : prev));
    } finally {
      setBusyAction(null);
    }
  }, [user, team, isLeader, members, outgoingInvites]);

  const value = useMemo<TeamContextValue>(
    () => ({
      profile,
      profileLoading,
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
      lookupCode,
      cancelInvite,
      acceptInvite,
      declineInvite,
      renameCurrentTeam,
      removeMember,
      transferLeadership,
      leaveCurrentTeam,
      dissolveCurrentTeam,
    }),
    [
      profile,
      profileLoading,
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
      lookupCode,
      cancelInvite,
      acceptInvite,
      declineInvite,
      renameCurrentTeam,
      removeMember,
      transferLeadership,
      leaveCurrentTeam,
      dissolveCurrentTeam,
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
