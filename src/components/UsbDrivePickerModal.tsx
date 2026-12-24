import { useEffect } from 'react';
import {
  Check,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Usb,
  X,
} from 'lucide-react';
import type { RemovableDriveInfo } from '../services/storageService';

interface UsbDrivePickerModalProps {
  open: boolean;
  caseName: string;
  targetFolderName: string;
  fileCount: number;
  attachmentCount: number;
  drives: RemovableDriveInfo[];
  selectedDrivePath: string;
  scanning: boolean;
  writing: boolean;
  localBackendAvailable: boolean;
  fsSupported: boolean;
  onSelectDrive: (mountPath: string) => void;
  onRefreshDrives: () => void;
  onConfirmWrite: (drivePath: string) => void;
  onFallbackZip: () => void;
  onManualBrowserFolder?: () => void;
  onClose: () => void;
}

function formatStorageBytes(bytes?: number): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes >= 1024 ** 4) {
    return `${(bytes / 1024 ** 4).toFixed(1).replace('.', ',')} TB`;
  }
  if (bytes >= 1024 ** 3) {
    return `${(bytes / 1024 ** 3).toFixed(1).replace('.', ',')} GB`;
  }
  if (bytes >= 1024 ** 2) {
    return `${Math.round(bytes / 1024 ** 2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function UsbDrivePickerModal({
  open,
  caseName,
  targetFolderName,
  fileCount,
  attachmentCount,
  drives,
  selectedDrivePath,
  scanning,
  writing,
  localBackendAvailable,
  fsSupported,
  onSelectDrive,
  onRefreshDrives,
  onConfirmWrite,
  onFallbackZip,
  onManualBrowserFolder,
  onClose,
}: UsbDrivePickerModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !writing) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, writing, onClose]);

  if (!open) return null;

  const activeDrive =
    drives.find((d) => d.mountPath === selectedDrivePath) ?? drives[0] ?? null;
  const totalItems = fileCount + attachmentCount;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="usb-drive-picker-title"
      data-testid="usb-drive-picker-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1B18]/55 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget && !writing) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-[#DFD9CC] bg-[#FDFCF9] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#ECE6DA] bg-white px-6 py-5">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#EDF3F0] text-[#355A4B]">
              <Usb className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="usb-drive-picker-title"
                className="text-xl font-semibold text-[#23221F]"
              >
                Datenträger für Kunden-Übergabe wählen
              </h2>
              <p className="mt-0.5 text-sm text-[#6E6A61]">
                {caseName} · {totalItems} {totalItems === 1 ? 'Datei' : 'Dateien'} bereit zur
                Übertragung
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={writing}
            onClick={onClose}
            aria-label="Datenträger-Auswahl schließen"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#6E6A61] transition-colors hover:bg-[#F2EFE8] hover:text-[#23221F] disabled:opacity-40"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Toolbar row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#23221F]">
              Angeschlossene Wechseldatenträger ({drives.length})
            </h3>
            <button
              type="button"
              data-testid="usb-modal-refresh-btn"
              disabled={scanning || writing}
              onClick={onRefreshDrives}
              className="inline-flex items-center gap-2 rounded-xl border border-[#D8D1C3] bg-white px-3.5 py-2 text-xs font-semibold text-[#2E5040] transition-colors hover:bg-[#EDF3F0] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{scanning ? 'Suche Datenträger…' : 'Datenträger neu suchen'}</span>
            </button>
          </div>

          {/* Large ergonomic Drive Cards */}
          {scanning && drives.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-[#E5E0D5] bg-white px-6 py-12 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-[#4A6B5D]" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium text-[#23221F]">
                Angeschlossene USB-Sticks werden gesucht…
              </p>
            </div>
          ) : drives.length > 0 ? (
            <div
              role="radiogroup"
              aria-label="Erkannte USB-Datenträger"
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            >
              {drives.map((drive) => {
                const isSelected = activeDrive?.mountPath === drive.mountPath;
                const freeStr = formatStorageBytes(drive.freeBytes);
                const totalStr = formatStorageBytes(drive.totalBytes);
                const usedPct =
                  typeof drive.totalBytes === 'number' &&
                  drive.totalBytes > 0 &&
                  typeof drive.freeBytes === 'number'
                    ? Math.max(
                        2,
                        Math.min(100, Math.round(((drive.totalBytes - drive.freeBytes) / drive.totalBytes) * 100)),
                      )
                    : null;

                return (
                  <button
                    key={drive.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    data-testid={`usb-drive-card-${drive.id}`}
                    disabled={writing}
                    onClick={() => onSelectDrive(drive.mountPath)}
                    className={`flex min-h-[108px] flex-col justify-between rounded-2xl border-2 p-4 text-left transition-all ${
                      isSelected
                        ? 'border-[#4A6B5D] bg-[#F2F8F5] shadow-xs ring-2 ring-[#4A6B5D]/20'
                        : 'border-[#E5E0D5] bg-white hover:border-[#B9C9C1] hover:bg-[#FAFBF9]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl transition-colors ${
                            isSelected
                              ? 'bg-[#4A6B5D] text-white'
                              : 'bg-[#F3EFE6] text-[#5F5C55]'
                          }`}
                        >
                          <HardDrive className="h-6 w-6" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-base font-semibold text-[#23221F]">
                            {drive.label}
                          </p>
                          <p className="mt-0.5 truncate font-mono text-xs text-[#6E6A61]">
                            {drive.mountPath}
                          </p>
                        </div>
                      </div>

                      <span
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                          isSelected
                            ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                            : 'border-[#CFC8B9] bg-white text-transparent'
                        }`}
                      >
                        <Check className="h-3.5 w-3.5 stroke-[2.75]" aria-hidden="true" />
                      </span>
                    </div>

                    {freeStr && totalStr && (
                      <div className="mt-3 space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-medium text-[#5F5C55] tabular-nums">
                          <span>{freeStr} frei</span>
                          <span>von {totalStr}</span>
                        </div>
                        {usedPct !== null && (
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E6E1D6]">
                            <div
                              className="h-full rounded-full bg-[#4A6B5D]"
                              style={{ width: `${usedPct}%` }}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div
              data-testid="usb-drive-empty-state"
              className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#DDD6C7] bg-white px-6 py-9 text-center"
            >
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#F5F1E8] text-[#78746B]">
                <Usb className="h-7 w-7" aria-hidden="true" />
              </div>
              <p className="mt-3.5 text-base font-semibold text-[#23221F]">
                Kein USB-Stick direkt erkannt
              </p>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#6E6A61]">
                {localBackendAvailable
                  ? 'Stecken Sie bitte den Kunden-USB-Stick an diesen Computer ein und tippen Sie anschließend auf „Datenträger neu suchen“.'
                  : 'In der reinen Web-Vorschau ohne lokalen Büro-Dienst können USB-Laufwerke nicht automatisch ausgelesen werden. Laden Sie unten das fertige Übergabe-Paket als ZIP herunter.'}
              </p>
              <button
                type="button"
                disabled={scanning || writing}
                onClick={onRefreshDrives}
                className="mt-4 inline-flex items-center gap-2 rounded-xl border border-[#4A6B5D] bg-[#EDF3F0] px-4 py-2.5 text-xs font-semibold text-[#254538] transition-colors hover:bg-[#DFECE5]"
              >
                <RefreshCw
                  className={`h-4 w-4 ${scanning ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Datenträger neu suchen</span>
              </button>
            </div>
          )}

          {/* Clean Target Drive & Privacy Info */}
          <div className="rounded-2xl border border-[#EAE5DA] bg-[#FAF8F4] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#5F5C55]">Ziel auf dem USB-Stick</span>
              <span className="font-medium text-[#2E5040] tabular-nums">
                {fileCount} Fingerabdruck-{fileCount === 1 ? 'Datei' : 'Dateien'}
                {attachmentCount > 0
                  ? ` + ${attachmentCount} ${attachmentCount === 1 ? 'Begleitdokument' : 'Begleitdokumente'}`
                  : ''}
              </span>
            </div>
            <p className="break-all rounded-xl border border-[#E5E0D5] bg-white px-3 py-2 font-mono text-xs font-medium text-[#23221F]">
              {activeDrive
                ? `${activeDrive.mountPath} (direkt kopieren – ohne Fallordner)`
                : 'USB-Stick (Dateien direkt kopieren – ohne Fallordner)'}
            </p>
            <div className="flex items-start gap-2 pt-0.5 text-[11px] leading-relaxed text-[#5F5C55]">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
              <span>
                Es werden ausschließlich die gewählten Dateien und global aktiven Begleitdokumente
                direkt auf den USB-Stick kopiert – ohne Fallordner und ohne interne Systemdateien.
              </span>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-col gap-3 border-t border-[#ECE6DA] bg-white px-6 py-4">
          <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              disabled={writing}
              onClick={onFallbackZip}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#D8D1C3] bg-[#FAF8F4] px-4 py-3 text-sm font-medium text-[#23221F] transition-colors hover:bg-[#EFEBE2] disabled:opacity-50"
            >
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Als ZIP-Paket laden</span>
            </button>

            <button
              type="button"
              data-testid="usb-modal-confirm-write-btn"
              disabled={!activeDrive || writing || fileCount === 0}
              onClick={() => activeDrive && onConfirmWrite(activeDrive.mountPath)}
              className="inline-flex flex-1 items-center justify-center gap-2.5 rounded-xl bg-[#4A6B5D] px-6 py-3.5 text-[15px] font-semibold text-white shadow-xs transition-colors hover:bg-[#3B574B] disabled:cursor-not-allowed disabled:bg-[#C6C2B8] sm:flex-initial"
            >
              {writing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Wird auf Datenträger geschrieben…</span>
                </>
              ) : (
                <>
                  <Usb className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {activeDrive
                      ? `Jetzt auf „${activeDrive.label}“ schreiben`
                      : 'Bitte zuerst USB-Stick wählen'}
                  </span>
                </>
              )}
            </button>
          </div>

          {fsSupported && onManualBrowserFolder && (
            <div className="flex justify-center border-t border-[#F3EFE7] pt-2">
              <button
                type="button"
                disabled={writing || fileCount === 0}
                onClick={onManualBrowserFolder}
                className="inline-flex items-center gap-1.5 text-xs text-[#6E6A61] transition-colors hover:text-[#23221F] hover:underline disabled:opacity-40"
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Alternativ: Beliebigen Zielordner manuell im System-Dialog wählen</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
