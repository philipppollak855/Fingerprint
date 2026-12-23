import { useEffect, useState } from 'react';
import { Check, KeyRound, Monitor, Server, SlidersHorizontal, Wifi, WifiOff, X } from 'lucide-react';
import {
  HAS_FIXED_OFFICE_SERVER,
  type FieldSettings,
  type TriggerSensitivity,
} from '../../field/types';
import { getSessionSyncToken, setSessionSyncToken } from '../../services/authTokenStore';

interface FieldSettingsSheetProps {
  open: boolean;
  settings: FieldSettings;
  onClose: () => void;
  onSave: (next: FieldSettings) => void;
  onOpenDesktopApp?: () => void;
  onOpenHome?: () => void;
}

export function FieldSettingsSheet({
  open,
  settings,
  onClose,
  onSave,
  onOpenDesktopApp,
  onOpenHome,
}: FieldSettingsSheetProps) {
  const [draft, setDraft] = useState<FieldSettings>(settings);
  const [tokenDraft, setTokenDraft] = useState<string>(() => getSessionSyncToken());

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setTokenDraft(getSessionSyncToken());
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
    setSessionSyncToken(tokenDraft);
    onSave(draft);
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="field-settings-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#181715]/55 backdrop-blur-xs sm:items-center sm:p-4"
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
              <p className="text-xs text-[#6E6A61]">Übertragung & Kamera-Assistent</p>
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
          {/* 1. Auto-Sync on Wi-Fi/Network */}
          <div className="flex items-center justify-between gap-4 rounded-2xl border border-[#E7E2D7] bg-[#FAF8F4] p-4">
            <div className="flex items-start gap-3">
              <Wifi className="mt-0.5 h-5 w-5 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-[#23221F]">
                  Automatische Übertragung bei WLAN/Netz
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-[#6E6A61]">
                  Gespeicherte Fälle werden automatisch ans Büro gesendet, sobald wieder Empfang
                  besteht.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.autoSyncOnWifi}
              aria-label="Automatische Übertragung bei WLAN oder Netz"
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

          {/* 2. Offline simulation toggle */}
          <div className="flex items-center justify-between gap-4 rounded-2xl border border-[#E7E2D7] bg-[#FAF8F4] p-4">
            <div className="flex items-start gap-3">
              <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-[#8B5A12]" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-[#23221F]">
                  Offline-Modus simulieren
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-[#6E6A61]">
                  Testet das Arbeiten ohne Empfang: Fälle bleiben sicher im Tresor und senden erst
                  später.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.offlineSimulation}
              aria-label="Offline-Modus simulieren"
              onClick={() =>
                setDraft((prev) => ({ ...prev, offlineSimulation: !prev.offlineSimulation }))
              }
              className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full p-1 transition-colors ${
                draft.offlineSimulation ? 'bg-[#9B6919]' : 'bg-[#CFC9BC]'
              }`}
            >
              <span
                className={`inline-block h-6 w-6 rounded-full bg-white shadow-xs transition-transform ${
                  draft.offlineSimulation ? 'translate-x-6' : 'translate-x-0'
                }`}
              />
            </button>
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
                    desc: 'Sehr strenge Schärfeprüfung',
                  },
                  {
                    id: 'gentle' as TriggerSensitivity,
                    title: 'Sanft',
                    desc: 'Löst auch bei feinen Linien leichter aus',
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

          {/* 4. Office Connection */}
          <div className="space-y-3 rounded-2xl border border-[#E7E2D7] bg-white p-4">
            <div className="flex items-start gap-2.5">
              <Server className="mt-0.5 h-5 w-5 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-[#23221F]">Büro-Verbindung</p>
                <p className="mt-0.5 text-xs text-[#6E6A61]">
                  {HAS_FIXED_OFFICE_SERVER
                    ? 'Diese Firmen-App ist bereits fest mit Ihrem Büro-Empfang verbunden.'
                    : 'Wählen Sie zwischen Demo-Übertragung oder einer eigenen Büro-Adresse.'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={draft.syncMode === 'demo'}
                onClick={() => setDraft((prev) => ({ ...prev, syncMode: 'demo' }))}
                className={`min-h-[46px] rounded-xl border px-3 text-sm font-medium transition-colors ${
                  draft.syncMode === 'demo'
                    ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#213B30]'
                    : 'border-[#E2DCD0] bg-[#FAF8F4] text-[#3E3C37]'
                }`}
              >
                Demo-Modus
              </button>
              <button
                type="button"
                aria-pressed={draft.syncMode === 'custom'}
                onClick={() => setDraft((prev) => ({ ...prev, syncMode: 'custom' }))}
                className={`min-h-[46px] rounded-xl border px-3 text-sm font-medium transition-colors ${
                  draft.syncMode === 'custom'
                    ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#213B30]'
                    : 'border-[#E2DCD0] bg-[#FAF8F4] text-[#3E3C37]'
                }`}
              >
                Eigene Büro-Adresse
              </button>
            </div>

            {draft.syncMode === 'custom' && (
              <div className="space-y-1.5 pt-1">
                <label
                  htmlFor="office-server-url"
                  className="block text-xs font-medium text-[#46443F]"
                >
                  Adresse des Büro-Empfangs
                </label>
                <input
                  id="office-server-url"
                  type="url"
                  value={draft.officeServerUrl}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, officeServerUrl: e.target.value }))
                  }
                  placeholder="https://buero.ihre-firma.de"
                  className="min-h-[48px] w-full rounded-xl border border-[#D8D1C3] bg-[#FAF8F4] px-3.5 text-sm text-[#23221F] focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
                />
                <p className="text-[11px] text-[#78746B]">
                  Es genügt die Büro-Adresse (z. B. <span className="font-mono">https://buero.firma.de</span>) –
                  der Empfangspfad wird automatisch ergänzt.
                </p>
              </div>
            )}

            {/* Optional in-memory device security key */}
            <div className="space-y-1.5 border-t border-[#EFEBE2] pt-3">
              <label
                htmlFor="field-security-key"
                className="flex items-center gap-1.5 text-xs font-medium text-[#46443F]"
              >
                <KeyRound className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                <span>Geräte-Sicherheitsschlüssel (optional)</span>
              </label>
              <input
                id="field-security-key"
                type="password"
                autoComplete="off"
                value={tokenDraft}
                onChange={(e) => setTokenDraft(e.target.value)}
                placeholder="Nur nötig, wenn das Büro einen Schutzschlüssel aktiviert hat"
                className="min-h-[46px] w-full rounded-xl border border-[#D8D1C3] bg-[#FAF8F4] px-3.5 text-sm text-[#23221F] focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
              />
              <p className="text-[11px] text-[#78746B]">
                Bleibt ausschließlich während dieser Sitzung im Arbeitsspeicher und schützt die
                Übertragung sensibler Aufnahmen.
              </p>
            </div>
          </div>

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
        <div className="border-t border-[#EAE5DA] bg-[#FAF8F4] px-5 py-4">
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
