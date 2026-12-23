import {
  CheckCircle2,
  ChevronRight,
  Clock,
  Cloud,
  CloudUpload,
  Fingerprint,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  Settings,
  WifiOff,
} from 'lucide-react';
import type { FieldCase, FieldSettings, FieldSyncStatus } from '../../field/types';
import { SYNC_STATUS_META } from '../../field/types';
import { formatGermanDateTime, formatSortedPersonName } from '../../field/nameParser';

interface VaultHomeProps {
  cases: FieldCase[];
  settings: FieldSettings;
  syncProgressMap: Record<string, number>;
  syncNoticeMap?: Record<string, string>;
  cloudUserEmail?: string | null;
  cloudAuthReady?: boolean;
  cloudSigningIn?: boolean;
  cloudAuthError?: string | null;
  onCloudSignIn?: () => void;
  onCloudSignOut?: () => void;
  onStartNewCase: () => void;
  onOpenCase: (caseId: string) => void;
  onSyncAllPending: () => void;
  onOpenSettings: () => void;
  onDisableOfflineSim: () => void;
}

export function SyncStatusBadge({ status }: { status: FieldSyncStatus }) {
  const meta = SYNC_STATUS_META[status];
  const Icon =
    status === 'synced'
      ? CheckCircle2
      : status === 'syncing'
        ? Loader2
        : Clock;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
    >
      <Icon
        className={`h-3.5 w-3.5 shrink-0 ${status === 'syncing' ? 'animate-spin' : ''}`}
        aria-hidden="true"
      />
      <span>{meta.label}</span>
    </span>
  );
}

export function VaultHome({
  cases,
  settings,
  syncProgressMap,
  syncNoticeMap = {},
  cloudUserEmail,
  cloudAuthReady = true,
  cloudSigningIn = false,
  cloudAuthError,
  onCloudSignIn,
  onCloudSignOut,
  onStartNewCase,
  onOpenCase,
  onSyncAllPending,
  onOpenSettings,
  onDisableOfflineSim,
}: VaultHomeProps) {
  const pendingCount = cases.filter((c) => c.syncStatus === 'local_saved').length;
  const isAnySyncing = cases.some((c) => c.syncStatus === 'syncing');

  return (
    <div className="min-h-screen bg-[#F7F5F0] text-[#23221F]">
      {/* Compact 56px sticky top bar (stays well below 15% mobile viewport cap) */}
      <header className="sticky top-0 z-30 h-14 border-b border-[#E5E0D5] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#4A6B5D] text-white">
              <Fingerprint className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold tracking-tight text-[#23221F]">
                AbdruckMobil
              </h1>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Einstellungen öffnen"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#4D4A44] transition-colors hover:bg-[#F2EFE8] focus-visible:outline-2 focus-visible:outline-[#4A6B5D]"
          >
            <Settings className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-5 pb-12 sm:px-6 sm:py-7">
        {/* Cloud Sync Status / Google Sign-In bar (24/7 sync without running office PC) */}
        {cloudAuthReady && (
          <div className="flex flex-col gap-3 rounded-2xl border border-[#E5E0D5] bg-white px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3 min-w-0">
              <div
                className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  cloudUserEmail
                    ? 'bg-[#E9F4ED] text-[#215C38]'
                    : 'bg-[#F3EFE7] text-[#5F5C55]'
                }`}
              >
                <Cloud className="h-4.5 w-4.5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                {cloudUserEmail ? (
                  <>
                    <p className="text-sm font-semibold text-[#23221F]">
                      Cloud-Sync aktiv (rund um die Uhr)
                    </p>
                    <p className="truncate text-xs text-[#615D56]">
                      Angemeldet als {cloudUserEmail} – Sendungen funktionieren auch bei ausgeschaltetem Büro-PC.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-[#23221F]">
                      Cloud-Übertragung (ohne laufenden Büro-PC)
                    </p>
                    <p className="text-xs text-[#615D56]">
                      Einmalig mit Google anmelden, damit Aufnahmen jederzeit sicher ins Büro übertragen werden.
                    </p>
                  </>
                )}
                {cloudAuthError && (
                  <p className="mt-1 text-xs font-medium text-[#9B2C2C]">{cloudAuthError}</p>
                )}
              </div>
            </div>

            {cloudUserEmail ? (
              <button
                type="button"
                onClick={onCloudSignOut}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-[#FAF8F4] px-3.5 py-2 text-xs font-semibold text-[#4D4A44] hover:bg-[#EFEBE2] whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Abmelden</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={cloudSigningIn}
                onClick={onCloudSignIn}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-4 py-2 text-xs font-semibold text-[#254337] transition-colors hover:bg-[#DFEBE4] disabled:opacity-60 whitespace-nowrap"
              >
                {cloudSigningIn ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{cloudSigningIn ? 'Anmeldung läuft…' : 'Mit Google anmelden'}</span>
              </button>
            )}
          </div>
        )}

        {/* Offline simulation notice */}
        {settings.offlineSimulation && (
          <div
            role="status"
            className="flex flex-col gap-3 rounded-2xl border border-[#E9D4AA] bg-[#FCF6E8] p-4 text-[#744D12] sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-3">
              <WifiOff className="mt-0.5 h-5 w-5 shrink-0 text-[#9B6919]" aria-hidden="true" />
              <div className="space-y-0.5">
                <p className="text-sm font-semibold">Offline-Modus aktiv</p>
                <p className="text-xs leading-relaxed">
                  Aufnahmen werden sicher auf diesem Gerät gespeichert und später automatisch ans Büro gesendet.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onDisableOfflineSim}
              className="min-h-[44px] shrink-0 rounded-xl border border-[#D8BE89] bg-white px-4 py-2 text-xs font-semibold text-[#5E3E0D] hover:bg-[#FAF2DE] whitespace-nowrap"
            >
              Online schalten
            </button>
          </div>
        )}

        {/* Prominent Primary Action (min 56px height, one-handed friendly) */}
        <section aria-label="Neuen Fall starten" className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-[#23221F]">
              Lokaler Tresor
            </h2>
            <p className="mt-0.5 text-sm text-[#615D56]">
              Alle aufgenommenen Fingerabdrücke sind sicher auf diesem Gerät hinterlegt.
            </p>
          </div>

          <button
            type="button"
            onClick={onStartNewCase}
            className="flex min-h-[58px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#4A6B5D] px-6 py-3.5 text-base font-semibold text-white shadow-sm transition-all hover:bg-[#3B574B] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D] sm:w-auto sm:min-w-[260px] whitespace-nowrap"
          >
            <Plus className="h-5 w-5 stroke-[2.5] shrink-0" aria-hidden="true" />
            <span>Neuen Fall starten</span>
          </button>
        </section>

        {/* Pending queue sync banner when online */}
        {pendingCount > 0 && !settings.offlineSimulation && (
          <div className="flex flex-col gap-3 rounded-2xl border border-[#E5E0D5] bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FBF3E4] text-[#8B5A12]">
                <CloudUpload className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <p className="text-sm font-semibold text-[#23221F] tabular-nums">
                  {pendingCount === 1
                    ? '1 Fall wartet auf Übertragung ans Büro'
                    : `${pendingCount} Fälle warten auf Übertragung ans Büro`}
                </p>
                <p className="text-xs text-[#6E6A61]">
                  Tippen Sie zum sofortigen Senden aller offenen Fälle.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isAnySyncing}
              onClick={onSyncAllPending}
              className="min-h-[48px] shrink-0 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-4 py-2.5 text-sm font-semibold text-[#2B493C] transition-colors hover:bg-[#E0EBE5] disabled:opacity-60 whitespace-nowrap"
            >
              {isAnySyncing ? 'Wird gesendet…' : 'Jetzt ans Büro senden'}
            </button>
          </div>
        )}

        {/* Vault Case List */}
        <section aria-labelledby="vault-list-heading" className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 id="vault-list-heading" className="text-sm font-semibold text-[#5F5C55]">
              Gespeicherte Fälle
            </h3>
            <span className="text-xs text-[#78746B] tabular-nums">
              {cases.length} {cases.length === 1 ? 'Fall' : 'Fälle'}
            </span>
          </div>

          {cases.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-[#D8D2C5] bg-white px-6 py-12 text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#F2EFE8] text-[#5F5C55]">
                <Fingerprint className="h-7 w-7" aria-hidden="true" />
              </div>
              <h4 className="mt-4 text-base font-semibold text-[#23221F]">
                Noch keine Fälle aufgenommen
              </h4>
              <p className="mx-auto mt-1 max-w-xs text-sm text-[#6E6A61]">
                Starten Sie oben über „Neuen Fall starten“, um den ersten Fingerabdruck aufzunehmen.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {cases.map((item) => {
                const progress = syncProgressMap[item.caseId];
                const previewCaps = item.captures.slice(0, 4);
                const extraCount = Math.max(0, item.captures.length - 4);

                return (
                  <button
                    key={item.caseId}
                    type="button"
                    onClick={() => onOpenCase(item.caseId)}
                    className="group flex w-full flex-col justify-between gap-4 rounded-2xl border border-[#E5E0D5] bg-white p-4 text-left shadow-xs transition-all hover:border-[#C9C1B2] active:scale-[0.995] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D]"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h4 className="truncate text-[17px] font-semibold text-[#23221F]">
                            {formatSortedPersonName(item)}
                          </h4>
                          <p className="mt-0.5 text-xs text-[#78746B] tabular-nums">
                            {formatGermanDateTime(item.createdAt)} · {item.captures.length}{' '}
                            {item.captures.length === 1 ? 'Abdruck' : 'Abdrücke'}
                          </p>
                        </div>
                        <ChevronRight
                          className="mt-1 h-5 w-5 shrink-0 text-[#A8A297] transition-transform group-hover:translate-x-0.5 group-hover:text-[#4A6B5D]"
                          aria-hidden="true"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <SyncStatusBadge status={item.syncStatus} />
                        <span className="font-mono text-[11px] text-[#8E897F] tabular-nums">
                          {item.caseId}
                        </span>
                      </div>

                      {item.syncStatus === 'syncing' && typeof progress === 'number' && (
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E3EDF7]">
                          <div
                            className="h-full rounded-full bg-[#2563A6] transition-all duration-200"
                            style={{ width: `${progress}%` }}
                          />
                        </div>
                      )}

                      {item.syncStatus === 'local_saved' && syncNoticeMap[item.caseId] && (
                        <p className="rounded-lg bg-[#FDF4E8] px-2.5 py-1.5 text-[11px] leading-snug text-[#8A5410]">
                          {syncNoticeMap[item.caseId]}
                        </p>
                      )}
                    </div>

                    {/* Thumbnail previews */}
                    <div className="flex items-center gap-2 border-t border-[#F2EFE8] pt-3">
                      {previewCaps.length === 0 ? (
                        <span className="text-xs text-[#888379]">
                          Noch keine Aufnahme hinzugefügt
                        </span>
                      ) : (
                        <>
                          {previewCaps.map((cap) => (
                            <div
                              key={cap.captureId}
                              className="h-12 w-10 overflow-hidden rounded-lg border border-[#E5E0D5] bg-[#F5F2EB]"
                            >
                              <img
                                src={cap.contrastPreviewDataUrl || cap.originalDataUrl}
                                alt={cap.fingerLabel}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                            </div>
                          ))}
                          {extraCount > 0 && (
                            <span className="flex h-12 min-w-[40px] items-center justify-center rounded-lg bg-[#F3EFE7] px-2 text-xs font-semibold text-[#5F5C55] tabular-nums">
                              +{extraCount}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
