import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, KeyRound, Loader2, RefreshCw, Smartphone } from 'lucide-react';
import type {
  AdminSettings,
  CaseFilterTab,
  CaseItem,
  FingerprintPhoto,
  SortOrder,
  WorkflowStep,
} from '../../types';
import {
  filterAndSortCases,
  formatDisplayName,
  formatGermanDate,
  generateNextCaseNumber,
} from '../../utils/caseLogic';
import {
  mergeIncomingFieldCases,
  type IncomingFieldCase,
} from '../../utils/fieldMerge';
import {
  createDefaultAdminSettings,
  createInitialDemoCases,
} from '../../utils/fingerprintGenerator';
import {
  fetchSharedOfficeWorkspace,
  loadPersistedAdminSettings,
  loadPersistedCases,
  pushSharedOfficeCases,
  pushSharedOfficeSettings,
  savePersistedAdminSettings,
  savePersistedCases,
} from '../../services/storageService';
import { buildAuthHeaders, setSessionSyncToken } from '../../services/authTokenStore';
import { CaseSidebar, StatusBadge } from '../../components/CaseSidebar';
import { StepSelect } from '../../components/StepSelect';
import { StepProcess } from '../../components/StepProcess';
import { StepHandover } from '../../components/StepHandover';
import { NewCaseModal } from '../../components/NewCaseModal';
import { AdminSettingsModal } from '../../components/AdminSettingsModal';

interface DesktopOfficeAppProps {
  onOpenMobileApp?: () => void;
  onOpenHome?: () => void;
}

const STEPS: { step: WorkflowStep; label: string }[] = [
  { step: 1, label: '1. Abdruck wählen' },
  { step: 2, label: '2. Aufbereiten & Prüfen' },
  { step: 3, label: '3. Übergabe & Ablage' },
];

const AUTO_POLL_INTERVAL_MS = 15_000;

export function DesktopOfficeApp({ onOpenMobileApp, onOpenHome }: DesktopOfficeAppProps) {
  const [hydrated, setHydrated] = useState(false);
  const [cases, setCases] = useState<CaseItem[]>([]);
  const [settings, setSettings] = useState<AdminSettings>(() => createDefaultAdminSettings());

  const [selectedCaseId, setSelectedCaseId] = useState<string>('');
  const [activeStep, setActiveStep] = useState<WorkflowStep>(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<CaseFilterTab>('alle');
  const [sortOrder, setSortOrder] = useState<SortOrder>('name');

  const [newCaseOpen, setNewCaseOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [syncChecking, setSyncChecking] = useState(false);
  const [incomingBanner, setIncomingBanner] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [authKeyInput, setAuthKeyInput] = useState('');

  const mainScrollRef = useRef<HTMLDivElement>(null);
  const casesRef = useRef<CaseItem[]>([]);
  const syncInFlightRef = useRef(false);

  useEffect(() => {
    casesRef.current = cases;
  }, [cases]);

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
        const incoming = Array.isArray(data.cases) ? data.cases : [];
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

  // Hydrate persisted desktop cases & admin settings (shared office server + local IndexedDB)
  const hydrateWorkspace = useCallback(async () => {
    const [storedCases, storedSettings, sharedWorkspace] = await Promise.all([
      loadPersistedCases(),
      loadPersistedAdminSettings(),
      fetchSharedOfficeWorkspace(),
    ]);

    if (sharedWorkspace.authRequired) {
      setAuthRequired(true);
    }

    const baseCases =
      sharedWorkspace.cases && sharedWorkspace.cases.length > 0
        ? sharedWorkspace.cases
        : storedCases && storedCases.length > 0
          ? storedCases
          : createInitialDemoCases();

    const baseSettings =
      sharedWorkspace.settings ?? storedSettings ?? createDefaultAdminSettings();

    await Promise.all([
      savePersistedCases(baseCases),
      savePersistedAdminSettings(baseSettings),
    ]);

    casesRef.current = baseCases;
    setCases(baseCases);
    setSettings(baseSettings);
    setSelectedCaseId((prev) =>
      prev && baseCases.some((c) => c.id === prev) ? prev : (baseCases[0]?.id ?? ''),
    );
    setHydrated(true);

    // Check for newly synced field team cases (including incremental fingers on existing cases)
    await pullSyncedFieldCases(baseCases, false);
  }, [pullSyncedFieldCases]);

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

  // Persist desktop cases locally & sync to shared office server for multi-seat access
  useEffect(() => {
    if (!hydrated) return;
    void savePersistedCases(cases);
    if (authRequired) return;
    const timeout = window.setTimeout(() => {
      void pushSharedOfficeCases(cases);
    }, 550);
    return () => window.clearTimeout(timeout);
  }, [cases, hydrated, authRequired]);

  // Persist admin settings locally & sync to shared office server (incl. standard PDFs)
  useEffect(() => {
    if (!hydrated) return;
    void savePersistedAdminSettings(settings);
    if (authRequired) return;
    const timeout = window.setTimeout(() => {
      void pushSharedOfficeSettings(settings);
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [settings, hydrated, authRequired]);

  // Scroll workspace cleanly to top on step or case change
  useEffect(() => {
    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [activeStep, selectedCaseId]);

  const visibleCases = useMemo(
    () => filterAndSortCases(cases, searchQuery, filterTab, sortOrder),
    [cases, searchQuery, filterTab, sortOrder],
  );

  const selectedCase = useMemo(
    () => cases.find((c) => c.id === selectedCaseId) ?? visibleCases[0] ?? cases[0] ?? null,
    [cases, selectedCaseId, visibleCases],
  );

  const nextCaseNumber = useMemo(() => generateNextCaseNumber(cases), [cases]);

  async function handleUnlockWithSecurityKey(e: React.FormEvent) {
    e.preventDefault();
    if (!authKeyInput.trim()) return;
    setSessionSyncToken(authKeyInput);
    setAuthKeyInput('');
    setAuthRequired(false);
    await hydrateWorkspace();
  }

  function updateSelectedCase(updater: (item: CaseItem) => CaseItem) {
    if (!selectedCase) return;
    const targetId = selectedCase.id;
    setCases((prev) => prev.map((c) => (c.id === targetId ? updater(c) : c)));
  }

  function handleSelectCase(id: string) {
    setSelectedCaseId(id);
    setActiveStep(1);
    setIncomingBanner(null);
  }

  function handleTogglePhotoSelection(photoId: string) {
    updateSelectedCase((c) => ({
      ...c,
      photos: c.photos.map((p) =>
        p.id === photoId ? { ...p, selectedForProcessing: !p.selectedForProcessing } : p,
      ),
    }));
  }

  function handleAddPhotos(newPhotos: FingerprintPhoto[]) {
    updateSelectedCase((c) => ({
      ...c,
      photos: [...c.photos, ...newPhotos],
    }));
  }

  function handleRemovePhoto(photoId: string) {
    updateSelectedCase((c) => {
      const remaining = c.photos.filter((p) => p.id !== photoId);
      if (remaining.length > 0 && !remaining.some((p) => p.selectedForProcessing)) {
        remaining[0] = { ...remaining[0], selectedForProcessing: true };
      }
      return { ...c, photos: remaining };
    });
  }

  function handleUpdatePhoto(
    photoId: string,
    updater: (photo: FingerprintPhoto) => FingerprintPhoto,
  ) {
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
    setActiveStep(3);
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
    setCases((prev) => [newCase, ...prev]);
    setSelectedCaseId(newCase.id);
    setActiveStep(1);
    setFilterTab('alle');
    setSearchQuery('');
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
    <div className="flex min-h-screen flex-col bg-[#F8F6F1] text-[#23221F] lg:h-screen lg:flex-row lg:overflow-hidden">
      {/* Left Fixed Sidebar */}
      <CaseSidebar
        cases={visibleCases}
        totalCount={cases.length}
        selectedCaseId={selectedCase?.id ?? ''}
        searchQuery={searchQuery}
        filterTab={filterTab}
        sortOrder={sortOrder}
        onSelectCase={handleSelectCase}
        onSearchChange={setSearchQuery}
        onFilterChange={setFilterTab}
        onSortChange={setSortOrder}
        onOpenNewCase={() => setNewCaseOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Right Main Workspace */}
      <div ref={mainScrollRef} className="flex flex-1 flex-col lg:overflow-y-auto">
        {/* Top Case Header + 3-Step Stepper */}
        <header className="sticky top-0 z-20 border-b border-[#E5E0D5] bg-white/95 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-4">
            <div className="min-w-0">
              {selectedCase ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="truncate text-lg font-semibold text-[#23221F]">
                    {formatDisplayName(selectedCase)}
                  </h2>
                  <StatusBadge status={selectedCase.status} />
                  <span className="font-mono text-xs text-[#78746B] tabular-nums">
                    {selectedCase.caseNumber} · {formatGermanDate(selectedCase.capturedAt)}
                  </span>
                </div>
              ) : (
                <h2 className="text-lg font-semibold text-[#23221F]">Kein Fall ausgewählt</h2>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={syncChecking}
                onClick={() => void pullSyncedFieldCases(cases, true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD9CC] bg-[#FAF8F4] px-3 py-2 text-xs font-medium text-[#3E3C37] transition-colors hover:bg-[#EFEBE2] disabled:opacity-60 whitespace-nowrap"
                title="Neue Aufnahmen aus der Außenteam-App abrufen"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-[#4A6B5D] ${syncChecking ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Außenteam prüfen</span>
              </button>

              {onOpenMobileApp && (
                <button
                  type="button"
                  onClick={onOpenMobileApp}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#4A6B5D]/35 bg-[#EDF3F0] px-3 py-2 text-xs font-medium text-[#2A483B] transition-colors hover:bg-[#E1ECE6] whitespace-nowrap"
                >
                  <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Außenteam-App</span>
                </button>
              )}

              {onOpenHome && (
                <button
                  type="button"
                  onClick={onOpenHome}
                  className="rounded-xl px-2.5 py-2 text-xs font-medium text-[#6E6A61] hover:bg-[#F2EFE8] hover:text-[#23221F] whitespace-nowrap"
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
                      onClick={() => setActiveStep(step)}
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
          {authRequired && (
            <form
              onSubmit={(e) => void handleUnlockWithSecurityKey(e)}
              className="flex flex-col gap-3 rounded-2xl border border-[#E5D7B9] bg-[#FDF9F0] p-4 text-sm text-[#4B3914] sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-2.5">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-[#8B6419]" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Büro-Server ist mit einem Sicherheitsschlüssel geschützt</p>
                  <p className="text-xs text-[#6E5626]">
                    Bitte geben Sie den Geräte-Sicherheitsschlüssel ein, um neue Außenteam-Fälle und
                    den gemeinsamen Büro-Stand abzurufen.
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={authKeyInput}
                  onChange={(e) => setAuthKeyInput(e.target.value)}
                  placeholder="Sicherheitsschlüssel"
                  aria-label="Geräte-Sicherheitsschlüssel"
                  className="rounded-xl border border-[#D9C8A2] bg-white px-3 py-2 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-[#4A6B5D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#3B574B] whitespace-nowrap"
                >
                  Freischalten
                </button>
              </div>
            </form>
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
                Wählen Sie links einen Fall aus oder legen Sie über „Testfall / Foto importieren“
                einen neuen Fall an.
              </p>
            </div>
          ) : activeStep === 1 ? (
            <StepSelect
              caseItem={selectedCase}
              onTogglePhotoSelection={handleTogglePhotoSelection}
              onAddPhotos={handleAddPhotos}
              onRemovePhoto={handleRemovePhoto}
              onProceedToProcess={() => {
                if (selectedCase.status === 'neu') {
                  updateSelectedCase((c) => ({ ...c, status: 'in_bearbeitung' }));
                }
                setActiveStep(2);
              }}
            />
          ) : activeStep === 2 ? (
            <StepProcess
              caseItem={selectedCase}
              settings={settings}
              onUpdatePhoto={handleUpdatePhoto}
              onBackToSelect={() => setActiveStep(1)}
              onApproveAndContinue={handleApproveAndContinue}
            />
          ) : (
            <StepHandover
              caseItem={selectedCase}
              settings={settings}
              onMarkHandoverState={handleMarkHandoverState}
              onBackToProcess={() => setActiveStep(2)}
            />
          )}
        </main>
      </div>

      {/* Modals */}
      <NewCaseModal
        isOpen={newCaseOpen}
        nextCaseNumber={nextCaseNumber}
        onClose={() => setNewCaseOpen(false)}
        onCreateCase={handleCreateCase}
      />

      <AdminSettingsModal
        isOpen={settingsOpen}
        settings={settings}
        onSave={setSettings}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
