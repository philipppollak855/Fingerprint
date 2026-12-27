import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Crown,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { useTeam } from '../context/TeamContext';
import { useFirebaseAuth } from '../context/FirebaseAuthContext';
import {
  isValidGeminiApiKeyFormat,
  maskGeminiApiKey,
  normalizeGeminiApiKey,
} from '../utils/aiKeyLogic';
import { testGeminiApiKey } from '../services/geminiService';

interface AiApiKeyCardProps {
  mode?: 'full' | 'team-only';
}

interface InlineFeedback {
  kind: 'success' | 'error' | 'info';
  text: string;
}

export function AiApiKeyCard({ mode = 'full' }: AiApiKeyCardProps) {
  const { user } = useFirebaseAuth();
  const {
    team,
    isLeader,
    personalApiKey,
    teamApiKey,
    activeApiKeySource,
    busyAction,
    savePersonalApiKey,
    removePersonalApiKey,
    saveTeamApiKey,
    removeTeamApiKey,
  } = useTeam();

  // Personal key state
  const [personalDraft, setPersonalDraft] = useState(personalApiKey);
  const [showPersonal, setShowPersonal] = useState(false);
  const [personalFeedback, setPersonalFeedback] = useState<InlineFeedback | null>(null);
  const [testingPersonal, setTestingPersonal] = useState(false);

  // Team key state (editable only by leader)
  const [teamDraft, setTeamDraft] = useState(isLeader ? teamApiKey : '');
  const [showTeam, setShowTeam] = useState(false);
  const [teamFeedback, setTeamFeedback] = useState<InlineFeedback | null>(null);
  const [testingTeam, setTestingTeam] = useState(false);

  useEffect(() => {
    setPersonalDraft(personalApiKey);
  }, [personalApiKey]);

  useEffect(() => {
    setTeamDraft(isLeader ? teamApiKey : '');
  }, [teamApiKey, isLeader]);

  async function handleSavePersonal() {
    setPersonalFeedback(null);
    const cleaned = normalizeGeminiApiKey(personalDraft);
    if (!isValidGeminiApiKeyFormat(cleaned)) {
      setPersonalFeedback({
        kind: 'error',
        text: 'Bitte geben Sie einen gültigen Gemini API-Schlüssel ein (beginnt meist mit „AIza…“).',
      });
      return;
    }
    try {
      await savePersonalApiKey(cleaned);
      setShowPersonal(false);
      setPersonalFeedback({
        kind: 'success',
        text: user
          ? 'Persönlicher Gemini API-Schlüssel wurde gespeichert und privat mit Ihrem Konto synchronisiert.'
          : 'Persönlicher Gemini API-Schlüssel wurde auf diesem Gerät gespeichert.',
      });
    } catch (err) {
      setPersonalFeedback({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Der persönliche API-Schlüssel konnte nicht gespeichert werden.',
      });
    }
  }

  async function handleRemovePersonal() {
    setPersonalFeedback(null);
    try {
      await removePersonalApiKey();
      setPersonalDraft('');
      setShowPersonal(false);
      setPersonalFeedback({
        kind: 'info',
        text: 'Persönlicher Gemini API-Schlüssel wurde entfernt.',
      });
    } catch (err) {
      setPersonalFeedback({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Der persönliche API-Schlüssel konnte nicht entfernt werden.',
      });
    }
  }

  async function handleTestPersonal() {
    setPersonalFeedback(null);
    const candidate = normalizeGeminiApiKey(personalDraft) || personalApiKey;
    if (!candidate) {
      setPersonalFeedback({
        kind: 'error',
        text: 'Bitte geben Sie zuerst einen Gemini API-Schlüssel zum Testen ein.',
      });
      return;
    }
    setTestingPersonal(true);
    try {
      const res = await testGeminiApiKey(candidate);
      setPersonalFeedback({
        kind: res.ok ? 'success' : 'error',
        text: res.message,
      });
    } finally {
      setTestingPersonal(false);
    }
  }

  async function handleSaveTeam() {
    if (!isLeader) return;
    setTeamFeedback(null);
    const cleaned = normalizeGeminiApiKey(teamDraft);
    if (!isValidGeminiApiKeyFormat(cleaned)) {
      setTeamFeedback({
        kind: 'error',
        text: 'Bitte geben Sie einen gültigen Gemini API-Schlüssel für Ihr Team ein (beginnt meist mit „AIza…“).',
      });
      return;
    }
    try {
      await saveTeamApiKey(cleaned);
      setShowTeam(false);
      setTeamFeedback({
        kind: 'success',
        text: 'Gemeinsamer Team API-Schlüssel wurde gespeichert und steht allen aktiven Teammitgliedern sofort zur Verfügung.',
      });
    } catch (err) {
      setTeamFeedback({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Der Team API-Schlüssel konnte nicht gespeichert werden.',
      });
    }
  }

  async function handleRemoveTeam() {
    if (!isLeader) return;
    setTeamFeedback(null);
    try {
      await removeTeamApiKey();
      setTeamDraft('');
      setShowTeam(false);
      setTeamFeedback({
        kind: 'info',
        text: 'Der gemeinsame Team API-Schlüssel wurde entfernt.',
      });
    } catch (err) {
      setTeamFeedback({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Der Team API-Schlüssel konnte nicht entfernt werden.',
      });
    }
  }

  async function handleTestTeam() {
    setTeamFeedback(null);
    const candidate = isLeader ? normalizeGeminiApiKey(teamDraft) || teamApiKey : teamApiKey;
    if (!candidate) {
      setTeamFeedback({
        kind: 'error',
        text: 'Es ist derzeit kein Team API-Schlüssel hinterlegt.',
      });
      return;
    }
    setTestingTeam(true);
    try {
      const res = await testGeminiApiKey(candidate);
      setTeamFeedback({
        kind: res.ok ? 'success' : 'error',
        text: res.message,
      });
    } finally {
      setTestingTeam(false);
    }
  }

  const renderFeedback = (fb: InlineFeedback | null, testId: string) => {
    if (!fb) return null;
    const tone =
      fb.kind === 'success'
        ? 'border-[#B8D8C4] bg-[#EEF7F1] text-[#1D4B34]'
        : fb.kind === 'error'
          ? 'border-[#E6C0B8] bg-[#FDF1EE] text-[#8B3224]'
          : 'border-[#E2DDD2] bg-[#FAF8F4] text-[#4F4C46]';
    return (
      <div
        data-testid={testId}
        role={fb.kind === 'error' ? 'alert' : 'status'}
        className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${tone}`}
      >
        {fb.kind === 'success' ? (
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : fb.kind === 'error' ? (
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>{fb.text}</span>
      </div>
    );
  };

  const renderTeamSection = () => {
    if (!team) return null;
    const isTeamBusy =
      busyAction === 'save-team-api-key' ||
      busyAction === 'remove-team-api-key' ||
      testingTeam;

    return (
      <section
        data-testid="team-ai-key-section"
        className="rounded-2xl border border-[#DCE5DF] bg-[#FCFDFC] p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Users className="h-4 w-4 text-[#2F4F42]" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-[#1F2421]">
                Gemeinsamer Team KI-Schlüssel ({team.name})
              </h3>
              {isLeader && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#E4D9C4] bg-[#F7F2E7] px-2 py-0.5 text-[11px] font-medium text-[#7A5D2E]">
                  <Crown className="h-3 w-3" aria-hidden="true" />
                  <span>Teamleader</span>
                </span>
              )}
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[#6B675E]">
              {isLeader
                ? 'Hinterlegen Sie hier einen gemeinsamen Gemini API-Schlüssel für das gesamte Team. Alle aktiven Mitglieder nutzen ihn automatisch – ohne den Schlüssel selbst einsehen oder kopieren zu können.'
                : 'Ein vom Teamleader hinterlegter Gemini API-Schlüssel wird automatisch für Ihre KI-Aufbereitungen verwendet.'}
            </p>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap ${
              teamApiKey
                ? 'border border-[#C2DEC9] bg-[#EDF7F0] text-[#1F5337]'
                : 'border border-[#E5E0D5] bg-[#FAF8F4] text-[#6E6A61]'
            }`}
          >
            {teamApiKey ? 'Aktiv für alle Mitglieder' : 'Nicht hinterlegt'}
          </span>
        </div>

        {isLeader ? (
          <div className="space-y-3">
            <div>
              <label
                htmlFor="team-gemini-key-input"
                className="flex items-center justify-between text-xs font-medium text-[#3B3934]"
              >
                <span>Team Gemini API-Schlüssel</span>
                {teamApiKey && (
                  <span className="font-mono text-[11px] text-[#6B675E]">
                    Gespeichert: {maskGeminiApiKey(teamApiKey)}
                  </span>
                )}
              </label>
              <div className="relative mt-1.5">
                <input
                  id="team-gemini-key-input"
                  data-testid="team-gemini-key-input"
                  type={showTeam ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  value={teamDraft}
                  onChange={(e) => {
                    setTeamDraft(e.target.value);
                    setTeamFeedback(null);
                  }}
                  placeholder="AIzaSy…"
                  className="w-full rounded-xl border border-[#DDD7CA] bg-white py-2.5 pl-3.5 pr-11 font-mono text-xs text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowTeam((v) => !v)}
                  aria-label={showTeam ? 'Team-Schlüssel verbergen' : 'Team-Schlüssel anzeigen'}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded-lg p-1.5 text-[#78746B] hover:bg-[#F3EFE7] hover:text-[#23221F]"
                >
                  {showTeam ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="save-team-key-btn"
                disabled={isTeamBusy || !normalizeGeminiApiKey(teamDraft)}
                onClick={() => void handleSaveTeam()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#2F4F42] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#233D32] disabled:opacity-50 whitespace-nowrap"
              >
                {busyAction === 'save-team-api-key' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Team-Schlüssel speichern</span>
              </button>

              <button
                type="button"
                data-testid="test-team-key-btn"
                disabled={isTeamBusy || (!normalizeGeminiApiKey(teamDraft) && !teamApiKey)}
                onClick={() => void handleTestTeam()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#D8D3C8] bg-[#FAF8F4] px-3.5 py-2 text-xs font-medium text-[#2F4F42] transition-colors hover:bg-[#EFEBE2] disabled:opacity-50 whitespace-nowrap"
              >
                {testingTeam ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Verbindung testen</span>
              </button>

              {teamApiKey && (
                <button
                  type="button"
                  data-testid="remove-team-key-btn"
                  disabled={isTeamBusy}
                  onClick={() => void handleRemoveTeam()}
                  className="ml-auto inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E6C0B8] bg-white px-3 py-2 text-xs font-medium text-[#9A3A2B] transition-colors hover:bg-[#FDF1EE] disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Entfernen</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] px-4 py-3 text-xs text-[#4F4C46]">
            <span>
              {teamApiKey
                ? `Teamleader ${team.leaderName} hat einen gemeinsamen Gemini API-Schlüssel hinterlegt. Ihre KI-Funktionen sind einsatzbereit.`
                : `Teamleader ${team.leaderName} hat noch keinen Team-Schlüssel hinterlegt. Sie können alternativ Ihren persönlichen Schlüssel verwenden.`}
            </span>
            {teamApiKey && (
              <button
                type="button"
                disabled={testingTeam}
                onClick={() => void handleTestTeam()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#D8D3C8] bg-white px-3 py-1.5 text-xs font-medium text-[#2F4F42] hover:bg-[#EFEBE2] disabled:opacity-50 whitespace-nowrap"
              >
                {testingTeam ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Verbindung prüfen</span>
              </button>
            )}
          </div>
        )}

        {renderFeedback(teamFeedback, 'team-ai-key-feedback')}
      </section>
    );
  };

  if (mode === 'team-only') {
    return renderTeamSection();
  }

  const isPersonalBusy =
    busyAction === 'save-personal-api-key' ||
    busyAction === 'remove-personal-api-key' ||
    testingPersonal;

  return (
    <div data-testid="ai-api-key-settings-panel" className="space-y-5">
      {/* Active Key Source Summary */}
      <div className="flex items-start gap-3 rounded-2xl border border-[#DCE5DF] bg-[#F4F8F5] px-4 py-3.5 text-xs leading-relaxed text-[#233E33]">
        <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
        <div className="space-y-1">
          <p className="font-semibold text-[#1B3329]">
            {activeApiKeySource === 'team'
              ? `Aktiver KI-Schlüssel: Gemeinsamer Team-Schlüssel („${team?.name ?? 'Team'}“)`
              : activeApiKeySource === 'user'
                ? 'Aktiver KI-Schlüssel: Ihr persönlicher Gemini API-Schlüssel'
                : 'Noch kein eigener Gemini API-Schlüssel hinterlegt'}
          </p>
          <p className="text-[#3C564B]">
            Für KI-Tintenabdrücke und die automatische Fingerkuppen-Erkennung wird ein eigener
            Google Gemini API-Schlüssel (mit freigeschalteter Bildgenerierung in Google AI Studio)
            verwendet. Vorrang-Regel: Team-Schlüssel vor persönlichem Schlüssel.
          </p>
        </div>
      </div>

      {/* Team Key Section (if user is in a team) */}
      {renderTeamSection()}

      {/* Personal Key Section */}
      <section
        data-testid="personal-ai-key-section"
        className="rounded-2xl border border-[#E5E0D5] bg-[#FCFBF9] p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-[#23221F]">
              Persönlicher Gemini API-Schlüssel
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-[#6E6A61]">
              {user
                ? 'Wird privat in Ihrem Google-Konto gespeichert und steht auf allen Ihren Geräten zur Verfügung (nur für Sie sichtbar).'
                : 'Wird lokal auf diesem Computer gespeichert. Nach einer Google-Anmeldung wird der Schlüssel zusätzlich privat mit Ihrem Konto synchronisiert.'}
            </p>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap ${
              personalApiKey
                ? 'border border-[#C2DEC9] bg-[#EDF7F0] text-[#1F5337]'
                : 'border border-[#E5E0D5] bg-white text-[#6E6A61]'
            }`}
          >
            {personalApiKey ? 'Hinterlegt' : 'Nicht hinterlegt'}
          </span>
        </div>

        <div className="space-y-3">
          <div>
            <label
              htmlFor="personal-gemini-key-input"
              className="flex items-center justify-between text-xs font-medium text-[#3B3934]"
            >
              <span>Ihr Gemini API-Schlüssel</span>
              {personalApiKey && (
                <span className="font-mono text-[11px] text-[#6B675E]">
                  Gespeichert: {maskGeminiApiKey(personalApiKey)}
                </span>
              )}
            </label>
            <div className="relative mt-1.5">
              <input
                id="personal-gemini-key-input"
                data-testid="personal-gemini-key-input"
                type={showPersonal ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={personalDraft}
                onChange={(e) => {
                  setPersonalDraft(e.target.value);
                  setPersonalFeedback(null);
                }}
                placeholder="AIzaSy…"
                className="w-full rounded-xl border border-[#DDD7CA] bg-white py-2.5 pl-3.5 pr-11 font-mono text-xs text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPersonal((v) => !v)}
                aria-label={showPersonal ? 'Schlüssel verbergen' : 'Schlüssel anzeigen'}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded-lg p-1.5 text-[#78746B] hover:bg-[#F3EFE7] hover:text-[#23221F]"
              >
                {showPersonal ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="save-personal-key-btn"
              disabled={isPersonalBusy || !normalizeGeminiApiKey(personalDraft)}
              onClick={() => void handleSavePersonal()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#4A6B5D] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#3B574B] disabled:opacity-50 whitespace-nowrap"
            >
              {busyAction === 'save-personal-api-key' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Schlüssel speichern</span>
            </button>

            <button
              type="button"
              data-testid="test-personal-key-btn"
              disabled={isPersonalBusy || (!normalizeGeminiApiKey(personalDraft) && !personalApiKey)}
              onClick={() => void handleTestPersonal()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#D8D3C8] bg-white px-3.5 py-2 text-xs font-medium text-[#2F4F42] transition-colors hover:bg-[#EFEBE2] disabled:opacity-50 whitespace-nowrap"
            >
              {testingPersonal ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Verbindung testen</span>
            </button>

            {personalApiKey && (
              <button
                type="button"
                data-testid="remove-personal-key-btn"
                disabled={isPersonalBusy}
                onClick={() => void handleRemovePersonal()}
                className="ml-auto inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E6C0B8] bg-white px-3 py-2 text-xs font-medium text-[#9A3A2B] transition-colors hover:bg-[#FDF1EE] disabled:opacity-50 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Entfernen</span>
              </button>
            )}
          </div>
        </div>

        {renderFeedback(personalFeedback, 'personal-ai-key-feedback')}

        <p className="border-t border-[#EAE4D8] pt-3 text-[11px] leading-relaxed text-[#78746B]">
          <strong className="font-semibold text-[#3B3934]">Datenschutz &amp; Sicherheit:</strong>{' '}
          Ihr Schlüssel wird ausschließlich verschlüsselt übertragen, niemals in Protokollen
          gespeichert und nach dem Verlassen eines Teams automatisch getrennt.
        </p>
      </section>
    </div>
  );
}
