import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Crown,
  FolderOpen,
  KeyRound,
  Loader2,
  LogOut,
  Monitor,
  Pencil,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type {
  CaseItem,
  TeamInfo,
  TeamInvite,
  TeamMember,
  UserDirectoryEntry,
  UserProfile,
} from '../types';
import { useFirebaseAuth } from '../context/FirebaseAuthContext';
import {
  fetchCloudCasesOnce,
  formatCloudSyncError,
  subscribeCloudCases,
} from '../services/firebaseSyncService';
import { formatGermanDate } from '../utils/caseLogic';
import { normalizeUserCode } from '../utils/teamLogic';
import {
  buildTeamShareInviteText,
  computeTeamCaseStats,
  filterTeamCases,
  formatTeamCaseStatus,
  type TeamCaseFilter,
} from '../utils/teamWorkspaceLogic';
import { AiApiKeyCard } from './AiApiKeyCard';

type WorkspaceTab = 'cases' | 'members' | 'settings';

export interface TeamWorkspaceViewProps {
  layout?: 'page' | 'modal';
  team: TeamInfo;
  profile: UserProfile | null;
  members: TeamMember[];
  outgoingInvites: TeamInvite[];
  isLeader: boolean;
  busyAction: string | null;
  welcomeNotice?: string | null;
  onDismissWelcome?: () => void;
  onOpenOffice?: () => void;
  onOpenMobile?: () => void;
  onOpenCaseInOffice?: (caseId: string) => void;
  onRenameTeam: (nextName: string) => Promise<void>;
  onRotateTeamCode: () => Promise<string>;
  onLookupUserCode: (code: string) => Promise<UserDirectoryEntry | null>;
  onSendInvite: (code: string) => Promise<TeamInvite>;
  onCancelInvite: (inviteId: string) => Promise<void>;
  onRemoveMember: (memberUid: string) => Promise<void>;
  onTransferLeadership: (member: TeamMember) => Promise<void>;
  onLeaveTeam: () => Promise<void>;
  onDissolveTeam: () => Promise<void>;
  onFeedback: (fb: { kind: 'success' | 'error'; text: string } | null) => void;
}

function readableError(err: unknown): string {
  if (err instanceof Error) {
    if (!err.message.startsWith('{') && !err.message.toLowerCase().includes('firebase')) {
      return err.message;
    }
  }
  return formatCloudSyncError(err);
}

export const TeamWorkspaceView: React.FC<TeamWorkspaceViewProps> = ({
  layout = 'page',
  team,
  profile,
  members,
  outgoingInvites,
  isLeader,
  busyAction,
  welcomeNotice,
  onDismissWelcome,
  onOpenOffice,
  onOpenMobile,
  onOpenCaseInOffice,
  onRenameTeam,
  onRotateTeamCode,
  onLookupUserCode,
  onSendInvite,
  onCancelInvite,
  onRemoveMember,
  onTransferLeadership,
  onLeaveTeam,
  onDissolveTeam,
  onFeedback,
}) => {
  const { user } = useFirebaseAuth();

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('cases');

  // Live team cases from Firestore
  const [teamCases, setTeamCases] = useState<CaseItem[]>([]);
  const [casesLoading, setCasesLoading] = useState<boolean>(true);
  const [casesError, setCasesError] = useState<string | null>(null);
  const [refreshingCases, setRefreshingCases] = useState(false);
  const [caseSearch, setCaseSearch] = useState('');
  const [caseFilter, setCaseFilter] = useState<TeamCaseFilter>('alle');

  // Team-ID & Personal-ID copy states
  const [copiedTeamCode, setCopiedTeamCode] = useState(false);
  const [copiedShareInvite, setCopiedShareInvite] = useState(false);
  const [copiedUserCode, setCopiedUserCode] = useState(false);

  // Rename & Rotate Team-ID states
  const [editingName, setEditingName] = useState(false);
  const [renameDraft, setRenameDraft] = useState(team.name);
  const [confirmRotateCode, setConfirmRotateCode] = useState(false);

  // Member Invite states
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupResult, setLookupResult] = useState<UserDirectoryEntry | null>(null);
  const [lookupNotFound, setLookupNotFound] = useState<string | null>(null);

  // Inline safety confirmations
  const [confirmRemoveUid, setConfirmRemoveUid] = useState<string | null>(null);
  const [confirmTransferUid, setConfirmTransferUid] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDissolve, setConfirmDissolve] = useState(false);

  useEffect(() => {
    setRenameDraft(team.name);
    setEditingName(false);
  }, [team.name]);

  // Live Firestore subscription for team cases
  useEffect(() => {
    if (!user || !team.id) {
      setTeamCases([]);
      setCasesLoading(false);
      return;
    }

    let cancelled = false;
    setCasesLoading(true);
    setCasesError(null);

    const unsub = subscribeCloudCases(
      user,
      (cloudCases) => {
        if (cancelled) return;
        setTeamCases(cloudCases);
        setCasesLoading(false);
        setCasesError(null);
      },
      (err) => {
        if (cancelled) return;
        setCasesLoading(false);
        setCasesError(formatCloudSyncError(err));
      },
      team.id,
    );

    return () => {
      cancelled = true;
      unsub();
    };
  }, [user, team.id]);

  const handleManualRefreshCases = useCallback(async () => {
    if (!user || !team.id) return;
    setRefreshingCases(true);
    setCasesError(null);
    try {
      const fresh = await fetchCloudCasesOnce(user, team.id);
      setTeamCases(fresh);
    } catch (err) {
      setCasesError(formatCloudSyncError(err));
    } finally {
      setRefreshingCases(false);
    }
  }, [user, team.id]);

  const caseStats = useMemo(() => computeTeamCaseStats(teamCases), [teamCases]);
  const visibleCases = useMemo(
    () => filterTeamCases(teamCases, caseSearch, caseFilter),
    [teamCases, caseSearch, caseFilter],
  );

  const handleCopyTeamCode = async () => {
    if (!team.teamCode) return;
    try {
      await navigator.clipboard.writeText(team.teamCode);
      setCopiedTeamCode(true);
      setTimeout(() => setCopiedTeamCode(false), 2000);
    } catch {
      onFeedback({ kind: 'error', text: 'Kopieren nicht möglich – bitte Team-ID manuell markieren.' });
    }
  };

  const handleCopyShareInviteText = async () => {
    if (!team.teamCode) return;
    try {
      await navigator.clipboard.writeText(buildTeamShareInviteText(team.name, team.teamCode));
      setCopiedShareInvite(true);
      setTimeout(() => setCopiedShareInvite(false), 2200);
    } catch {
      onFeedback({ kind: 'error', text: 'Kopieren nicht möglich – bitte Team-ID manuell teilen.' });
    }
  };

  const handleCopyUserId = async () => {
    if (!profile?.userCode) return;
    try {
      await navigator.clipboard.writeText(profile.userCode);
      setCopiedUserCode(true);
      setTimeout(() => setCopiedUserCode(false), 2000);
    } catch {
      onFeedback({ kind: 'error', text: 'Kopieren nicht möglich – bitte Benutzer-ID manuell markieren.' });
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    onFeedback(null);
    try {
      await onRenameTeam(renameDraft);
      setEditingName(false);
      onFeedback({ kind: 'success', text: 'Der Teamname wurde aktualisiert.' });
    } catch (err) {
      onFeedback({ kind: 'error', text: readableError(err) });
    }
  };

  const handleRotateCodeConfirm = async () => {
    onFeedback(null);
    try {
      const nextCode = await onRotateTeamCode();
      setConfirmRotateCode(false);
      onFeedback({
        kind: 'success',
        text: `Neue Team-ID ${nextCode} wurde erstellt. Die vorherige Team-ID ist ab sofort ungültig.`,
      });
    } catch (err) {
      onFeedback({ kind: 'error', text: readableError(err) });
    }
  };

  const handleLookupUser = async () => {
    onFeedback(null);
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
      const entry = await onLookupUserCode(normalized);
      if (!entry) {
        setLookupNotFound(`Kein Konto mit der Benutzer-ID ${normalized} gefunden.`);
      } else {
        setLookupResult(entry);
      }
    } catch (err) {
      onFeedback({ kind: 'error', text: readableError(err) });
    } finally {
      setLookupBusy(false);
    }
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    onFeedback(null);
    setLookupNotFound(null);
    const normalized = normalizeUserCode(inviteCodeInput);
    if (!normalized) {
      onFeedback({
        kind: 'error',
        text: 'Bitte eine gültige Benutzer-ID im Format AT-XXXX-XXXX eingeben.',
      });
      return;
    }
    try {
      const invite = await onSendInvite(normalized);
      setInviteCodeInput('');
      setLookupResult(null);
      onFeedback({
        kind: 'success',
        text: `Einladung an ${invite.targetName} (${invite.targetCode}) wurde gesendet.`,
      });
    } catch (err) {
      onFeedback({ kind: 'error', text: readableError(err) });
    }
  };

  const handleOpenCase = (caseId: string) => {
    if (onOpenCaseInOffice) {
      onOpenCaseInOffice(caseId);
    } else if (onOpenOffice) {
      onOpenOffice();
    }
  };

  const isWide = layout === 'page';

  return (
    <div data-testid="team-active-workspace" className="space-y-6">
      {/* Calm Welcome Confirmation right after creating or joining a team */}
      {welcomeNotice && (
        <div
          data-testid="team-created-welcome-banner"
          role="status"
          className="flex items-start justify-between gap-3 rounded-2xl border border-[#B8D2C5] bg-[#EAF4EE] px-5 py-4 text-sm text-[#1D4332]"
        >
          <div className="flex items-start gap-3">
            <Check className="mt-0.5 h-5 w-5 shrink-0 text-[#235A40]" aria-hidden="true" />
            <div>
              <p className="font-semibold text-[#163628]">Willkommen in Ihrer Teamansicht</p>
              <p className="mt-0.5 text-xs leading-relaxed text-[#2A5440] sm:text-[13px]">
                {welcomeNotice}
              </p>
            </div>
          </div>
          {onDismissWelcome && (
            <button
              type="button"
              onClick={onDismissWelcome}
              className="rounded-lg p-1 text-[#2A5440] transition-colors hover:bg-[#DCECE3]"
              aria-label="Willkommenshinweis schließen"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {/* DEDICATED TEAM WORKSPACE HERO — visually distinct architectural sage banner */}
      <section className="rounded-2xl border border-[#1E352B] bg-[#243E33] p-5 text-white shadow-sm sm:p-7">
        <div className={isWide ? 'grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-center' : 'space-y-5'}>
          {/* Left 7 cols: Team Identity, Role & Direct Workspace Actions */}
          <div className={isWide ? 'lg:col-span-7' : ''}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#BFD3C8]">
              <span>Teamansicht</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 font-medium text-white">
                {isLeader && <Crown className="h-3.5 w-3.5 text-[#E5C989]" aria-hidden="true" />}
                <span>{isLeader ? 'Teamleader' : 'Teammitglied'}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {members.length} {members.length === 1 ? 'Mitglied' : 'Mitglieder'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {caseStats.total} {caseStats.total === 1 ? 'Team-Fall' : 'Team-Fälle'}
              </span>
            </div>

            {/* Team Title + Inline Rename */}
            <div className="mt-2.5">
              {editingName ? (
                <form onSubmit={handleRenameSubmit} className="flex flex-wrap items-center gap-2">
                  <label htmlFor="workspace-rename-team" className="sr-only">
                    Teamname bearbeiten
                  </label>
                  <input
                    id="workspace-rename-team"
                    type="text"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    maxLength={80}
                    autoFocus
                    className="w-full max-w-sm rounded-xl border border-[#7DA391] bg-[#1B3027] px-3.5 py-2 text-base font-medium text-white placeholder:text-[#98B4A6] focus:border-white focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={Boolean(busyAction) || renameDraft.trim().length < 2}
                    className="min-h-[40px] rounded-xl bg-white px-4 py-2 text-xs font-semibold text-[#1F362C] transition-colors hover:bg-[#EDF3EF] disabled:opacity-50 whitespace-nowrap"
                  >
                    Speichern
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingName(false);
                      setRenameDraft(team.name);
                    }}
                    className="min-h-[40px] rounded-xl border border-white/25 px-3.5 py-2 text-xs font-medium text-[#D6E4DC] transition-colors hover:bg-white/10 whitespace-nowrap"
                  >
                    Abbrechen
                  </button>
                </form>
              ) : (
                <div className="flex items-center gap-2.5">
                  <h1
                    data-testid="active-team-name"
                    className="text-balance text-2xl font-semibold tracking-tight text-white sm:text-3xl"
                  >
                    {team.name}
                  </h1>
                  {isLeader && (
                    <button
                      type="button"
                      onClick={() => {
                        setRenameDraft(team.name);
                        setEditingName(true);
                      }}
                      className="rounded-lg p-1.5 text-[#BFD3C8] transition-colors hover:bg-white/10 hover:text-white"
                      title="Team umbenennen"
                      aria-label="Team umbenennen"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                  )}
                </div>
              )}
            </div>

            <p className="mt-2 max-w-xl text-xs leading-relaxed text-[#CFE0D6] sm:text-sm">
              Alle Fälle Ihres Teams werden hier zentral synchronisiert. Geben Sie die Team-ID an
              Kolleginnen und Kollegen weiter oder laden Sie neue Mitglieder direkt ein.
            </p>

            {/* Primary Workspace Actions */}
            {(onOpenOffice || onOpenMobile) && (
              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                {onOpenOffice && (
                  <button
                    type="button"
                    data-testid="team-workspace-open-office-btn"
                    onClick={onOpenOffice}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-white px-4 py-2 text-xs font-semibold text-[#1D352B] transition-colors hover:bg-[#EDF3EF] whitespace-nowrap shrink-0 sm:text-sm"
                  >
                    <Monitor className="h-4 w-4" aria-hidden="true" />
                    <span>Im Büro arbeiten</span>
                  </button>
                )}
                {onOpenMobile && (
                  <button
                    type="button"
                    data-testid="team-workspace-open-mobile-btn"
                    onClick={onOpenMobile}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-white/25 bg-white/10 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-white/18 whitespace-nowrap shrink-0 sm:text-sm"
                  >
                    <Smartphone className="h-4 w-4" aria-hidden="true" />
                    <span>Außenteam öffnen</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Right 5 cols: Prominent Team-ID Display & Share Controls */}
          <div className={isWide ? 'lg:col-span-5' : ''}>
            <div
              data-testid="active-team-code-box"
              className="rounded-xl border border-white/15 bg-[#1B3128] p-4 sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#C2D6CB]">
                  <KeyRound className="h-3.5 w-3.5 text-[#E5C989]" aria-hidden="true" />
                  <span>Ihre Team-ID</span>
                </span>
                {isLeader && !confirmRotateCode && (
                  <button
                    type="button"
                    data-testid="rotate-team-code-btn"
                    disabled={Boolean(busyAction)}
                    onClick={() => setConfirmRotateCode(true)}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#C2D6CB] transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50 whitespace-nowrap"
                    title="Neue Team-ID erzeugen"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    <span>Neue ID</span>
                  </button>
                )}
              </div>

              <p
                data-testid="active-team-code-value"
                className="mt-2 select-all font-mono text-2xl font-semibold tracking-widest text-white tabular-nums sm:text-[28px]"
              >
                {team.teamCode || 'Wird erzeugt…'}
              </p>

              <p className="mt-1.5 text-[11px] leading-relaxed text-[#A9C2B5]">
                Kollegen können mit dieser ID unter „Team“ sofort beitreten.
              </p>

              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="copy-team-code-btn"
                  disabled={!team.teamCode}
                  onClick={() => void handleCopyTeamCode()}
                  className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-[#1D352B] transition-colors hover:bg-[#EDF3EF] disabled:opacity-50 whitespace-nowrap"
                >
                  {copiedTeamCode ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#236B48]" aria-hidden="true" />
                      <span>Kopiert</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Team-ID kopieren</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  data-testid="copy-team-share-text-btn"
                  disabled={!team.teamCode}
                  onClick={() => void handleCopyShareInviteText()}
                  className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-white/18 disabled:opacity-50 whitespace-nowrap"
                >
                  {copiedShareInvite ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#9AE3BC]" aria-hidden="true" />
                      <span>Text kopiert</span>
                    </>
                  ) : (
                    <>
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Beitritts-Text</span>
                    </>
                  )}
                </button>
              </div>

              {isLeader && confirmRotateCode && (
                <div className="mt-3 rounded-xl border border-[#D4C39A]/45 bg-[#2A2417] p-3 text-xs text-[#F5E6C4]">
                  <p className="leading-relaxed">
                    Neue Team-ID erzeugen? Die bisherige Team-ID wird sofort ungültig.
                  </p>
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() => void handleRotateCodeConfirm()}
                      className="min-h-[34px] rounded-lg bg-[#E5C989] px-3 py-1 text-xs font-semibold text-[#1E1A11] hover:bg-[#EFE0B5] disabled:opacity-50 whitespace-nowrap"
                    >
                      {busyAction === 'rotate-team-code' ? 'Erzeuge…' : 'Jetzt erneuern'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRotateCode(false)}
                      className="min-h-[34px] rounded-lg border border-white/20 px-3 py-1 text-xs text-[#E4DFD4] hover:bg-white/10 whitespace-nowrap"
                    >
                      Abbrechen
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* CLEAN SINGLE-ELEVATION TABULAR SUMMARY STRIP */}
      <section
        aria-label="Team-Kennzahlen"
        className="grid grid-cols-2 divide-y divide-[#E7E2D8] rounded-2xl border border-[#E2DDD2] bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0"
      >
        <div className="px-5 py-4">
          <p className="text-xs text-[#6B675E]">Team-Fälle gesamt</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#1F2421] tabular-nums">
            {casesLoading ? '–' : caseStats.total}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#6B675E]">Offen / in Arbeit</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#2F4F42] tabular-nums">
            {casesLoading ? '–' : caseStats.open}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#6B675E]">Abgeschlossen</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#1F2421] tabular-nums">
            {casesLoading ? '–' : caseStats.completed}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-[#6B675E]">Teammitglieder</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#1F2421] tabular-nums">
            {members.length}
            {isLeader && outgoingInvites.length > 0 && (
              <span className="ml-2 font-sans text-xs font-normal text-[#8E6A2D]">
                +{outgoingInvites.length} offen
              </span>
            )}
          </p>
        </div>
      </section>

      {/* SEGMENTED WORKSPACE NAVIGATION */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2DDD2] pb-3">
        <div
          role="tablist"
          aria-label="Teamansicht Bereiche"
          className="inline-flex items-center gap-1 rounded-xl border border-[#E2DDD2] bg-[#EFECE4] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'cases'}
            data-testid="team-tab-cases"
            onClick={() => setActiveTab('cases')}
            className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 sm:text-sm ${
              activeTab === 'cases'
                ? 'bg-white text-[#1F2421] shadow-xs'
                : 'text-[#5A5750] hover:text-[#1F2421]'
            }`}
          >
            <FolderOpen className="h-4 w-4 text-[#2F4F42]" aria-hidden="true" />
            <span>Team-Fälle</span>
            <span className="font-mono text-xs text-[#6B675E] tabular-nums">
              {casesLoading ? '…' : caseStats.total}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'members'}
            data-testid="team-tab-members"
            onClick={() => setActiveTab('members')}
            className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 sm:text-sm ${
              activeTab === 'members'
                ? 'bg-white text-[#1F2421] shadow-xs'
                : 'text-[#5A5750] hover:text-[#1F2421]'
            }`}
          >
            <Users className="h-4 w-4 text-[#2F4F42]" aria-hidden="true" />
            <span>Mitglieder &amp; Einladen</span>
            <span className="font-mono text-xs text-[#6B675E] tabular-nums">{members.length}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'settings'}
            data-testid="team-tab-settings"
            onClick={() => setActiveTab('settings')}
            className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 sm:text-sm ${
              activeTab === 'settings'
                ? 'bg-white text-[#1F2421] shadow-xs'
                : 'text-[#5A5750] hover:text-[#1F2421]'
            }`}
          >
            <Settings className="h-4 w-4 text-[#2F4F42]" aria-hidden="true" />
            <span>Verwaltung</span>
          </button>
        </div>

        {activeTab === 'cases' && (
          <button
            type="button"
            disabled={refreshingCases || casesLoading}
            onClick={() => void handleManualRefreshCases()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-white px-3.5 py-1.5 text-xs font-medium text-[#3D4340] transition-colors hover:bg-[#EFEBE2] disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshingCases ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Aktualisieren</span>
          </button>
        )}
      </div>

      {/* TAB 1: SHARED TEAM CASES */}
      {activeTab === 'cases' && (
        <section
          data-testid="team-cases-section"
          className="rounded-2xl border border-[#E2DDD2] bg-white"
        >
          {/* Search & Filter Toolbar */}
          <div className="flex flex-col justify-between gap-3 border-b border-[#EFECE4] p-4 sm:flex-row sm:items-center sm:px-5">
            <div className="relative flex-1 sm:max-w-md">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8C877D]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={caseSearch}
                onChange={(e) => setCaseSearch(e.target.value)}
                placeholder="Nach Name, Fallnummer oder Kollege suchen…"
                aria-label="Team-Fälle durchsuchen"
                className="min-h-[40px] w-full rounded-xl border border-[#DCD7CD] bg-[#FAF8F4] pl-9 pr-3 text-xs text-[#1F2421] placeholder:text-[#8C877D] focus:border-[#2F4F42] focus:bg-white focus:outline-none sm:text-sm"
              />
            </div>

            <div className="inline-flex items-center gap-1 rounded-xl border border-[#E4DFD4] bg-[#F6F4EE] p-1 self-start sm:self-auto">
              {(
                [
                  { id: 'alle', label: `Alle (${caseStats.total})` },
                  { id: 'offen', label: `Offen (${caseStats.open})` },
                  { id: 'erledigt', label: `Erledigt (${caseStats.completed})` },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCaseFilter(opt.id)}
                  className={`min-h-[32px] rounded-lg px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap tabular-nums ${
                    caseFilter === opt.id
                      ? 'bg-white text-[#1F2421] shadow-xs'
                      : 'text-[#635F57] hover:text-[#1F2421]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Error State */}
          {casesError && (
            <div className="border-b border-[#EFECE4] bg-[#FDF2EF] px-5 py-3.5 text-xs text-[#8B3224]">
              {casesError}
            </div>
          )}

          {/* Loading Skeleton */}
          {casesLoading ? (
            <div className="divide-y divide-[#EFECE4] p-4 sm:px-5" aria-busy="true">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="flex items-center justify-between gap-4 py-4">
                  <div className="space-y-2">
                    <div className="h-4 w-44 animate-pulse rounded bg-[#EFECE4]" />
                    <div className="h-3 w-64 animate-pulse rounded bg-[#F5F2EB]" />
                  </div>
                  <div className="h-9 w-28 animate-pulse rounded-xl bg-[#EFECE4]" />
                </div>
              ))}
            </div>
          ) : visibleCases.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-base font-semibold text-[#1F2421]">
                {teamCases.length === 0
                  ? 'Noch keine gemeinsamen Team-Fälle vorhanden'
                  : 'Keine passenden Team-Fälle gefunden'}
              </p>
              <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[#6B675E] sm:text-sm">
                {teamCases.length === 0
                  ? 'Sobald Sie oder ein Teammitglied einen Fall im Büro anlegen oder aus dem Außenteam synchronisieren, erscheint dieser automatisch hier für das gesamte Team.'
                  : 'Passen Sie Ihren Suchbegriff oder den Status-Filter an, um weitere Fälle anzuzeigen.'}
              </p>
              {teamCases.length === 0 && (onOpenOffice || onOpenMobile) && (
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  {onOpenOffice && (
                    <button
                      type="button"
                      onClick={onOpenOffice}
                      className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#2F4F42] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#233D32] whitespace-nowrap"
                    >
                      <Monitor className="h-4 w-4" aria-hidden="true" />
                      <span>Ersten Fall im Büro anlegen</span>
                    </button>
                  )}
                  {onOpenMobile && (
                    <button
                      type="button"
                      onClick={onOpenMobile}
                      className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[#D8D3C8] bg-[#FAF8F4] px-4 py-2 text-xs font-medium text-[#2F4F42] transition-colors hover:bg-[#EFEBE2] whitespace-nowrap"
                    >
                      <Smartphone className="h-4 w-4" aria-hidden="true" />
                      <span>Im Außenteam erfassen</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <ul className="divide-y divide-[#EFECE4]">
              {visibleCases.map((item) => {
                const statusInfo = formatTeamCaseStatus(item.status, item.archived);
                const fullName =
                  [item.lastName, item.firstName].filter(Boolean).join(', ') || 'Unbenannter Fall';
                const photoCount = item.photos?.length ?? 0;
                const statusColor =
                  statusInfo.tone === 'done'
                    ? 'text-[#246A49]'
                    : statusInfo.tone === 'ready'
                      ? 'text-[#2F4F42] font-medium'
                      : statusInfo.tone === 'active'
                        ? 'text-[#8C5F1E]'
                        : 'text-[#6B675E]';

                return (
                  <li
                    key={item.id}
                    data-testid={`team-case-row-${item.id}`}
                    className="flex flex-col justify-between gap-3 px-4 py-4 transition-colors hover:bg-[#FAF8F4] sm:flex-row sm:items-center sm:px-5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                        <h3 className="truncate text-sm font-semibold text-[#1F2421] sm:text-base">
                          {fullName}
                        </h3>
                        <span className="font-mono text-xs text-[#6B675E] tabular-nums">
                          {item.caseNumber}
                        </span>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#6B675E]">
                        <span className={statusColor}>{statusInfo.label}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {formatGermanDate(item.capturedAt)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {photoCount} {photoCount === 1 ? 'Abdruck' : 'Abdrücke'}
                        </span>
                        {item.ownerName && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Erfasst von {item.ownerName}</span>
                          </>
                        )}
                      </div>
                    </div>

                    {(onOpenCaseInOffice || onOpenOffice) && (
                      <button
                        type="button"
                        onClick={() => handleOpenCase(item.id)}
                        className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 self-start rounded-xl border border-[#D8D3C8] bg-white px-3.5 py-2 text-xs font-medium text-[#2F4F42] transition-colors hover:border-[#2F4F42] hover:bg-[#EDF3F0] sm:self-auto whitespace-nowrap"
                      >
                        <span>Im Büro öffnen</span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* TAB 2: TEAM MEMBERS & INVITE COLLEAGUES */}
      {activeTab === 'members' && (
        <div className={isWide ? 'grid grid-cols-1 gap-6 lg:grid-cols-12' : 'space-y-5'}>
          {/* Roster (7 cols) */}
          <section
            data-testid="team-roster-card"
            className={`rounded-2xl border border-[#E2DDD2] bg-white p-5 ${
              isWide ? 'lg:col-span-7' : ''
            }`}
          >
            <div className="flex items-center justify-between gap-2 border-b border-[#EFECE4] pb-3.5">
              <div>
                <h2 className="text-base font-semibold text-[#1F2421]">Teammitglieder</h2>
                <p className="mt-0.5 text-xs text-[#6B675E]">
                  Alle aufgeführten Personen sehen die gemeinsamen Fälle in „{team.name}“.
                </p>
              </div>
              <span className="font-mono text-xs text-[#6B675E] tabular-nums">
                {members.length}
              </span>
            </div>

            <ul className="mt-2 divide-y divide-[#EFECE4]">
              {members.map((member) => {
                const isSelf = member.uid === profile?.uid;
                const isMemberLeader = member.role === 'leader';
                const confirmingRemove = confirmRemoveUid === member.uid;
                const confirmingTransfer = confirmTransferUid === member.uid;

                return (
                  <li key={member.uid} className="py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="truncate text-sm font-semibold text-[#1F2421]">
                            {member.displayName}
                          </span>
                          {isSelf && <span className="text-xs text-[#6B675E]">(Sie)</span>}
                          <span aria-hidden="true" className="text-xs text-[#C6C0B4]">
                            ·
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 text-xs ${
                              isMemberLeader
                                ? 'font-semibold text-[#2F4F42]'
                                : 'text-[#6B675E]'
                            }`}
                          >
                            {isMemberLeader && <Crown className="h-3.5 w-3.5" aria-hidden="true" />}
                            <span>{isMemberLeader ? 'Teamleader' : 'Mitglied'}</span>
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-[#6B675E]">
                          <span className="font-mono tabular-nums">{member.userCode}</span>
                        </p>
                      </div>

                      {isLeader && !isSelf && !confirmingRemove && !confirmingTransfer && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => {
                              setConfirmRemoveUid(null);
                              setConfirmTransferUid(member.uid);
                            }}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#DCD7CD] bg-white px-2.5 py-1 text-xs font-medium text-[#4A4842] transition-colors hover:bg-[#F5F2EB] disabled:opacity-50 whitespace-nowrap"
                          >
                            <Crown className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Leitung übergeben</span>
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => {
                              setConfirmTransferUid(null);
                              setConfirmRemoveUid(member.uid);
                            }}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#E8CEC8] bg-white px-2.5 py-1 text-xs font-medium text-[#9A3A2B] transition-colors hover:bg-[#FDF1EE] disabled:opacity-50 whitespace-nowrap"
                            aria-label={`${member.displayName} aus dem Team entfernen`}
                          >
                            <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Entfernen</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {confirmingRemove && (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6C0B8] bg-[#FDF1EE] px-3.5 py-2.5 text-xs text-[#7D2B1F]">
                        <span>
                          <strong>{member.displayName}</strong> wirklich entfernen? Zugriff auf
                          Team-Fälle endet sofort.
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={async () => {
                              onFeedback(null);
                              try {
                                await onRemoveMember(member.uid);
                                setConfirmRemoveUid(null);
                                onFeedback({
                                  kind: 'success',
                                  text: `${member.displayName} wurde aus dem Team entfernt.`,
                                });
                              } catch (err) {
                                onFeedback({ kind: 'error', text: readableError(err) });
                              }
                            }}
                            className="min-h-[32px] rounded-lg bg-[#9A3A2B] px-3 py-1 font-medium text-white hover:bg-[#7D2B1F] disabled:opacity-50"
                          >
                            {busyAction === `remove-${member.uid}` ? 'Entferne…' : 'Entfernen'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveUid(null)}
                            className="min-h-[32px] rounded-lg border border-[#DCD7CD] bg-white px-3 py-1 text-[#5A615E] hover:bg-[#F5F2EB]"
                          >
                            Abbrechen
                          </button>
                        </div>
                      </div>
                    )}

                    {confirmingTransfer && (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D4C39A] bg-[#FBF6E9] px-3.5 py-2.5 text-xs text-[#6E5420]">
                        <span>
                          Teamleitung an <strong>{member.displayName}</strong> übergeben? Sie werden
                          danach reguläres Mitglied.
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={async () => {
                              onFeedback(null);
                              try {
                                await onTransferLeadership(member);
                                setConfirmTransferUid(null);
                                onFeedback({
                                  kind: 'success',
                                  text: `Die Teamleitung wurde an ${member.displayName} übertragen.`,
                                });
                              } catch (err) {
                                onFeedback({ kind: 'error', text: readableError(err) });
                              }
                            }}
                            className="min-h-[32px] rounded-lg bg-[#2F4F42] px-3 py-1 font-medium text-white hover:bg-[#233D32] disabled:opacity-50"
                          >
                            {busyAction === `transfer-${member.uid}` ? 'Übertrage…' : 'Übergeben'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmTransferUid(null)}
                            className="min-h-[32px] rounded-lg border border-[#DCD7CD] bg-white px-3 py-1 text-[#5A615E] hover:bg-[#F5F2EB]"
                          >
                            Abbrechen
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Invite Colleagues (5 cols) */}
          <section
            data-testid="team-invite-card"
            className={`rounded-2xl border border-[#E2DDD2] bg-white p-5 ${
              isWide ? 'lg:col-span-5' : ''
            }`}
          >
            <h2 className="text-base font-semibold text-[#1F2421]">Kollegen einladen</h2>
            <p className="mt-1 text-xs leading-relaxed text-[#6B675E]">
              {isLeader
                ? 'Teilen Sie oben Ihre Team-ID zum sofortigen Beitritt oder senden Sie hier eine gezielte Einladung über die persönliche Benutzer-ID.'
                : `Nur der Teamleader (${team.leaderName}) kann gezielte Einladungen per Benutzer-ID versenden. Die Team-ID oben können Sie jederzeit weitergeben.`}
            </p>

            {isLeader && (
              <form onSubmit={handleInviteSubmit} className="mt-4 space-y-3">
                <div>
                  <label
                    htmlFor="workspace-invite-code-input"
                    className="block text-xs font-medium text-[#4A4842]"
                  >
                    Benutzer-ID der Kollegin / des Kollegen
                  </label>
                  <input
                    id="workspace-invite-code-input"
                    data-testid="team-invite-code-input"
                    type="text"
                    disabled={Boolean(busyAction)}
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
                    className="mt-1 w-full rounded-xl border border-[#DCD7CD] bg-[#FAF8F4] px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider text-[#1F2421] placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder:text-[#9A958A] focus:border-[#2F4F42] focus:bg-white focus:outline-none disabled:opacity-60"
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-testid="team-lookup-id-btn"
                    disabled={lookupBusy || Boolean(busyAction) || inviteCodeInput.trim().length < 8}
                    onClick={() => void handleLookupUser()}
                    className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#D8D3C8] bg-[#FAF8F4] px-3.5 py-2 text-xs font-medium text-[#3D4340] transition-colors hover:bg-[#EFEBE2] disabled:opacity-50 whitespace-nowrap"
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
                    disabled={Boolean(busyAction) || !normalizeUserCode(inviteCodeInput)}
                    className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#2F4F42] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#233D32] disabled:opacity-50 whitespace-nowrap"
                  >
                    {busyAction === 'invite' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <UserPlus className="h-3.5 w-3.5" />
                    )}
                    <span>Einladen</span>
                  </button>
                </div>

                {lookupResult && (
                  <div className="flex items-center gap-2 rounded-xl border border-[#C6DCCE] bg-[#EEF6F1] px-3.5 py-2.5 text-xs text-[#1F4A37]">
                    <UserCheck className="h-4 w-4 shrink-0" />
                    <span>
                      Gefunden: <strong>{lookupResult.displayName}</strong>{' '}
                      <span className="font-mono">({lookupResult.userCode})</span>
                    </span>
                  </div>
                )}
                {lookupNotFound && <p className="text-xs text-[#8B3224]">{lookupNotFound}</p>}
              </form>
            )}

            {/* Outgoing Pending Invitations */}
            {isLeader && outgoingInvites.length > 0 && (
              <div className="mt-5 border-t border-[#EFECE4] pt-4">
                <p className="text-xs font-semibold text-[#4A4842]">
                  Offene gesendete Einladungen ({outgoingInvites.length})
                </p>
                <div className="mt-2.5 divide-y divide-[#EFECE4]">
                  {outgoingInvites.map((inv) => (
                    <div
                      key={inv.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-[#1F2421]">{inv.targetName}</p>
                        <p className="text-[11px] text-[#6B675E]">
                          <span className="font-mono">{inv.targetCode}</span> · Wartet auf Annahme
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={async () => {
                          onFeedback(null);
                          try {
                            await onCancelInvite(inv.id);
                            onFeedback({
                              kind: 'success',
                              text: `Einladung an ${inv.targetName} wurde zurückgezogen.`,
                            });
                          } catch (err) {
                            onFeedback({ kind: 'error', text: readableError(err) });
                          }
                        }}
                        className="rounded-lg border border-[#DCD7CD] bg-white px-2.5 py-1 text-[11px] font-medium text-[#6B675E] transition-colors hover:bg-[#F5F2EB] hover:text-[#8B3224] disabled:opacity-50"
                      >
                        Zurückziehen
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: SETTINGS, TEAM KI-SCHLÜSSEL & PERSONAL ID */}
      {activeTab === 'settings' && (
        <div className="space-y-6">
          <AiApiKeyCard mode="team-only" />

          <div className={isWide ? 'grid grid-cols-1 gap-6 lg:grid-cols-12' : 'space-y-5'}>
          {/* Personal User-ID */}
          <section
            data-testid="team-user-id-card"
            className={`rounded-2xl border border-[#E2DDD2] bg-white p-5 ${
              isWide ? 'lg:col-span-5' : ''
            }`}
          >
            <p className="text-xs font-medium text-[#6B675E]">Ihre persönliche Benutzer-ID</p>
            <p
              data-testid="user-unique-code"
              className="mt-2 font-mono text-2xl font-semibold tracking-wider text-[#1F2421] tabular-nums"
            >
              {profile?.userCode || '—'}
            </p>
            {profile && (
              <p className="mt-1 text-xs text-[#6B675E]">
                {profile.displayName}
                {profile.email ? ` · ${profile.email}` : ''}
              </p>
            )}

            <div className="mt-4">
              <button
                type="button"
                disabled={!profile?.userCode}
                onClick={() => void handleCopyUserId()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#D8D3C8] bg-[#FAF8F4] px-4 py-2 text-xs font-medium text-[#2F4F42] transition-colors hover:bg-[#EFEBE2] disabled:opacity-50 whitespace-nowrap"
              >
                {copiedUserCode ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#2D6A4F]" />
                    <span>Benutzer-ID kopiert</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Benutzer-ID kopieren</span>
                  </>
                )}
              </button>
            </div>

            <div className="mt-4 flex items-start gap-2.5 border-t border-[#EFECE4] pt-4 text-xs leading-relaxed text-[#5C5850]">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#2F4F42]" aria-hidden="true" />
              <span>
                Solange Sie Mitglied in <strong className="text-[#1F2421]">{team.name}</strong> sind,
                werden Ihre Fälle gemeinsam mit Ihrem Team synchronisiert. Nach einem Austritt sind
                Ihre Fälle wieder streng privat.
              </span>
            </div>
          </section>

          {/* Leave or Dissolve Team */}
          <section
            className={`rounded-2xl border border-[#E2DDD2] bg-white p-5 ${
              isWide ? 'lg:col-span-7' : ''
            }`}
          >
            <h2 className="text-base font-semibold text-[#1F2421]">Team-Status &amp; Austritt</h2>
            <p className="mt-1 text-xs leading-relaxed text-[#6B675E]">
              {isLeader
                ? 'Als Teamleader können Sie das Team umbenennen, eine neue Team-ID erstellen, die Leitung im Reiter „Mitglieder & Einladen“ an ein anderes Mitglied übergeben oder das Team vollständig auflösen.'
                : 'Sie können dieses Team jederzeit verlassen. Danach sehen Sie wieder ausschließlich Ihre eigenen Fälle.'}
            </p>

            <div className="mt-5 border-t border-[#EFECE4] pt-4">
              {!isLeader ? (
                confirmLeave ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E6C0B8] bg-[#FDF1EE] p-4 text-xs text-[#7D2B1F]">
                    <span>
                      Team <strong>„{team.name}“</strong> wirklich verlassen? Sie sehen danach
                      wieder nur Ihre eigenen Fälle.
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={async () => {
                          onFeedback(null);
                          try {
                            await onLeaveTeam();
                            setConfirmLeave(false);
                            onFeedback({
                              kind: 'success',
                              text: 'Sie haben das Team verlassen. Ihre Fälle sind wieder streng privat.',
                            });
                          } catch (err) {
                            onFeedback({ kind: 'error', text: readableError(err) });
                          }
                        }}
                        className="min-h-[36px] rounded-lg bg-[#9A3A2B] px-3.5 py-1.5 font-medium text-white hover:bg-[#7D2B1F] disabled:opacity-50"
                      >
                        {busyAction === 'leave-team' ? 'Verlasse…' : 'Jetzt verlassen'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmLeave(false)}
                        className="min-h-[36px] rounded-lg border border-[#DCD7CD] bg-white px-3.5 py-1.5 text-[#5A615E] hover:bg-[#F5F2EB]"
                      >
                        Abbrechen
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => setConfirmLeave(true)}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[#E6C0B8] bg-white px-4 py-2 text-xs font-medium text-[#9A3A2B] transition-colors hover:bg-[#FDF1EE] disabled:opacity-50 whitespace-nowrap"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    <span>Team verlassen</span>
                  </button>
                )
              ) : confirmDissolve ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E6C0B8] bg-[#FDF1EE] p-4 text-xs text-[#7D2B1F]">
                  <span>
                    Team <strong>„{team.name}“</strong> endgültig auflösen? Alle Mitglieder werden
                    getrennt und die Team-ID wird ungültig.
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={async () => {
                        onFeedback(null);
                        try {
                          await onDissolveTeam();
                          setConfirmDissolve(false);
                          onFeedback({
                            kind: 'success',
                            text: 'Team wurde aufgelöst. Alle Mitglieder sehen ab sofort wieder nur ihre eigenen Daten.',
                          });
                        } catch (err) {
                          onFeedback({ kind: 'error', text: readableError(err) });
                        }
                      }}
                      className="min-h-[36px] rounded-lg bg-[#9A3A2B] px-3.5 py-1.5 font-medium text-white hover:bg-[#7D2B1F] disabled:opacity-50"
                    >
                      {busyAction === 'dissolve-team' ? 'Löse auf…' : 'Endgültig auflösen'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDissolve(false)}
                      className="min-h-[36px] rounded-lg border border-[#DCD7CD] bg-white px-3.5 py-1.5 text-[#5A615E] hover:bg-[#F5F2EB]"
                    >
                      Abbrechen
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => setConfirmDissolve(true)}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[#E6C0B8] bg-white px-4 py-2 text-xs font-medium text-[#9A3A2B] transition-colors hover:bg-[#FDF1EE] disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span>Team auflösen</span>
                </button>
              )}
            </div>
          </section>
          </div>
        </div>
      )}
    </div>
  );
};
