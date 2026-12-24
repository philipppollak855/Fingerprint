import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  Check,
  CheckCircle2,
  Download,
  FileText,
  FolderArchive,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Share2,
  Usb,
} from 'lucide-react';
import type { AdminSettings, CaseItem } from '../types';
import {
  buildUsbFolderName,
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
}

export function StepHandover({
  caseItem,
  settings,
  onMarkHandoverState,
  onArchiveCase,
  onBackToProcess,
}: StepHandoverProps) {
  const [selectedAttachmentIds, setSelectedAttachmentIds] = useState<string[]>(() =>
    settings.standardAttachments.filter((a) => a.enabledByDefault).map((a) => a.id),
  );
  const [includeOriginals, setIncludeOriginals] = useState<boolean>(() =>
    loadIncludeOriginalsPreference(),
  );

  function handleToggleIncludeOriginals(next: boolean) {
    setIncludeOriginals(next);
    saveIncludeOriginalsPreference(next);
  }

  const [localCaps, setLocalCaps] = useState<LocalDesktopCapabilities | null>(null);
  const [selectedDrivePath, setSelectedDrivePath] = useState<string>('');
  const [scanningDrives, setScanningDrives] = useState(false);
  const [usbModalOpen, setUsbModalOpen] = useState(false);

  const [usbBusy, setUsbBusy] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [usbMessage, setUsbMessage] = useState<string | null>(null);
  const [archiveMessage, setArchiveMessage] = useState<string | null>(null);
  const [zipMessage, setZipMessage] = useState<string | null>(null);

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
  }, [refreshLocalCapabilities]);

  const { finishedFiles: allFinishedFiles, originalFiles } = useMemo(
    () => collectCaseExportFiles(caseItem),
    [caseItem],
  );

  // Track which generated variants the user wants to export (defaults to ALL selected)
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>(() =>
    allFinishedFiles.map((f) => f.id),
  );

  useEffect(() => {
    const validIds = new Set(allFinishedFiles.map((f) => f.id));
    setSelectedFileIds((prev) => {
      const kept = prev.filter((id) => validIds.has(id));
      // Automatically include newly generated files so freshly added templates are immediately checked
      const added = allFinishedFiles
        .map((f) => f.id)
        .filter((id) => !prev.includes(id));
      if (kept.length === 0) return allFinishedFiles.map((f) => f.id);
      return added.length > 0 ? [...kept, ...added] : kept;
    });
  }, [allFinishedFiles]);

  const finishedFiles = useMemo(
    () => allFinishedFiles.filter((f) => selectedFileIds.includes(f.id)),
    [allFinishedFiles, selectedFileIds],
  );

  const allFilesSelected =
    allFinishedFiles.length > 0 && selectedFileIds.length === allFinishedFiles.length;

  function toggleExportFile(fileId: string) {
    setSelectedFileIds((prev) =>
      prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId],
    );
  }

  function handleSelectAllExportFiles() {
    setSelectedFileIds(allFilesSelected ? [] : allFinishedFiles.map((f) => f.id));
  }

  const selectedAttachments = useMemo(
    () => settings.standardAttachments.filter((a) => selectedAttachmentIds.includes(a.id)),
    [settings.standardAttachments, selectedAttachmentIds],
  );

  const usbFolderName = buildUsbFolderName(caseItem, settings.usbFolderPrefix);
  const archivePreviewPath = formatArchivePreviewPath(settings.archivePathSyntax, caseItem);
  const fsSupported = isDirectoryPickerSupported();
  const detectedDrives = localCaps?.removableDrives ?? [];
  const hasDetectedDrive = detectedDrives.length > 0 && Boolean(selectedDrivePath);
  const hasFixedArchive = Boolean(localCaps?.archiveConfigured);

  function toggleAttachment(id: string) {
    setSelectedAttachmentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function handleOpenUsbPickerModal() {
    setFeedbackError(null);
    setUsbModalOpen(true);
    void refreshLocalCapabilities();
  }

  async function handleConfirmWriteUsbDrive(drivePath: string) {
    setFeedbackError(null);
    setUsbBusy(true);
    try {
      const res = await writeHandoverToLocalBackendUsb({
        drivePath,
        caseItem,
        settings,
        selectedAttachments,
        selectedFileIds,
        includeOriginals,
      });
      if (res.cancelled) return;
      if (!res.ok) {
        setFeedbackError(res.errorMessage || 'Speichern auf dem USB-Stick fehlgeschlagen.');
        return;
      }
      setUsbModalOpen(false);
      setUsbMessage(
        `${res.fileCount ?? 0} Dateien wurden in „${res.folderName}“ gespeichert.`,
      );
      onMarkHandoverState({ usbSaved: true, completed: true });
    } finally {
      setUsbBusy(false);
    }
  }

  async function handleManualBrowserUsbFolder() {
    setFeedbackError(null);
    setUsbBusy(true);
    try {
      const res = await writeHandoverToUsb({
        caseItem,
        settings,
        selectedAttachments,
        selectedFileIds,
        includeOriginals,
      });
      if (res.cancelled) return;
      if (!res.ok) {
        setFeedbackError(res.errorMessage || 'Speichern im gewählten Ordner fehlgeschlagen.');
        return;
      }
      setUsbModalOpen(false);
      setUsbMessage(
        `${res.fileCount ?? 0} Dateien wurden in „${res.folderName}“ gespeichert.`,
      );
      onMarkHandoverState({ usbSaved: true, completed: true });
    } finally {
      setUsbBusy(false);
    }
  }

  async function handleWriteArchive(forceBrowserPicker = false) {
    setFeedbackError(null);
    setArchiveBusy(true);
    try {
      const res =
        !forceBrowserPicker && hasFixedArchive
          ? await writeArchiveToLocalBackend({
              caseItem,
              settings,
              selectedFileIds,
            })
          : await writeArchiveToDrive({
              caseItem,
              settings,
              selectedFileIds,
            });
      if (res.cancelled) return;
      if (!res.ok) {
        setFeedbackError(res.errorMessage || 'Archivierung fehlgeschlagen.');
        return;
      }
      setArchiveMessage(
        `${res.fileCount ?? 0} Dateien geordnet unter „${res.folderName}“ abgelegt.`,
      );
      onMarkHandoverState({ archiveSaved: true, completed: true });
    } finally {
      setArchiveBusy(false);
    }
  }

  async function handleDownloadZip() {
    setFeedbackError(null);
    setZipBusy(true);
    try {
      const res = await downloadHandoverZip({
        caseItem,
        settings,
        selectedAttachments,
        selectedFileIds,
        includeOriginals,
      });
      setZipMessage(`Paket „${res.zipFilename}“ (${res.fileCount} Dateien) wurde heruntergeladen.`);
      onMarkHandoverState({ usbSaved: true, archiveSaved: true, completed: true });
    } catch {
      setFeedbackError('Das Übergabe-Paket konnte nicht erstellt werden. Bitte erneut versuchen.');
    } finally {
      setZipBusy(false);
    }
  }

  async function handleShareOrDownloadSelection() {
    setFeedbackError(null);
    setShareBusy(true);
    try {
      const res = await shareOrDownloadSelectedFiles({
        caseItem,
        selectedFileIds,
        includeOriginals,
      });
      if (res.cancelled) return;
      if (res.ok) {
        setZipMessage(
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

  return (
    <section aria-labelledby="step-handover-heading" className="space-y-6">
      <div>
        <h2 id="step-handover-heading" className="text-2xl font-semibold text-[#23221F]">
          3. Übergabe & sichere Ablage
        </h2>
        <p className="mt-1 text-[15px] text-[#5F5C55]">
          Übertragen Sie die fertigen Dateien für{' '}
          <strong className="font-medium text-[#23221F]">{formatCardFullName(caseItem)}</strong>{' '}
          auf den Kunden-USB-Stick und legen Sie den Fall geordnet im Firmenarchiv ab.
        </p>
      </div>

      {/* Reassuring green completion banner */}
      {isCompleted && (
        <div
          role="status"
          data-testid="handover-success-banner"
          className="flex flex-col gap-3 rounded-2xl border border-[#B9DBC4] bg-[#ECF6EF] p-5 text-[#1F4B30] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#2E6B47] text-white">
              <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-[#1B422A]">
                Übergabe erfolgreich vorbereitet – USB-Stick kann jetzt sicher entfernt werden
              </h3>
              <p className="mt-0.5 text-sm text-[#2F5B40]">
                Der Fall wurde automatisch als <strong>Erledigt</strong> markiert
                {caseItem.handoverCompletedAt
                  ? ` (${formatGermanDate(caseItem.handoverCompletedAt)})`
                  : ''}
                .
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Error banner (e.g. if browser blocks directory picker in iframe) */}
      {feedbackError && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-[#E6C7BA] bg-[#FDF6F2] p-4 text-sm text-[#7C3A24]"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#B45309]" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-medium">Direkter Ordnerzugriff nicht möglich</p>
            <p className="text-xs leading-relaxed">{feedbackError}</p>
          </div>
        </div>
      )}

      {/* Visual gallery of ALL generated templates on this case with selective checkboxes */}
      {allFinishedFiles.length > 0 && (
        <div
          data-testid="handover-variant-gallery"
          className="rounded-2xl border border-[#E5E0D5] bg-white p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-[#23221F]">
                Aufbereitete Vorlagen am Fall ({finishedFiles.length} von {allFinishedFiles.length}{' '}
                ausgewählt)
              </h3>
              <p className="text-xs text-[#6E6A61]">
                Wählen Sie alle oder gezielt einzelne Vorlagen für USB-Stick, Firmenarchiv oder
                Direkt-Übertragung aus.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="handover-toggle-all-btn"
                onClick={handleSelectAllExportFiles}
                className="rounded-xl border border-[#D8D1C3] bg-[#FAF8F4] px-3 py-1.5 text-xs font-medium text-[#2E5040] transition-colors hover:bg-[#EDF3F0] whitespace-nowrap"
              >
                {allFilesSelected ? 'Auswahl aufheben' : 'Alle auswählen'}
              </button>
              <button
                type="button"
                disabled={shareBusy || finishedFiles.length === 0}
                onClick={() => void handleShareOrDownloadSelection()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-3 py-1.5 text-xs font-semibold text-[#27463A] transition-colors hover:bg-[#DFECE5] disabled:opacity-50 whitespace-nowrap"
              >
                {shareBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Auswahl übertragen</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {allFinishedFiles.map((file) => {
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
                      ? 'border-[#4A6B5D] bg-[#F6FAF7] ring-1 ring-[#4A6B5D]/25'
                      : 'border-[#E6E1D7] bg-[#FCFBF9] opacity-65 hover:opacity-100'
                  }`}
                >
                  <div className="relative aspect-[4/4.2] w-full shrink-0 overflow-hidden bg-white p-3">
                    <img
                      src={file.dataUrl}
                      alt={file.description}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-contain"
                    />
                    <span
                      className={`absolute top-2 right-2 flex h-6 w-6 items-center justify-center rounded-md border-2 transition-colors ${
                        checked
                          ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                          : 'border-[#C9C2B5] bg-white/90 text-transparent'
                      }`}
                    >
                      <Check className="h-3.5 w-3.5 stroke-[2.75]" aria-hidden="true" />
                    </span>
                  </div>
                  <div className="border-t border-[#EFECE4] px-3 py-2">
                    <p className="truncate text-xs font-semibold text-[#23221F]">
                      {file.templateTitle || file.filename}
                    </p>
                    <p className="truncate text-[11px] text-[#6E6A61]">{file.photoLabel}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Two main cards side by side */}
      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2">
        {/* CARD 1: Customer USB Stick */}
        <div className="flex flex-col justify-between rounded-2xl border border-[#E5E0D5] bg-white p-6">
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EDF3F0] text-[#355A4B]">
                  <Usb className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-[#23221F]">
                    Inhalt für den Kunden (USB-Stick)
                  </h3>
                  <p className="text-xs text-[#78746B]">
                    Fertige Fingerabdrücke inkl. gewählter Begleitdokumente
                  </p>
                </div>
              </div>
              {caseItem.usbSaved && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#C6E0CE] bg-[#E9F3EC] px-2 py-0.5 text-xs font-medium text-[#285A3A]">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  Gespeichert
                </span>
              )}
            </div>

            {/* Live target USB path */}
            <div className="rounded-xl border border-[#EAE5DA] bg-[#FAF8F4] px-4 py-3">
              <p className="text-[11px] font-medium text-[#78746B]">
                Zielordner auf dem USB-Stick
              </p>
              <p
                data-testid="usb-target-path"
                className="mt-1 break-all font-mono text-xs font-medium text-[#23221F]"
              >
                USB-Stick / {usbFolderName} /
              </p>
            </div>

            {/* Ready fingerprint files */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-[#5F5C55]">
                Aufbereitete Fingerabdruck-Dateien ({finishedFiles.length})
              </h4>
              {finishedFiles.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[#DFD9CC] px-3 py-4 text-xs text-[#78746B]">
                  Noch keine fertig aufbereiteten Dateien vorhanden. Bitte gehen Sie kurz zu Schritt 2
                  zurück und stellen Sie einen Abdruck frei.
                </p>
              ) : (
                <ul className="divide-y divide-[#F0ECE3] rounded-xl border border-[#ECE7DC] bg-[#FCFBF9]">
                  {finishedFiles.map((file) => (
                    <li key={file.filename} className="flex items-center gap-3 px-3.5 py-2.5">
                      <ImageIcon className="h-4 w-4 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-xs font-medium text-[#23221F]">
                          {file.filename}
                        </p>
                        <p className="truncate text-[11px] text-[#78746B]">{file.description}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Standard attachments checkboxes */}
            {/* Optional original photo inclusion */}
            <label
              data-testid="handover-include-originals-label"
              className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                includeOriginals
                  ? 'border-[#4A6B5D]/40 bg-[#F5F9F7]'
                  : 'border-[#EAE5DA] bg-[#FCFBF9] hover:bg-[#FAF8F4]'
              }`}
            >
              <input
                type="checkbox"
                data-testid="handover-include-originals-checkbox"
                checked={includeOriginals}
                onChange={(e) => handleToggleIncludeOriginals(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#C6C0B4] accent-[#4A6B5D]"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
                  <span className="text-xs font-medium text-[#23221F]">
                    Originalbild ebenfalls im Ordner ablegen
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-[#78746B]">
                  Legt das unveränderte Originalfoto zusätzlich zu den Vorlagen im Kunden-Ordner &amp;
                  Export ab.
                </p>
              </div>
            </label>

            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-[#5F5C55]">
                Zusätzliche Standard-Dateien beilegen
              </h4>
              {settings.standardAttachments.length === 0 ? (
                <p className="text-xs text-[#78746B]">
                  Keine Standard-Dateien in den Einstellungen hinterlegt.
                </p>
              ) : (
                <div className="space-y-2">
                  {settings.standardAttachments.map((att) => {
                    const checked = selectedAttachmentIds.includes(att.id);
                    return (
                      <label
                        key={att.id}
                        className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                          checked
                            ? 'border-[#4A6B5D]/40 bg-[#F5F9F7]'
                            : 'border-[#EAE5DA] bg-white hover:bg-[#FAF8F4]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleAttachment(att.id)}
                          className="mt-0.5 h-4 w-4 rounded border-[#C6C0B4] accent-[#4A6B5D]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <FileText className="h-3.5 w-3.5 shrink-0 text-[#8A7552]" aria-hidden="true" />
                            <span className="truncate text-xs font-medium text-[#23221F]">
                              {att.name}
                            </span>
                          </div>
                          {att.description && (
                            <p className="mt-0.5 text-[11px] text-[#78746B]">{att.description}</p>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="mt-6 space-y-2.5 border-t border-[#EFEBE2] pt-5">
            {localCaps?.available && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[#EAE5DA] bg-[#FAF8F4] px-3.5 py-2.5">
                <span className="text-xs font-medium text-[#5F5C55]">
                  {hasDetectedDrive
                    ? `${detectedDrives.length} ${detectedDrives.length === 1 ? 'USB-Stick' : 'USB-Sticks'} bereit`
                    : 'Noch kein USB-Stick erkannt'}
                </span>
                <button
                  type="button"
                  disabled={scanningDrives}
                  onClick={() => void refreshLocalCapabilities()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#4A6B5D] hover:underline disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${scanningDrives ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Neu suchen</span>
                </button>
              </div>
            )}

            <button
              type="button"
              data-testid="open-usb-drive-picker-btn"
              disabled={usbBusy || finishedFiles.length === 0}
              onClick={handleOpenUsbPickerModal}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#4A6B5D] px-5 py-3 text-[15px] font-medium text-white shadow-xs transition-colors hover:bg-[#3B574B] disabled:cursor-not-allowed disabled:bg-[#C6C2B8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D]"
            >
              {usbBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>USB-Stick wird beschrieben…</span>
                </>
              ) : (
                <>
                  <Usb className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Datenträger auswählen &amp; beschreiben</span>
                </>
              )}
            </button>
            {usbMessage && (
              <p className="text-xs font-medium text-[#285A3A]">{usbMessage}</p>
            )}
          </div>
        </div>

        {/* CARD 2: Company Archive Drive */}
        <div className="flex flex-col justify-between rounded-2xl border border-[#E5E0D5] bg-white p-6">
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F6F1E6] text-[#846636]">
                  <HardDrive className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-[#23221F]">
                    Automatische Archivierung (Firmenlaufwerk)
                  </h3>
                  <p className="text-xs text-[#78746B]">
                    Vollständige Ablage von Originalen und fertigen Dateien
                  </p>
                </div>
              </div>
              {caseItem.archiveSaved && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#C6E0CE] bg-[#E9F3EC] px-2 py-0.5 text-xs font-medium text-[#285A3A]">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  Archiviert
                </span>
              )}
            </div>

            {/* Live Archive Path */}
            <div className="rounded-xl border border-[#EAE5DA] bg-[#FAF8F4] px-4 py-3">
              <p className="text-[11px] font-medium text-[#78746B]">
                {hasFixedArchive
                  ? 'Fest eingerichtetes Firmenarchiv (1-Klick-Ablage)'
                  : 'Automatisch erzeugter Archiv-Pfad'}
              </p>
              <p
                data-testid="archive-target-path"
                className="mt-1 break-all font-mono text-xs font-medium text-[#23221F]"
              >
                {hasFixedArchive
                  ? `${localCaps?.archiveBasePath}/${archivePreviewPath}`
                  : archivePreviewPath}
              </p>
            </div>

            {/* Structured subfolder preview */}
            <div className="space-y-3">
              <h4 className="text-xs font-semibold text-[#5F5C55]">
                Angelegte Unterordner im Archiv
              </h4>

              <div className="rounded-xl border border-[#ECE7DC] bg-[#FCFBF9] p-4 space-y-3">
                <div className="flex items-start gap-3">
                  <FolderOpen className="mt-0.5 h-4 w-4 shrink-0 text-[#846636]" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-xs font-semibold text-[#23221F]">01_Original</p>
                    <p className="mt-0.5 text-xs text-[#6E6A61] tabular-nums">
                      {originalFiles.length}{' '}
                      {originalFiles.length === 1
                        ? 'unveränderte Originalaufnahme aus dem Außendienst'
                        : 'unveränderte Originalaufnahmen aus dem Außendienst'}
                    </p>
                  </div>
                </div>

                <div className="border-t border-[#EFEBE2] pt-3 flex items-start gap-3">
                  <FolderArchive className="mt-0.5 h-4 w-4 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-xs font-semibold text-[#23221F]">02_Fertig</p>
                    <p className="mt-0.5 text-xs text-[#6E6A61] tabular-nums">
                      {finishedFiles.length}{' '}
                      {finishedFiles.length === 1
                        ? 'fertig freigestellte Übergabedatei'
                        : 'fertig freigestellte Übergabedateien (JPG, Transparent-PNG, Vektor-SVG)'}
                    </p>
                  </div>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-[#78746B]">
                Die Ordner-Syntax können Administratoren jederzeit über das Zahnrad-Symbol in den
                Einstellungen anpassen.
              </p>
            </div>
          </div>

          <div className="mt-6 space-y-2 border-t border-[#EFEBE2] pt-5">
            <button
              type="button"
              disabled={archiveBusy || finishedFiles.length === 0}
              onClick={() => void handleWriteArchive(false)}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#4A6B5D] bg-white px-5 py-3 text-[15px] font-medium text-[#2F4E40] transition-colors hover:bg-[#EDF3F0] disabled:cursor-not-allowed disabled:border-[#D5D0C5] disabled:text-[#A39E94]"
            >
              {archiveBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Wird im Archiv abgelegt…</span>
                </>
              ) : (
                <>
                  <HardDrive className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {hasFixedArchive
                      ? 'Direkt im Firmenarchiv ablegen'
                      : 'Archiv-Laufwerk auswählen & ablegen'}
                  </span>
                </>
              )}
            </button>
            {hasFixedArchive && fsSupported && (
              <button
                type="button"
                disabled={archiveBusy || finishedFiles.length === 0}
                onClick={() => void handleWriteArchive(true)}
                className="w-full text-center text-xs text-[#6E6A61] hover:text-[#23221F] hover:underline"
              >
                Anderen Archiv-Ordner manuell wählen
              </button>
            )}
            {archiveMessage && (
              <p className="text-xs font-medium text-[#285A3A]">{archiveMessage}</p>
            )}
          </div>
        </div>
      </div>

      {/* Universal ZIP Fallback Bar */}
      <div className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-[#E5E0D5] bg-[#FAF8F4] px-6 py-5 md:flex-row md:items-center">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-[#23221F]">
            Alternative: Komplettes Übergabe-Paket als ZIP herunterladen
          </h3>
          <p className="text-xs leading-relaxed text-[#6E6A61]">
            {fsSupported
              ? 'Erzeugt exakt dieselbe Ordnerstruktur für USB-Stick und Firmenarchiv in einer praktischen ZIP-Datei – hilfreich bei eingeschränkten Browser-Rechten.'
              : 'Ihr aktueller Browser unterstützt keinen direkten Ordnerzugriff. Mit diesem Klick laden Sie beide fertigen Ordnerstrukturen gesammelt herunter.'}
          </p>
          {zipMessage && (
            <p className="pt-1 text-xs font-medium text-[#285A3A]">{zipMessage}</p>
          )}
        </div>

        <button
          type="button"
          disabled={zipBusy || finishedFiles.length === 0}
          onClick={handleDownloadZip}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border border-[#23221F] bg-[#23221F] px-5 py-3 text-sm font-medium text-white transition-colors hover:bg-[#3A3833] disabled:cursor-not-allowed disabled:bg-[#C6C2B8] whitespace-nowrap"
        >
          {zipBusy ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Paket wird erstellt…</span>
            </>
          ) : (
            <>
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Übergabe-Paket als ZIP herunterladen</span>
            </>
          )}
        </button>
      </div>

      {/* Back navigation + one-click archive */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <button
          type="button"
          onClick={onBackToProcess}
          className="inline-flex items-center gap-2 rounded-xl border border-[#DFD9CC] bg-white px-4 py-2.5 text-sm font-medium text-[#46443F] transition-colors hover:bg-[#F5F2EB]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Zurück zur Aufbereitung</span>
        </button>

        {onArchiveCase && !caseItem.archived && (
          <button
            type="button"
            onClick={onArchiveCase}
            className="inline-flex items-center gap-2 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-4 py-2.5 text-sm font-medium text-[#27463A] transition-colors hover:bg-[#DFECE5]"
          >
            <Archive className="h-4 w-4" aria-hidden="true" />
            <span>Fall abschließen &amp; archivieren</span>
          </button>
        )}
      </div>

      {/* Large Internal USB Drive Selection Modal (replaces OS File Explorer) */}
      <UsbDrivePickerModal
        open={usbModalOpen}
        caseName={formatCardFullName(caseItem)}
        targetFolderName={usbFolderName}
        fileCount={finishedFiles.length + (includeOriginals ? originalFiles.length : 0)}
        attachmentCount={selectedAttachments.length}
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
          void handleDownloadZip();
        }}
        onManualBrowserFolder={() => void handleManualBrowserUsbFolder()}
        onClose={() => setUsbModalOpen(false)}
      />
    </section>
  );
}
