import { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import bundledChangelog from '../data/changelog.json';
import type { UseAppUpdaterResult } from '../hooks/useAppUpdater';
import {
  formatUserVersion,
  mergeChangelogEntries,
  parseChangelogEntries,
  type ChangelogEntry,
} from '../utils/appUpdater';
import { VersionLogList } from './VersionLogModal';

const LOCAL_CHANGELOG_ENTRIES: ChangelogEntry[] = parseChangelogEntries(bundledChangelog);

interface AppUpdateBannerProps {
  updater: UseAppUpdaterResult;
  compact?: boolean;
}

export function AppUpdateBanner({ updater, compact = false }: AppUpdateBannerProps) {
  const { phase, remoteUpdate, progressPercent, message, bannerVisible, installUpdate, dismissBanner } =
    updater;

  if (!bannerVisible || !remoteUpdate) return null;

  const isDownloading = phase === 'downloading';
  const isInstalling = phase === 'installing';
  const isError = phase === 'error';
  const isDesktop = updater.localInfo.channel === 'buero';

  const primaryCtaLabel = isDownloading
    ? `Wird geladen… ${progressPercent > 0 ? `${progressPercent} %` : ''}`
    : isInstalling
      ? 'Wird installiert…'
      : isDesktop
        ? 'Jetzt aktualisieren & neu starten'
        : 'Update installieren';

  const highlights = remoteUpdate.highlights?.slice(0, 4) ?? [];
  const summaryText =
    isError || isDownloading || isInstalling
      ? message ||
        (isDesktop
          ? 'Eine aktualisierte Version von AbdruckAtelier steht bereit und wird direkt übernommen.'
          : 'Eine aktualisierte Version von AbdruckMobil steht bereit.')
      : remoteUpdate.notes ||
        message ||
        (isDesktop
          ? 'Eine aktualisierte Version von AbdruckAtelier steht bereit und wird direkt übernommen.'
          : 'Eine aktualisierte Version von AbdruckMobil steht bereit.');

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="app-update-banner"
      className={compact ? 'mx-auto w-full max-w-2xl px-4 pt-3' : ''}
    >
      <div
        className={`rounded-2xl border px-4 py-3.5 shadow-xs ${
          isError
            ? 'border-[#E5C2C2] bg-[#FDF2F2] text-[#7F1D1D]'
            : 'border-[#BDD3C7] bg-[#EDF4F0] text-[#1D392C]'
        }`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                isError
                  ? 'bg-[#FADDDD] text-[#9B2C2C]'
                  : 'bg-[#DCECE3] text-[#2B5443]'
              }`}
            >
              {isError ? (
                <AlertCircle className="h-4.5 w-4.5" aria-hidden="true" />
              ) : isDownloading || isInstalling ? (
                <Loader2 className="h-4.5 w-4.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-4.5 w-4.5" aria-hidden="true" />
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-semibold leading-snug">
                {isError
                  ? 'Update konnte nicht abgeschlossen werden'
                  : isDownloading
                    ? 'Neues Update wird heruntergeladen'
                    : isInstalling
                      ? 'Update wird installiert'
                      : `Neue Version verfügbar: ${formatUserVersion(remoteUpdate.version)}`}
              </p>
              <p
                className={`text-xs leading-relaxed ${
                  isError ? 'text-[#8B2626]' : 'text-[#335345]'
                }`}
              >
                {summaryText}
              </p>
              {!isError && !isDownloading && !isInstalling && highlights.length > 0 && (
                <ul className="mt-2 space-y-1 pt-1 text-xs leading-relaxed text-[#254336]">
                  {highlights.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <span
                        aria-hidden="true"
                        className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#3B6654]"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isDownloading || isInstalling}
              onClick={() => void installUpdate()}
              data-testid="app-update-install-btn"
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-[#4A6B5D] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#3B574B] disabled:opacity-65 whitespace-nowrap"
            >
              {isDownloading || isInstalling ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{primaryCtaLabel}</span>
            </button>

            {!isDownloading && !isInstalling && (
              <button
                type="button"
                onClick={dismissBanner}
                aria-label="Update-Hinweis später anzeigen"
                className="inline-flex min-h-[42px] items-center justify-center gap-1 rounded-xl border border-[#C6D8CE] bg-white/80 px-3 text-xs font-medium text-[#355044] transition-colors hover:bg-white whitespace-nowrap"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Später</span>
              </button>
            )}
          </div>
        </div>

        {(isDownloading || isInstalling) && (
          <div className="mt-3 space-y-1">
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#D2E3DA]">
              <div
                className="h-full rounded-full bg-[#4A6B5D] transition-all duration-200"
                style={{ width: `${Math.max(4, Math.min(100, progressPercent))}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface AppUpdateSettingsCardProps {
  updater: UseAppUpdaterResult;
  compact?: boolean;
}

export function AppUpdateSettingsCard({
  updater,
  compact = false,
}: AppUpdateSettingsCardProps) {
  const {
    localInfo,
    phase,
    remoteUpdate,
    progressPercent,
    message,
    checkForUpdates,
    installUpdate,
  } = updater;
  const [showAllHistory, setShowAllHistory] = useState(true);

  const isChecking = phase === 'checking';
  const isDownloading = phase === 'downloading';
  const isInstalling = phase === 'installing';
  const hasUpdate =
    Boolean(remoteUpdate) &&
    (phase === 'available' || phase === 'downloading' || phase === 'installing' || phase === 'error');
  const isDesktop = localInfo.channel === 'buero';

  const changelogEntries = useMemo(
    () => mergeChangelogEntries(LOCAL_CHANGELOG_ENTRIES, remoteUpdate?.changelog),
    [remoteUpdate?.changelog],
  );

  return (
    <div
      data-testid="app-update-settings-card"
      className="space-y-4 rounded-2xl border border-[#E5E0D5] bg-[#FAF8F4] p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EDF3F0] text-[#4A6B5D]">
            {phase === 'up_to_date' ? (
              <CheckCircle2 className="h-4.5 w-4.5 text-[#215C38]" aria-hidden="true" />
            ) : phase === 'error' ? (
              <AlertCircle className="h-4.5 w-4.5 text-[#9B2C2C]" aria-hidden="true" />
            ) : (
              <Download className="h-4.5 w-4.5" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#23221F]">
              Updates &amp; Neuerungen ({isDesktop ? 'Büro-App' : 'Außenteam-App'})
            </p>
            <p className="mt-0.5 text-xs text-[#6E6A61]">
              Aktuelle Ausgabe:{' '}
              <span className="font-semibold text-[#23221F]">
                {formatUserVersion(localInfo.version)}
              </span>
            </p>
            <p className="mt-1 text-xs leading-relaxed text-[#5F5C55]">
              Prüft beim Start automatisch, ob Verbesserungen bereitstehen, und erklärt jede
              Änderung in einfachen Worten.
            </p>
          </div>
        </div>
      </div>

      {message && (
        <div
          className={`rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
            phase === 'error'
              ? 'border border-[#E5C2C2] bg-[#FDF2F2] text-[#8B2626]'
              : phase === 'available' || isDownloading || isInstalling
                ? 'border border-[#BDD3C7] bg-[#EDF4F0] text-[#1D392C]'
                : 'border border-[#E3DDD0] bg-white text-[#46443F]'
          }`}
        >
          <p>{message}</p>
          {hasUpdate && remoteUpdate?.highlights && remoteUpdate.highlights.length > 0 && (
            <ul className="mt-2 space-y-1 border-t border-[#CBE0D4] pt-2">
              {remoteUpdate.highlights.map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <span
                    aria-hidden="true"
                    className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#3B6654]"
                  />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {(isDownloading || isInstalling) && (
        <div className="h-2 w-full overflow-hidden rounded-full bg-[#D8E5DD]">
          <div
            className="h-full rounded-full bg-[#4A6B5D] transition-all duration-200"
            style={{ width: `${Math.max(4, Math.min(100, progressPercent))}%` }}
          />
        </div>
      )}

      <div className={`flex flex-wrap gap-2 ${compact ? 'flex-col sm:flex-row' : ''}`}>
        <button
          type="button"
          disabled={isChecking || isDownloading || isInstalling}
          onClick={() => void checkForUpdates(true)}
          data-testid="check-updates-now-btn"
          className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl border border-[#D8D1C3] bg-white px-4 text-xs font-semibold text-[#23221F] transition-colors hover:bg-[#EFEBE2] disabled:opacity-60 whitespace-nowrap"
        >
          {isChecking ? (
            <Loader2 className="h-4 w-4 animate-spin text-[#4A6B5D]" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-4 w-4 text-[#4A6B5D]" aria-hidden="true" />
          )}
          <span>{isChecking ? 'Prüfe auf Updates…' : 'Nach Updates suchen'}</span>
        </button>

        {hasUpdate && remoteUpdate && (
          <button
            type="button"
            disabled={isDownloading || isInstalling}
            onClick={() => void installUpdate()}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#4A6B5D] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#3B574B] disabled:opacity-60 whitespace-nowrap"
          >
            {isDownloading || isInstalling ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {isDownloading
                ? `Lädt… ${progressPercent} %`
                : isDesktop
                  ? `Auf ${formatUserVersion(remoteUpdate.version)} aktualisieren`
                  : 'Update installieren'}
            </span>
          </button>
        )}
      </div>

      {/* Plain-language Version Log (Versionsverlauf zum Nachlesen) */}
      <div className="border-t border-[#E5E0D5] pt-3.5">
        <button
          type="button"
          onClick={() => setShowAllHistory((prev) => !prev)}
          data-testid="toggle-version-log-btn"
          className="flex w-full items-center justify-between gap-2 text-left text-xs font-semibold text-[#23221F] hover:text-[#2F4F42]"
        >
          <span className="inline-flex items-center gap-2">
            <BookOpen className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
            <span>Versionsverlauf zum Nachlesen ({changelogEntries.length})</span>
          </span>
          {showAllHistory ? (
            <ChevronUp className="h-4 w-4 text-[#6E6A61]" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-4 w-4 text-[#6E6A61]" aria-hidden="true" />
          )}
        </button>

        {showAllHistory && (
          <div className="mt-3">
            <VersionLogList
              entries={changelogEntries}
              currentVersion={localInfo.version}
              compact
            />
          </div>
        )}
      </div>
    </div>
  );
}
