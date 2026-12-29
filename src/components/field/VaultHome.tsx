import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  CloudUpload,
  Fingerprint,
  Loader2,
  LogIn,
  Plus,
  Settings,
} from 'lucide-react';
import type { FieldCase, FieldSyncStatus } from '../../field/types';
import { SYNC_STATUS_META } from '../../field/types';
import { formatGermanDateTime, formatSortedPersonName } from '../../field/nameParser';
import { PWAInstallButton } from '../PWAInstallButton';

interface VaultHomeProps {
  cases: FieldCase[];
  syncProgressMap: Record<string, number>;
  syncNoticeMap?: Record<string, string>;
  cloudUserEmail?: string | null;
  cloudSigningIn?: boolean;
  cloudAuthError?: string | null;
  onCloudSignIn?: () => void;
  onCloudSignOut?: () => void;
  onStartNewCase: () => void;
  onOpenCase: (caseId: string) => void;
  onSyncAllPending: () => void;
  onOpenSettings: () => void;
  topBanner?: React.ReactNode;
}

const MOBILE_PAGE_SIZE = 3;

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
      className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap lg:gap-1.5 lg:px-2.5 lg:py-1 lg:text-xs ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
    >
      <Icon
        className={`h-3 w-3 shrink-0 lg:h-3.5 lg:w-3.5 ${status === 'syncing' ? 'animate-spin' : ''}`}
        aria-hidden="true"
      />
      <span>{meta.label}</span>
    </span>
  );
}

export function VaultHome({
  cases,
  syncProgressMap,
  syncNoticeMap = {},
  cloudUserEmail,
  cloudSigningIn = false,
  cloudAuthError,
  onCloudSignIn,
  onStartNewCase,
  onOpenCase,
  onSyncAllPending,
  onOpenSettings,
  topBanner,
}: VaultHomeProps) {
  const [mobilePage, setMobilePage] = useState(0);

  const pendingCount = cases.filter((c) => c.syncStatus === 'local_saved').length;
  const isAnySyncing = cases.some((c) => c.syncStatus === 'syncing');

  const totalMobilePages = Math.max(1, Math.ceil(cases.length / MOBILE_PAGE_SIZE));
  const safeMobilePage = Math.min(mobilePage, totalMobilePages - 1);
  const mobilePageCases = cases.slice(
    safeMobilePage * MOBILE_PAGE_SIZE,
    safeMobilePage * MOBILE_PAGE_SIZE + MOBILE_PAGE_SIZE,
  );

  useEffect(() => {
    if (mobilePage > totalMobilePages - 1) {
      setMobilePage(Math.max(0, totalMobilePages - 1));
    }
  }, [mobilePage, totalMobilePages]);

  const latestCase = cases[0] ?? null;

  return (
    <div
      data-testid="vault-home"
      className="flex h-[100dvh] flex-col overflow-hidden bg-[#F7F5F0] text-[#23221F] lg:block lg:h-auto lg:min-h-screen lg:overflow-visible"
    >
      {/* Compact top bar */}
      <header className="shrink-0 border-b border-[#E5E0D5] bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur-md lg:sticky lg:top-0 lg:z-30">
        <div className="mx-auto flex h-13 max-w-6xl items-center justify-between gap-2 px-3.5 sm:px-6 lg:h-14">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#4A6B5D] text-white lg:h-9 lg:w-9">
              <Fingerprint className="h-4.5 w-4.5 lg:h-5 lg:w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold tracking-tight text-[#23221F] lg:text-base">
                AbdruckMobil
              </h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {cloudUserEmail ? (
              <span
                title={`Cloud aktiv (${cloudUserEmail})`}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-[#C0E0CB] bg-[#E9F4ED] px-2.5 text-xs font-semibold text-[#215C38] whitespace-nowrap"
              >
                <Cloud className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Cloud aktiv</span>
              </span>
            ) : (
              <button
                type="button"
                data-testid="vault-header-login-btn"
                disabled={cloudSigningIn}
                onClick={onCloudSignIn}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#4A6B5D] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#3B574B] disabled:opacity-60 whitespace-nowrap"
              >
                {cloudSigningIn ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{cloudSigningIn ? 'Anmelden…' : 'Google-Login'}</span>
              </button>
            )}

            <span className="inline-flex lg:hidden">
              <PWAInstallButton compact />
            </span>
            <span className="hidden lg:inline-flex">
              <PWAInstallButton />
            </span>

            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Einstellungen öffnen"
              className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-[#4D4A44] transition-colors hover:bg-[#F2EFE8] focus-visible:outline-2 focus-visible:outline-[#4A6B5D] lg:min-h-[44px] lg:min-w-[44px]"
            >
              <Settings className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {topBanner && <div className="shrink-0 bg-[#F7F5F0]">{topBanner}</div>}

      {/* Mobile direct step-jump bar (< lg) */}
      <nav
        aria-label="Schnellsprünge Mobil"
        className="shrink-0 grid grid-cols-3 gap-1 border-b border-[#E5E0D5] bg-[#FAF8F4] px-2.5 py-1.5 lg:hidden"
      >
        <span className="flex min-h-[36px] items-center justify-center gap-1 rounded-xl bg-[#4A6B5D] px-2 text-xs font-semibold text-white">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-white/20 text-[10px]">
            1
          </span>
          <span>Fälle</span>
        </span>
        <button
          type="button"
          data-testid="mobile-jump-new-case"
          onClick={onStartNewCase}
          className="flex min-h-[36px] items-center justify-center gap-1 rounded-xl border border-[#DDD7CA] bg-white px-2 text-xs font-medium text-[#3E3C37] active:scale-[0.98]"
        >
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#EFEBE2] text-[10px] font-semibold">
            2
          </span>
          <span>Neu</span>
        </button>
        <button
          type="button"
          data-testid="mobile-jump-latest-case"
          disabled={!latestCase}
          onClick={() => latestCase && onOpenCase(latestCase.caseId)}
          className="flex min-h-[36px] items-center justify-center gap-1 rounded-xl border border-[#DDD7CA] bg-white px-2 text-xs font-medium text-[#3E3C37] disabled:opacity-45 active:scale-[0.98]"
        >
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#EFEBE2] text-[10px] font-semibold">
            3
          </span>
          <span className="truncate">Aktuell</span>
        </button>
      </nav>

      {/* ==================== MOBILE ZERO-SCROLL BODY (< lg) ==================== */}
      <main className="flex flex-1 min-h-0 flex-col gap-2.5 px-3.5 py-2.5 lg:hidden">
        {/* Single compact sync / login strip when relevant */}
        {(pendingCount > 0 || !cloudUserEmail) && (
          <div className="shrink-0 flex items-center justify-between gap-2 rounded-xl border border-[#E5E0D5] bg-white px-3 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FBF3E4] text-[#8B5A12]">
                {pendingCount > 0 ? (
                  <CloudUpload className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Cloud className="h-4 w-4 text-[#355A4B]" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-[#23221F] tabular-nums">
                  {pendingCount > 0
                    ? pendingCount === 1
                      ? '1 Fall wartet auf Übertragung'
                      : `${pendingCount} Fälle warten auf Übertragung`
                    : 'Offline – nicht angemeldet'}
                </p>
                {cloudAuthError && (
                  <p className="truncate text-[11px] font-medium text-[#9B2C2C]">{cloudAuthError}</p>
                )}
              </div>
            </div>

            <button
              type="button"
              data-testid={!cloudUserEmail ? 'vault-card-login-btn' : 'vault-sync-all-btn'}
              disabled={isAnySyncing || cloudSigningIn}
              onClick={cloudUserEmail ? onSyncAllPending : onCloudSignIn}
              className="shrink-0 min-h-[36px] rounded-xl bg-[#EDF3F0] border border-[#4A6B5D]/35 px-3 text-xs font-semibold text-[#2B493C] disabled:opacity-60 whitespace-nowrap"
            >
              {isAnySyncing
                ? 'Sendet…'
                : cloudUserEmail
                  ? 'Senden'
                  : 'Anmelden'}
            </button>
          </div>
        )}

        {/* Section header + page controls */}
        <div className="shrink-0 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#6E6A61]">
            Gespeicherte Fälle ({cases.length})
          </h2>
          {totalMobilePages > 1 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={safeMobilePage === 0}
                onClick={() => setMobilePage((p) => Math.max(0, p - 1))}
                aria-label="Vorherige Fälle"
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#DCD6C9] bg-white text-[#3E3C37] disabled:opacity-35"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <span className="px-1.5 text-[11px] font-semibold text-[#5F5C55] tabular-nums">
                {safeMobilePage + 1}/{totalMobilePages}
              </span>
              <button
                type="button"
                disabled={safeMobilePage >= totalMobilePages - 1}
                onClick={() => setMobilePage((p) => Math.min(totalMobilePages - 1, p + 1))}
                aria-label="Weitere Fälle"
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#DCD6C9] bg-white text-[#3E3C37] disabled:opacity-35"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {/* Paged mobile case cards (3 per page -> always zero-scroll) */}
        <div className="flex flex-1 min-h-0 flex-col justify-start gap-2.5 overflow-hidden">
          {cases.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-[#D8D2C5] bg-white px-5 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F2EFE8] text-[#5F5C55]">
                <Fingerprint className="h-6 w-6" aria-hidden="true" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-[#23221F]">
                Noch keine Fälle aufgenommen
              </h3>
              <p className="mt-1 max-w-xs text-xs text-[#6E6A61]">
                Tippen Sie unten auf „Neuen Fall starten“, um den ersten Abdruck aufzunehmen.
              </p>
            </div>
          ) : (
            mobilePageCases.map((item) => {
              const progress = syncProgressMap[item.caseId];
              const previewCaps = item.captures.slice(0, 2);

              return (
                <button
                  key={item.caseId}
                  type="button"
                  data-testid={`mobile-vault-case-${item.caseId}`}
                  onClick={() => onOpenCase(item.caseId)}
                  className="flex w-full items-center justify-between gap-2.5 rounded-2xl border border-[#E5E0D5] bg-white px-3.5 py-3 text-left shadow-xs active:scale-[0.99]"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate text-[15px] font-semibold text-[#23221F]">
                        {formatSortedPersonName(item)}
                      </h3>
                    </div>
                    <p className="truncate text-[11px] text-[#78746B] tabular-nums">
                      {formatGermanDateTime(item.createdAt)} · {item.captures.length}{' '}
                      {item.captures.length === 1 ? 'Abdruck' : 'Abdrücke'}
                    </p>
                    <div className="flex items-center gap-2 pt-0.5">
                      <SyncStatusBadge status={item.syncStatus} />
                      <span className="truncate font-mono text-[10px] text-[#8E897F] tabular-nums">
                        {item.caseId}
                      </span>
                    </div>
                    {item.syncStatus === 'syncing' && typeof progress === 'number' && (
                      <div className="h-1 w-full overflow-hidden rounded-full bg-[#E3EDF7]">
                        <div
                          className="h-full rounded-full bg-[#2563A6]"
                          style={{ width: `${progress}%` }}
                        />
                      </div>
                    )}
                    {item.syncStatus === 'local_saved' && syncNoticeMap[item.caseId] && (
                      <p className="line-clamp-2 rounded-lg bg-[#FDF4E8] px-2 py-1 text-[10px] leading-snug text-[#8A5410]">
                        {syncNoticeMap[item.caseId]}
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {previewCaps.map((cap) => (
                      <div
                        key={cap.captureId}
                        className="h-11 w-9 overflow-hidden rounded-lg border border-[#E5E0D5] bg-[#F5F2EB]"
                      >
                        <img
                          src={cap.contrastPreviewDataUrl || cap.originalDataUrl}
                          alt={cap.fingerLabel}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ))}
                    <ChevronRight className="h-4.5 w-4.5 text-[#A8A297]" aria-hidden="true" />
                  </div>
                </button>
              );
            })
          )}
        </div>
      </main>

      {/* Pinned mobile bottom CTA (< lg) */}
      <footer className="shrink-0 border-t border-[#E5E0D5] bg-white px-3.5 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] lg:hidden">
        <button
          type="button"
          data-testid="mobile-start-new-case-btn"
          onClick={onStartNewCase}
          className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-[#4A6B5D] px-5 text-[15px] font-semibold text-white shadow-sm active:scale-[0.99]"
        >
          <Plus className="h-5 w-5 stroke-[2.5] shrink-0" aria-hidden="true" />
          <span>Neuen Fall starten</span>
        </button>
      </footer>

      {/* ==================== DESKTOP LAYOUT (>= lg) ==================== */}
      <main className="mx-auto hidden max-w-6xl space-y-6 px-6 py-7 pb-12 lg:block">
        {!cloudUserEmail && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E5E0D5] bg-white px-4 py-3.5">
            <div className="flex items-start gap-3 min-w-0">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EDF3F0] text-[#355A4B]">
                <Cloud className="h-4.5 w-4.5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#23221F]">
                  Offline-Modus – noch nicht angemeldet
                </p>
                <p className="text-xs leading-relaxed text-[#615D56]">
                  Sobald Empfang besteht, melden Sie sich einmalig an, damit Fälle ans Büro
                  übertragen werden.
                </p>
                {cloudAuthError && (
                  <p className="mt-1 text-xs font-medium text-[#9B2C2C]">{cloudAuthError}</p>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={cloudSigningIn}
              onClick={onCloudSignIn}
              className="inline-flex min-h-[46px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#4A6B5D] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#3B574B] disabled:opacity-60 whitespace-nowrap"
            >
              {cloudSigningIn ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{cloudSigningIn ? 'Anmeldung läuft…' : 'Mit Google anmelden'}</span>
            </button>
          </div>
        )}

        <section aria-label="Neuen Fall starten" className="flex items-center justify-between gap-4">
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
            className="flex min-h-[58px] min-w-[260px] items-center justify-center gap-2.5 rounded-2xl bg-[#4A6B5D] px-6 py-3.5 text-base font-semibold text-white shadow-sm transition-all hover:bg-[#3B574B] active:scale-[0.99] whitespace-nowrap"
          >
            <Plus className="h-5 w-5 stroke-[2.5] shrink-0" aria-hidden="true" />
            <span>Neuen Fall starten</span>
          </button>
        </section>

        {pendingCount > 0 && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E5E0D5] bg-white p-4">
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
                  {cloudUserEmail
                    ? 'Tippen Sie zum sofortigen Senden aller offenen Fälle.'
                    : 'Mit Google anmelden, um alle offenen Fälle sofort ans Büro zu senden.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={isAnySyncing || cloudSigningIn}
              onClick={cloudUserEmail ? onSyncAllPending : onCloudSignIn}
              className="min-h-[48px] shrink-0 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-4 py-2.5 text-sm font-semibold text-[#2B493C] transition-colors hover:bg-[#E0EBE5] disabled:opacity-60 whitespace-nowrap"
            >
              {isAnySyncing
                ? 'Wird gesendet…'
                : cloudUserEmail
                  ? 'Jetzt ans Büro senden'
                  : 'Anmelden & senden'}
            </button>
          </div>
        )}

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
            <div className="grid grid-cols-3 gap-4">
              {cases.map((item) => {
                const progress = syncProgressMap[item.caseId];
                const previewCaps = item.captures.slice(0, 4);
                const extraCount = Math.max(0, item.captures.length - 4);

                return (
                  <button
                    key={item.caseId}
                    type="button"
                    onClick={() => onOpenCase(item.caseId)}
                    className="group flex w-full flex-col justify-between gap-4 rounded-2xl border border-[#E5E0D5] bg-white p-4 text-left shadow-xs transition-all hover:border-[#C9C1B2] active:scale-[0.995]"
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
