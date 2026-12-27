import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Crown,
  KeyRound,
  Loader2,
  LogIn,
  Mail,
  Search,
  Send,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useTeam } from '../context/TeamContext';
import { useFirebaseAuth } from '../context/FirebaseAuthContext';
import type { TeamDirectoryEntry, UserDirectoryEntry } from '../types';
import { formatCloudSyncError } from '../services/firebaseSyncService';
import { normalizeTeamCode, normalizeUserCode } from '../utils/teamLogic';
import { TeamWorkspaceView } from './TeamWorkspaceView';

interface TeamManagementPanelProps {
  layout?: 'page' | 'modal';
  onOpenOffice?: () => void;
  onOpenMobile?: () => void;
  onOpenCaseInOffice?: (caseId: string) => void;
}

function readableActionError(err: unknown): string {
  if (err instanceof Error) {
    if (!err.message.startsWith('{') && !err.message.toLowerCase().includes('firebase')) {
      return err.message;
    }
  }
  return formatCloudSyncError(err);
}

export const TeamManagementPanel: React.FC<TeamManagementPanelProps> = ({
  layout = 'page',
  onOpenOffice,
  onOpenMobile,
  onOpenCaseInOffice,
}) => {
  const { user, signInWithGoogle, isSigningIn } = useFirebaseAuth();
  const {
    profile,
    profileLoading,
    teamLoading,
    team,
    members,
    incomingInvites,
    outgoingInvites,
    isLeader,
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
  } = useTeam();

  const [copiedId, setCopiedId] = useState(false);
  const [copiedShareText, setCopiedShareText] = useState(false);
  const [newTeamName, setNewTeamName] = useState('');
  const [autoTeamName, setAutoTeamName] = useState('');
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupResult, setLookupResult] = useState<UserDirectoryEntry | null>(null);
  const [lookupNotFound, setLookupNotFound] = useState<string | null>(null);
  const [joinTeamCodeInput, setJoinTeamCodeInput] = useState('');
  const [joinLookupBusy, setJoinLookupBusy] = useState(false);
  const [joinLookupResult, setJoinLookupResult] = useState<TeamDirectoryEntry | null>(null);
  const [joinLookupNotFound, setJoinLookupNotFound] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [welcomeNotice, setWelcomeNotice] = useState<string | null>(null);

  const prevTeamIdRef = useRef<string | null>(team?.id ?? null);
  const workspaceTopRef = useRef<HTMLDivElement | null>(null);

  // Automatically jump smoothly to the top of the dedicated Team View the moment a team becomes active
  useEffect(() => {
    const prevId = prevTeamIdRef.current;
    const nextId = team?.id ?? null;
    prevTeamIdRef.current = nextId;

    if (!prevId && nextId) {
      if (layout === 'page' && typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        workspaceTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
    if (!nextId) {
      setWelcomeNotice(null);
    }
  }, [team?.id, layout]);

  const handleCopyUserId = async () => {
    if (!profile?.userCode) return;
    try {
      await navigator.clipboard.writeText(profile.userCode);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      setFeedback({ kind: 'error', text: 'Kopieren nicht möglich – bitte ID manuell markieren.' });
    }
  };

  const handleCopyShareMessage = async () => {
    if (!profile?.userCode) return;
    const text = `Meine AbdruckAtelier Benutzer-ID: ${profile.userCode}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedShareText(true);
      setTimeout(() => setCopiedShareText(false), 2200);
    } catch {
      setFeedback({ kind: 'error', text: 'Kopieren nicht möglich – bitte ID manuell teilen.' });
    }
  };

  const handleJoinLookupPreview = async () => {
    setFeedback(null);
    setJoinLookupResult(null);
    setJoinLookupNotFound(null);
    const normalized = normalizeTeamCode(joinTeamCodeInput);
    if (!normalized) {
      setJoinLookupNotFound('Bitte eine gültige Team-ID im Format TM-XXXX-XXXX eingeben.');
      return;
    }
    setJoinTeamCodeInput(normalized);
    setJoinLookupBusy(true);
    try {
      const entry = await lookupTeamCode(normalized);
      if (!entry) {
        setJoinLookupNotFound(`Kein aktives Team mit der Team-ID ${normalized} gefunden.`);
      } else {
        setJoinLookupResult(entry);
      }
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    } finally {
      setJoinLookupBusy(false);
    }
  };

  const handleJoinTeamByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setJoinLookupNotFound(null);
    const normalized = normalizeTeamCode(joinTeamCodeInput);
    if (!normalized) {
      setFeedback({
        kind: 'error',
        text: 'Bitte eine gültige Team-ID im Format TM-XXXX-XXXX eingeben.',
      });
      return;
    }
    try {
      const entry = await joinByTeamCode(normalized);
      setJoinTeamCodeInput('');
      setJoinLookupResult(null);
      setWelcomeNotice(
        `Sie sind dem Team „${entry.teamName}“ über die Team-ID ${entry.teamCode} beigetreten. Alle gemeinsamen Team-Fälle stehen Ihnen jetzt hier zur Verfügung.`,
      );
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  const handleLookupPreview = async () => {
    setFeedback(null);
    setLookupResult(null);
    setLookupNotFound(null);
    const normalized = normalizeUserCode(inviteCodeInput);
    if (!normalized) {
      setLookupNotFound('Bitte eine gültige Benutzer-ID im Format AT-XXXX-XXXX eingeben.');
      return;
    }
    setInviteCodeInput(normalized);
    setLookupBusy(true);
    try {
      const entry = await lookupCode(normalized);
      if (!entry) {
        setLookupNotFound(`Kein Konto mit der Benutzer-ID ${normalized} gefunden.`);
      } else {
        setLookupResult(entry);
      }
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    } finally {
      setLookupBusy(false);
    }
  };

  const handleSendInviteSolo = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setLookupNotFound(null);
    const normalized = normalizeUserCode(inviteCodeInput);
    if (!normalized) {
      setFeedback({
        kind: 'error',
        text: 'Bitte eine gültige Benutzer-ID im Format AT-XXXX-XXXX eingeben.',
      });
      return;
    }
    try {
      const { invite, createdTeam } = await inviteByCodeWithAutoTeam(
        normalized,
        autoTeamName || newTeamName,
      );
      setInviteCodeInput('');
      setLookupResult(null);
      setAutoTeamName('');
      if (createdTeam) {
        setWelcomeNotice(
          `Team „${createdTeam.name}“ wurde gegründet (Team-ID ${createdTeam.teamCode ?? 'wird angezeigt'}) und ${invite.targetName} (${invite.targetCode}) wurde direkt eingeladen.`,
        );
      } else {
        setFeedback({
          kind: 'success',
          text: `Einladung an ${invite.targetName} (${invite.targetCode}) wurde gesendet.`,
        });
      }
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const created = await createNewTeam(newTeamName);
      setNewTeamName('');
      setWelcomeNotice(
        `Ihr Team „${created.name}“ ist jetzt aktiv. Über Ihre Team-ID ${created.teamCode ?? ''} oder gezielte Einladungen können Kolleginnen und Kollegen ab sofort beitreten.`,
      );
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  const isTwoCol = layout === 'page';

  // LOADING ACTIVE TEAM STATE → Avoid flashing solo onboarding while team doc hydrates
  if (user && !team && profile?.teamId && teamLoading) {
    return (
      <div
        ref={workspaceTopRef}
        data-testid="team-workspace-loading"
        className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-[#E2DDD2] bg-white px-6 py-14 text-center"
      >
        <Loader2 className="h-6 w-6 animate-spin text-[#2F4F42]" aria-hidden="true" />
        <div>
          <p className="text-sm font-semibold text-[#1F2421]">Teamansicht wird geöffnet…</p>
          <p className="mt-0.5 text-xs text-[#6B675E]">
            Team-ID, Mitglieder und gemeinsame Fälle werden geladen.
          </p>
        </div>
      </div>
    );
  }

  // ACTIVE TEAM STATE → Dedicated, unmistakable Team Workspace View
  if (user && team) {
    return (
      <div ref={workspaceTopRef} className="space-y-4">
        {feedback && (
          <div
            role="status"
            className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs sm:text-sm ${
              feedback.kind === 'success'
                ? 'border-[#B8D2C5] bg-[#EEF6F1] text-[#1F4A37]'
                : 'border-[#E6C0B8] bg-[#FDF1EE] text-[#8B3224]'
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="shrink-0 opacity-70 hover:opacity-100"
              aria-label="Hinweis schließen"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <TeamWorkspaceView
          layout={layout}
          team={team}
          profile={profile}
          members={members}
          outgoingInvites={outgoingInvites}
          isLeader={isLeader}
          busyAction={busyAction}
          welcomeNotice={welcomeNotice}
          onDismissWelcome={() => setWelcomeNotice(null)}
          onOpenOffice={onOpenOffice}
          onOpenMobile={onOpenMobile}
          onOpenCaseInOffice={onOpenCaseInOffice}
          onRenameTeam={renameCurrentTeam}
          onRotateTeamCode={regenerateTeamCode}
          onLookupUserCode={lookupCode}
          onSendInvite={inviteByCode}
          onCancelInvite={cancelInvite}
          onRemoveMember={removeMember}
          onTransferLeadership={transferLeadership}
          onLeaveTeam={leaveCurrentTeam}
          onDissolveTeam={dissolveCurrentTeam}
          onFeedback={setFeedback}
        />
      </div>
    );
  }

  // NO TEAM YET (or signed out) → Clean Onboarding, Create Team, Join by Team-ID & Incoming Invites
  return (
    <div ref={workspaceTopRef} className="space-y-5">
      {/* Unauthenticated Sign-In Callout Banner */}
      {!user && (
        <section
          data-testid="team-signin-banner"
          className="flex flex-col justify-between gap-4 rounded-2xl border border-[#C6D8CE] bg-[#EFF5F1] p-5 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#2F4F42] text-white">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#1D352B] sm:text-base">
                Mit Google anmelden, um Ihr Team &amp; Ihre Benutzer-ID zu aktivieren
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[#3E584C] sm:text-[13px]">
                Nach der Anmeldung können Sie ein Team gründen, sofort Ihre Teamansicht mit eigener
                Team-ID öffnen oder einem bestehenden Team beitreten. Ohne Team bleiben alle Fälle
                streng privat.
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="team-google-login-btn"
            disabled={isSigningIn}
            onClick={() => void signInWithGoogle()}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#2F4F42] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#233D32] disabled:opacity-60 whitespace-nowrap"
          >
            {isSigningIn ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            )}
            <span>Mit Google anmelden</span>
          </button>
        </section>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs sm:text-sm ${
            feedback.kind === 'success'
              ? 'border-[#B8D2C5] bg-[#EEF6F1] text-[#1F4A37]'
              : 'border-[#E6C0B8] bg-[#FDF1EE] text-[#8B3224]'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="shrink-0 opacity-70 hover:opacity-100"
            aria-label="Hinweis schließen"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Main Responsive Grid */}
      <div className={isTwoCol ? 'grid grid-cols-1 gap-6 lg:grid-cols-12' : 'space-y-5'}>
        {/* LEFT COLUMN: Personal User-ID + Join by Team-ID + Incoming Invites */}
        <div className={isTwoCol ? 'space-y-5 lg:col-span-5' : 'space-y-5'}>
          {/* 1. Unique User-ID Card */}
          <section
            data-testid="team-user-id-card"
            className="rounded-2xl border border-[#E2DDD2] bg-white p-5"
          >
            <p className="text-xs font-medium text-[#6B675E]">Ihre persönliche Benutzer-ID</p>

            <div className="mt-2">
              {!user ? (
                <p
                  data-testid="user-unique-code"
                  className="font-mono text-2xl font-semibold tracking-wider text-[#9A958A] tabular-nums"
                >
                  AT-XXXX-XXXX
                </p>
              ) : profileLoading && !profile ? (
                <span className="inline-flex items-center gap-2 text-sm text-[#6B675E]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Benutzer-ID wird erstellt…
                </span>
              ) : (
                <p
                  data-testid="user-unique-code"
                  className="font-mono text-2xl font-semibold tracking-wider text-[#1F2421] tabular-nums"
                >
                  {profile?.userCode || '—'}
                </p>
              )}

              {user && (
                <p className="mt-1 text-xs text-[#6B675E]">
                  {profile?.displayName}
                  {profile?.email ? ` · ${profile.email}` : ''}
                </p>
              )}
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!user || !profile?.userCode}
                onClick={() => void handleCopyUserId()}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#D8D3C8] bg-[#FAF8F4] px-3.5 py-2 text-xs font-medium text-[#2F4F42] transition-colors hover:bg-[#EFEBE2] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
              >
                {copiedId ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#2D6A4F]" />
                    <span>ID kopiert</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>ID kopieren</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={!user || !profile?.userCode}
                onClick={() => void handleCopyShareMessage()}
                className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#D8D3C8] bg-white px-3.5 py-2 text-xs font-medium text-[#46443E] transition-colors hover:bg-[#F5F2EB] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
              >
                {copiedShareText ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#2D6A4F]" />
                    <span>Text kopiert</span>
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" />
                    <span>Zum Teilen kopieren</span>
                  </>
                )}
              </button>
            </div>

            <div className="mt-4 flex items-start gap-2.5 border-t border-[#EFECE4] pt-3.5 text-xs leading-relaxed text-[#4C5450]">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#2F4F42]" />
              <span>
                <strong className="text-[#1F2421]">Streng privat:</strong> Ohne Team sehen
                ausschließlich Sie Ihre eigenen Fälle. Teilen Sie Ihre ID nur mit Ihrem Teamleader.
              </span>
            </div>
          </section>

          {/* 2. Join Team by Team-ID Card */}
          <section
            data-testid="team-join-by-id-card"
            className="rounded-2xl border border-[#E2DDD2] bg-white p-5"
          >
            <div className="flex items-center gap-2">
              <KeyRound className="h-4.5 w-4.5 text-[#2F4F42]" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-[#1F2421] sm:text-base">
                Team per Team-ID beitreten
              </h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#6B675E]">
              Haben Sie eine Team-ID (z. B. <span className="font-mono">TM-7K3M-92QX</span>) von
              Ihrem Teamleader erhalten? Geben Sie diese hier ein, um sofort in die Teamansicht zu
              wechseln.
            </p>

            <form onSubmit={handleJoinTeamByCode} className="mt-3.5 space-y-2.5">
              <div>
                <label
                  htmlFor="team-join-code-input"
                  className="block text-xs font-medium text-[#4A4842]"
                >
                  Team-ID eingeben
                </label>
                <input
                  id="team-join-code-input"
                  data-testid="team-join-code-input"
                  type="text"
                  disabled={!user || Boolean(busyAction)}
                  value={joinTeamCodeInput}
                  onChange={(e) => {
                    setJoinTeamCodeInput(e.target.value.toUpperCase());
                    setJoinLookupResult(null);
                    setJoinLookupNotFound(null);
                  }}
                  onBlur={() => {
                    const normalized = normalizeTeamCode(joinTeamCodeInput);
                    if (normalized) setJoinTeamCodeInput(normalized);
                  }}
                  maxLength={14}
                  placeholder="TM-XXXX-XXXX"
                  className="mt-1 w-full rounded-xl border border-[#DCD7CD] bg-[#FAF8F4] px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider text-[#1F2421] placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder:text-[#9A958A] focus:border-[#2F4F42] focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="team-join-lookup-btn"
                  disabled={
                    !user ||
                    joinLookupBusy ||
                    Boolean(busyAction) ||
                    joinTeamCodeInput.trim().length < 8
                  }
                  onClick={() => void handleJoinLookupPreview()}
                  className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#D8D3C8] bg-[#FAF8F4] px-3.5 py-2 text-xs font-medium text-[#3D4340] transition-colors hover:bg-[#EFEBE2] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  {joinLookupBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Search className="h-3.5 w-3.5" />
                  )}
                  <span>Team prüfen</span>
                </button>

                <button
                  type="submit"
                  data-testid="team-join-submit-btn"
                  disabled={!user || Boolean(busyAction) || !normalizeTeamCode(joinTeamCodeInput)}
                  className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#2F4F42] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#233D32] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  {busyAction === 'join-team-code' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <LogIn className="h-3.5 w-3.5" />
                  )}
                  <span>Team beitreten</span>
                </button>
              </div>

              {joinLookupResult && (
                <div className="flex items-center gap-2 rounded-xl border border-[#C6DCCE] bg-[#EEF6F1] px-3.5 py-2.5 text-xs text-[#1F4A37]">
                  <UserCheck className="h-4 w-4 shrink-0" />
                  <span>
                    Team gefunden: <strong>{joinLookupResult.teamName}</strong>{' '}
                    <span className="font-mono">({joinLookupResult.teamCode})</span> – bereit zum
                    Beitritt.
                  </span>
                </div>
              )}
              {joinLookupNotFound && (
                <p className="text-xs text-[#8B3224]">{joinLookupNotFound}</p>
              )}
            </form>
          </section>

          {/* 3. Incoming Invites Card */}
          <section
            data-testid="team-incoming-invites-card"
            className={`rounded-2xl border p-5 ${
              incomingInvites.length > 0
                ? 'border-[#BBD2C5] bg-[#F2F7F4]'
                : 'border-[#E2DDD2] bg-white'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-[#2F4F42]" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-[#1F2421]">
                  Eingehende Team-Einladungen
                </h2>
              </div>
              <span className="font-mono text-xs text-[#6B675E] tabular-nums">
                {incomingInvites.length}
              </span>
            </div>

            {incomingInvites.length === 0 ? (
              <p className="mt-2.5 text-xs leading-relaxed text-[#6B675E]">
                Aktuell liegen keine offenen Einladungen vor. Sobald ein Teamleader Sie über Ihre
                Benutzer-ID einlädt, können Sie hier direkt beitreten.
              </p>
            ) : (
              <div className="mt-3.5 space-y-2.5">
                {incomingInvites.map((inv) => {
                  const isAccepting = busyAction === `accept-${inv.id}`;
                  const isDeclining = busyAction === `decline-${inv.id}`;
                  return (
                    <div
                      key={inv.id}
                      className="rounded-xl border border-[#D4E3DA] bg-white p-3.5"
                    >
                      <p className="text-sm font-semibold text-[#1F2421]">{inv.teamName}</p>
                      <p className="mt-0.5 text-xs text-[#6B675E]">
                        Eingeladen von {inv.invitedByName}{' '}
                        <span className="font-mono text-[11px]">({inv.invitedByCode})</span>
                      </p>
                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={Boolean(busyAction)}
                          onClick={async () => {
                            setFeedback(null);
                            try {
                              await acceptInvite(inv);
                              setWelcomeNotice(
                                `Sie sind dem Team „${inv.teamName}“ beigetreten. Alle gemeinsamen Team-Fälle werden jetzt hier synchronisiert.`,
                              );
                            } catch (err) {
                              setFeedback({ kind: 'error', text: readableActionError(err) });
                            }
                          }}
                          className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#2F4F42] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#233D32] disabled:opacity-50"
                        >
                          {isAccepting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>Beitreten</span>
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(busyAction)}
                          onClick={async () => {
                            setFeedback(null);
                            try {
                              await declineInvite(inv.id);
                              setFeedback({ kind: 'success', text: 'Einladung abgelehnt.' });
                            } catch (err) {
                              setFeedback({ kind: 'error', text: readableActionError(err) });
                            }
                          }}
                          className="inline-flex min-h-[38px] items-center justify-center rounded-xl border border-[#DCD7CD] px-3.5 py-2 text-xs font-medium text-[#5A615E] transition-colors hover:bg-[#F5F2EB] disabled:opacity-50"
                        >
                          {isDeclining ? 'Ablehnen…' : 'Ablehnen'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN: Primary Create Team CTA (jumps immediately to Team View!) + Quick Direct Invite */}
        <div className={isTwoCol ? 'space-y-5 lg:col-span-7' : 'space-y-5'}>
          {/* 4. Create Team & Open Team Workspace (Primary Action) */}
          <section
            data-testid="team-create-card"
            className="rounded-2xl border border-[#C6D8CE] bg-white p-6"
          >
            <div className="flex items-center gap-2">
              <Crown className="h-5 w-5 text-[#2F4F42]" aria-hidden="true" />
              <h2 className="text-base font-semibold text-[#1F2421] sm:text-lg">
                Eigenes Team gründen (Teamleader)
              </h2>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[#5C5850] sm:text-sm">
              Gründen Sie ein Team für Ihr Bestattungshaus oder Ihre Filiale. Sobald das Team
              erstellt ist, wechseln Sie automatisch in Ihre übersichtliche{' '}
              <strong className="text-[#1F2421]">Teamansicht</strong> mit eigener Team-ID,
              gemeinsamer Fallübersicht und Mitgliederverwaltung.
            </p>

            <form onSubmit={handleCreateTeam} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
              <label htmlFor="create-team-name-input" className="sr-only">
                Name Ihres Teams
              </label>
              <input
                id="create-team-name-input"
                type="text"
                data-testid="create-team-name-input"
                disabled={!user || Boolean(busyAction)}
                value={newTeamName}
                onChange={(e) => setNewTeamName(e.target.value)}
                maxLength={80}
                placeholder="z. B. Bestattungshaus Muster"
                className="flex-1 rounded-xl border border-[#DCD7CD] bg-[#FAF8F4] px-3.5 py-2.5 text-sm text-[#1F2421] placeholder:text-[#9A958A] focus:border-[#2F4F42] focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
              <button
                type="submit"
                data-testid="create-team-submit-btn"
                disabled={!user || Boolean(busyAction) || newTeamName.trim().length < 2}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#2F4F42] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#233D32] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap sm:text-sm"
              >
                {busyAction === 'create-team' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Users className="h-4 w-4" />
                )}
                <span>Team gründen &amp; öffnen</span>
              </button>
            </form>
          </section>

          {/* 5. Direct Invite by User-ID (Auto-creates Team & jumps to Team Workspace) */}
          <section
            data-testid="team-invite-card"
            className="rounded-2xl border border-[#E2DDD2] bg-white p-5"
          >
            <div className="flex items-center gap-2">
              <UserPlus className="h-4.5 w-4.5 text-[#2F4F42]" aria-hidden="true" />
              <h2 className="text-base font-semibold text-[#1F2421]">
                Direkt per Benutzer-ID einladen
              </h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#6B675E]">
              Sie können auch direkt die Benutzer-ID einer Kollegin oder eines Kollegen eingeben.
              Ihr Team wird automatisch gegründet und Sie landen direkt in der Teamansicht.
            </p>

            <form onSubmit={handleSendInviteSolo} className="mt-4 space-y-3">
              <div>
                <label
                  htmlFor="auto-team-name-input"
                  className="block text-xs font-medium text-[#4A4842]"
                >
                  Teamname (optional)
                </label>
                <input
                  id="auto-team-name-input"
                  type="text"
                  disabled={!user || Boolean(busyAction)}
                  value={autoTeamName}
                  onChange={(e) => setAutoTeamName(e.target.value)}
                  maxLength={80}
                  placeholder="z. B. Bestattungshaus Muster – Team Nord"
                  className="mt-1 w-full rounded-xl border border-[#DCD7CD] bg-[#FAF8F4] px-3.5 py-2.5 text-sm text-[#1F2421] placeholder:text-[#9A958A] focus:border-[#2F4F42] focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="team-invite-code-input"
                  className="block text-xs font-medium text-[#4A4842]"
                >
                  Benutzer-ID der Kollegin / des Kollegen
                </label>
                <div className="mt-1 flex flex-col gap-2 sm:flex-row">
                  <div className="relative flex-1">
                    <input
                      id="team-invite-code-input"
                      data-testid="team-invite-code-input"
                      type="text"
                      disabled={!user || Boolean(busyAction)}
                      value={inviteCodeInput}
                      onChange={(e) => {
                        setInviteCodeInput(e.target.value.toUpperCase());
                        setLookupResult(null);
                        setLookupNotFound(null);
                      }}
                      onBlur={() => {
                        const normalized = normalizeUserCode(inviteCodeInput);
                        if (normalized) setInviteCodeInput(normalized);
                      }}
                      maxLength={14}
                      placeholder="AT-XXXX-XXXX"
                      className="w-full rounded-xl border border-[#DCD7CD] bg-[#FAF8F4] px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider text-[#1F2421] placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder:text-[#9A958A] focus:border-[#2F4F42] focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                    />
                  </div>

                  <button
                    type="button"
                    data-testid="team-lookup-id-btn"
                    disabled={
                      !user ||
                      lookupBusy ||
                      Boolean(busyAction) ||
                      inviteCodeInput.trim().length < 8
                    }
                    onClick={() => void handleLookupPreview()}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#D8D3C8] bg-[#FAF8F4] px-3.5 py-2 text-xs font-medium text-[#3D4340] transition-colors hover:bg-[#EFEBE2] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                  >
                    {lookupBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Search className="h-3.5 w-3.5" />
                    )}
                    <span>ID prüfen</span>
                  </button>

                  <button
                    type="submit"
                    data-testid="team-send-invite-btn"
                    disabled={!user || Boolean(busyAction) || !normalizeUserCode(inviteCodeInput)}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#2F4F42] bg-white px-4 py-2 text-xs font-semibold text-[#2F4F42] transition-colors hover:bg-[#EDF3F0] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                  >
                    {busyAction === 'invite' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <UserPlus className="h-3.5 w-3.5" />
                    )}
                    <span>Einladung senden</span>
                  </button>
                </div>
              </div>

              {lookupResult && (
                <div className="flex items-center gap-2 rounded-xl border border-[#C6DCCE] bg-[#EEF6F1] px-3.5 py-2.5 text-xs text-[#1F4A37]">
                  <UserCheck className="h-4 w-4 shrink-0" />
                  <span>
                    Gefunden: <strong>{lookupResult.displayName}</strong>{' '}
                    <span className="font-mono">({lookupResult.userCode})</span> – bereit zum
                    Einladen.
                  </span>
                </div>
              )}
              {lookupNotFound && <p className="text-xs text-[#8B3224]">{lookupNotFound}</p>}
            </form>
          </section>
        </div>
      </div>
    </div>
  );
};
