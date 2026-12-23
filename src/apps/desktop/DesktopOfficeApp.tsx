import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Loader2, RefreshCw, Smartphone } from 'lucide-react';
import type {
  AdminSettings,
  CaseFilterTab,
  CaseItem,
  FingerprintPhoto,
  SortOrder,
  WorkflowStep,
} from '../../types';
import { DEFAULT_FINE_TUNE } from '../../types';
import {
  filterAndSortCases,
  formatDisplayName,
  formatGermanDate,
  generateNextCaseNumber,
} from '../../utils/caseLogic';
import {
  createDefaultAdminSettings,
  createInitialDemoCases,
} from '../../utils/fingerprintGenerator';
import {
  loadPersistedAdminSettings,
  loadPersistedCases,
  savePersistedAdminSettings,
  savePersistedCases,
} from '../../services/storageService';
import { CaseSidebar, StatusBadge } from '../../components/CaseSidebar';
import { StepSelect } from '../../components/StepSelect';
import { StepProcess } from '../../components/StepProcess';
import { StepHandover } from '../../components/StepHandover';
import { NewCaseModal } from '../../components/NewCaseModal';
import { AdminSettingsModal } from '../../components/AdminSettingsModal';

interface SyncedFieldPayload {
  caseId: string;
  lastName: string;
  firstName: string;
  title?: string;
  createdAt: string;
  captures?: Array<{
    captureId: string;
    originalDataUrl: string;
    fingerLabel?: string;
    qualityScore?: number;
    capturedAt?: string;
  }>;
}

interface DesktopOfficeAppProps {
  onOpenMobileApp?: () => void;
  onOpenHome?: () => void;
}

const STEPS: { step: WorkflowStep; label: string }[] = [
  { step: 1, label: '1. Abdruck wählen' },
  { step: 2, label: '2. Aufbereiten & Prüfen' },
  { step: 3, label: '3. Übergabe & Ablage' },
];

function convertSyncedPayloadToCaseItem(payload: SyncedFieldPayload): CaseItem {
  const capturedDate = (payload.createdAt || new Date().toISOString()).slice(0, 10);
  const photos: FingerprintPhoto[] = (payload.captures ?? []).map((cap, idx) => ({
    id: cap.captureId || `field-photo-${payload.caseId}-${idx}`,
    label: cap.fingerLabel || `Aufnahme ${idx + 1}`,
    capturedAt: (cap.capturedAt || capturedDate).slice(0, 10),
    quality: (cap.qualityScore ?? 85) >= 65 ? 'Sehr scharf' : 'Gut geeignet',
    originalDataUrl: cap.originalDataUrl,
    selectedForProcessing: idx === 0,
    fineTune: { ...DEFAULT_FINE_TUNE },
  }));

  return {
    id: `synced-${payload.caseId}`,
    caseNumber: payload.caseId,
    firstName: payload.firstName || '',
    lastName: payload.lastName || 'Unbekannt',
    capturedAt: capturedDate,
    status: 'neu',
    photos,
  };
}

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

  const mainScrollRef = useRef<HTMLDivElement>(null);

  const pullSyncedFieldCases = useCallback(async (existing: CaseItem[], showFeedback = false) => {
    setSyncChecking(true);
    try {
      const res = await fetch('/api/synced-cases');
      if (!res.ok) return existing;
      const data = (await res.json()) as { cases?: SyncedFieldPayload[] };
      const incoming = Array.isArray(data.cases) ? data.cases : [];
      if (incoming.length === 0) {
        if (showFeedback) {
          setIncomingBanner('Alle Fälle aus dem Außenteam sind bereits auf dem neuesten Stand.');
        }
        return existing;
      }

      const existingIds = new Set(existing.map((c) => c.caseNumber));
      const newOnes: CaseItem[] = [];
      for (const item of incoming) {
        if (!item.caseId || existingIds.has(item.caseId)) continue;
        if (!item.captures || item.captures.length === 0) continue;
        newOnes.push(convertSyncedPayloadToCaseItem(item));
      }

      if (newOnes.length > 0) {
        const merged = [...newOnes, ...existing];
        setCases(merged);
        setSelectedCaseId(newOnes[0].id);
        setActiveStep(1);
        setIncomingBanner(
          newOnes.length === 1
            ? `1 neuer Fall aus dem Außenteam empfangen (${formatDisplayName(newOnes[0])}).`
            : `${newOnes.length} neue Fälle aus dem Außenteam empfangen.`,
        );
        return merged;
      } else if (showFeedback) {
        setIncomingBanner('Keine weiteren neuen Fälle aus dem Außenteam vorhanden.');
      }
      return existing;
    } catch {
      return existing;
    } finally {
      setSyncChecking(false);
    }
  }, []);

  // Hydrate persisted desktop cases & admin settings + pull any synced field cases
  useEffect(() => {
    let active = true;
    async function hydrate() {
      const [storedCases, storedSettings] = await Promise.all([
        loadPersistedCases(),
        loadPersistedAdminSettings(),
      ]);

      let baseCases = storedCases && storedCases.length > 0 ? storedCases : createInitialDemoCases();
      const baseSettings = storedSettings ?? createDefaultAdminSettings();

      if (!storedCases) {
        await savePersistedCases(baseCases);
      }
      if (!storedSettings) {
        await savePersistedAdminSettings(baseSettings);
      }

      if (!active) return;
      setCases(baseCases);
      setSettings(baseSettings);
      setSelectedCaseId(baseCases[0]?.id ?? '');
      setHydrated(true);

      // Check for newly synced field team cases
      await pullSyncedFieldCases(baseCases, false);
    }

    hydrate();
    return () => {
      active = false;
    };
  }, [pullSyncedFieldCases]);

  // Persist desktop cases
  useEffect(() => {
    if (!hydrated) return;
    savePersistedCases(cases);
  }, [cases, hydrated]);

  // Persist admin settings
  useEffect(() => {
    if (!hydrated) return;
    savePersistedAdminSettings(settings);
  }, [settings, hydrated]);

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
