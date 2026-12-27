import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatUserVersion,
  getGitHubReleaseApiUrl,
  getManifestDownloadUrl,
  isNewerUpdate,
  makeVersionKey,
  parseGitHubReleaseResponse,
  parseUpdateManifest,
  readBuildInfoFromEnv,
  shouldThrottleAutoCheck,
  type AppUpdateChannel,
  type LocalBuildInfo,
  type RemoteUpdateInfo,
  type UpdatePhase,
} from '../utils/appUpdater';

const AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const AUTO_CHECK_COOLDOWN_MS = 10 * 60 * 1000;

function dismissStorageKey(channel: AppUpdateChannel): string {
  return `abdruck_dismissed_update_${channel}_v1`;
}

function readDismissedKey(channel: AppUpdateChannel): string | null {
  try {
    return localStorage.getItem(dismissStorageKey(channel));
  } catch {
    return null;
  }
}

function saveDismissedKey(channel: AppUpdateChannel, key: string): void {
  try {
    localStorage.setItem(dismissStorageKey(channel), key);
  } catch {
    // ignore storage errors
  }
}

export interface UseAppUpdaterResult {
  localInfo: LocalBuildInfo;
  phase: UpdatePhase;
  remoteUpdate: RemoteUpdateInfo | null;
  progressPercent: number;
  message: string | null;
  checkedAt: string | null;
  bannerVisible: boolean;
  canAutoCheck: boolean;
  checkForUpdates: (manual?: boolean) => Promise<void>;
  installUpdate: () => Promise<void>;
  dismissBanner: () => void;
}

export function useAppUpdater(channel: AppUpdateChannel): UseAppUpdaterResult {
  const [localInfo, setLocalInfo] = useState<LocalBuildInfo>(() => readBuildInfoFromEnv(channel));
  const [phase, setPhase] = useState<UpdatePhase>('idle');
  const [remoteUpdate, setRemoteUpdate] = useState<RemoteUpdateInfo | null>(null);
  const [progressPercent, setProgressPercent] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(() => readDismissedKey(channel));

  const localInfoRef = useRef<LocalBuildInfo>(localInfo);
  const remoteRef = useRef<RemoteUpdateInfo | null>(remoteUpdate);
  const lastCheckMsRef = useRef<number>(0);
  const checkingRef = useRef<boolean>(false);

  localInfoRef.current = localInfo;
  remoteRef.current = remoteUpdate;

  // Hydrate native Electron / Android version info on mount
  useEffect(() => {
    let active = true;

    async function hydrateNativeBuildInfo() {
      if (typeof window === 'undefined') return;

      if (window.abdruckDesktopUpdater?.getBuildInfo) {
        try {
          const native = await window.abdruckDesktopUpdater.getBuildInfo();
          if (!active) return;
          setLocalInfo((prev) => ({
            ...prev,
            ...native,
            channel,
            runtime: 'electron',
            buildNumber:
              typeof native.buildNumber === 'number' && native.buildNumber > 0
                ? native.buildNumber
                : prev.buildNumber,
            version: native.version || prev.version,
            commitSha: native.commitSha || prev.commitSha,
            repo: native.repo || prev.repo,
          }));
        } catch {
          // ignore and keep env build info
        }
        return;
      }

      if (window.AbdruckAndroidUpdater) {
        try {
          const nativeCode = window.AbdruckAndroidUpdater.getNativeVersionCode?.() ?? 0;
          const nativeName = window.AbdruckAndroidUpdater.getNativeVersionName?.() ?? '';
          if (!active) return;
          setLocalInfo((prev) => ({
            ...prev,
            channel,
            runtime: 'android',
            buildNumber: nativeCode > 0 ? nativeCode : prev.buildNumber,
            version: nativeName || prev.version,
          }));
        } catch {
          // ignore
        }
      }
    }

    void hydrateNativeBuildInfo();
    return () => {
      active = false;
    };
  }, [channel]);

  // Listen to Electron main process push updates (download progress, background checks)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.abdruckDesktopUpdater?.onStatusChange) return;
    const unsubscribe = window.abdruckDesktopUpdater.onStatusChange((snap) => {
      if (snap.phase) setPhase(snap.phase);
      if (snap.remote !== undefined) setRemoteUpdate(snap.remote ?? null);
      if (typeof snap.progressPercent === 'number') setProgressPercent(snap.progressPercent);
      if (snap.message !== undefined) setMessage(snap.message ?? null);
      if (snap.checkedAt !== undefined) setCheckedAt(snap.checkedAt ?? null);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  // Listen to Android native downloader events from MainActivity.java
  useEffect(() => {
    if (typeof window === 'undefined' || !window.AbdruckAndroidUpdater) return;
    window.__abdruckAndroidUpdateEvent = (payloadJson: string) => {
      try {
        const evt = JSON.parse(payloadJson) as {
          phase?: UpdatePhase;
          progress?: number;
          message?: string;
        };
        if (evt.phase) setPhase(evt.phase);
        if (typeof evt.progress === 'number') setProgressPercent(evt.progress);
        if (typeof evt.message === 'string') setMessage(evt.message);
      } catch {
        // ignore malformed event
      }
    };
    return () => {
      delete window.__abdruckAndroidUpdateEvent;
    };
  }, []);

  const canAutoCheck = useMemo(() => {
    if (localInfo.runtime === 'electron' && typeof window !== 'undefined' && window.abdruckDesktopUpdater) {
      return Boolean(localInfo.repo);
    }
    return Boolean(localInfo.repo);
  }, [localInfo.repo, localInfo.runtime]);

  const checkForUpdates = useCallback(
    async (manual = false) => {
      if (checkingRef.current) return;
      const now = Date.now();
      if (!manual && shouldThrottleAutoCheck(lastCheckMsRef.current, now, AUTO_CHECK_COOLDOWN_MS)) {
        return;
      }

      const info = localInfoRef.current;

      // 1. Electron Desktop native updater (no CORS, direct GitHub CDN + API fallback)
      if (typeof window !== 'undefined' && window.abdruckDesktopUpdater?.checkForUpdates) {
        checkingRef.current = true;
        lastCheckMsRef.current = now;
        if (manual) {
          setPhase('checking');
          setMessage('Suche nach einer neuen Programmversion…');
        }
        try {
          const result = await window.abdruckDesktopUpdater.checkForUpdates();
          setCheckedAt(new Date().toISOString());
          if (!result.ok) {
            if (manual) {
              setPhase('error');
              setMessage(
                result.error ||
                  'Update-Server derzeit nicht erreichbar. Bitte Internetverbindung prüfen.',
              );
            }
            return;
          }
          if (result.available && result.remote) {
            setRemoteUpdate(result.remote);
            setPhase('available');
            setMessage(
              result.remote.notes ||
                `Eine neue Büro-Version (${formatUserVersion(result.remote.version)}) steht bereit.`,
            );
          } else {
            setRemoteUpdate(null);
            if (manual) {
              setPhase('up_to_date');
              setMessage(
                `Ihre Büro-App ist auf dem neuesten Stand (${formatUserVersion(info.version)}).`,
              );
            } else {
              setPhase('idle');
            }
          }
        } catch (err) {
          if (manual) {
            setPhase('error');
            setMessage(
              err instanceof Error
                ? err.message
                : 'Update-Prüfung fehlgeschlagen.',
            );
          }
        } finally {
          checkingRef.current = false;
        }
        return;
      }

      // 2. Android APK or Web/PWA fallback check
      if (!info.repo) {
        if (manual) {
          setPhase('up_to_date');
          setCheckedAt(new Date().toISOString());
          setMessage(
            `Sie nutzen bereits ${formatUserVersion(info.version)}. In der installierten Büro- oder Mobil-App werden neue Versionen automatisch gefunden.`,
          );
        }
        return;
      }

      checkingRef.current = true;
      lastCheckMsRef.current = now;
      if (manual) {
        setPhase('checking');
        setMessage('Suche nach einer neuen App-Version…');
      }

      try {
        let remote: RemoteUpdateInfo | null = null;

        // Native Android bridge can fetch direct CDN manifest without CORS or API limits
        if (typeof window !== 'undefined' && window.AbdruckAndroidUpdater?.fetchManifestJson) {
          const manifestUrl = `${getManifestDownloadUrl(info.repo, channel)}?t=${Date.now()}`;
          const rawJson = window.AbdruckAndroidUpdater.fetchManifestJson(manifestUrl);
          if (rawJson) {
            try {
              remote = parseUpdateManifest(JSON.parse(rawJson), channel);
            } catch {
              remote = null;
            }
          }
        }

        // CORS-enabled GitHub Releases API fallback (works cleanly in WebView & Browser)
        if (!remote) {
          const apiUrl = getGitHubReleaseApiUrl(info.repo, channel);
          const response = await fetch(apiUrl, {
            headers: { Accept: 'application/vnd.github+json' },
            cache: 'no-store',
          });
          if (response.ok) {
            const payload = await response.json();
            remote = parseGitHubReleaseResponse(payload, channel);
          } else if (manual) {
            throw new Error(
              response.status === 404
                ? 'Derzeit liegt noch keine neuere Programmversion zum Herunterladen vor.'
                : 'Die Suche nach Updates konnte gerade nicht abgeschlossen werden. Bitte versuchen Sie es später erneut.',
            );
          }
        }

        setCheckedAt(new Date().toISOString());

        if (remote && isNewerUpdate(info, remote)) {
          setRemoteUpdate(remote);
          setPhase('available');
          setMessage(
            remote.notes ||
              `Eine neue ${channel === 'buero' ? 'Büro-Version' : 'App-Version'} (${formatUserVersion(remote.version)}) steht bereit.`,
          );
        } else {
          setRemoteUpdate(null);
          if (manual) {
            setPhase('up_to_date');
            setMessage(
              `Ihre ${channel === 'buero' ? 'Büro-App' : 'Außenteam-App'} ist auf dem neuesten Stand (${formatUserVersion(info.version)}).`,
            );
          } else {
            setPhase('idle');
          }
        }
      } catch (err) {
        if (manual) {
          setPhase('error');
          setMessage(
            err instanceof Error
              ? err.message
              : 'Update-Server derzeit nicht erreichbar.',
          );
        }
      } finally {
        checkingRef.current = false;
      }
    },
    [channel],
  );

  // Automatic background checks: shortly after boot, periodically, and when returning to foreground
  useEffect(() => {
    if (!canAutoCheck) return;
    const startupTimer = window.setTimeout(() => {
      void checkForUpdates(false);
    }, 3500);

    const intervalId = window.setInterval(() => {
      void checkForUpdates(false);
    }, AUTO_CHECK_INTERVAL_MS);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdates(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.clearTimeout(startupTimer);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [canAutoCheck, checkForUpdates]);

  const installUpdate = useCallback(async () => {
    const remote = remoteRef.current;
    if (!remote) return;

    // 1. Electron Windows Desktop: download .exe, verify SHA-256, launch installer & quit app
    if (typeof window !== 'undefined' && window.abdruckDesktopUpdater?.downloadAndInstall) {
      setPhase('downloading');
      setProgressPercent(0);
      setMessage('Update wird heruntergeladen…');
      try {
        const res = await window.abdruckDesktopUpdater.downloadAndInstall(remote);
        if (!res.ok) {
          setPhase('error');
          setMessage(res.error || 'Download des Windows-Updates fehlgeschlagen.');
        }
      } catch (err) {
        setPhase('error');
        setMessage(
          err instanceof Error ? err.message : 'Update konnte nicht gestartet werden.',
        );
      }
      return;
    }

    // 2. Native Android APK: download via native bridge and trigger Android PackageInstaller
    if (typeof window !== 'undefined' && window.AbdruckAndroidUpdater?.downloadAndInstallApk) {
      setPhase('downloading');
      setProgressPercent(0);
      setMessage('Neue App-Version wird heruntergeladen…');
      try {
        window.AbdruckAndroidUpdater.downloadAndInstallApk(
          remote.downloadUrl,
          remote.assetName || 'AbdruckMobil-Android.apk',
          remote.sha256 || '',
        );
      } catch (err) {
        setPhase('error');
        setMessage(
          err instanceof Error
            ? err.message
            : 'Das Update konnte nicht heruntergeladen werden.',
        );
      }
      return;
    }

    // 3. Browser / PWA fallback: trigger direct download link cleanly
    const link = document.createElement('a');
    link.href = remote.downloadUrl;
    link.download = remote.assetName;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setMessage('Download wurde gestartet. Öffnen Sie die heruntergeladene Datei zum Aktualisieren.');
  }, []);

  const dismissBanner = useCallback(() => {
    if (remoteRef.current) {
      const key = makeVersionKey(remoteRef.current);
      saveDismissedKey(channel, key);
      setDismissedKey(key);
    }
  }, [channel]);

  const bannerVisible = useMemo(() => {
    if (!remoteUpdate) return false;
    if (phase === 'downloading' || phase === 'installing') return true;
    if (phase !== 'available' && phase !== 'error') return false;
    const key = makeVersionKey(remoteUpdate);
    return dismissedKey !== key;
  }, [dismissedKey, phase, remoteUpdate]);

  return {
    localInfo,
    phase,
    remoteUpdate,
    progressPercent,
    message,
    checkedAt,
    bannerVisible,
    canAutoCheck,
    checkForUpdates,
    installUpdate,
    dismissBanner,
  };
}
