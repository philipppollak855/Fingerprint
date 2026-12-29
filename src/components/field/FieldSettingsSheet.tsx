import { useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Loader2,
  LogIn,
  LogOut,
  Monitor,
  SlidersHorizontal,
  SunDim,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import type { FieldSettings, TriggerSensitivity } from '../../field/types';
import type { UseAppUpdaterResult } from '../../hooks/useAppUpdater';
import { AppUpdateSettingsCard } from '../AppUpdateBanner';

interface FieldSettingsSheetProps {
  open: boolean;
  settings: FieldSettings;
  updater?: UseAppUpdaterResult;
  cloudUserEmail?: string | null;
  cloudSigningIn?: boolean;
  cloudAuthError?: string | null;
  userCode?: string | null;
  teamName?: string | null;
  pendingInviteCount?: number;
  onOpenTeam?: () => void;
  onCloudSignIn?: () => void;
  onCloudSignOut?: () => void;
  onClose: () => void;
  onSave: (next: FieldSettings) => void;
  onOpenDesktopApp?: () => void;
  onOpenHome?: () => void;
}

export function FieldSettingsSheet({
  open,
  settings,
  updater,
  cloudUserEmail,
  cloudSigningIn = false,
  cloudAuthError,
  userCode,
  teamName,
  pendingInviteCount = 0,
  onOpenTeam,
  onCloudSignIn,
  onCloudSignOut,
  onClose,
  onSave,
  onOpenDesktopApp,
  onOpenHome,
}: FieldSettingsSheetProps) {
  const [draft, setDraft] = useState<FieldSettings>(settings);
  const [copiedId, setCopiedId] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft({ ...settings, offlineSimulation: false });
    }
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  function handleSave() {
    onSave({ ...draft, offlineSimulation: false });
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="field-settings-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#181715]/55 pt-[env(safe-area-inset-top)] backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white text-[#23221F] shadow-2xl sm:rounded-3xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#EAE5DA] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#EDF3F0] text-[#4A6B5D]">
              <SlidersHorizontal className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="field-settings-title" className="text-base font-semibold text-[#23221F]">
                Einstellungen
              </h2>
              <p className="text-xs text-[#6E6A61]">Cloud-Konto &amp; Kamera-Assistent</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Einstellungen schließen"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#5F5C55] hover:bg-[#F2EFE8]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="space-y-5 overflow-y-auto px-5 py-5">
          {/* 1. Production Cloud Account */}
          <div className="space-y-3 rounded-2xl border border-[#E7E2D7] bg-[#FAF8F4] p-4">
            <div className="flex items-start gap-3">
              <div
                className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  cloudUserEmail
                    ? 'bg-[#E9F4ED] text-[#215C38]'
                    : 'bg-[#EDF3F0] text-[#4A6B5D]'
                }`}
              >
                <Cloud className="h-4.5 w-4.5" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[#23221F]">
                  {cloudUserEmail ? 'Cloud-Konto verbunden' : 'Cloud-Konto anmelden'}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-[#6E6A61]">
                  {cloudUserEmail
                    ? `Angemeldet als ${cloudUserEmail}. Alle Aufnahmen werden sicher ans Büro übertragen.`
                    : 'Melden Sie sich einmalig mit Google an, damit Fälle rund um die Uhr direkt im Büro ankommen.'}
                </p>
                {cloudAuthError && (
                  <p className="mt-1.5 text-xs font-medium text-[#9B2C2C]">{cloudAuthError}</p>
                )}
              </div>
            </div>

            {cloudUserEmail ? (
              <button
                type="button"
                onClick={onCloudSignOut}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#D8D1C3] bg-white px-4 text-xs font-semibold text-[#46443F] hover:bg-[#EFEBE2]"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Von Cloud abmelden</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={cloudSigningIn}
                onClick={onCloudSignIn}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#4A6B5D] px-4 text-xs font-semibold text-white hover:bg-[#3B574B] disabled:opacity-60"
              >
                {cloudSigningIn ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{cloudSigningIn ? 'Anmeldung läuft…' : 'Mit Google anmelden'}</span>
              </button>
            )}
          </div>

          {/* 1b. Unique User-ID & Team */}
          {onOpenTeam && (
            <div className="space-y-3 rounded-2xl border border-[#E7E2D7] bg-[#FAF8F4] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EDF3F0] text-[#4A6B5D]">
                    <Users className="h-4.5 w-4.5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#23221F]">
                      Benutzer-ID &amp; Team
                    </p>
                    {userCode ? (
                      <div className="mt-1 flex items-center gap-2">
                        <span className="font-mono text-sm font-semibold tracking-wider text-[#23221F]">
                          {userCode}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(userCode);
                              setCopiedId(true);
                              setTimeout(() => setCopiedId(false), 1800);
                            } catch {
                              // ignore
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#D8D1C3] bg-white px-2 py-0.5 text-[11px] font-medium text-[#2D4A3E]"
                        >
                          {copiedId ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          {copiedId ? 'Kopiert' : 'Kopieren'}
                        </button>
                      </div>
                    ) : (
                      <p className="mt-0.5 text-xs text-[#6E6A61]">
                        Wird nach Google-Anmeldung automatisch vergeben.
                      </p>
                    )}
                    <p className="mt-1 text-xs text-[#6E6A61]">
                      {teamName
                        ? `Aktives Team: ${teamName}`
                        : 'Einzelkonto – nur Sie sehen Ihre Daten.'}
                    </p>
                  </div>
                </div>
              </div>

              <button
                type="button"
                data-testid="mobile-open-team-btn"
                onClick={onOpenTeam}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#4A6B5D]/35 bg-white px-4 text-xs font-semibold text-[#2D4A3E] hover:bg-[#EDF3F0]"
              >
                <Users className="h-4 w-4" aria-hidden="true" />
                <span>Team &amp; Einladungen verwalten</span>
                {pendingInviteCount > 0 && (
                  <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#2D4A3E] px-1.5 text-[11px] font-semibold text-white">
                    {pendingInviteCount}
                  </span>
                )}
              </button>
            </div>
          )}

          {/* 2. Auto-Sync on Wi-Fi/Network */}
          <div className="flex items-center justify-between gap-4 rounded-2xl border border-[#E7E2D7] bg-[#FAF8F4] p-4">
            <div className="flex items-start gap-3">
              <Wifi className="mt-0.5 h-5 w-5 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-[#23221F]">
                  Automatische Übertragung bei Empfang
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-[#6E6A61]">
                  Gespeicherte Fälle werden automatisch über die Cloud ans Büro gesendet, sobald
                  Netz verfügbar ist.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.autoSyncOnWifi}
              aria-label="Automatische Übertragung bei Empfang"
              onClick={() =>
                setDraft((prev) => ({ ...prev, autoSyncOnWifi: !prev.autoSyncOnWifi }))
              }
              className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full p-1 transition-colors ${
                draft.autoSyncOnWifi ? 'bg-[#4A6B5D]' : 'bg-[#CFC9BC]'
              }`}
            >
              <span
                className={`inline-block h-6 w-6 rounded-full bg-white shadow-xs transition-transform ${
                  draft.autoSyncOnWifi ? 'translate-x-6' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {/* 2b. Difficult / Elderly Skin Mode */}
          <div className="space-y-2.5 rounded-2xl border border-[#DCE5DF] bg-[#F4F8F5] p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <SunDim className="mt-0.5 h-5 w-5 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
                <div>
                  <p className="text-sm font-semibold text-[#23221F]">
                    Schwierige Haut / Senioren-Modus
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-[#57544D]">
                    Startet mit leicht abgesenkter Belichtung (−0,7 EV, bei Glanz automatisch weiter
                    abgesenkt), kombiniert 5 Aufnahmen gegen Rauschen und erkennt flache Hautlinien
                    zuverlässiger.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                data-testid="settings-senior-skin-switch"
                aria-checked={Boolean(draft.seniorSkinMode)}
                aria-label="Schwierige Haut oder Senioren-Modus"
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    seniorSkinMode: !prev.seniorSkinMode,
                  }))
                }
                className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full p-1 transition-colors ${
                  draft.seniorSkinMode ? 'bg-[#4A6B5D]' : 'bg-[#CFC9BC]'
                }`}
              >
                <span
                  className={`inline-block h-6 w-6 rounded-full bg-white shadow-xs transition-transform ${
                    draft.seniorSkinMode ? 'translate-x-6' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            {draft.seniorSkinMode && (
              <p className="rounded-xl bg-white/85 px-3 py-2 text-[11px] leading-relaxed text-[#385347]">
                Praxis-Tipp: Direkten Blitz ausschalten, stattdessen weiches Licht seitlich
                (15–30°) nutzen und ggf. Daumen, Ringfinger oder die seitliche Kuppe testen.
              </p>
            )}
          </div>

          {/* 3. Trigger sensitivity */}
          <div className="space-y-2.5 rounded-2xl border border-[#E7E2D7] bg-white p-4">
            <div>
              <p className="text-sm font-semibold text-[#23221F]">Auslöse-Empfindlichkeit</p>
              <p className="mt-0.5 text-xs text-[#6E6A61]">
                Wie streng der Kamera-Assistent Schärfe und Ruhighalten prüft.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              {(
                [
                  {
                    id: 'normal' as TriggerSensitivity,
                    title: 'Normal',
                    desc: 'Ausgewogene Schärfeprüfung',
                  },
                  {
                    id: 'gentle' as TriggerSensitivity,
                    title: 'Sanft',
                    desc: 'Löst auch bei sehr feinen Linien leichter aus',
                  },
                ]
              ).map((option) => {
                const active = draft.triggerSensitivity === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setDraft((prev) => ({ ...prev, triggerSensitivity: option.id }))
                    }
                    className={`flex min-h-[60px] flex-col items-start justify-center rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                      active
                        ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#213B30]'
                        : 'border-[#E2DCD0] bg-[#FAF8F4] text-[#3E3C37] hover:bg-[#EFEBE2]'
                    }`}
                  >
                    <span className="text-sm font-semibold">{option.title}</span>
                    <span className="mt-0.5 text-[11px] leading-snug text-[#615D56]">
                      {option.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {updater && <AppUpdateSettingsCard updater={updater} compact />}

          {(onOpenDesktopApp || onOpenHome) && (
            <div className="space-y-2 rounded-2xl border border-[#E7E2D7] bg-[#FAF8F4] p-4">
              <p className="text-xs font-semibold text-[#5F5C55]">Anwendung wechseln</p>
              <div className="flex flex-wrap gap-2">
                {onOpenDesktopApp && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenDesktopApp();
                    }}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl border border-[#D8D1C3] bg-white px-3.5 text-xs font-semibold text-[#23221F] hover:bg-[#EFEBE2] whitespace-nowrap"
                  >
                    <Monitor className="h-4 w-4 text-[#4A6B5D]" aria-hidden="true" />
                    <span>Büro-App (Desktop) öffnen</span>
                  </button>
                )}
                {onOpenHome && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenHome();
                    }}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#D8D1C3] bg-white px-3.5 text-xs font-medium text-[#5F5C55] hover:bg-[#EFEBE2] whitespace-nowrap"
                  >
                    Startauswahl
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-[#EAE5DA] bg-[#FAF8F4] px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={handleSave}
            className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl bg-[#4A6B5D] px-5 text-base font-semibold text-white transition-colors hover:bg-[#3B574B]"
          >
            <Check className="h-5 w-5" aria-hidden="true" />
            <span>Einstellungen speichern</span>
          </button>
        </div>
      </div>
    </div>
  );
}
