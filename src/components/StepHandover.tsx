import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  Check,
  CheckCircle2,
  Download,
  FileText,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Settings,
  Share2,
  Usb,
} from 'lucide-react';
import type { AdminSettings, CaseItem } from '../types';
import type { SettingsTab } from './AdminSettingsModal';
import {
  formatArchivePreviewPath,
  formatCardFullName,
  formatGermanDate,
} from '../utils/caseLogic';
import {
  collectCaseExportFiles,
  downloadHandoverZip,
  fetchLocalDesktopCapabilities,
  isDirectoryPickerSupported,
  loadIncludeOriginalsPreference,
  saveIncludeOriginalsPreference,
  shareOrDownloadSelectedFiles,
  writeArchiveToDrive,
  writeArchiveToLocalBackend,
  writeHandoverToLocalBackendUsb,
  writeHandoverToUsb,
  type LocalDesktopCapabilities,
} from '../services/storageService';
import { UsbDrivePickerModal } from './UsbDrivePickerModal';

interface StepHandoverProps {
  caseItem: CaseItem;
  settings: AdminSettings;
  onMarkHandoverState: (update: {
    usbSaved?: boolean;
    archiveSaved?: boolean;
    completed?: boolean;
  }) => void;
  onArchiveCase?: () => void;
  onBackToProcess: () => void;
  onOpenSettings?: (tab: SettingsTab) => void;
}

export function StepHandover({
  caseItem,
  settings,
  onMarkHandoverState,
  onArchiveCase,
  onBackToProcess,
  onOpenSettings,
}: StepHandoverProps) {
  const [includeOriginals, setIncludeOriginals] = useState<boolean>(() =>
    loadIncludeOriginalsPreference(),
  );
  const [activeFingerFilter, setActiveFingerFilter] = useState<string>('all');

  function handleToggleIncludeOriginals(next: boolean) {
    setIncludeOriginals(next);
    saveIncludeOriginalsPreference(next);
  }

  const [localCaps, setLocalCaps] = useState<LocalDesktopCapabilities | null>(null);
  const [selectedDrivePath, setSelectedDrivePath] = useState<string>('');
  const [scanningDrives, setScanningDrives] = useState(false);
  const [usbModalOpen, setUsbModalOpen] = useState(false);
  const [usbModalExportAll, setUsbModalExportAll] = useState(false);

  const [usbBusy, setUsbBusy] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const refreshLocalCapabilities = useCallback(async () => {
    setScanningDrives(true);
    try {
      const caps = await fetchLocalDesktopCapabilities();
      setLocalCaps(caps);
      setSelectedDrivePath((prev) => {
        if (prev && caps.removableDrives.some((d) => d.mountPath === prev)) {
          return prev;
        }
        return caps.removableDrives[0]?.mountPath ?? '';
      });
    } finally {
      setScanningDrives(false);
    }
  }, []);

  useEffect(() => {
    void refreshLocalCapabilities();
  }, [refreshLocalCapabilities, settings.archiveBasePath]);

  const { finishedFiles: allFinishedFiles, originalFiles } = useMemo(
    () => collectCaseExportFiles(caseItem),
    [caseItem],
  );

  // Group fingers represented in finishedFiles for multi-finger cases
  const fingerGroups = useMemo(() => {
    const map = new Map<string, { photoId: string; label: string; fileIds: string[] }>();
    for (const file of allFinishedFiles) {
      const existing = map.get(file.photoId);
      if (existing) {
        existing.fileIds.push(file.id);
      } else {
        map.set(file.photoId, {
          photoId: file.photoId,
          label: file.photoLabel,
          fileIds: [file.id],
        });
      }
    }
    return Array.from(map.values());
  }, [allFinishedFiles]);

  // Track which generated variants the user selected (defaults to ALL selected)
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>(() =>
    allFinishedFiles.map((f) => f.id),
  );

  useEffect(() => {
    const validIds = new Set(allFinishedFiles.map((f) => f.id));
    setSelectedFileIds((prev) => {
      const kept = prev.filter((id) => validIds.has(id));
      const added = allFinishedFiles
        .map((f) => f.id)
        .filter((id) => !prev.includes(id));
      if (kept.length === 0) return allFinishedFiles.map((f) => f.id);
      return added.length > 0 ? [...kept, ...added] : kept;
    });
  }, [allFinishedFiles]);

  useEffect(() => {
    if (
      activeFingerFilter !== 'all' &&
      !fingerGroups.some((g) => g.photoId === activeFingerFilter)
    ) {
      setActiveFingerFilter('all');
    }
  }, [activeFingerFilter, fingerGroups]);

  const visibleFiles = useMemo(
    () =>
      activeFingerFilter === 'all'
        ? allFinishedFiles
        : allFinishedFiles.filter((f) => f.photoId === activeFingerFilter),
    [allFinishedFiles, activeFingerFilter],
  );

  const finishedFiles = useMemo(
    () => allFinishedFiles.filter((f) => selectedFileIds.includes(f.id)),
    [allFinishedFiles, selectedFileIds],
  );

  const allFilesSelected =
    allFinishedFiles.length > 0 && selectedFileIds.length === allFinishedFiles.length;
  const hasPartialSelection =
    finishedFiles.length > 0 && finishedFiles.length < allFinishedFiles.length;

  function toggleExportFile(fileId: string) {
    setSelectedFileIds((prev) =>
      prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId],
    );
  }

  function handleSelectAllExportFiles() {
    setSelectedFileIds(allFilesSelected ? [] : allFinishedFiles.map((f) => f.id));
  }

  function handleToggleFingerGroup(photoId: string) {
    const group = fingerGroups.find((g) => g.photoId === photoId);
    if (!group) return;
    const allInGroupSelected = group.fileIds.every((id) => selectedFileIds.includes(id));
    setSelectedFileIds((prev) => {
      if (allInGroupSelected) {
        return prev.filter((id) => !group.fileIds.includes(id));
      }
      const next = new Set(prev);
      for (const id of group.fileIds) next.add(id);
      return Array.from(next);
    });
  }

  // Globally enabled Begleitdokumente (configured once in Einstellungen)
  const globalActiveAttachments = useMemo(
    () => settings.standardAttachments.filter((a) => a.enabledByDefault),
    [settings.standardAttachments],
  );

  const archivePreviewPath = formatArchivePreviewPath(settings.archivePathSyntax, caseItem);
  const configuredBasePath =
    (settings.archiveBasePath || '').trim() || (localCaps?.archiveBasePath || '').trim();
  const hasFixedArchive = Boolean(configuredBasePath && localCaps?.available);
  const fullArchiveDisplayPath = configuredBasePath
    ? `${configuredBasePath.replace(/[\\/]+$/, '')}/${archivePreviewPath}`
    : archivePreviewPath;

  const fsSupported = isDirectoryPickerSupported();
  const detectedDrives = localCaps?.removableDrives ?? [];
  const hasDetectedDrive = detectedDrives.length > 0 && Boolean(selectedDrivePath);

  const resolveIdsForAction = (exportAll: boolean) =>
    exportAll ? allFinishedFiles.map((f) => f.id) : selectedFileIds;

  function handleOpenUsbPickerModal(exportAll = false) {
    setFeedbackError(null);
    setUsbModalExportAll(exportAll);
    setUsbModalOpen(true);
    void refreshLocalCapabilities();
  }

  async function handleConfirmWriteUsbDrive(drivePath: string) {
    setFeedbackError(null);
    setStatusNotice(null);
    setUsbBusy(true);
    try {
      const targetIds = resolveIdsForAction(usbModalExportAll);
      const res = await writeHandoverToLocalBackendUsb({
        drivePath,
        caseItem,
        settings,
        selectedAttachments: globalActiveAttachments,
        selectedFileIds: targetIds,
        includeOriginals,
      });
      if (res.cancelled) return;
      if (!res.ok) {
        setFeedbackError(res.errorMessage || 'Speichern auf dem USB-Stick fehlgeschlagen.');
        return;
      }
      setUsbModalOpen(false);
      setStatusNotice(
        `${res.fileCount ?? 0} Dateien direkt auf den USB-Stick (${res.folderName}) kopiert.`,
      );
      onMarkHandoverState({ usbSaved: true, completed: true });
    } finally {
      setUsbBusy(false);
    }
  }

  async function handleManualBrowserUsbFolder() {
    setFeedbackError(null);
    setStatusNotice(null);
    setUsbBusy(true);
    try {
      const targetIds = resolveIdsForAction(usbModalExportAll);
      const res = await writeHandoverToUsb({
        caseItem,
        settings,
        selectedAttachments: globalActiveAttachments,
        selectedFileIds: targetIds,
        includeOriginals,
      });
      if (res.cancelled) return;
      if (!res.ok) {
        setFeedbackError(res.errorMessage || 'Speichern im gewählten Ordner fehlgeschlagen.');
        return;
      }
      setUsbModalOpen(false);
      setStatusNotice(`${res.fileCount ?? 0} Dateien direkt in „${res.folderName}“ kopiert.`);
      onMarkHandoverState({ usbSaved: true, completed: true });
    } finally {
      setUsbBusy(false);
    }
  }

  async function handleWriteArchive(exportAll = false, forceBrowserPicker = false) {
    setFeedbackError(null);
    setStatusNotice(null);
    setArchiveBusy(true);
    try {
      const targetIds = resolveIdsForAction(exportAll);
      const res =
        !forceBrowserPicker && hasFixedArchive
          ? await writeArchiveToLocalBackend({
              caseItem,
              settings,
              selectedFileIds: targetIds,
            })
          : await writeArchiveToDrive({
              caseItem,
              settings,
              selectedFileIds: targetIds,
            });
      if (res.cancelled) return;
      if (!res.ok) {
        setFeedbackError(res.errorMessage || 'Archivierung fehlgeschlagen.');
        return;
      }
      setStatusNotice(
        `${res.fileCount ?? 0} Dateien geordnet im Firmenarchiv (${res.folderName}) abgelegt.`,
      );
      onMarkHandoverState({ archiveSaved: true, completed: true });
    } finally {
      setArchiveBusy(false);
    }
  }

  async function handleDownloadZip(exportAll = false) {
    setFeedbackError(null);
    setStatusNotice(null);
    setZipBusy(true);
    try {
      const targetIds = resolveIdsForAction(exportAll);
      const res = await downloadHandoverZip({
        caseItem,
        settings,
        selectedAttachments: globalActiveAttachments,
        selectedFileIds: targetIds,
        includeOriginals,
      });
      setStatusNotice(`ZIP-Paket „${res.zipFilename}“ (${res.fileCount} Dateien) heruntergeladen.`);
      onMarkHandoverState({ usbSaved: true, archiveSaved: true, completed: true });
    } catch {
      setFeedbackError('Das Übergabe-Paket konnte nicht erstellt werden. Bitte erneut versuchen.');
    } finally {
      setZipBusy(false);
    }
  }

  async function handleShareOrDownloadSelection() {
    setFeedbackError(null);
    setStatusNotice(null);
    setShareBusy(true);
    try {
      const res = await shareOrDownloadSelectedFiles({
        caseItem,
        selectedFileIds,
        includeOriginals,
      });
      if (res.cancelled) return;
      if (res.ok) {
        setStatusNotice(
          res.method === 'share'
            ? `${res.fileCount} ausgewählte Dateien wurden übertragen.`
            : `${res.fileCount} ausgewählte Dateien wurden heruntergeladen.`,
        );
      }
    } finally {
      setShareBusy(false);
    }
  }

  const isCompleted = caseItem.status === 'erledigt' || Boolean(caseItem.usbSaved);
  const modalFileCount =
    (usbModalExportAll ? allFinishedFiles.length : finishedFiles.length) +
    (includeOriginals ? originalFiles.length : 0);

  return (
    <section
      aria-labelledby="step-handover-heading"
      data-testid="desktop-handover-cockpit"
      className="flex flex-col gap-3.5"
    >
      {/* Compact 1-Row Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[#E5E0D5] bg-white px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 id="step-handover-heading" className="text-lg font-semibold text-[#23221F]">
            3. Übergabe
          </h2>
          <span className="text-[#D4CEC0]" aria-hidden="true">
            ·
          </span>
          <span className="truncate text-sm font-medium text-[#3A3833]">
            {formatCardFullName(caseItem)}
          </span>
          {isCompleted && (
            <span
              role="status"
              data-testid="handover-success-banner"
              className="inline-flex items-center gap-1 rounded-md border border-[#B9DBC4] bg-[#ECF6EF] px-2 py-0.5 text-xs font-medium text-[#1F4B30]"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-[#2E6B47]" aria-hidden="true" />
              <span>
                Übergabe erledigt
                {caseItem.handoverCompletedAt
                  ? ` (${formatGermanDate(caseItem.handoverCompletedAt)})`
                  : ''}
              </span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBackToProcess}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD9CC] bg-[#FAF8F4] px-3 py-1.5 text-xs font-medium text-[#46443F] transition-colors hover:bg-[#EFEBE2] whitespace-nowrap"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Zurück zur Aufbereitung</span>
          </button>

          {onOpenSettings && (
            <button
              type="button"
              data-testid="handover-open-settings-btn"
              onClick={() => onOpenSettings('files')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD9CC] bg-white px-3 py-1.5 text-xs font-medium text-[#46443F] transition-colors hover:bg-[#FAF8F4] whitespace-nowrap"
            >
              <Settings className="h-3.5 w-3.5 text-[#5F5C55]" aria-hidden="true" />
              <span>Globale Einstellungen</span>
            </button>
          )}

          {onArchiveCase && !caseItem.archived && (
            <button
              type="button"
              onClick={onArchiveCase}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-3 py-1.5 text-xs font-semibold text-[#27463A] transition-colors hover:bg-[#DFECE5] whitespace-nowrap"
            >
              <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Fall abschließen</span>
            </button>
          )}
        </div>
      </div>

      {/* Compact Inline Feedback Strip (only rendered on error or recent success) */}
      {(feedbackError || statusNotice) && (
        <div
          role={feedbackError ? 'alert' : 'status'}
          className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2 text-xs font-medium ${
            feedbackError
              ? 'border-[#E6C7BA] bg-[#FDF6F2] text-[#7C3A24]'
              : 'border-[#B9DBC4] bg-[#ECF6EF] text-[#1F4B30]'
          }`}
        >
          {feedbackError ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#2E6B47]" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 truncate">{feedbackError || statusNotice}</span>
        </div>
      )}

      {/* Main Zero-Scroll 2-Column Desktop Cockpit */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        {/* LEFT COLUMN (7 cols): Multi-Finger & Multi-Template Selection */}
        <div
          data-testid="handover-variant-gallery"
          className="flex flex-col rounded-2xl border border-[#E5E0D5] bg-white p-4 lg:col-span-7"
        >
          {/* Gallery Header & Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#EFEBE2]">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-[#23221F]">
                Vorlagen &amp; Finger
              </h3>
              <span className="rounded-md bg-[#EDF3F0] px-2 py-0.5 text-xs font-semibold text-[#27463A] tabular-nums">
                {finishedFiles.length} / {allFinishedFiles.length} gewählt
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label
                data-testid="handover-include-originals-label"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#E5E0D5] bg-[#FAF8F4] px-2.5 py-1 text-xs font-medium text-[#3A3833] hover:bg-[#F1EDE4]"
                title="Legt das unveränderte Originalfoto zusätzlich auf dem USB-Stick ab"
              >
                <input
                  type="checkbox"
                  data-testid="handover-include-originals-checkbox"
                  checked={includeOriginals}
                  onChange={(e) => handleToggleIncludeOriginals(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#4A6B5D]"
                />
                <span>+ Originalfotos</span>
              </label>

              <button
                type="button"
                data-testid="handover-toggle-all-btn"
                onClick={handleSelectAllExportFiles}
                className="rounded-lg border border-[#D8D1C3] bg-white px-2.5 py-1 text-xs font-medium text-[#2E5040] transition-colors hover:bg-[#EDF3F0] whitespace-nowrap"
              >
                {allFilesSelected ? 'Keine' : 'Alle wählen'}
              </button>
            </div>
          </div>

          {/* Multi-Finger Filter & Quick-Toggle Chips (shown when multiple fingers exist) */}
          {fingerGroups.length > 1 && (
            <div
              data-testid="handover-finger-chips"
              className="flex flex-wrap items-center gap-1.5 pt-2.5"
            >
              <button
                type="button"
                onClick={() => setActiveFingerFilter('all')}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  activeFingerFilter === 'all'
                    ? 'bg-[#23221F] text-white'
                    : 'bg-[#F3EFE7] text-[#5F5C55] hover:bg-[#E7E1D5]'
                }`}
              >
                Alle Finger ({allFinishedFiles.length})
              </button>
              {fingerGroups.map((group) => {
                const selectedInGroup = group.fileIds.filter((id) =>
                  selectedFileIds.includes(id),
                ).length;
                const isActiveFilter = activeFingerFilter === group.photoId;
                return (
                  <div
                    key={group.photoId}
                    className={`inline-flex items-center overflow-hidden rounded-lg border text-xs ${
                      isActiveFilter
                        ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#233E33]'
                        : 'border-[#E5E0D5] bg-[#FAF8F4] text-[#4F4C46]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleFingerGroup(group.photoId)}
                      title={`Alle Vorlagen für ${group.label} an-/abwählen`}
                      className="flex items-center justify-center px-1.5 py-1 hover:bg-[#E2EBE6]"
                      aria-label={`Auswahl für ${group.label} umschalten`}
                    >
                      <span
                        className={`flex h-3.5 w-3.5 items-center justify-center rounded border ${
                          selectedInGroup === group.fileIds.length
                            ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                            : selectedInGroup > 0
                              ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#4A6B5D]'
                              : 'border-[#C9C2B5] bg-white text-transparent'
                        }`}
                      >
                        <Check className="h-2.5 w-2.5 stroke-[3]" aria-hidden="true" />
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveFingerFilter(group.photoId)}
                      className="px-2 py-1 font-medium whitespace-nowrap hover:underline"
                    >
                      {group.label} ({selectedInGroup}/{group.fileIds.length})
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Compact Thumbnail Grid (scrolls internally ONLY when >6 cards exist) */}
          <div className="mt-3 max-h-[330px] overflow-y-auto pr-0.5">
            {allFinishedFiles.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#DFD9CC] bg-[#FAF8F4] px-4 py-10 text-center">
                <ImageIcon className="h-6 w-6 text-[#9B968C]" aria-hidden="true" />
                <p className="mt-2 text-xs font-medium text-[#5F5C55]">
                  Noch keine aufbereiteten Vorlagen vorhanden.
                </p>
                <p className="mt-0.5 text-[11px] text-[#78746B]">
                  Wechseln Sie kurz zu Schritt 2, um eine oder mehrere Vorlagen freizustellen.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {visibleFiles.map((file) => {
                  const checked = selectedFileIds.includes(file.id);
                  return (
                    <button
                      key={file.id}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      data-testid={`export-variant-${file.id}`}
                      onClick={() => toggleExportFile(file.id)}
                      className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-all ${
                        checked
                          ? 'border-[#4A6B5D] bg-[#F6FAF7] ring-1 ring-[#4A6B5D]/20'
                          : 'border-[#E6E1D7] bg-[#FCFBF9] opacity-60 hover:opacity-100'
                      }`}
                    >
                      <div className="relative h-24 w-full shrink-0 overflow-hidden bg-white p-2">
                        <img
                          src={file.dataUrl}
                          alt={file.description}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-contain"
                        />
                        <span
                          className={`absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-md border-2 transition-colors ${
                            checked
                              ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                              : 'border-[#C9C2B5] bg-white/95 text-transparent'
                          }`}
                        >
                          <Check className="h-3 w-3 stroke-[2.75]" aria-hidden="true" />
                        </span>
                      </div>
                      <div className="border-t border-[#EFECE4] px-2.5 py-1.5">
                        <p className="truncate text-[11px] font-semibold text-[#23221F]">
                          {file.templateTitle || file.filename}
                        </p>
                        <p className="truncate text-[10px] text-[#6E6A61]">{file.photoLabel}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Global Begleitdokumente 1-Line Summary Footer (configured globally in Einstellungen) */}
          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#ECE7DC] bg-[#FAF8F4] px-3 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2 text-[#4F4C46]">
              <FileText className="h-3.5 w-3.5 shrink-0 text-[#8A7552]" aria-hidden="true" />
              <span className="truncate">
                <strong className="font-medium text-[#23221F]">Begleitdokumente (global):</strong>{' '}
                {globalActiveAttachments.length > 0
                  ? `${globalActiveAttachments.length} aktiv (${globalActiveAttachments
                      .map((a) => a.name)
                      .join(', ')})`
                  : 'Keine aktiv'}
              </span>
            </div>
            {onOpenSettings && (
              <button
                type="button"
                onClick={() => onOpenSettings('files')}
                className="shrink-0 font-medium text-[#2E5040] hover:underline whitespace-nowrap"
              >
                Ändern
              </button>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN (5 cols): Direct Handover & Archive Actions */}
        <div className="flex flex-col gap-3 lg:col-span-5">
          {/* TILE 1: CUSTOMER USB STICK (Direct root copy, NO case subfolder) */}
          <div className="rounded-2xl border border-[#E5E0D5] bg-white p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EDF3F0] text-[#355A4B]">
                  <Usb className="h-4.5 w-4.5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-[#23221F]">
                    Kunden-USB-Stick
                  </h3>
                  <p data-testid="usb-target-path" className="truncate text-[11px] text-[#6E6A61]">
                    Dateien direkt kopieren (ohne Fallordner)
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {caseItem.usbSaved && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-[#C6E0CE] bg-[#E9F3EC] px-2 py-0.5 text-[11px] font-medium text-[#285A3A]">
                    <Check className="h-3 w-3" aria-hidden="true" />
                    Kopiert
                  </span>
                )}
                {localCaps?.available && (
                  <button
                    type="button"
                    disabled={scanningDrives}
                    onClick={() => void refreshLocalCapabilities()}
                    title="USB-Sticks neu suchen"
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5E0D5] bg-[#FAF8F4] px-2 py-1 text-[11px] font-medium text-[#4A6B5D] hover:bg-[#EDF3F0] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${scanningDrives ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span className="tabular-nums">
                      {hasDetectedDrive ? `${detectedDrives.length} USB` : 'Kein USB'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                data-testid="open-usb-drive-picker-btn"
                disabled={usbBusy || finishedFiles.length === 0}
                onClick={() => handleOpenUsbPickerModal(false)}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#4A6B5D] px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#3B574B] disabled:cursor-not-allowed disabled:bg-[#C6C2B8]"
              >
                {usbBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Kopiere…</span>
                  </>
                ) : (
                  <>
                    <Usb className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {hasPartialSelection
                        ? `Auswahl (${finishedFiles.length}) auf USB`
                        : `Alle (${finishedFiles.length}) auf USB`}
                    </span>
                  </>
                )}
              </button>

              {hasPartialSelection && (
                <button
                  type="button"
                  disabled={usbBusy || allFinishedFiles.length === 0}
                  onClick={() => handleOpenUsbPickerModal(true)}
                  className="shrink-0 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-3 py-2.5 text-xs font-semibold text-[#254538] transition-colors hover:bg-[#DFECE5] whitespace-nowrap"
                >
                  Alle ({allFinishedFiles.length})
                </button>
              )}
            </div>
          </div>

          {/* TILE 2: COMPANY ARCHIVE (Global Archivpfad) */}
          <div className="rounded-2xl border border-[#E5E0D5] bg-white p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F6F1E6] text-[#846636]">
                  <HardDrive className="h-4.5 w-4.5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-[#23221F]">Firmenarchiv</h3>
                  <p className="text-[11px] text-[#6E6A61]">
                    01_Original ({originalFiles.length}) · 02_Fertig ({finishedFiles.length})
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {caseItem.archiveSaved && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-[#C6E0CE] bg-[#E9F3EC] px-2 py-0.5 text-[11px] font-medium text-[#285A3A]">
                    <Check className="h-3 w-3" aria-hidden="true" />
                    Archiviert
                  </span>
                )}
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => onOpenSettings('folders')}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5E0D5] bg-[#FAF8F4] px-2 py-1 text-[11px] font-medium text-[#5F5C55] hover:bg-[#EFEBE2]"
                  >
                    <FolderOpen className="h-3 w-3" aria-hidden="true" />
                    <span>Pfad</span>
                  </button>
                )}
              </div>
            </div>

            <p
              data-testid="archive-target-path"
              title={fullArchiveDisplayPath}
              className="truncate rounded-lg border border-[#EAE5DA] bg-[#FAF8F4] px-2.5 py-1.5 font-mono text-[11px] text-[#3A3833]"
            >
              {fullArchiveDisplayPath}
            </p>

            <div className="flex gap-2">
              <button
                type="button"
                data-testid="handover-archive-btn"
                disabled={archiveBusy || finishedFiles.length === 0}
                onClick={() => void handleWriteArchive(false, false)}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-[#4A6B5D] bg-white px-4 py-2.5 text-sm font-semibold text-[#2F4E40] transition-colors hover:bg-[#EDF3F0] disabled:cursor-not-allowed disabled:border-[#D5D0C5] disabled:text-[#A39E94]"
              >
                {archiveBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Archiviere…</span>
                  </>
                ) : (
                  <>
                    <HardDrive className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {hasPartialSelection
                        ? `Auswahl (${finishedFiles.length}) archivieren`
                        : hasFixedArchive
                          ? 'Im Firmenarchiv ablegen'
                          : 'Archiv-Ordner wählen'}
                    </span>
                  </>
                )}
              </button>

              {hasPartialSelection && (
                <button
                  type="button"
                  disabled={archiveBusy || allFinishedFiles.length === 0}
                  onClick={() => void handleWriteArchive(true, false)}
                  className="shrink-0 rounded-xl border border-[#D8D1C3] bg-[#FAF8F4] px-3 py-2.5 text-xs font-semibold text-[#2E5040] transition-colors hover:bg-[#EDF3F0] whitespace-nowrap"
                >
                  Alle ({allFinishedFiles.length})
                </button>
              )}
            </div>
          </div>

          {/* TILE 3: COMPACT DIRECT EXPORT BAR (ZIP & Share) */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={zipBusy || finishedFiles.length === 0}
              onClick={() => void handleDownloadZip(false)}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#23221F] bg-[#23221F] px-3.5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#3A3833] disabled:cursor-not-allowed disabled:bg-[#C6C2B8] whitespace-nowrap"
            >
              {zipBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{hasPartialSelection ? 'Auswahl als ZIP' : 'Als ZIP laden'}</span>
            </button>

            <button
              type="button"
              disabled={shareBusy || finishedFiles.length === 0}
              onClick={() => void handleShareOrDownloadSelection()}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#D8D1C3] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#27463A] transition-colors hover:bg-[#EDF3F0] disabled:opacity-50 whitespace-nowrap"
            >
              {shareBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Share2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>Auswahl übertragen</span>
            </button>
          </div>
        </div>
      </div>

      {/* Large Internal USB Drive Selection Modal (Direct copy without subfolder) */}
      <UsbDrivePickerModal
        open={usbModalOpen}
        caseName={formatCardFullName(caseItem)}
        targetFolderName=""
        fileCount={modalFileCount}
        attachmentCount={globalActiveAttachments.length}
        drives={detectedDrives}
        selectedDrivePath={selectedDrivePath}
        scanning={scanningDrives}
        writing={usbBusy}
        localBackendAvailable={Boolean(localCaps?.available)}
        fsSupported={fsSupported}
        onSelectDrive={setSelectedDrivePath}
        onRefreshDrives={() => void refreshLocalCapabilities()}
        onConfirmWrite={(drivePath) => void handleConfirmWriteUsbDrive(drivePath)}
        onFallbackZip={() => {
          setUsbModalOpen(false);
          void handleDownloadZip(usbModalExportAll);
        }}
        onManualBrowserFolder={() => void handleManualBrowserUsbFolder()}
        onClose={() => setUsbModalOpen(false)}
      />
    </section>
  );
}
