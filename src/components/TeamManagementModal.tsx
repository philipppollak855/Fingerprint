import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Crown,
  Loader2,
  LogOut,
  Mail,
  Pencil,
  ShieldCheck,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useTeam } from '../context/TeamContext';
import { useFirebaseAuth } from '../context/FirebaseAuthContext';
import type { TeamMember } from '../types';
import { formatCloudSyncError } from '../services/firebaseSyncService';
import { normalizeUserCode } from '../utils/teamLogic';

interface TeamManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function readableActionError(err: unknown): string {
  if (err instanceof Error) {
    // If our own validation threw a clean German message, show it directly
    if (!err.message.startsWith('{') && !err.message.toLowerCase().includes('firebase')) {
      return err.message;
    }
  }
  return formatCloudSyncError(err);
}

export const TeamManagementModal: React.FC<TeamManagementModalProps> = ({ isOpen, onClose }) => {
  const { user, signInWithGoogle, isSigningIn } = useFirebaseAuth();
  const {
    profile,
    profileLoading,
    team,
    members,
    incomingInvites,
    outgoingInvites,
    isLeader,
    busyAction,
    createNewTeam,
    inviteByCode,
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
  const [newTeamName, setNewTeamName] = useState('');
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [editingTeamName, setEditingTeamName] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [confirmRemoveUid, setConfirmRemoveUid] = useState<string | null>(null);
  const [confirmTransferUid, setConfirmTransferUid] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDissolve, setConfirmDissolve] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);
    setConfirmRemoveUid(null);
    setConfirmTransferUid(null);
    setConfirmLeave(false);
    setConfirmDissolve(false);
    setEditingTeamName(false);
    setRenameDraft(team?.name ?? '');
  }, [isOpen, team?.name]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyAction) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, busyAction, onClose]);

  if (!isOpen) return null;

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

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await createNewTeam(newTeamName);
      setNewTeamName('');
      setFeedback({
        kind: 'success',
        text: 'Team erfolgreich gegründet. Sie sind Teamleader und können jetzt Kolleginnen und Kollegen per Benutzer-ID einladen.',
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  const handleSendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const created = await inviteByCode(inviteCodeInput);
      setInviteCodeInput('');
      setFeedback({
        kind: 'success',
        text: `Einladung an ${created.targetName} (${created.targetCode}) gesendet.`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await renameCurrentTeam(renameDraft);
      setEditingTeamName(false);
      setFeedback({ kind: 'success', text: 'Teamname gespeichert.' });
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  const handleRemoveMember = async (member: TeamMember) => {
    setFeedback(null);
    try {
      await removeMember(member.uid);
      setConfirmRemoveUid(null);
      setFeedback({
        kind: 'success',
        text: `${member.displayName} wurde aus dem Team entfernt. Der Zugriff auf Team-Fälle wurde sofort entzogen.`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  const handleTransferLeadership = async (member: TeamMember) => {
    setFeedback(null);
    try {
      await transferLeadership(member);
      setConfirmTransferUid(null);
      setFeedback({
        kind: 'success',
        text: `Teamleitung wurde an ${member.displayName} übertragen.`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  const handleLeaveTeam = async () => {
    setFeedback(null);
    try {
      await leaveCurrentTeam();
      setConfirmLeave(false);
      setFeedback({
        kind: 'success',
        text: 'Sie haben das Team verlassen. Sie sehen ab sofort wieder nur Ihre eigenen Fälle.',
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  const handleDissolveTeam = async () => {
    setFeedback(null);
    try {
      await dissolveCurrentTeam();
      setConfirmDissolve(false);
      setFeedback({
        kind: 'success',
        text: 'Team wurde aufgelöst. Alle Mitglieder sehen ab sofort wieder nur ihre eigenen Daten.',
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: readableActionError(err) });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Benutzer-ID und Teamverwaltung"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#E2DDD4] bg-[#FBF9F5] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#E6E2D8] bg-white px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#2D4A3E]/10 text-[#2D4A3E]">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#242826]">
                Benutzer-ID &amp; Teamverwaltung
              </h2>
              <p className="text-xs text-[#6B716E]">
                Eigene Daten bleiben streng privat – nur per ID-Einladung im Team werden Fälle geteilt.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#6B716E] transition-colors hover:bg-[#F3F0E9] hover:text-[#242826]"
            aria-label="Schließen"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {!user ? (
            <div className="rounded-xl border border-[#E2DDD4] bg-white p-6 text-center">
              <ShieldCheck className="mx-auto mb-3 h-8 w-8 text-[#2D4A3E]" />
              <h3 className="text-sm font-semibold text-[#242826]">
                Cloud-Anmeldung erforderlich
              </h3>
              <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[#6B716E]">
                Melden Sie sich mit Ihrem Google-Konto an, um Ihre eindeutige Benutzer-ID
                (z. B. AT-XXXX-XXXX) zu erhalten und bei Bedarf ein Team einzurichten.
              </p>
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void signInWithGoogle()}
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#2D4A3E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#223930] disabled:opacity-60"
              >
                {isSigningIn ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                Mit Google anmelden
              </button>
            </div>
          ) : (
            <>
              {/* Feedback Banner */}
              {feedback && (
                <div
                  className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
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
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Section 1: Unique User-ID Card */}
              <section className="rounded-xl border border-[#E2DDD4] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-medium uppercase tracking-wider text-[#6B716E]">
                      Ihre eindeutige Benutzer-ID
                    </p>
                    <div className="mt-1 flex items-center gap-2.5">
                      {profileLoading && !profile ? (
                        <span className="inline-flex items-center gap-1.5 text-sm text-[#6B716E]">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Wird erstellt…
                        </span>
                      ) : (
                        <span
                          data-testid="user-unique-code"
                          className="font-mono text-lg font-semibold tracking-wider text-[#242826]"
                        >
                          {profile?.userCode || '—'}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-[#6B716E]">
                      {profile?.displayName}
                      {profile?.email ? ` · ${profile.email}` : ''}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={!profile?.userCode}
                    onClick={() => void handleCopyUserId()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8D3C8] bg-[#FAF8F4] px-3 py-2 text-xs font-medium text-[#2D4A3E] transition-colors hover:bg-[#EFECE4] disabled:opacity-50"
                  >
                    {copiedId ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#2D6A4F]" />
                        Kopiert
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        ID kopieren
                      </>
                    )}
                  </button>
                </div>

                <div className="mt-3 flex items-center gap-2 rounded-lg bg-[#F6F4EE] px-3 py-2 text-xs text-[#4C5450]">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[#2D4A3E]" />
                  {team ? (
                    <span>
                      Aktives Team <strong>{team.name}</strong>: Alle Teammitglieder sehen gemeinsame
                      Team-Fälle und Team-Einstellungen.
                    </span>
                  ) : (
                    <span>
                      Privater Einzelmodus: Nur Sie sehen Ihre eigenen Fälle. Geben Sie Ihre ID
                      einem Teamleader weiter, um eingeladen zu werden.
                    </span>
                  )}
                </div>
              </section>

              {/* Section 2: Incoming Invites */}
              {incomingInvites.length > 0 && (
                <section className="rounded-xl border border-[#C9D9CF] bg-[#F2F7F4] p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <Mail className="h-4 w-4 text-[#2D4A3E]" />
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#2D4A3E]">
                      Offene Team-Einladungen ({incomingInvites.length})
                    </h3>
                  </div>

                  <div className="space-y-2.5">
                    {incomingInvites.map((inv) => {
                      const isAccepting = busyAction === `accept-${inv.id}`;
                      const isDeclining = busyAction === `decline-${inv.id}`;
                      return (
                        <div
                          key={inv.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D8E5DD] bg-white px-3.5 py-3"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#242826]">{inv.teamName}</p>
                            <p className="text-xs text-[#6B716E]">
                              Eingeladen von {inv.invitedByName}{' '}
                              <span className="font-mono text-[11px]">({inv.invitedByCode})</span>
                            </p>
                            {team && (
                              <p className="mt-1 text-[11px] text-[#9A5B25]">
                                Bitte verlassen Sie zuerst Ihr aktuelles Team, um beizutreten.
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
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
                              className="rounded-lg border border-[#DCD7CD] px-3 py-1.5 text-xs font-medium text-[#5A615E] transition-colors hover:bg-[#F5F2EB] disabled:opacity-50"
                            >
                              {isDeclining ? 'Wird abgelehnt…' : 'Ablehnen'}
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyAction) || Boolean(team)}
                              onClick={async () => {
                                setFeedback(null);
                                try {
                                  await acceptInvite(inv);
                                  setFeedback({
                                    kind: 'success',
                                    text: `Sie sind dem Team „${inv.teamName}“ beigetreten. Alle Team-Fälle werden jetzt synchronisiert.`,
                                  });
                                } catch (err) {
                                  setFeedback({ kind: 'error', text: readableActionError(err) });
                                }
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2D4A3E] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#223930] disabled:opacity-50"
                            >
                              {isAccepting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              Beitreten
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Section 3A: Solo User -> Create Team */}
              {!team ? (
                <section className="rounded-xl border border-[#E2DDD4] bg-white p-5">
                  <div className="flex items-center gap-2">
                    <Crown className="h-4 w-4 text-[#2D4A3E]" />
                    <h3 className="text-sm font-semibold text-[#242826]">
                      Neues Team gründen (als Teamleader)
                    </h3>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[#6B716E]">
                    Gründen Sie ein Team für Ihr Bestattungshaus oder Ihre Filiale. Danach können Sie
                    Kolleginnen und Kollegen gezielt über deren eindeutige Benutzer-ID einladen und
                    verwalten.
                  </p>

                  <form onSubmit={handleCreateTeam} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
                    <input
                      type="text"
                      value={newTeamName}
                      onChange={(e) => setNewTeamName(e.target.value)}
                      maxLength={80}
                      placeholder="z. B. Bestattungshaus Muster – Team Nord"
                      className="flex-1 rounded-lg border border-[#DCD7CD] bg-[#FBF9F5] px-3.5 py-2 text-sm text-[#242826] placeholder:text-[#9AA09D] focus:border-[#2D4A3E] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={Boolean(busyAction) || newTeamName.trim().length < 2}
                      className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2D4A3E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#223930] disabled:opacity-50"
                    >
                      {busyAction === 'create-team' ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Users className="h-4 w-4" />
                      )}
                      Team gründen
                    </button>
                  </form>
                </section>
              ) : (
                /* Section 3B: Active Team Management */
                <>
                  {/* Team Overview & Rename (Leader) */}
                  <section className="rounded-xl border border-[#E2DDD4] bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        {editingTeamName ? (
                          <form onSubmit={handleRenameSubmit} className="flex items-center gap-2">
                            <input
                              type="text"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              maxLength={80}
                              autoFocus
                              className="w-full max-w-xs rounded-lg border border-[#2D4A3E] bg-white px-3 py-1.5 text-sm text-[#242826] focus:outline-none"
                            />
                            <button
                              type="submit"
                              disabled={Boolean(busyAction) || renameDraft.trim().length < 2}
                              className="rounded-lg bg-[#2D4A3E] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#223930] disabled:opacity-50"
                            >
                              Speichern
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTeamName(false);
                                setRenameDraft(team.name);
                              }}
                              className="rounded-lg border border-[#DCD7CD] px-2.5 py-1.5 text-xs text-[#6B716E] hover:bg-[#F5F2EB]"
                            >
                              Abbrechen
                            </button>
                          </form>
                        ) : (
                          <div className="flex items-center gap-2">
                            <h3 className="truncate text-base font-semibold text-[#242826]">
                              {team.name}
                            </h3>
                            {isLeader && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRenameDraft(team.name);
                                  setEditingTeamName(true);
                                }}
                                className="rounded-md p-1 text-[#6B716E] hover:bg-[#F3F0E9] hover:text-[#242826]"
                                title="Team umbenennen"
                                aria-label="Team umbenennen"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                        <p className="mt-0.5 text-xs text-[#6B716E]">
                          {members.length} {members.length === 1 ? 'Mitglied' : 'Mitglieder'} · Ihre Rolle:{' '}
                          <strong className="text-[#2D4A3E]">
                            {isLeader ? 'Teamleader' : 'Teammitglied'}
                          </strong>
                        </p>
                      </div>
                    </div>

                    {/* Teamleader-only: Invite by User-ID */}
                    {isLeader && (
                      <div className="mt-4 border-t border-[#EEEAE1] pt-4">
                        <label
                          htmlFor="team-invite-code-input"
                          className="flex items-center gap-1.5 text-xs font-semibold text-[#242826]"
                        >
                          <UserPlus className="h-3.5 w-3.5 text-[#2D4A3E]" />
                          Kollegin oder Kollege per Benutzer-ID einladen
                        </label>
                        <form
                          onSubmit={handleSendInvite}
                          className="mt-2 flex flex-col gap-2 sm:flex-row"
                        >
                          <input
                            id="team-invite-code-input"
                            type="text"
                            value={inviteCodeInput}
                            onChange={(e) => setInviteCodeInput(e.target.value.toUpperCase())}
                            onBlur={() => {
                              const normalized = normalizeUserCode(inviteCodeInput);
                              if (normalized) {
                                setInviteCodeInput(normalized);
                              }
                            }}
                            placeholder="AT-XXXX-XXXX"
                            maxLength={16}
                            className="flex-1 rounded-lg border border-[#DCD7CD] bg-[#FBF9F5] px-3.5 py-2 font-mono text-sm tracking-wider text-[#242826] placeholder:text-[#9AA09D] focus:border-[#2D4A3E] focus:bg-white focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={Boolean(busyAction) || inviteCodeInput.trim().length < 6}
                            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#2D4A3E] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#223930] disabled:opacity-50"
                          >
                            {busyAction === 'invite' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <UserPlus className="h-3.5 w-3.5" />
                            )}
                            Einladung senden
                          </button>
                        </form>

                        {/* Pending Outgoing Invites */}
                        {outgoingInvites.length > 0 && (
                          <div className="mt-3 space-y-1.5">
                            <p className="text-[11px] font-medium text-[#6B716E]">
                              Offene Einladungen ({outgoingInvites.length})
                            </p>
                            {outgoingInvites.map((inv) => (
                              <div
                                key={inv.id}
                                className="flex items-center justify-between gap-2 rounded-lg border border-[#EAE5DC] bg-[#FAF8F4] px-3 py-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <span className="font-medium text-[#242826]">
                                    {inv.targetName}
                                  </span>{' '}
                                  <span className="font-mono text-[11px] text-[#6B716E]">
                                    ({inv.targetCode})
                                  </span>
                                  <span className="ml-2 text-[11px] text-[#8E6B38]">Ausstehend</span>
                                </div>
                                <button
                                  type="button"
                                  disabled={Boolean(busyAction)}
                                  onClick={async () => {
                                    setFeedback(null);
                                    try {
                                      await cancelInvite(inv.id);
                                      setFeedback({
                                        kind: 'success',
                                        text: `Einladung für ${inv.targetName} storniert.`,
                                      });
                                    } catch (err) {
                                      setFeedback({ kind: 'error', text: readableActionError(err) });
                                    }
                                  }}
                                  className="shrink-0 text-xs font-medium text-[#8B3224] hover:underline disabled:opacity-50"
                                >
                                  Stornieren
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </section>

                  {/* Team Members List */}
                  <section className="rounded-xl border border-[#E2DDD4] bg-white p-4">
                    <h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#6B716E]">
                      Teammitglieder
                    </h4>
                    <div className="divide-y divide-[#EFECE4]">
                      {members.map((member) => {
                        const isSelf = member.uid === user.uid;
                        const memberIsLeader = member.role === 'leader';
                        const isConfirmingRemove = confirmRemoveUid === member.uid;
                        const isConfirmingTransfer = confirmTransferUid === member.uid;

                        return (
                          <div
                            key={member.uid}
                            className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-sm font-medium text-[#242826]">
                                  {member.displayName}
                                </span>
                                {isSelf && (
                                  <span className="rounded bg-[#EFECE4] px-1.5 py-0.5 text-[10px] font-medium text-[#5A615E]">
                                    Sie
                                  </span>
                                )}
                                <span
                                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    memberIsLeader
                                      ? 'bg-[#E6EFEA] text-[#234B3A]'
                                      : 'bg-[#F4F1EA] text-[#6B716E]'
                                  }`}
                                >
                                  {memberIsLeader && <Crown className="h-3 w-3" />}
                                  {memberIsLeader ? 'Teamleader' : 'Mitglied'}
                                </span>
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] text-[#7A807D]">
                                {member.userCode}
                              </p>
                            </div>

                            {isLeader && !isSelf && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {isConfirmingTransfer ? (
                                  <div className="flex items-center gap-1.5 rounded-lg border border-[#D4C3A3] bg-[#FDF8EE] px-2.5 py-1 text-[11px]">
                                    <span className="text-[#6F4E1E]">Leitung übergeben?</span>
                                    <button
                                      type="button"
                                      disabled={Boolean(busyAction)}
                                      onClick={() => void handleTransferLeadership(member)}
                                      className="font-semibold text-[#2D4A3E] hover:underline"
                                    >
                                      Ja
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmTransferUid(null)}
                                      className="text-[#6B716E] hover:underline"
                                    >
                                      Nein
                                    </button>
                                  </div>
                                ) : isConfirmingRemove ? (
                                  <div className="flex items-center gap-1.5 rounded-lg border border-[#E6C0B8] bg-[#FDF1EE] px-2.5 py-1 text-[11px]">
                                    <span className="text-[#8B3224]">Wirklich entfernen?</span>
                                    <button
                                      type="button"
                                      disabled={Boolean(busyAction)}
                                      onClick={() => void handleRemoveMember(member)}
                                      className="font-semibold text-[#8B3224] hover:underline"
                                    >
                                      Entfernen
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRemoveUid(null)}
                                      className="text-[#6B716E] hover:underline"
                                    >
                                      Abbrechen
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      disabled={Boolean(busyAction)}
                                      onClick={() => {
                                        setConfirmRemoveUid(null);
                                        setConfirmTransferUid(member.uid);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2DDD4] px-2.5 py-1 text-[11px] font-medium text-[#4C5450] hover:bg-[#F5F2EB]"
                                      title="Teamleitung übertragen"
                                    >
                                      <Crown className="h-3 w-3" />
                                      Leitung
                                    </button>
                                    <button
                                      type="button"
                                      disabled={Boolean(busyAction)}
                                      onClick={() => {
                                        setConfirmTransferUid(null);
                                        setConfirmRemoveUid(member.uid);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-lg border border-[#EBD1CC] px-2.5 py-1 text-[11px] font-medium text-[#8B3224] hover:bg-[#FDF1EE]"
                                      title="Mitglied aus Team entfernen"
                                    >
                                      <UserMinus className="h-3 w-3" />
                                      Entfernen
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  {/* Danger / Leave Section */}
                  <section className="rounded-xl border border-[#ECE6DC] bg-[#F7F4EE] p-4">
                    {!isLeader ? (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-xs text-[#6B716E]">
                          Beim Verlassen bleiben Ihre selbst angelegten Fälle privat bei Ihnen.
                        </p>
                        {confirmLeave ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setConfirmLeave(false)}
                              className="rounded-lg border border-[#DCD7CD] bg-white px-3 py-1.5 text-xs text-[#5A615E]"
                            >
                              Abbrechen
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handleLeaveTeam()}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[#8B3224] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#73281C] disabled:opacity-50"
                            >
                              {busyAction === 'leave-team' && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              )}
                              Ja, Team verlassen
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmLeave(true)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2C6C0] bg-white px-3 py-1.5 text-xs font-medium text-[#8B3224] hover:bg-[#FDF1EE]"
                          >
                            <LogOut className="h-3.5 w-3.5" />
                            Team verlassen
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-xs text-[#6B716E]">
                          Team auflösen trennt alle Mitglieder – jeder behält seine eigenen Fälle.
                          Alternativ können Sie oben zuerst die Leitung übertragen.
                        </p>
                        {confirmDissolve ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setConfirmDissolve(false)}
                              className="rounded-lg border border-[#DCD7CD] bg-white px-3 py-1.5 text-xs text-[#5A615E]"
                            >
                              Abbrechen
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handleDissolveTeam()}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[#8B3224] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#73281C] disabled:opacity-50"
                            >
                              {busyAction === 'dissolve-team' && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              )}
                              Ja, Team auflösen
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDissolve(true)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2C6C0] bg-white px-3 py-1.5 text-xs font-medium text-[#8B3224] hover:bg-[#FDF1EE]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Team auflösen
                          </button>
                        )}
                      </div>
                    )}
                  </section>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
