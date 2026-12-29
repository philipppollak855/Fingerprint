import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, FolderOpen, Loader2, LogIn, RefreshCw } from 'lucide-react';
import type {
  FieldCapture,
  FieldCase,
  FieldSettings,
  FingerSide,
  FingerType,
} from '../../field/types';
import { DEFAULT_FIELD_SETTINGS } from '../../field/types';
import { formatSortedPersonName, type ParsedFieldName } from '../../field/nameParser';
import {
  loadFieldSettings,
  loadVaultCases,
  saveFieldSettings,
  saveVaultCases,
} from '../../field/vaultStorage';
import type { User } from 'firebase/auth';
import {
  deleteCaseFromCloud,
  formatCloudSyncError,
  isQuotaExhaustedError,
  uploadFieldCaseToCloud,
} from '../../services/firebaseSyncService';
import { useFirebaseAuth } from '../../context/FirebaseAuthContext';
import { useTeam } from '../../context/TeamContext';
import { VaultHome } from '../../components/field/VaultHome';
import { NameEntryView } from '../../components/field/NameEntryView';
import {
  CameraAssistantView,
  type RawCapturedShot,
} from '../../components/field/CameraAssistantView';
import { CaptureReviewView } from '../../components/field/CaptureReviewView';
import { CaseDetailView } from '../../components/field/CaseDetailView';
import { FieldSettingsSheet } from '../../components/field/FieldSettingsSheet';
import { TeamManagementModal } from '../../components/TeamManagementModal';
import { AppUpdateBanner } from '../../components/AppUpdateBanner';
import { useAppUpdater } from '../../hooks/useAppUpdater';
import {
  DEFAULT_EXIT_DOUBLE_TAP_MS,
  resolveMobileBackAction,
  type MobileAppScreen,
} from '../../field/androidBackLogic';
import {
  recoverStuckSyncingCases,
  stripTransientSyncingForStorage,
  withUploadTimeout,
} from '../../utils/cloudUploadGuard';

type AppScreen = MobileAppScreen;

interface MobileFieldAppProps {
  onOpenDesktopApp?: () => void;
  onOpenHome?: () => void;
  onOpenTeam?: () => void;
}

const LS_CASE_COUNTER_KEY = 'abdruckmobil_last_case_num_v1';

function buildNextCaseId(existing: FieldCase[]): string {
  const year = new Date().getFullYear();
  let maxNum = 101;
  try {
    const stored = Number(localStorage.getItem(LS_CASE_COUNTER_KEY) || '0');
    if (Number.isFinite(stored) && stored > maxNum) maxNum = stored;
  } catch {
    // ignore
  }
  for (const item of existing) {
    const match = /^FA-\d{4}-(\d+)/.exec(item.caseId);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  const nextNum = maxNum + 1;
  try {
    localStorage.setItem(LS_CASE_COUNTER_KEY, String(nextNum));
  } catch {
    // ignore
  }
  const suffix = Math.random().toString(36).slice(2, 5).toUpperCase().padEnd(3, 'X');
  return `FA-${year}-${nextNum}-${suffix}`;
}

export function MobileFieldApp({ onOpenDesktopApp, onOpenHome, onOpenTeam }: MobileFieldAppProps) {
  const { user, isSigningIn, authError, signInWithGoogle, signOutUser } =
    useFirebaseAuth();
  const {
    profile: teamProfile,
    profileLoading,
    teamLoading,
    team: activeTeam,
    teamSyncContext,
    incomingInvites,
  } = useTeam();

  const updater = useAppUpdater('mobil');
  const [hydrated, setHydrated] = useState(false);
  const [cases, setCases] = useState<FieldCase[]>([]);
  const [settings, setSettings] = useState<FieldSettings>(DEFAULT_FIELD_SETTINGS);

  const [screen, setScreen] = useState<AppScreen>('vault');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [teamModalOpen, setTeamModalOpen] = useState(false);

  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [draftPerson, setDraftPerson] = useState<ParsedFieldName | null>(null);
  const [pendingShot, setPendingShot] = useState<RawCapturedShot | null>(null);
  const [pendingSeries, setPendingSeries] = useState<RawCapturedShot[] | null>(null);

  const [syncProgressMap, setSyncProgressMap] = useState<Record<string, number>>({});
  const [syncDetailMap, setSyncDetailMap] = useState<Record<string, string>>({});
  const [syncNoticeMap, setSyncNoticeMap] = useState<Record<string, string>>({});
  const [exitBackHintVisible, setExitBackHintVisible] = useState(false);

  const lastRootBackTapRef = useRef<number>(0);
  const exitHintTimerRef = useRef<number | null>(null);
  const syncInFlightRef = useRef<Set<string>>(new Set());
  const syncAbortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const quotaExhaustedSessionRef = useRef<boolean>(false);

  const casesRef = useRef<FieldCase[]>(cases);
  const settingsRef = useRef<FieldSettings>(settings);
  const userRef = useRef(user);
  const teamSyncContextRef = useRef(teamSyncContext);
  casesRef.current = cases;
  settingsRef.current = settings;
  userRef.current = user;
  teamSyncContextRef.current = teamSyncContext;

  // Hydrate vault & settings from IndexedDB on startup
  useEffect(() => {
    let active = true;
    async function hydrate() {
      const [storedCases, storedSettings] = await Promise.all([
        loadVaultCases(),
        loadFieldSettings(),
      ]);

      // Start with a clean empty vault on fresh installs (no demo/test entries)
      // and immediately recover any interrupted `syncStatus: 'syncing'` entries from prior sessions.
      const initialCases = recoverStuckSyncingCases(storedCases ?? []);
      if (!storedCases || initialCases !== storedCases) {
        await saveVaultCases(stripTransientSyncingForStorage(initialCases));
      }

      if (!active) return;
      setCases(initialCases);
      setSettings(storedSettings);
      setHydrated(true);
    }

    hydrate();
    return () => {
      active = false;
    };
  }, []);

  // Persist cases to IndexedDB whenever they change after hydration (never persist transient 'syncing')
  useEffect(() => {
    if (!hydrated) return;
    void saveVaultCases(stripTransientSyncingForStorage(cases));
  }, [cases, hydrated]);

  // Persist settings to IndexedDB whenever they change after hydration
  useEffect(() => {
    if (!hydrated) return;
    saveFieldSettings(settings);
  }, [settings, hydrated]);

  // Scroll to top cleanly when navigating between screens
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [screen]);

  // Keep refs of current mobile navigation state so device/browser Back button steps
  // cleanly within AbdruckMobil instead of jumping back to the app chooser page.
  const screenRef = useRef<AppScreen>(screen);
  const settingsOpenRef = useRef<boolean>(settingsOpen);
  const activeCaseIdRef = useRef<string | null>(activeCaseId);
  screenRef.current = screen;
  settingsOpenRef.current = settingsOpen;
  activeCaseIdRef.current = activeCaseId;

  const navigateScreen = useCallback((next: AppScreen) => {
    if (next !== 'vault') {
      window.history.pushState(
        { appRoute: 'mobil', appGuard: 'active', mobilScreen: next },
        '',
        window.location.pathname,
      );
    }
    setScreen(next);
  }, []);

  const handleBackNavigation = useCallback((): 'handled' | 'exit_confirmed' => {
    const decision = resolveMobileBackAction({
      screen: screenRef.current,
      settingsOpen: settingsOpenRef.current,
      hasActiveCase: Boolean(activeCaseIdRef.current),
      lastRootBackTapAtMs: lastRootBackTapRef.current,
      nowMs: Date.now(),
    });

    if (decision.action === 'close_settings') {
      setSettingsOpen(false);
      return 'handled';
    }

    if (decision.action === 'navigate') {
      if (decision.clearPendingShot) {
        setPendingShot(null);
        setPendingSeries(null);
      }
      if (decision.clearActiveCase) setActiveCaseId(null);
      setScreen(decision.nextScreen);
      return 'handled';
    }

    if (decision.action === 'prompt_exit') {
      lastRootBackTapRef.current = decision.nextLastRootBackTapAtMs;
      setExitBackHintVisible(true);
      if (exitHintTimerRef.current !== null) {
        window.clearTimeout(exitHintTimerRef.current);
      }
      exitHintTimerRef.current = window.setTimeout(() => {
        setExitBackHintVisible(false);
        exitHintTimerRef.current = null;
      }, DEFAULT_EXIT_DOUBLE_TAP_MS);
      return 'handled';
    }

    lastRootBackTapRef.current = 0;
    setExitBackHintVisible(false);
    return 'exit_confirmed';
  }, []);

  useEffect(() => {
    const win = window as Window & {
      __abdruckHandleAndroidBack?: () => 'handled' | 'exit_confirmed';
    };
    win.__abdruckHandleAndroidBack = handleBackNavigation;

    const onPopState = () => {
      const outcome = handleBackNavigation();
      if (outcome === 'handled' && screenRef.current === 'vault' && !settingsOpenRef.current) {
        window.history.pushState(
          { appRoute: 'mobil', appGuard: 'active', mobilScreen: 'vault' },
          '',
          window.location.pathname,
        );
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      delete win.__abdruckHandleAndroidBack;
      window.removeEventListener('popstate', onPopState);
      if (exitHintTimerRef.current !== null) {
        window.clearTimeout(exitHintTimerRef.current);
      }
    };
  }, [handleBackNavigation]);

  const activeCase = useMemo(
    () => (activeCaseId ? cases.find((c) => c.caseId === activeCaseId) ?? null : null),
    [activeCaseId, cases],
  );

  const cancelSyncForCase = useCallback((caseId: string) => {
    const controller = syncAbortControllersRef.current.get(caseId);
    if (controller) {
      controller.abort();
      syncAbortControllersRef.current.delete(caseId);
    }
  }, []);

  // Cloud-first production transfer runner (24/7 Firebase Cloud Sync via direct stateless HTTPS REST)
  const runSyncForCase = useCallback(
    async (caseId: string, overrideUser?: User | null) => {
      if (syncInFlightRef.current.has(caseId)) return;

      const target = casesRef.current.find((c) => c.caseId === caseId);
      if (!target || target.captures.length === 0) return;

      const cloudUser = overrideUser ?? userRef.current;

      if (!cloudUser) {
        setCases((prev) =>
          prev.map((c) => (c.caseId === caseId ? { ...c, syncStatus: 'local_saved' } : c)),
        );
        setSyncNoticeMap((prev) => ({
          ...prev,
          [caseId]:
            'Bitte tippen Sie auf „Mit Google anmelden“ – danach wird der Fall sofort über die Cloud ins Büro übertragen.',
        }));
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setCases((prev) =>
          prev.map((c) => (c.caseId === caseId ? { ...c, syncStatus: 'local_saved' } : c)),
        );
        setSyncNoticeMap((prev) => ({
          ...prev,
          [caseId]:
            'Aktuell keine Internetverbindung – der Fall bleibt sicher im Tresor und wird gesendet, sobald wieder Netz besteht.',
        }));
        return;
      }

      const abortController = new AbortController();
      syncAbortControllersRef.current.set(caseId, abortController);
      syncInFlightRef.current.add(caseId);
      setCases((prev) =>
        prev.map((c) => (c.caseId === caseId ? { ...c, syncStatus: 'syncing' } : c)),
      );
      setSyncProgressMap((prev) => ({ ...prev, [caseId]: 8 }));
      setSyncDetailMap((prev) => ({
        ...prev,
        [caseId]: 'Verbindung zur Cloud wird hergestellt…',
      }));
      setSyncNoticeMap((prev) => {
        const next = { ...prev };
        delete next[caseId];
        return next;
      });

      try {
        const totalTimeoutMs = Math.max(45000, target.captures.length * 25000 + 20000);
        const cloudRes = await withUploadTimeout(
          uploadFieldCaseToCloud(
            target,
            cloudUser,
            teamSyncContextRef.current,
            (percent, detail) => {
              if (!syncInFlightRef.current.has(caseId)) return;
              setSyncProgressMap((prev) => ({ ...prev, [caseId]: percent }));
              if (detail) {
                setSyncDetailMap((prev) => ({ ...prev, [caseId]: detail }));
              }
            },
            abortController.signal,
          ),
          totalTimeoutMs,
          'Gesamtübertragung',
        );
        setSyncProgressMap((prev) => ({ ...prev, [caseId]: 100 }));
        quotaExhaustedSessionRef.current = false;
        const syncedAt = new Date().toISOString();
        setCases((prev) =>
          prev.map((c) =>
            c.caseId === caseId
              ? {
                  ...c,
                  status: 'completed',
                  syncStatus: 'synced',
                  syncedAt,
                }
              : c,
          ),
        );
        setSyncNoticeMap((prev) => ({ ...prev, [caseId]: cloudRes.message }));
      } catch (err) {
        abortController.abort();
        if (isQuotaExhaustedError(err)) {
          quotaExhaustedSessionRef.current = true;
        }
        console.warn('[CloudSync] Fall-Übertragung abgebrochen:', err);
        setCases((prev) =>
          prev.map((c) => (c.caseId === caseId ? { ...c, syncStatus: 'local_saved' } : c)),
        );
        setSyncNoticeMap((prev) => ({
          ...prev,
          [caseId]: formatCloudSyncError(err),
        }));
      } finally {
        syncAbortControllersRef.current.delete(caseId);
        syncInFlightRef.current.delete(caseId);
        setSyncProgressMap((prev) => {
          const next = { ...prev };
          delete next[caseId];
          return next;
        });
        setSyncDetailMap((prev) => {
          const next = { ...prev };
          delete next[caseId];
          return next;
        });
      }
    },
    [],
  );

  const syncAllPending = useCallback(
    async (overrideUser?: User | null) => {
      const pending = casesRef.current.filter(
        (c) => c.syncStatus === 'local_saved' && c.captures.length > 0,
      );
      for (const item of pending) {
        if (quotaExhaustedSessionRef.current) break;
        await runSyncForCase(item.caseId, overrideUser);
      }
    },
    [runSyncForCase],
  );

  const handleSignInAndSendCase = useCallback(
    async (caseId?: string) => {
      const signedInUser = await signInWithGoogle();
      if (!signedInUser) return;
      userRef.current = signedInUser;
      quotaExhaustedSessionRef.current = false;
      if (caseId) {
        await runSyncForCase(caseId, signedInUser);
      } else {
        await syncAllPending(signedInUser);
      }
    },
    [signInWithGoogle, runSyncForCase, syncAllPending],
  );

  // Auto-sync when browser reconnects online and autoSyncOnWifi is enabled
  useEffect(() => {
    const handleOnline = () => {
      if (
        settingsRef.current.autoSyncOnWifi &&
        userRef.current &&
        !quotaExhaustedSessionRef.current
      ) {
        void syncAllPending(userRef.current);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [syncAllPending]);

  // Auto-sync pending captures once user signs into Cloud Sync AND team context has settled
  useEffect(() => {
    if (!hydrated || !user || profileLoading || teamLoading) return;
    if (settingsRef.current.autoSyncOnWifi && !quotaExhaustedSessionRef.current) {
      void syncAllPending(user);
    }
  }, [hydrated, user, profileLoading, teamLoading, syncAllPending]);

  function commitPendingShot(meta: {
    fingerType?: FingerType;
    fingerSide?: FingerSide;
    fingerLabel: string;
  }): FieldCase | null {
    const shotsToCommit =
      pendingSeries && pendingSeries.length >= 2
        ? pendingSeries
        : pendingShot
          ? [pendingShot]
          : [];
    if (shotsToCommit.length === 0) return null;

    const nowMs = Date.now();
    const isSeries = shotsToCommit.length >= 2;
    const sharedGroupId = isSeries
      ? shotsToCommit[0].captureGroupId || `grp-${nowMs}-${Math.random().toString(36).slice(2, 6)}`
      : undefined;

    const newCaptures: FieldCapture[] = shotsToCommit.map((item, idx) => ({
      captureId: `cap-${nowMs}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      originalDataUrl: item.originalDataUrl,
      contrastPreviewDataUrl: item.contrastPreviewDataUrl,
      fingerType: meta.fingerType,
      fingerSide: meta.fingerSide,
      fingerLabel: meta.fingerLabel,
      qualityScore: item.qualityScore,
      qualityLabel: item.qualityLabel,
      captureSource: item.captureSource,
      selectedChannelMode: item.selectedChannelMode,
      capturedAt: new Date(nowMs + idx * 50).toISOString(),
      width: item.width,
      height: item.height,
      ...(isSeries
        ? {
            captureGroupId: sharedGroupId,
            seriesRole: item.seriesRole ?? (idx === 0 ? 'base' : 'tilt_left'),
            seriesIndex: idx,
            angleDeltaDeg: item.angleDeltaDeg ?? 0,
            torchUsed: Boolean(item.torchUsed),
            isHardCaseSeries: true,
            sensorMode: item.sensorMode ?? 'gyro',
          }
        : {}),
    }));

    if (activeCaseId) {
      let updatedCase: FieldCase | null = null;
      const nextCases = casesRef.current.map((c) => {
        if (c.caseId !== activeCaseId) return c;
        updatedCase = {
          ...c,
          syncStatus: 'local_saved',
          captures: [...c.captures, ...newCaptures],
        };
        return updatedCase;
      });
      casesRef.current = nextCases;
      setCases(nextCases);
      setPendingShot(null);
      setPendingSeries(null);
      return updatedCase;
    }

    const person = draftPerson ?? { title: '', firstName: '', lastName: 'Unbekannt' };
    const created: FieldCase = {
      caseId: buildNextCaseId(casesRef.current),
      lastName: person.lastName,
      firstName: person.firstName,
      title: person.title || undefined,
      createdAt: new Date().toISOString(),
      status: 'draft',
      syncStatus: 'local_saved',
      captures: newCaptures,
    };
    const nextCases = [created, ...casesRef.current];
    casesRef.current = nextCases;
    setCases(nextCases);
    setActiveCaseId(created.caseId);
    setDraftPerson(null);
    setPendingShot(null);
    setPendingSeries(null);
    return created;
  }

  function handleSaveAndNextFinger(meta: {
    fingerType?: FingerType;
    fingerSide?: FingerSide;
    fingerLabel: string;
  }) {
    commitPendingShot(meta);
    navigateScreen('camera');
  }

  function handleFinishAndSend(meta: {
    fingerType?: FingerType;
    fingerSide?: FingerSide;
    fingerLabel: string;
  }) {
    const saved = commitPendingShot(meta);
    if (!saved) return;

    const nextCases = casesRef.current.map((c) =>
      c.caseId === saved.caseId ? { ...c, status: 'completed' as const } : c,
    );
    casesRef.current = nextCases;
    setCases(nextCases);
    void saveVaultCases(stripTransientSyncingForStorage(nextCases));

    navigateScreen('sent_confirmation');
    void runSyncForCase(saved.caseId);
  }

  async function handleDeleteCapture(captureId: string) {
    if (!activeCaseId) return;
    const nextCases = casesRef.current.map((c) => {
      if (c.caseId !== activeCaseId) return c;
      return {
        ...c,
        captures: c.captures.filter((cap) => cap.captureId !== captureId),
      };
    });
    casesRef.current = nextCases;
    setCases(nextCases);
    await saveVaultCases(nextCases);
  }

  async function handleDeleteCaptureGroup(captureGroupId: string) {
    if (!activeCaseId) return;
    const nextCases = casesRef.current.map((c) => {
      if (c.caseId !== activeCaseId) return c;
      return {
        ...c,
        captures: c.captures.filter((cap) => cap.captureGroupId !== captureGroupId),
      };
    });
    casesRef.current = nextCases;
    setCases(nextCases);
    await saveVaultCases(nextCases);
  }

  function handleRemovePendingSeriesShot(index: number) {
    if (!pendingSeries || pendingSeries.length <= 1) return;
    const remaining = pendingSeries.filter((_, i) => i !== index);
    if (remaining.length <= 1) {
      const single: RawCapturedShot = {
        ...remaining[0],
        captureGroupId: undefined,
        seriesRole: undefined,
        seriesIndex: undefined,
        isHardCaseSeries: undefined,
      };
      setPendingSeries(null);
      setPendingShot(single);
      return;
    }
    const reindexed = remaining.map((item, idx) => ({ ...item, seriesIndex: idx }));
    setPendingSeries(reindexed);
    setPendingShot(reindexed[0]);
  }

  async function handleDeleteCase(caseId: string) {
    const nextCases = casesRef.current.filter((c) => c.caseId !== caseId);
    casesRef.current = nextCases;
    setCases(nextCases);
    setActiveCaseId(null);
    setScreen('vault');
    await saveVaultCases(nextCases);
    if (userRef.current) {
      void deleteCaseFromCloud(caseId, userRef.current).catch(() => {
        // Local deletion already persisted
      });
    }
  }

  function handleSaveSettings(next: FieldSettings) {
    const clean: FieldSettings = { ...next, offlineSimulation: false };
    setSettings(clean);
    settingsRef.current = clean;

    if (clean.autoSyncOnWifi && userRef.current) {
      void syncAllPending(userRef.current);
    }
  }

  const currentPersonDisplayName = activeCase
    ? formatSortedPersonName(activeCase)
    : draftPerson
      ? formatSortedPersonName(draftPerson)
      : 'Neuer Fall';

  const currentCaptureCount = activeCase ? activeCase.captures.length : 0;

  if (!hydrated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F5F0] text-[#4A6B5D]">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />
          <p className="text-sm font-medium text-[#5F5C55]">Lokaler Tresor wird geladen…</p>
        </div>
      </div>
    );
  }

  return (
    <>
      {screen === 'vault' && (
        <VaultHome
          cases={cases}
          syncProgressMap={syncProgressMap}
          syncNoticeMap={syncNoticeMap}
          cloudUserEmail={user?.email ?? null}
          cloudSigningIn={isSigningIn}
          cloudAuthError={authError}
          onCloudSignIn={() => void handleSignInAndSendCase()}
          onCloudSignOut={() => void signOutUser()}
          topBanner={<AppUpdateBanner updater={updater} compact />}
          onStartNewCase={() => {
            setActiveCaseId(null);
            setDraftPerson(null);
            setPendingShot(null);
            setPendingSeries(null);
            navigateScreen('name_entry');
          }}
          onOpenCase={(caseId) => {
            setActiveCaseId(caseId);
            setDraftPerson(null);
            setPendingShot(null);
            setPendingSeries(null);
            navigateScreen('detail');
          }}
          onSyncAllPending={() => void syncAllPending()}
          onOpenSettings={() => {
            window.history.pushState(
              { appRoute: 'mobil', appGuard: 'active', modal: 'settings' },
              '',
              window.location.pathname,
            );
            setSettingsOpen(true);
          }}
        />
      )}

      {screen === 'name_entry' && (
        <NameEntryView
          onBack={() => setScreen('vault')}
          onContinueToCamera={(person) => {
            setDraftPerson(person);
            setActiveCaseId(null);
            navigateScreen('camera');
          }}
        />
      )}

      {screen === 'camera' && (
        <CameraAssistantView
          personDisplayName={currentPersonDisplayName}
          existingCaptureCount={currentCaptureCount}
          sensitivity={settings.triggerSensitivity}
          seniorSkinMode={Boolean(settings.seniorSkinMode)}
          onToggleSeniorSkinMode={(enabled) => {
            setSettings((prev) => {
              const next = { ...prev, seniorSkinMode: enabled };
              settingsRef.current = next;
              return next;
            });
          }}
          onCancel={() => {
            if (activeCaseId) {
              setScreen('detail');
            } else {
              setScreen('name_entry');
            }
          }}
          onCaptured={(shot) => {
            setPendingShot(shot);
            setPendingSeries(null);
            navigateScreen('review');
          }}
          onSeriesCaptured={(series) => {
            setPendingShot(series[0] ?? null);
            setPendingSeries(series.length >= 2 ? series : null);
            navigateScreen('review');
          }}
        />
      )}

      {screen === 'review' && pendingShot && (
        <CaptureReviewView
          personDisplayName={currentPersonDisplayName}
          existingCaptureCount={currentCaptureCount}
          shot={pendingShot}
          series={pendingSeries}
          onRemoveSeriesShot={handleRemovePendingSeriesShot}
          onRetake={() => {
            setPendingShot(null);
            setPendingSeries(null);
            setScreen('camera');
          }}
          onReplaceShot={(nextShot, seriesIndex) => {
            if (typeof seriesIndex === 'number' && pendingSeries && pendingSeries.length >= 2) {
              const updatedSeries = pendingSeries.map((s, idx) =>
                idx === seriesIndex ? nextShot : s,
              );
              setPendingSeries(updatedSeries);
              if (seriesIndex === 0) {
                setPendingShot(nextShot);
              }
            } else {
              setPendingShot(nextShot);
              setPendingSeries(null);
            }
          }}
          onSaveAndNextFinger={handleSaveAndNextFinger}
          onFinishAndSend={handleFinishAndSend}
        />
      )}

      {screen === 'detail' && activeCase && (
        <CaseDetailView
          fieldCase={activeCase}
          syncProgress={syncProgressMap[activeCase.caseId]}
          syncDetail={syncDetailMap[activeCase.caseId] ?? null}
          syncNotice={syncNoticeMap[activeCase.caseId] ?? null}
          cloudUserEmail={user?.email ?? null}
          cloudSigningIn={isSigningIn}
          cloudAuthError={authError}
          onCloudSignInAndSend={() => void handleSignInAndSendCase(activeCase.caseId)}
          onBack={() => {
            setActiveCaseId(null);
            setScreen('vault');
          }}
          onAddMoreFingers={() => {
            setPendingShot(null);
            setPendingSeries(null);
            navigateScreen('camera');
          }}
          onDeleteCapture={(captureId) => void handleDeleteCapture(captureId)}
          onDeleteCaptureGroup={(groupId) => void handleDeleteCaptureGroup(groupId)}
          onDeleteCase={() => void handleDeleteCase(activeCase.caseId)}
          onSendToOffice={() => void runSyncForCase(activeCase.caseId)}
          onCancelSync={() => cancelSyncForCase(activeCase.caseId)}
        />
      )}

      {screen === 'sent_confirmation' && activeCase && (
        <div className="flex h-[100dvh] flex-col items-center justify-center overflow-hidden bg-[#F7F5F0] px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-[#23221F] lg:h-auto lg:min-h-screen lg:py-10">
          <div className="w-full max-w-md space-y-4 rounded-3xl border border-[#E5E0D5] bg-white p-5 text-center shadow-sm sm:space-y-6 sm:p-8">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#EDF3F0] sm:h-16 sm:w-16">
              {activeCase.syncStatus === 'syncing' ? (
                <Loader2 className="h-7 w-7 animate-spin text-[#2563A6] sm:h-8 sm:w-8" aria-hidden="true" />
              ) : activeCase.syncStatus === 'synced' ? (
                <CheckCircle2 className="h-8 w-8 text-[#215C38] sm:h-9 sm:w-9" aria-hidden="true" />
              ) : (
                <Clock className="h-8 w-8 text-[#8B5A12] sm:h-9 sm:w-9" aria-hidden="true" />
              )}
            </div>

            <div className="space-y-2">
              <h1 className="text-2xl font-semibold tracking-tight text-[#23221F]">
                {activeCase.syncStatus === 'syncing'
                  ? 'Wird ans Büro gesendet…'
                  : activeCase.syncStatus === 'synced'
                    ? 'Im Büro angekommen'
                    : 'Sicher lokal gesichert'}
              </h1>
              {activeCase.syncStatus === 'local_saved' && syncNoticeMap[activeCase.caseId] ? (
                <p
                  role="alert"
                  className="rounded-xl border border-[#F0D5B2] bg-[#FDF6EC] px-3 py-2 text-xs leading-relaxed font-medium text-[#8A4F10]"
                >
                  {syncNoticeMap[activeCase.caseId]}
                </p>
              ) : (
                <p className="text-sm leading-relaxed text-[#5F5C55]">
                  {activeCase.syncStatus === 'syncing'
                    ? syncDetailMap[activeCase.caseId] ||
                      `Die Aufnahmen für ${formatSortedPersonName(activeCase)} werden gerade übertragen.`
                    : syncNoticeMap[activeCase.caseId] ||
                      `Alle ${activeCase.captures.length} ${
                        activeCase.captures.length === 1 ? 'Abdruck' : 'Abdrücke'
                      } für ${formatSortedPersonName(activeCase)} sind sicher hinterlegt.`}
                </p>
              )}
            </div>

            {activeCase.syncStatus === 'syncing' &&
              typeof syncProgressMap[activeCase.caseId] === 'number' && (
                <div className="space-y-1.5">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#E3EDF7]">
                    <div
                      className="h-full rounded-full bg-[#2563A6] transition-all duration-200"
                      style={{ width: `${syncProgressMap[activeCase.caseId]}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs font-medium text-[#1D5488] tabular-nums">
                    <span>{syncProgressMap[activeCase.caseId]} %</span>
                    <button
                      type="button"
                      onClick={() => cancelSyncForCase(activeCase.caseId)}
                      className="rounded-lg px-2 py-0.5 text-[11px] font-semibold text-[#6E6A61] hover:bg-[#F2EFE8] hover:text-[#23221F]"
                    >
                      Abbrechen
                    </button>
                  </div>
                </div>
              )}

            <div className="rounded-2xl bg-[#FAF8F4] px-4 py-3 text-left text-sm">
              <div className="flex items-center justify-between">
                <span className="text-[#6E6A61]">Person</span>
                <span className="font-semibold text-[#23221F]">
                  {formatSortedPersonName(activeCase)}
                </span>
              </div>
              <div className="mt-1.5 flex items-center justify-between">
                <span className="text-[#6E6A61]">Aufnahmen</span>
                <span className="font-semibold text-[#23221F] tabular-nums">
                  {activeCase.captures.length}{' '}
                  {activeCase.captures.length === 1 ? 'Abdruck' : 'Abdrücke'}
                </span>
              </div>
            </div>

            <div className="space-y-3 pt-1">
              {activeCase.syncStatus === 'local_saved' && user && (
                <button
                  type="button"
                  data-testid="retry-send-office-btn"
                  onClick={() => void runSyncForCase(activeCase.caseId)}
                  className="flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl border border-[#4A6B5D] bg-[#EDF3F0] px-5 text-sm font-semibold text-[#233E33] transition-colors hover:bg-[#DFECE5]"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>Erneut ans Büro senden</span>
                </button>
              )}

              {activeCase.syncStatus === 'local_saved' && !user && (
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void handleSignInAndSendCase(activeCase.caseId)}
                  className="flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl border border-[#4A6B5D] bg-[#EDF3F0] px-5 text-sm font-semibold text-[#233E33] transition-colors hover:bg-[#DFECE5] disabled:opacity-60"
                >
                  {isSigningIn ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <LogIn className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>Mit Google anmelden &amp; sofort ans Büro senden</span>
                </button>
              )}

              {authError && (
                <p className="rounded-xl bg-[#FDF2F2] px-3 py-2 text-xs font-medium text-[#9B2C2C]">
                  {authError}
                </p>
              )}

              <button
                type="button"
                onClick={() => {
                  setActiveCaseId(null);
                  setScreen('vault');
                }}
                className="flex min-h-[58px] w-full items-center justify-center gap-2 rounded-2xl bg-[#4A6B5D] px-5 text-base font-semibold text-white transition-colors hover:bg-[#3B574B]"
              >
                <span>Zurück zur Fallgalerie</span>
                <ArrowRight className="h-5 w-5" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => setScreen('detail')}
                className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl border border-[#DDD7CA] bg-[#FAF8F4] px-5 text-sm font-semibold text-[#2F2D29] hover:bg-[#EFEBE2]"
              >
                <FolderOpen className="h-4 w-4 text-[#4A6B5D]" aria-hidden="true" />
                <span>Fall im Detail ansehen</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <FieldSettingsSheet
        open={settingsOpen}
        settings={settings}
        updater={updater}
        cloudUserEmail={user?.email ?? null}
        cloudSigningIn={isSigningIn}
        cloudAuthError={authError}
        userCode={teamProfile?.userCode ?? null}
        teamName={activeTeam?.name ?? null}
        pendingInviteCount={incomingInvites.length}
        onOpenTeam={() => {
          setSettingsOpen(false);
          if (onOpenTeam) {
            onOpenTeam();
          } else {
            setTeamModalOpen(true);
          }
        }}
        onCloudSignIn={() => void handleSignInAndSendCase()}
        onCloudSignOut={() => void signOutUser()}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
        onOpenDesktopApp={onOpenDesktopApp}
        onOpenHome={onOpenHome}
      />

      <TeamManagementModal
        isOpen={teamModalOpen}
        onClose={() => setTeamModalOpen(false)}
      />

      {exitBackHintVisible && (
        <div
          role="status"
          aria-live="polite"
          data-testid="android-exit-back-hint"
          className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] left-1/2 z-50 w-max max-w-[90vw] -translate-x-1/2 rounded-2xl bg-[#23221F]/92 px-4 py-2.5 text-center text-xs font-medium text-white shadow-lg backdrop-blur-md"
        >
          Erneut „Zurück“ tippen, um AbdruckMobil zu schließen
        </div>
      )}
    </>
  );
}
