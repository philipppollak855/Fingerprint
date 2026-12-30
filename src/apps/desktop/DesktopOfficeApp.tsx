import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowLeftRight,
  Check,
  Cloud,
  Loader2,
  LogIn,
  LogOut,
  Pencil,
  RefreshCw,
  Smartphone,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  AdminSettings,
  CaseFilterTab,
  CaseItem,
  FingerprintPhoto,
  SeriesRole,
  SortOrder,
  WorkflowStep,
} from '../../types';
import {
  filterAndSortCases,
  formatCardFullName,
  formatDisplayName,
  formatGermanDate,
  generateNextCaseNumber,
  swapNameParts,
} from '../../utils/caseLogic';
import {
  mergeIncomingFieldCases,
  type IncomingFieldCase,
} from '../../utils/fieldMerge';
import {
  PENDING_CLOUD_DELETE_GRACE_MS,
  reconcileCloudCasesSnapshot,
  resolvePostSyncVisibility,
} from '../../utils/cloudCaseReconcile';
import { createDefaultAdminSettings } from '../../utils/fingerprintGenerator';
import {
  fetchSharedOfficeWorkspace,
  loadDeletedCaseIds,
  loadPersistedAdminSettings,
  loadPersistedCases,
  pushSharedOfficeCases,
  pushSharedOfficeSettings,
  saveDeletedCaseIds,
  savePersistedAdminSettings,
  savePersistedCases,
} from '../../services/storageService';
import type { User } from 'firebase/auth';
import {
  deleteCaseFromCloud,
  fetchCloudCasesOnce,
  formatCloudSyncError,
  isQuotaExhaustedError,
  loadCloudUserSettings,
  renameCaseInCloud,
  saveCloudUserSettings,
  subscribeCloudCases,
  upsertDesktopCaseToCloud,
} from '../../services/firebaseSyncService';
import {
  findLocalCasesNeedingTeamSync,
  loadSeenCloudIds,
  rememberSeenCloudIds,
} from '../../utils/teamCaseSyncLogic';
import { useFirebaseAuth } from '../../context/FirebaseAuthContext';
import { useTeam } from '../../context/TeamContext';
import { canUserDeleteCase } from '../../utils/teamLogic';
import { buildAuthHeaders } from '../../services/authTokenStore';
import { CaseSidebar, StatusBadge } from '../../components/CaseSidebar';
import { StepSelect } from '../../components/StepSelect';
import { StepProcess } from '../../components/StepProcess';
import { StepHandover } from '../../components/StepHandover';
import { NewCaseModal } from '../../components/NewCaseModal';
import { AdminSettingsModal, type SettingsTab } from '../../components/AdminSettingsModal';
import { TeamManagementModal } from '../../components/TeamManagementModal';
import { MobileOfficeWizard } from '../../components/mobile/MobileOfficeWizard';
import { PWAInstallButton } from '../../components/PWAInstallButton';
import { AppUpdateBanner } from '../../components/AppUpdateBanner';
import { useAppUpdater } from '../../hooks/useAppUpdater';

interface DesktopOfficeAppProps {
  onOpenMobileApp?: () => void;
  onOpenHome?: () => void;
  onOpenTeam?: () => void;
  initialCaseId?: string | null;
  onInitialCaseHandled?: () => void;
}

const STEPS: { step: WorkflowStep; label: string }[] = [
  { step: 1, label: '1. Abdruck wählen' },
  { step: 2, label: '2. Aufbereiten & Prüfen' },
  { step: 3, label: '3. Übergabe & Ablage' },
];

const AUTO_POLL_INTERVAL_MS = 15_000;

export function DesktopOfficeApp({
  onOpenMobileApp,
  onOpenHome,
  onOpenTeam,
  initialCaseId,
  onInitialCaseHandled,
}: DesktopOfficeAppProps) {
  const {
    user,
    authReady,
    isSigningIn,
    awaitingExternalBrowser,
    authError,
    signInWithGoogle,
    cancelSignIn,
    signOutUser,
    clearAuthError,
  } = useFirebaseAuth();

  const {
    profile: teamProfile,
    profileLoading,
    teamLoading,
    team: activeTeam,
    isLeader: isTeamLeader,
    activeTeamId,
    teamSyncContext,
    incomingInvites,
  } = useTeam();

  const updater = useAppUpdater('buero');
  const [hydrated, setHydrated] = useState(false);
  const [cases, setCases] = useState<CaseItem[]>([]);
  const [settings, setSettings] = useState<AdminSettings>(() => createDefaultAdminSettings());
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 1023px)');
    const sync = () => setIsMobileViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const [selectedCaseId, setSelectedCaseId] = useState<string>('');
  const [preferredPhotoId, setPreferredPhotoId] = useState<string | null>(null);
  const [activeStep, setActiveStep] = useState<WorkflowStep>(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<CaseFilterTab>('alle');
  const [sortOrder, setSortOrder] = useState<SortOrder>('name');

  const [newCaseOpen, setNewCaseOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [teamModalOpen, setTeamModalOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('files');
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameFirst, setRenameFirst] = useState('');
  const [renameLast, setRenameLast] = useState('');
  const [deleteConfirmCase, setDeleteConfirmCase] = useState<CaseItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [syncChecking, setSyncChecking] = useState(false);
  const [incomingBanner, setIncomingBanner] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);

  const storageScopeUid = user?.uid ?? undefined;
  const storageScopeUidRef = useRef<string | undefined>(storageScopeUid);
  storageScopeUidRef.current = storageScopeUid;
  const teamSyncContextRef = useRef(teamSyncContext);
  teamSyncContextRef.current = teamSyncContext;

  const mainScrollRef = useRef<HTMLDivElement>(null);
  const casesRef = useRef<CaseItem[]>([]);
  const syncInFlightRef = useRef(false);
  const dirtyCloudCaseIdsRef = useRef<Set<string>>(new Set());
  const inFlightCloudCaseIdsRef = useRef<Set<string>>(new Set());
  const lastLocalCloudWriteAtRef = useRef<Map<string, number>>(new Map());
  const locallyEditedPhotoIdsRef = useRef<Set<string>>(new Set());
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const pendingCloudDeletesRef = useRef<Map<string, number>>(new Map());
  const [cloudSnapshotReady, setCloudSnapshotReady] = useState(false);
  const knownCloudIdsRef = useRef<Set<string>>(new Set());
  const settingsDirtyForCloudRef = useRef(false);
  const activeStepRef = useRef<WorkflowStep>(activeStep);
  const selectedCaseIdRef = useRef<string>(selectedCaseId);
  const filterTabRef = useRef<CaseFilterTab>(filterTab);
  const searchQueryRef = useRef<string>(searchQuery);
  const modalsOpenRef = useRef({ newCase: false, settings: false, rename: false, del: false });

  useEffect(() => {
    casesRef.current = cases;
  }, [cases]);

  useEffect(() => {
    activeStepRef.current = activeStep;
  }, [activeStep]);

  useEffect(() => {
    selectedCaseIdRef.current = selectedCaseId;
  }, [selectedCaseId]);

  useEffect(() => {
    if (!initialCaseId) return;
    const match = cases.find((c) => c.id === initialCaseId);
    if (match) {
      setSelectedCaseId(match.id);
      setActiveStep(1);
      onInitialCaseHandled?.();
    }
  }, [initialCaseId, cases, onInitialCaseHandled]);

  useEffect(() => {
    filterTabRef.current = filterTab;
  }, [filterTab]);

  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);

  useEffect(() => {
    modalsOpenRef.current = {
      newCase: newCaseOpen,
      settings: settingsOpen,
      rename: renameOpen,
      del: Boolean(deleteConfirmCase),
    };
  }, [newCaseOpen, settingsOpen, renameOpen, deleteConfirmCase]);

  const navigateStep = useCallback((nextStep: WorkflowStep) => {
    if (nextStep !== activeStepRef.current && nextStep > 1) {
      window.history.pushState(
        { appRoute: 'buero', appGuard: 'active', step: nextStep },
        '',
        window.location.pathname,
      );
    }
    setActiveStep(nextStep);
  }, []);

  // Device/browser Back button navigates smoothly within steps/modals and never kicks out to '/'
  useEffect(() => {
    const onPopState = () => {
      if (modalsOpenRef.current.del) {
        setDeleteConfirmCase(null);
        return;
      }
      if (modalsOpenRef.current.rename) {
        setRenameOpen(false);
        return;
      }
      if (modalsOpenRef.current.newCase) {
        setNewCaseOpen(false);
        return;
      }
      if (modalsOpenRef.current.settings) {
        setSettingsOpen(false);
        return;
      }
      if (activeStepRef.current === 3) {
        setActiveStep(2);
      } else if (activeStepRef.current === 2) {
        setActiveStep(1);
      } else {
        window.history.pushState(
          { appRoute: 'buero', appGuard: 'active', step: 1 },
          '',
          window.location.pathname,
        );
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const pullSyncedFieldCases = useCallback(
    async (baseCases?: CaseItem[], showFeedback = false) => {
      if (syncInFlightRef.current) return baseCases ?? casesRef.current;
      syncInFlightRef.current = true;
      if (showFeedback) {
        setSyncChecking(true);
      }

      try {
        const res = await fetch('/api/synced-cases', {
          headers: buildAuthHeaders(),
        });

        if (res.status === 401) {
          setAuthRequired(true);
          return baseCases ?? casesRef.current;
        }
        if (!res.ok) return baseCases ?? casesRef.current;

        setAuthRequired(false);
        const data = (await res.json()) as { cases?: IncomingFieldCase[] };
        const rawIncoming = Array.isArray(data.cases) ? data.cases : [];
        const incoming = rawIncoming.filter(
          (item) =>
            !deletedIdsRef.current.has(item.caseId) &&
            !deletedIdsRef.current.has(`synced-${item.caseId}`),
        );
        const currentList = baseCases ?? casesRef.current;

        if (incoming.length === 0) {
          if (showFeedback) {
            setIncomingBanner('Alle Fälle aus dem Außenteam sind bereits auf dem neuesten Stand.');
          }
          return currentList;
        }

        const mergeResult = mergeIncomingFieldCases(currentList, incoming);
        if (mergeResult.changed) {
          casesRef.current = mergeResult.mergedCases;
          setCases(mergeResult.mergedCases);
          if (mergeResult.addedCaseCount > 0 && mergeResult.highlightCaseId) {
            setSelectedCaseId(mergeResult.highlightCaseId);
            setActiveStep(1);
          }
          if (mergeResult.summaryMessage) {
            setIncomingBanner(mergeResult.summaryMessage);
          }
          return mergeResult.mergedCases;
        }

        if (showFeedback) {
          setIncomingBanner('Keine weiteren neuen Fälle oder Fotos aus dem Außenteam vorhanden.');
        }
        return currentList;
      } catch {
        return baseCases ?? casesRef.current;
      } finally {
        syncInFlightRef.current = false;
        if (showFeedback) {
          setSyncChecking(false);
        }
      }
    },
    [],
  );

  // Hydrate persisted desktop cases & admin settings strictly scoped to the active account
  const hydrateWorkspace = useCallback(async () => {
    if (!authReady) return;
    const scopeUid = user?.uid ?? undefined;

    // Reset transient sync refs cleanly whenever the signed-in account changes
    setCloudSnapshotReady(false);
    knownCloudIdsRef.current = new Set();
    dirtyCloudCaseIdsRef.current = new Set();
    inFlightCloudCaseIdsRef.current = new Set();
    locallyEditedPhotoIdsRef.current = new Set();
    pendingCloudDeletesRef.current = new Map();

    const [storedCases, storedSettings, sharedWorkspace, deletedIds] = await Promise.all([
      loadPersistedCases(scopeUid),
      loadPersistedAdminSettings(scopeUid),
      scopeUid ? Promise.resolve({ cases: null, settings: null, authRequired: false }) : fetchSharedOfficeWorkspace(),
      loadDeletedCaseIds(scopeUid),
    ]);

    deletedIdsRef.current = new Set(deletedIds);

    if (sharedWorkspace.authRequired) {
      setAuthRequired(true);
    }

    // Signed-in accounts load strictly from their own scoped local cache + Firestore (zero cross-user leakage)
    const rawBaseCases =
      sharedWorkspace.cases !== null
        ? sharedWorkspace.cases
        : storedCases !== null
          ? storedCases
          : [];

    const baseCases = rawBaseCases.filter(
      (c) => !deletedIdsRef.current.has(c.id),
    );

    const baseSettings =
      sharedWorkspace.settings ?? storedSettings ?? createDefaultAdminSettings();

    await Promise.all([
      savePersistedCases(baseCases, scopeUid),
      savePersistedAdminSettings(baseSettings, scopeUid),
    ]);

    casesRef.current = baseCases;
    setCases(baseCases);
    setSettings(baseSettings);
    setSelectedCaseId((prev) =>
      prev && baseCases.some((c) => c.id === prev) ? prev : (baseCases[0]?.id ?? ''),
    );
    setHydrated(true);

    if (!scopeUid) {
      await pullSyncedFieldCases(undefined, false);
    }
  }, [authReady, user?.uid, pullSyncedFieldCases]);

  useEffect(() => {
    void hydrateWorkspace();
  }, [hydrateWorkspace]);

  // Automatic 15-second background polling while tab is visible
  useEffect(() => {
    if (!hydrated || authRequired) return;

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pullSyncedFieldCases(undefined, false);
      }
    }, AUTO_POLL_INTERVAL_MS);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void pullSyncedFieldCases(undefined, false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [hydrated, authRequired, pullSyncedFieldCases]);

  // Reconciles an incoming Firestore cloud case snapshot with the local desktop workspace
  const applyCloudCasesSnapshot = useCallback(
    (cloudCases: CaseItem[], showFeedbackIfNoChange = false) => {
      const nowMs = Date.now();
      const result = reconcileCloudCasesSnapshot({
        currentCases: casesRef.current,
        cloudCases,
        knownCloudIds: knownCloudIdsRef.current,
        pendingCloudDeletes: pendingCloudDeletesRef.current,
        deletedIds: deletedIdsRef.current,
        locallyEditedPhotoIds: locallyEditedPhotoIdsRef.current,
        nowMs,
        isCaseProtectedLocally: (localId, cloudId) => {
          const lastWriteAt =
            lastLocalCloudWriteAtRef.current.get(localId) ??
            lastLocalCloudWriteAtRef.current.get(cloudId) ??
            0;
          return (
            dirtyCloudCaseIdsRef.current.has(localId) ||
            dirtyCloudCaseIdsRef.current.has(cloudId) ||
            inFlightCloudCaseIdsRef.current.has(localId) ||
            inFlightCloudCaseIdsRef.current.has(cloudId) ||
            nowMs - lastWriteAt < 10_000
          );
        },
      });

      knownCloudIdsRef.current = result.nextKnownCloudIds;
      if (storageScopeUidRef.current) {
        rememberSeenCloudIds(storageScopeUidRef.current, result.nextKnownCloudIds);
      }
      setCloudSnapshotReady(true);

      if (result.deletedIdsChanged) {
        deletedIdsRef.current = result.cleanedDeletedIds;
        void saveDeletedCaseIds(Array.from(result.cleanedDeletedIds), storageScopeUidRef.current);
      }

      casesRef.current = result.nextCases;
      setCases(result.nextCases);
      void savePersistedCases(result.nextCases, storageScopeUidRef.current);

      const visibility = resolvePostSyncVisibility({
        nextCases: result.nextCases,
        currentSelectedId: selectedCaseIdRef.current,
        currentFilterTab: filterTabRef.current,
        currentSearchQuery: searchQueryRef.current,
        activeStep: activeStepRef.current,
        addedCaseCount: result.addedCaseCount,
        newestCloudCase: result.newestCloudCase,
        isManualRefresh: showFeedbackIfNoChange,
      });

      if (visibility.nextFilterTab !== filterTabRef.current) {
        filterTabRef.current = visibility.nextFilterTab;
        setFilterTab(visibility.nextFilterTab);
      }
      if (visibility.nextSearchQuery !== searchQueryRef.current) {
        searchQueryRef.current = visibility.nextSearchQuery;
        setSearchQuery(visibility.nextSearchQuery);
      }
      if (visibility.nextSelectedCaseId) {
        selectedCaseIdRef.current = visibility.nextSelectedCaseId;
        setSelectedCaseId(visibility.nextSelectedCaseId);
      }

      if (result.addedCaseCount > 0 && result.newestCloudCase) {
        setIncomingBanner(
          result.addedCaseCount === 1
            ? `Neuer Cloud-Fall vom Außenteam eingetroffen: ${formatDisplayName(result.newestCloudCase)}`
            : `${result.addedCaseCount} neue Cloud-Fälle vom Außenteam eingetroffen.`,
        );
      } else if (result.addedPhotoCount > 0) {
        setIncomingBanner(
          result.addedPhotoCount === 1
            ? '1 neue Fingerabdruck-Aufnahme über die Cloud ergänzt.'
            : `${result.addedPhotoCount} neue Fingerabdruck-Aufnahmen über die Cloud ergänzt.`,
        );
      } else if (showFeedbackIfNoChange) {
        if (result.removedCloudCount > 0) {
          setIncomingBanner('Cloud-Stand wurde aktualisiert.');
        } else if (visibility.revealedHiddenCases) {
          const tabHint = visibility.nextFilterTab === 'archiv' ? ' im Tab „Archiv“' : '';
          setIncomingBanner(
            `Cloud-Sync ist aktuell (${result.activeCloudCount} ${result.activeCloudCount === 1 ? 'Cloud-Fall' : 'Cloud-Fälle'} gefunden und${tabHint} eingeblendet).`,
          );
        } else {
          setIncomingBanner(
            `Cloud-Sync ist aktuell (${result.activeCloudCount} ${result.activeCloudCount === 1 ? 'Cloud-Fall' : 'Cloud-Fälle'} gefunden).`,
          );
        }
      }
    },
    [],
  );

  // Live Firebase Cloud Sync when signed in with Google (strictly own cases + active team cases)
  useEffect(() => {
    if (!hydrated || !authReady || !user) return;
    setAuthRequired(false);

    let active = true;
    void loadCloudUserSettings(user, settings, activeTeamId)
      .then((cloudSettings) => {
        if (!active) return;
        settingsDirtyForCloudRef.current = false;
        setSettings(cloudSettings);
      })
      .catch(() => {
        // Keep local settings if cloud settings unavailable
      });

    const unsubscribe = subscribeCloudCases(
      user,
      (cloudCases) => {
        if (!active) return;
        applyCloudCasesSnapshot(cloudCases, false);
      },
      (err) => {
        if (!active) return;
        setIncomingBanner(formatCloudSyncError(err));
      },
      activeTeamId,
    );

    return () => {
      active = false;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, authReady, user, activeTeamId, applyCloudCasesSnapshot]);

  // Immediate single-case cloud upload helper (used for brand-new cases so navigating to /team never cancels upload)
  const syncCaseToCloudImmediately = useCallback(
    (target: CaseItem, cloudUser: User) => {
      const cid = target.id;
      dirtyCloudCaseIdsRef.current.delete(cid);
      inFlightCloudCaseIdsRef.current.add(cid);
      lastLocalCloudWriteAtRef.current.set(cid, Date.now());
      void upsertDesktopCaseToCloud(target, cloudUser, teamSyncContextRef.current)
        .then(() => {
          knownCloudIdsRef.current.add(cid);
        })
        .catch((err) => {
          // Do not re-queue automatic retries when daily Firestore quota is exhausted (429)
          if (!isQuotaExhaustedError(err)) {
            dirtyCloudCaseIdsRef.current.add(cid);
          }
          setIncomingBanner(
            `Cloud-Übertragung für „${formatDisplayName(target)}“ fehlgeschlagen: ${formatCloudSyncError(err)}`,
          );
        })
        .finally(() => {
          inFlightCloudCaseIdsRef.current.delete(cid);
          lastLocalCloudWriteAtRef.current.set(cid, Date.now());
        });
    },
    [],
  );

  // Flush unsynced local cases or unattached personal cases once initial Cloud snapshot & team context settle
  useEffect(() => {
    if (!hydrated || !authReady || !user || !cloudSnapshotReady || profileLoading || teamLoading) return;
    const pendingSyncCases = findLocalCasesNeedingTeamSync({
      cases: casesRef.current,
      currentUid: user.uid,
      activeTeamId,
      knownCloudIds: knownCloudIdsRef.current,
      seenCloudIds: loadSeenCloudIds(user.uid),
    });
    for (const item of pendingSyncCases) {
      if (!inFlightCloudCaseIdsRef.current.has(item.id)) {
        syncCaseToCloudImmediately(item, user);
      }
    }
    if (dirtyCloudCaseIdsRef.current.size > 0) {
      const dirtyIds = Array.from(dirtyCloudCaseIdsRef.current);
      for (const cid of dirtyIds) {
        if (inFlightCloudCaseIdsRef.current.has(cid)) continue;
        const target = casesRef.current.find((c) => c.id === cid);
        if (target) {
          syncCaseToCloudImmediately(target, user);
        }
      }
    }
  }, [
    hydrated,
    authReady,
    user,
    cloudSnapshotReady,
    activeTeamId,
    profileLoading,
    teamLoading,
    syncCaseToCloudImmediately,
  ]);

  // Persist desktop cases locally (per-user scoped), sync to local server only when offline/solo, and sync dirty cases to Cloud
  useEffect(() => {
    if (!hydrated) return;
    void savePersistedCases(cases, storageScopeUid);

    const localTimer = !authRequired && !user
      ? window.setTimeout(() => {
          void pushSharedOfficeCases(cases);
        }, 150)
      : null;

    const cloudTimer =
      user && dirtyCloudCaseIdsRef.current.size > 0
        ? window.setTimeout(() => {
            const idsToSync = Array.from(dirtyCloudCaseIdsRef.current);
            dirtyCloudCaseIdsRef.current.clear();
            for (const cid of idsToSync) {
              const target = casesRef.current.find((c) => c.id === cid);
              if (target && !inFlightCloudCaseIdsRef.current.has(cid)) {
                syncCaseToCloudImmediately(target, user);
              }
            }
          }, 2500)
        : null;

    return () => {
      if (localTimer !== null) window.clearTimeout(localTimer);
      if (cloudTimer !== null) window.clearTimeout(cloudTimer);
    };
  }, [cases, hydrated, authRequired, user, storageScopeUid, syncCaseToCloudImmediately]);

  // Persist admin settings locally (per-user scoped) and debounce-sync to private/team Cloud settings
  useEffect(() => {
    if (!hydrated) return;
    void savePersistedAdminSettings(settings, storageScopeUid);

    const localTimer = !authRequired && !user
      ? window.setTimeout(() => {
          void pushSharedOfficeSettings(settings);
        }, 350)
      : null;

    const cloudTimer =
      user && settingsDirtyForCloudRef.current
        ? window.setTimeout(() => {
            settingsDirtyForCloudRef.current = false;
            void saveCloudUserSettings(settings, user, activeTeamId).catch(() => {
              settingsDirtyForCloudRef.current = true;
            });
          }, 1200)
        : null;

    return () => {
      if (localTimer !== null) window.clearTimeout(localTimer);
      if (cloudTimer !== null) window.clearTimeout(cloudTimer);
    };
  }, [settings, hydrated, authRequired, user, storageScopeUid, activeTeamId]);

  // Scroll workspace cleanly to top on step or case change
  useEffect(() => {
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [activeStep, selectedCaseId]);

  const visibleCases = useMemo(
    () => filterAndSortCases(cases, searchQuery, filterTab, sortOrder),
    [cases, searchQuery, filterTab, sortOrder],
  );

  const activeCaseCount = useMemo(
    () => cases.filter((c) => !c.archived).length,
    [cases],
  );

  const archivedCaseCount = useMemo(
    () => cases.filter((c) => Boolean(c.archived)).length,
    [cases],
  );

  const selectedCase = useMemo(
    () => cases.find((c) => c.id === selectedCaseId) ?? visibleCases[0] ?? cases[0] ?? null,
    [cases, selectedCaseId, visibleCases],
  );

  const nextCaseNumber = useMemo(() => generateNextCaseNumber(cases), [cases]);

  function updateSelectedCase(updater: (item: CaseItem) => CaseItem) {
    if (!selectedCase) return;
    const targetId = selectedCase.id;
    dirtyCloudCaseIdsRef.current.add(targetId);
    lastLocalCloudWriteAtRef.current.set(targetId, Date.now());
    setCases((prev) => prev.map((c) => (c.id === targetId ? updater(c) : c)));
  }

  function handleSelectCase(id: string) {
    setSelectedCaseId(id);
    setPreferredPhotoId(null);
    setActiveStep(1);
    setIncomingBanner(null);
  }

  function handleTogglePhotoSelection(photoId: string) {
    const currentPhoto = selectedCase?.photos.find((p) => p.id === photoId);
    const targetGroupId = currentPhoto?.captureGroupId;
    const isSeriesGroup =
      Boolean(targetGroupId) &&
      (selectedCase?.photos.filter((p) => p.captureGroupId === targetGroupId).length ?? 0) >= 2;
    const nextSelected = currentPhoto ? !currentPhoto.selectedForProcessing : true;

    if (isSeriesGroup && selectedCase) {
      for (const m of selectedCase.photos) {
        if (m.captureGroupId === targetGroupId) {
          locallyEditedPhotoIdsRef.current.add(m.id);
        }
      }
    } else {
      locallyEditedPhotoIdsRef.current.add(photoId);
    }

    if (nextSelected) {
      setPreferredPhotoId(photoId);
    }
    updateSelectedCase((c) => ({
      ...c,
      photos: c.photos.map((p) => {
        if (isSeriesGroup ? p.captureGroupId === targetGroupId : p.id === photoId) {
          return { ...p, selectedForProcessing: nextSelected };
        }
        return p;
      }),
    }));
  }

  function handleAddPhotos(newPhotos: FingerprintPhoto[]) {
    for (const p of newPhotos) {
      locallyEditedPhotoIdsRef.current.add(p.id);
    }
    if (newPhotos[0]) {
      setPreferredPhotoId(newPhotos[0].id);
    }
    updateSelectedCase((c) => ({
      ...c,
      photos: [...c.photos, ...newPhotos],
    }));
  }

  function handleRemovePhoto(photoId: string) {
    updateSelectedCase((c) => {
      const target = c.photos.find((p) => p.id === photoId);
      const targetGroupId = target?.captureGroupId;
      const isSeriesGroup =
        Boolean(targetGroupId) &&
        c.photos.filter((p) => p.captureGroupId === targetGroupId).length >= 2;
      const remaining = isSeriesGroup
        ? c.photos.filter((p) => p.captureGroupId !== targetGroupId)
        : c.photos.filter((p) => p.id !== photoId);
      if (remaining.length > 0 && !remaining.some((p) => p.selectedForProcessing)) {
        const firstGroupId = remaining[0].captureGroupId;
        const firstIsSeries =
          Boolean(firstGroupId) &&
          remaining.filter((p) => p.captureGroupId === firstGroupId).length >= 2;
        for (let i = 0; i < remaining.length; i++) {
          if (firstIsSeries ? remaining[i].captureGroupId === firstGroupId : i === 0) {
            remaining[i] = { ...remaining[i], selectedForProcessing: true };
            locallyEditedPhotoIdsRef.current.add(remaining[i].id);
          }
        }
      }
      return { ...c, photos: remaining };
    });
  }

  function handleMergeSelectedIntoSeries(photoIds: string[]) {
    if (!selectedCase || photoIds.length < 2) return;
    const idSet = new Set(photoIds);
    const orderedMembers = selectedCase.photos.filter((p) => idSet.has(p.id));
    if (orderedMembers.length < 2) return;

    const groupId = `grp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const roleOrder: SeriesRole[] = [
      'base',
      'tilt_left',
      'tilt_right',
      'torch_rot90',
    ];
    const unifiedLabel = orderedMembers[0].label || 'Fingerabdruck';
    const memberIndexById = new Map<string, number>();
    orderedMembers.forEach((m, idx) => {
      memberIndexById.set(m.id, idx);
      locallyEditedPhotoIdsRef.current.add(m.id);
    });

    setPreferredPhotoId(orderedMembers[0].id);
    updateSelectedCase((c) => ({
      ...c,
      status: c.status === 'neu' ? 'in_bearbeitung' : c.status,
      photos: c.photos.map((p) => {
        const idx = memberIndexById.get(p.id);
        if (idx === undefined) return p;
        const baseUpdated: FingerprintPhoto = {
          ...p,
          label: unifiedLabel,
          captureGroupId: groupId,
          seriesRole: roleOrder[idx] ?? 'extra',
          seriesIndex: idx,
          isHardCaseSeries: true,
          selectedForProcessing: true,
        };
        // Clear any stale individual single-frame outputs so StepProcess computes ONE clean fused result on lead
        return {
          ...baseUpdated,
          finalPreviewDataUrl: undefined,
          exportJpgDataUrl: undefined,
          exportTransparentPngDataUrl: undefined,
          exportSvgDataUrl: undefined,
          exportInkJpgDataUrl: undefined,
          exportCardPngDataUrl: undefined,
          approvedForHandover: false,
        };
      }),
    }));
    setIncomingBanner(
      `${orderedMembers.length} Winkel wurden zu 1 Serie (${unifiedLabel}) zusammengefasst und werden nun gemeinsam fusioniert.`,
    );
    navigateStep(2);
  }

  function handleUpdatePhoto(
    photoId: string,
    updater: (photo: FingerprintPhoto) => FingerprintPhoto,
  ) {
    locallyEditedPhotoIdsRef.current.add(photoId);
    updateSelectedCase((c) => {
      const updatedPhotos = c.photos.map((p) => (p.id === photoId ? updater(p) : p));
      const hasProcessed = updatedPhotos.some((p) => Boolean(p.finalPreviewDataUrl));
      const nextStatus =
        c.status === 'neu' && hasProcessed ? 'in_bearbeitung' : c.status;
      return {
        ...c,
        status: nextStatus,
        photos: updatedPhotos,
      };
    });
  }

  function handleApproveAndContinue() {
    updateSelectedCase((c) => ({
      ...c,
      status: c.status === 'erledigt' ? 'erledigt' : 'bereit',
      photos: c.photos.map((p) =>
        p.finalPreviewDataUrl ? { ...p, approvedForHandover: true } : p,
      ),
    }));
    navigateStep(3);
  }

  function handleMarkHandoverState(update: {
    usbSaved?: boolean;
    archiveSaved?: boolean;
    completed?: boolean;
  }) {
    const todayIso = new Date().toISOString().slice(0, 10);
    updateSelectedCase((c) => ({
      ...c,
      usbSaved: update.usbSaved ?? c.usbSaved,
      archiveSaved: update.archiveSaved ?? c.archiveSaved,
      status: update.completed ? 'erledigt' : c.status,
      handoverCompletedAt: update.completed ? todayIso : c.handoverCompletedAt,
    }));
  }

  function handleCreateCase(newCase: CaseItem) {
    const enrichedCase: CaseItem = {
      ...newCase,
      ownerId: user?.uid ?? newCase.ownerId,
      ownerCode: teamProfile?.userCode ?? newCase.ownerCode,
      ownerName: teamProfile?.displayName ?? user?.displayName ?? newCase.ownerName,
      teamId: activeTeamId ?? newCase.teamId,
    };
    deletedIdsRef.current.delete(enrichedCase.id);
    deletedIdsRef.current.delete(enrichedCase.caseNumber);
    const nextCases = [enrichedCase, ...casesRef.current];
    casesRef.current = nextCases;
    setCases(nextCases);
    setSelectedCaseId(enrichedCase.id);
    setActiveStep(1);
    setFilterTab('alle');
    setSearchQuery('');

    if (user) {
      // Upload immediately so switching to Teamansicht right after creating a case never cancels the upload
      syncCaseToCloudImmediately(enrichedCase, user);
    } else {
      dirtyCloudCaseIdsRef.current.add(enrichedCase.id);
    }
  }

  function handleSaveAdminSettings(next: AdminSettings) {
    settingsDirtyForCloudRef.current = true;
    setSettings(next);
  }

  function handleOpenRenameModal() {
    if (!selectedCase) return;
    setRenameFirst(selectedCase.firstName);
    setRenameLast(selectedCase.lastName);
    setRenameOpen(true);
  }

  function handleSubmitRename(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCase) return;
    const cleanFirst = renameFirst.trim();
    const cleanLast = renameLast.trim();
    if (!cleanFirst && !cleanLast) return;

    const targetId = selectedCase.id;
    const nextFirst = cleanFirst;
    const nextLast = cleanLast || 'Unbekannt';

    setCases((prev) =>
      prev.map((c) =>
        c.id === targetId
          ? {
              ...c,
              firstName: nextFirst,
              lastName: nextLast,
            }
          : c,
      ),
    );
    setRenameOpen(false);
    setIncomingBanner(
      `Name wurde geändert auf „${formatDisplayName({ firstName: nextFirst, lastName: nextLast })}“.`,
    );

    if (user) {
      void renameCaseInCloud(targetId, nextFirst, nextLast, user).catch(() => {
        // Local rename stays saved even if cloud record is already locked or local-only
      });
    }
  }

  function handleToggleArchiveCase() {
    if (!selectedCase) return;
    const target = selectedCase;
    const willArchive = !target.archived;
    const todayIso = new Date().toISOString().slice(0, 10);

    dirtyCloudCaseIdsRef.current.add(target.id);
    const updatedList = cases.map((c) =>
      c.id === target.id
        ? {
            ...c,
            archived: willArchive,
            status: willArchive ? ('erledigt' as const) : c.status,
            archiveSaved: willArchive ? true : c.archiveSaved,
            handoverCompletedAt:
              willArchive && !c.handoverCompletedAt ? todayIso : c.handoverCompletedAt,
          }
        : c,
    );

    casesRef.current = updatedList;
    setCases(updatedList);

    if (willArchive) {
      const nextActive = updatedList.find((c) => !c.archived && c.id !== target.id);
      if (filterTab !== 'archiv') {
        setSelectedCaseId(nextActive?.id ?? '');
        setActiveStep(1);
      }
      setIncomingBanner(
        `Fall „${formatDisplayName(target)}“ wurde abgeschlossen und ins Archiv verschoben.`,
      );
    } else {
      setFilterTab('alle');
      setSelectedCaseId(target.id);
      setIncomingBanner(
        `Fall „${formatDisplayName(target)}“ wurde aus dem Archiv wiederhergestellt.`,
      );
    }
  }

  async function handleConfirmDeleteCase() {
    if (!deleteConfirmCase) return;
    const target = deleteConfirmCase;
    setDeleteBusy(true);
    try {
      dirtyCloudCaseIdsRef.current.delete(target.id);
      knownCloudIdsRef.current.delete(target.id);

      // Guard racing Firestore echoes during delete (exact ID only, short grace window)
      // and persist only target.id locally (never caseNumber, so future cases cannot be shadowed)
      pendingCloudDeletesRef.current.set(target.id, Date.now() + PENDING_CLOUD_DELETE_GRACE_MS);
      deletedIdsRef.current.add(target.id);

      const remaining = casesRef.current.filter((c) => c.id !== target.id);
      casesRef.current = remaining;
      setCases(remaining);

      const nextSameView = filterAndSortCases(remaining, searchQuery, filterTab, sortOrder);
      setSelectedCaseId(nextSameView[0]?.id ?? remaining[0]?.id ?? '');
      setActiveStep(1);

      // Persist locally first (fast IndexedDB/localStorage), then close dialog immediately
      await Promise.all([
        saveDeletedCaseIds(Array.from(deletedIdsRef.current), storageScopeUidRef.current),
        savePersistedCases(remaining, storageScopeUidRef.current),
      ]);

      setDeleteConfirmCase(null);
      setIncomingBanner(`Fall „${formatDisplayName(target)}“ wurde dauerhaft gelöscht.`);

      // Propagate deletion to Cloud & local server in background so offline/slow networks never freeze the UI
      if (!authRequired && !user) {
        void pushSharedOfficeCases(remaining).catch(() => {});
      }
      if (user) {
        void deleteCaseFromCloud(target.id, user).catch((err) => {
          setIncomingBanner(
            `Lokal gelöscht, aber Cloud-Löschung fehlgeschlagen: ${formatCloudSyncError(err)}`,
          );
        });
      }
    } finally {
      setDeleteBusy(false);
    }
  }

  if (!hydrated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8F6F1] text-[#4A6B5D]">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />
          <p className="text-sm font-medium text-[#5F5C55]">AbdruckAtelier wird vorbereitet…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-[#F8F6F1] text-[#23221F]">
      {/* Mount ONLY MobileOfficeWizard on <1024px so hidden desktop StepProcess never competes */}
      {isMobileViewport ? (
        <MobileOfficeWizard
          cases={visibleCases}
          totalCount={activeCaseCount}
          archivedCount={archivedCaseCount}
          selectedCase={selectedCase}
          activeStep={activeStep}
          searchQuery={searchQuery}
          filterTab={filterTab}
          settings={settings}
          cloudUserEmail={user?.email ?? null}
          cloudSigningIn={isSigningIn}
          syncChecking={syncChecking}
          onSelectCase={handleSelectCase}
          onSearchChange={setSearchQuery}
          onFilterChange={setFilterTab}
          onNavigateDesktopStep={navigateStep}
          onTogglePhotoSelection={handleTogglePhotoSelection}
          onAddPhotos={handleAddPhotos}
          onUpdatePhoto={handleUpdatePhoto}
          onMarkHandoverState={handleMarkHandoverState}
          onOpenNewCase={() => setNewCaseOpen(true)}
          onOpenSettings={() => {
            setSettingsInitialTab('files');
            setSettingsOpen(true);
          }}
          onOpenAiSettings={() => {
            setSettingsInitialTab('ai');
            setSettingsOpen(true);
          }}
          onOpenRename={handleOpenRenameModal}
          onToggleArchive={handleToggleArchiveCase}
          onRequestDelete={() => {
            if (selectedCase) setDeleteConfirmCase(selectedCase);
          }}
          onCheckSync={async () => {
            if (user) {
              setSyncChecking(true);
              try {
                const freshCloudCases = await fetchCloudCasesOnce(user, activeTeamId);
                applyCloudCasesSnapshot(freshCloudCases, true);
              } catch (err) {
                setIncomingBanner(formatCloudSyncError(err));
              } finally {
                setSyncChecking(false);
              }
            } else {
              void pullSyncedFieldCases(cases, true);
            }
          }}
          onCloudSignIn={() => void signInWithGoogle()}
          onOpenMobileApp={onOpenMobileApp}
          onOpenTeam={() => setTeamModalOpen(true)}
          teamBadgeCount={incomingInvites.length}
        />
      ) : (
        <div className="flex h-screen flex-row overflow-hidden">
      {/* Left Fixed Sidebar */}
      <CaseSidebar
        cases={visibleCases}
        totalCount={activeCaseCount}
        archivedCount={archivedCaseCount}
        selectedCaseId={selectedCase?.id ?? ''}
        searchQuery={searchQuery}
        filterTab={filterTab}
        sortOrder={sortOrder}
        onSelectCase={handleSelectCase}
        onSearchChange={setSearchQuery}
        onFilterChange={setFilterTab}
        onSortChange={setSortOrder}
        onOpenNewCase={() => setNewCaseOpen(true)}
        onOpenSettings={() => {
          setSettingsInitialTab('files');
          setSettingsOpen(true);
        }}
        currentUserId={user?.uid}
      />

      {/* Right Main Workspace */}
      <div ref={mainScrollRef} className="flex flex-1 flex-col lg:overflow-y-auto">
        {/* Top Case Header + 3-Step Stepper */}
        <header className="sticky top-0 z-20 border-b border-[#E5E0D5] bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 py-2.5 2xl:flex-nowrap">
            <div className="min-w-[260px] flex-1">
              {selectedCase ? (
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    data-testid="selected-case-name"
                    className="min-w-0 max-w-[260px] truncate text-[17px] font-semibold text-[#23221F]"
                    title={formatDisplayName(selectedCase)}
                  >
                    {formatDisplayName(selectedCase)}
                  </h2>
                  {selectedCase.archived ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#DFD8CA] bg-[#F4F0E8] px-2 py-0.5 text-[11px] font-medium text-[#5E574A]">
                      <Archive className="h-3 w-3" aria-hidden="true" />
                      Archiviert
                    </span>
                  ) : (
                    <StatusBadge status={selectedCase.status} />
                  )}
                  <span className="hidden font-mono text-xs text-[#78746B] tabular-nums whitespace-nowrap 2xl:inline">
                    {selectedCase.caseNumber} · {formatGermanDate(selectedCase.capturedAt)}
                  </span>

                  {/* Clearly labeled, accessible case management actions */}
                  <div className="ml-0.5 flex flex-wrap shrink-0 items-center gap-1 border-l border-[#E7E1D6] pl-2">
                    <button
                      type="button"
                      data-testid="rename-case-btn"
                      onClick={handleOpenRenameModal}
                      title="Namen ändern"
                      aria-label="Namen ändern"
                      className="inline-flex items-center gap-1 rounded-lg border border-transparent px-1.5 py-1 text-xs font-medium text-[#4D4A43] transition-colors hover:border-[#E2DCD0] hover:bg-[#F3EFE7] hover:text-[#23221F] whitespace-nowrap"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Name</span>
                    </button>
                    <button
                      type="button"
                      data-testid="archive-case-btn"
                      onClick={handleToggleArchiveCase}
                      title={selectedCase.archived ? 'Aus Archiv holen' : 'Fall archivieren'}
                      aria-label={selectedCase.archived ? 'Aus Archiv holen' : 'Fall archivieren'}
                      className="inline-flex items-center gap-1 rounded-lg border border-transparent px-1.5 py-1 text-xs font-medium text-[#4D4A43] transition-colors hover:border-[#E2DCD0] hover:bg-[#F3EFE7] hover:text-[#23221F] whitespace-nowrap"
                    >
                      {selectedCase.archived ? (
                        <>
                          <ArchiveRestore className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                          <span>Aktivieren</span>
                        </>
                      ) : (
                        <>
                          <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Archiv</span>
                        </>
                      )}
                    </button>
                    {(!user ||
                      canUserDeleteCase({
                        caseOwnerId: selectedCase.ownerId,
                        caseTeamId: selectedCase.teamId,
                        currentUid: user.uid,
                        currentTeamId: activeTeamId ?? null,
                        currentTeamRole: isTeamLeader ? 'leader' : activeTeamId ? 'member' : 'none',
                      })) && (
                      <button
                        type="button"
                        data-testid="delete-case-btn"
                        onClick={() => setDeleteConfirmCase(selectedCase)}
                        title="Fall dauerhaft löschen"
                        aria-label="Fall löschen"
                        className="inline-flex items-center gap-1 rounded-lg border border-transparent px-1.5 py-1 text-xs font-medium text-[#9A3434] transition-colors hover:border-[#EBCACA] hover:bg-[#FDF0F0] hover:text-[#7F1D1D] whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Löschen</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <h2 className="text-lg font-semibold text-[#23221F]">Kein Fall ausgewählt</h2>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {user ? (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-[#C0E0CB] bg-[#E9F4ED] px-2.5 py-1.5 text-xs font-medium text-[#215C38]">
                  <Cloud className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="max-w-[120px] truncate" title={`Cloud-Sync aktiv (${user.email ?? ''})`}>
                    Cloud aktiv
                  </span>
                  <button
                    type="button"
                    onClick={() => void signOutUser()}
                    title={`Abmelden (${user.email ?? ''})`}
                    aria-label="Von Cloud abmelden"
                    className="ml-0.5 rounded-lg p-1 text-[#215C38]/80 transition-colors hover:bg-[#D7ECDF] hover:text-[#164227]"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="office-cloud-login-btn"
                  disabled={isSigningIn}
                  onClick={() => void signInWithGoogle()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#4A6B5D] px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#3B574B] disabled:opacity-60 whitespace-nowrap"
                  title="Mit Google anmelden für automatische Cloud-Synchronisation (24/7)"
                >
                  {isSigningIn ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{isSigningIn ? 'Anmeldung…' : 'Anmelden'}</span>
                </button>
              )}

              {/* Team & Unique User-ID Management Button */}
              <button
                type="button"
                data-testid="office-team-btn"
                onClick={() => (onOpenTeam ? onOpenTeam() : setTeamModalOpen(true))}
                className="relative inline-flex items-center gap-1.5 rounded-xl border border-[#DFD9CC] bg-[#FAF8F4] px-2.5 py-1.5 text-xs font-medium text-[#2F3D36] transition-colors hover:bg-[#EFEBE2] whitespace-nowrap"
                title={
                  activeTeam
                    ? `Team „${activeTeam.name}“ & Benutzer-ID verwalten`
                    : teamProfile?.userCode
                      ? `Ihre Benutzer-ID: ${teamProfile.userCode} – Team verwalten`
                      : 'Benutzer-ID & Teamverwaltung öffnen'
                }
              >
                <Users className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                <span className="max-w-[130px] truncate">
                  {activeTeam
                    ? activeTeam.name
                    : teamProfile?.userCode
                      ? teamProfile.userCode
                      : 'Team & ID'}
                </span>
                {incomingInvites.length > 0 && (
                  <span className="ml-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#2D4A3E] px-1 text-[10px] font-semibold text-white">
                    {incomingInvites.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                disabled={syncChecking}
                onClick={async () => {
                  if (user) {
                    setSyncChecking(true);
                    try {
                      const freshCloudCases = await fetchCloudCasesOnce(user, activeTeamId);
                      applyCloudCasesSnapshot(freshCloudCases, true);
                    } catch (err) {
                      setIncomingBanner(formatCloudSyncError(err));
                    } finally {
                      setSyncChecking(false);
                    }
                  } else {
                    void pullSyncedFieldCases(cases, true);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD9CC] bg-[#FAF8F4] px-2.5 py-1.5 text-xs font-medium text-[#3E3C37] transition-colors hover:bg-[#EFEBE2] disabled:opacity-60 whitespace-nowrap"
                title="Neue Aufnahmen aus der Außenteam-App abrufen"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-[#4A6B5D] ${syncChecking ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Prüfen</span>
              </button>

              <PWAInstallButton />

              {onOpenMobileApp && (
                <button
                  type="button"
                  onClick={onOpenMobileApp}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#4A6B5D]/35 bg-[#EDF3F0] px-2.5 py-1.5 text-xs font-medium text-[#2A483B] transition-colors hover:bg-[#E1ECE6] whitespace-nowrap"
                >
                  <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Handy-App</span>
                </button>
              )}

              {onOpenHome && (
                <button
                  type="button"
                  onClick={onOpenHome}
                  className="rounded-xl px-2 py-1.5 text-xs font-medium text-[#6E6A61] hover:bg-[#F2EFE8] hover:text-[#23221F] whitespace-nowrap"
                >
                  Übersicht
                </button>
              )}
            </div>
          </div>

          {/* Clickable 3-Step Progress Bar */}
          {selectedCase && (
            <nav
              aria-label="Bearbeitungsschritte"
              className="border-t border-[#F0ECE3] bg-[#FCFBF8]"
            >
              <div className="mx-auto grid max-w-6xl grid-cols-3 gap-2 px-6 py-2.5">
                {STEPS.map(({ step, label }) => {
                  const isCurrent = activeStep === step;
                  const isDone = activeStep > step || selectedCase.status === 'erledigt';
                  return (
                    <button
                      key={step}
                      type="button"
                      onClick={() => navigateStep(step)}
                      aria-current={isCurrent ? 'step' : undefined}
                      className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-all sm:text-sm ${
                        isCurrent
                          ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#233E33] shadow-xs'
                          : isDone
                            ? 'border-[#DFD9CC] bg-white text-[#3E3C37] hover:bg-[#F5F2EB]'
                            : 'border-transparent bg-transparent text-[#78746B] hover:bg-[#F3EFE7] hover:text-[#23221F]'
                      }`}
                    >
                      {isDone && !isCurrent && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
                      )}
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </nav>
          )}
        </header>

        {/* Active Step Content */}
        <main className="mx-auto w-full max-w-6xl flex-1 space-y-5 px-6 py-7 pb-14">
          <AppUpdateBanner updater={updater} />

          {awaitingExternalBrowser && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 rounded-2xl border border-[#C6E0CE] bg-[#ECF6EF] px-4 py-3 text-sm text-[#215134]"
            >
              <span>
                Ihr Standard-Browser wurde zur sicheren Google-Anmeldung geöffnet. Bitte dort
                bestätigen – AbdruckAtelier meldet sich danach automatisch an.
              </span>
              <button
                type="button"
                onClick={cancelSignIn}
                className="shrink-0 rounded-lg border border-[#A9CFB6] bg-white px-2.5 py-1 text-xs font-semibold text-[#1B422A] hover:bg-[#F5FAF7]"
              >
                Abbrechen
              </button>
            </div>
          )}

          {authError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-2xl border border-[#E5C2C2] bg-[#FDF2F2] px-4 py-3 text-sm text-[#842029]"
            >
              <span>{authError}</span>
              <button
                type="button"
                onClick={clearAuthError}
                className="text-xs font-semibold hover:underline"
              >
                Schließen
              </button>
            </div>
          )}

          {!user && (
            <div className="flex flex-col gap-3 rounded-2xl border border-[#DCE5DF] bg-[#F4F8F5] px-4 py-3 text-sm text-[#233E33] sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2.5">
                <Cloud className="h-4.5 w-4.5 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
                <p className="text-xs leading-relaxed text-[#355044]">
                  <span className="font-semibold text-[#1E352B]">Cloud-Empfang pausiert:</span>{' '}
                  Melden Sie sich mit Google an, damit Fälle aus der Handy-App automatisch hier
                  erscheinen.
                </p>
              </div>
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void signInWithGoogle()}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#4A6B5D] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#3B574B] disabled:opacity-60 whitespace-nowrap"
              >
                {isSigningIn ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{isSigningIn ? 'Anmelden…' : 'Mit Google anmelden'}</span>
              </button>
            </div>
          )}

          {incomingBanner && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 rounded-2xl border border-[#C6E0CE] bg-[#ECF6EF] px-4 py-3 text-sm text-[#215134]"
            >
              <span>{incomingBanner}</span>
              <button
                type="button"
                onClick={() => setIncomingBanner(null)}
                className="text-xs font-semibold text-[#1B422A] hover:underline"
              >
                Schließen
              </button>
            </div>
          )}

          {!selectedCase ? (
            <div className="rounded-2xl border border-dashed border-[#D8D1C3] bg-white p-12 text-center">
              <p className="text-base font-medium text-[#23221F]">Noch kein Fall ausgewählt</p>
              <p className="mt-1 text-sm text-[#6E6A61]">
                Wählen Sie links einen Fall aus oder legen Sie über „Neuer Fall / Foto importieren“
                einen neuen Fall an.
              </p>
            </div>
          ) : activeStep === 1 ? (
            <StepSelect
              caseItem={selectedCase}
              onTogglePhotoSelection={handleTogglePhotoSelection}
              onAddPhotos={handleAddPhotos}
              onRemovePhoto={handleRemovePhoto}
              onMergeSelectedIntoSeries={handleMergeSelectedIntoSeries}
              onProceedToProcess={() => {
                if (selectedCase.status === 'neu') {
                  updateSelectedCase((c) => ({ ...c, status: 'in_bearbeitung' }));
                }
                navigateStep(2);
              }}
            />
          ) : activeStep === 2 ? (
            <StepProcess
              caseItem={selectedCase}
              settings={settings}
              initialPhotoId={preferredPhotoId}
              onUpdatePhoto={handleUpdatePhoto}
              onBackToSelect={() => setActiveStep(1)}
              onApproveAndContinue={handleApproveAndContinue}
              onOpenAiSettings={() => {
                setSettingsInitialTab('ai');
                setSettingsOpen(true);
              }}
            />
          ) : (
            <StepHandover
              caseItem={selectedCase}
              settings={settings}
              onMarkHandoverState={handleMarkHandoverState}
              onArchiveCase={handleToggleArchiveCase}
              onBackToProcess={() => setActiveStep(2)}
              onOpenSettings={(tab) => {
                setSettingsInitialTab(tab);
                setSettingsOpen(true);
              }}
            />
          )}
        </main>
      </div>
      </div>
      )}

      {/* Modals */}
      <NewCaseModal
        isOpen={newCaseOpen}
        nextCaseNumber={nextCaseNumber}
        onClose={() => setNewCaseOpen(false)}
        onCreateCase={handleCreateCase}
      />

      <AdminSettingsModal
        isOpen={settingsOpen}
        initialTab={settingsInitialTab}
        settings={settings}
        updater={updater}
        onSave={handleSaveAdminSettings}
        onClose={() => setSettingsOpen(false)}
      />

      <TeamManagementModal
        isOpen={teamModalOpen}
        onClose={() => setTeamModalOpen(false)}
        onOpenCaseInOffice={(caseId) => {
          setSelectedCaseId(caseId);
          setActiveStep(1);
          setTeamModalOpen(false);
        }}
      />

      {/* Rename Case Modal */}
      {renameOpen && selectedCase && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="rename-case-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
        >
          <form
            onSubmit={handleSubmitRename}
            className="w-full max-w-md rounded-2xl border border-[#E5E0D5] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="rename-case-title" className="text-lg font-semibold text-[#23221F]">
                  Namen bearbeiten
                </h3>
                <p className="mt-0.5 text-xs text-[#6E6A61]">
                  Der geänderte Name wird sofort auch auf der Erinnerungskarte und beim Export übernommen.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRenameOpen(false)}
                aria-label="Schließen"
                className="rounded-lg p-1.5 text-[#78746B] hover:bg-[#F3EFE7] hover:text-[#23221F]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-5 space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="rename-first-input"
                    className="block text-xs font-medium text-[#5F5C55]"
                  >
                    Vorname
                  </label>
                  <input
                    id="rename-first-input"
                    type="text"
                    value={renameFirst}
                    onChange={(e) => setRenameFirst(e.target.value)}
                    placeholder="z. B. Maria"
                    className="mt-1 w-full rounded-xl border border-[#DDD7C9] bg-[#FAF8F4] px-3 py-2 text-sm text-[#23221F] focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="rename-last-input"
                    className="block text-xs font-medium text-[#5F5C55]"
                  >
                    Nachname
                  </label>
                  <input
                    id="rename-last-input"
                    type="text"
                    value={renameLast}
                    onChange={(e) => setRenameLast(e.target.value)}
                    placeholder="z. B. Gruber"
                    className="mt-1 w-full rounded-xl border border-[#DDD7C9] bg-[#FAF8F4] px-3 py-2 text-sm text-[#23221F] focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-[#EDE7DA] bg-[#FAF8F4] px-3.5 py-2.5 text-xs">
                <div className="min-w-0">
                  <span className="text-[#78746B]">Karte: </span>
                  <strong className="font-medium text-[#23221F]">
                    {formatCardFullName({ firstName: renameFirst, lastName: renameLast }) || '—'}
                  </strong>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const swapped = swapNameParts({ firstName: renameFirst, lastName: renameLast });
                    setRenameFirst(swapped.firstName);
                    setRenameLast(swapped.lastName);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#DCD5C7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#46443F] hover:bg-[#F3EFE7]"
                >
                  <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
                  <span>Tauschen</span>
                </button>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameOpen(false)}
                className="rounded-xl border border-[#DFD9CC] bg-white px-4 py-2 text-sm font-medium text-[#5F5C55] hover:bg-[#F5F2EB]"
              >
                Abbrechen
              </button>
              <button
                type="submit"
                disabled={!renameFirst.trim() && !renameLast.trim()}
                className="rounded-xl bg-[#4A6B5D] px-4 py-2 text-sm font-medium text-white hover:bg-[#3B574B] disabled:opacity-50"
              >
                Speichern
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Case Confirmation Modal */}
      {deleteConfirmCase && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-case-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-md rounded-2xl border border-[#E5D3D3] bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FDF0F0] text-[#A22C29]">
                  <Trash2 className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h3 id="delete-case-title" className="text-base font-semibold text-[#23221F]">
                    Fall endgültig löschen?
                  </h3>
                  <p className="text-xs text-[#6E6A61]">
                    Diese Aktion kann nicht rückgängig gemacht werden.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDeleteConfirmCase(null)}
                aria-label="Schließen"
                className="rounded-lg p-1.5 text-[#78746B] hover:bg-[#F3EFE7] hover:text-[#23221F]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-[#EFEAE0] bg-[#FAF8F4] px-4 py-3 text-sm">
              <p className="font-semibold text-[#23221F]">{formatDisplayName(deleteConfirmCase)}</p>
              <p className="mt-0.5 text-xs text-[#6E6A61]">
                {deleteConfirmCase.caseNumber} · {deleteConfirmCase.photos.length}{' '}
                {deleteConfirmCase.photos.length === 1 ? 'Aufnahme' : 'Aufnahmen'}
              </p>
            </div>

            <p className="mt-3 text-xs leading-relaxed text-[#6E6A61]">
              Wenn Sie den Fall behalten und nur aus den aktiven Fällen ausblenden möchten, nutzen Sie
              stattdessen <strong>Archivieren</strong>.
            </p>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmCase(null)}
                className="rounded-xl border border-[#DFD9CC] bg-white px-4 py-2 text-sm font-medium text-[#5F5C55] hover:bg-[#F5F2EB]"
              >
                Abbrechen
              </button>
              <button
                type="button"
                data-testid="confirm-delete-case-btn"
                disabled={deleteBusy}
                onClick={() => void handleConfirmDeleteCase()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#A22C29] px-4 py-2 text-sm font-medium text-white hover:bg-[#8A2220] disabled:opacity-60"
              >
                {deleteBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                )}
                <span>Endgültig löschen</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
