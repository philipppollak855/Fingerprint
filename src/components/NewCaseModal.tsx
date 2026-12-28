import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Fingerprint,
  FolderArchive,
  ImagePlus,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CaseItem, FingerprintPhoto } from '../types';
import { DEFAULT_FINE_TUNE } from '../types';
import { parseFullName, swapNameParts } from '../utils/caseLogic';
import { importFieldPackageZip } from '../utils/zipImport';
import {
  generateRealisticFingerprintPhoto,
  type FingerprintPattern,
} from '../utils/fingerprintGenerator';

interface NewCaseModalProps {
  isOpen: boolean;
  nextCaseNumber: string;
  onClose: () => void;
  onCreateCase: (newCase: CaseItem) => void;
}

interface PendingPhoto {
  id: string;
  label: string;
  dataUrl: string;
}

const PATTERNS: FingerprintPattern[] = ['whorl', 'loop-right', 'loop-left', 'arch'];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

export function NewCaseModal({
  isOpen,
  nextCaseNumber,
  onClose,
  onCreateCase,
}: NewCaseModalProps) {
  const [quickInput, setQuickInput] = useState('');
  const [lastName, setLastName] = useState('');
  const [firstName, setFirstName] = useState('');
  const [capturedAt, setCapturedAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [pendingPhotos, setPendingPhotos] = useState<PendingPhoto[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [zipImporting, setZipImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuickInput('');
    setLastName('');
    setFirstName('');
    setCapturedAt(new Date().toISOString().slice(0, 10));
    setPendingPhotos([]);
    setErrorMsg(null);
    setZipImporting(false);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  function handleQuickNameChange(value: string) {
    setQuickInput(value);
    const parsed = parseFullName(value);
    setFirstName(parsed.firstName);
    setLastName(parsed.lastName);
    setErrorMsg(null);
  }

  function handleSwapNames() {
    const swapped = swapNameParts({ firstName, lastName });
    setFirstName(swapped.firstName);
    setLastName(swapped.lastName);
  }

  async function handleFileSelect(files: FileList | null) {
    if (!files || files.length === 0) return;
    setErrorMsg(null);
    const next: PendingPhoto[] = [];
    const defaultLabels = ['Daumen rechts', 'Zeigefinger rechts', 'Daumen links', 'Zeigefinger links'];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file.type.startsWith('image/')) {
        setErrorMsg('Bitte wählen Sie ausschließlich Bilddateien (JPG oder PNG) aus.');
        continue;
      }
      const dataUrl = await readFileAsDataUrl(file);
      const label = defaultLabels[(pendingPhotos.length + next.length) % defaultLabels.length];
      next.push({
        id: `pending-${Date.now()}-${i}`,
        label,
        dataUrl,
      });
    }
    setPendingPhotos((prev) => [...prev, ...next]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handleZipSelect(files: FileList | null) {
    if (!files || files.length === 0) return;
    const file = files[0];
    setErrorMsg(null);
    setZipImporting(true);
    try {
      const buffer = await file.arrayBuffer();
      const importedCase = await importFieldPackageZip(buffer, nextCaseNumber, file.name);
      onCreateCase(importedCase);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Das Übergabe-Paket (ZIP) konnte nicht eingelesen werden.',
      );
    } finally {
      setZipImporting(false);
      if (zipInputRef.current) zipInputRef.current.value = '';
    }
  }

  function handleAddSamplePhoto() {
    setErrorMsg(null);
    const idx = pendingPhotos.length;
    const pattern = PATTERNS[idx % PATTERNS.length];
    const dataUrl = generateRealisticFingerprintPhoto({
      pattern,
      seed: 100 + idx * 17 + (lastName.length || 3),
      tint: idx % 2 === 0 ? 'warm-paper' : 'ink-pad',
    });
    setPendingPhotos((prev) => [
      ...prev,
      {
        id: `sample-${Date.now()}-${idx}`,
        label: idx === 0 ? 'Daumen rechts' : idx === 1 ? 'Zeigefinger rechts' : `Aufnahme ${idx + 1}`,
        dataUrl,
      },
    ]);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedLast = lastName.trim();
    const trimmedFirst = firstName.trim();

    if (!trimmedLast) {
      setErrorMsg('Bitte geben Sie mindestens einen Nachnamen ein.');
      return;
    }

    const photosToSave: PendingPhoto[] =
      pendingPhotos.length > 0
        ? pendingPhotos
        : [
            {
              id: `auto-${Date.now()}`,
              label: 'Daumen rechts',
              dataUrl: generateRealisticFingerprintPhoto({
                pattern: 'whorl',
                seed: trimmedLast.charCodeAt(0) + trimmedFirst.length * 7,
                tint: 'warm-paper',
              }),
            },
          ];

    const formattedPhotos: FingerprintPhoto[] = photosToSave.map((p, idx) => ({
      id: `photo-${Date.now()}-${idx}`,
      label: p.label,
      capturedAt,
      quality: 'Sehr scharf',
      originalDataUrl: p.dataUrl,
      selectedForProcessing: idx === 0,
      fineTune: { ...DEFAULT_FINE_TUNE },
    }));

    const newCase: CaseItem = {
      id: `case-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      caseNumber: nextCaseNumber,
      firstName: trimmedFirst,
      lastName: trimmedLast,
      capturedAt,
      status: 'neu',
      photos: formattedPhotos,
    };

    onCreateCase(newCase);
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-case-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#23221F]/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#E5E0D5] bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#EFEBE2] px-6 py-4">
          <div>
            <h2 id="new-case-modal-title" className="text-lg font-semibold text-[#23221F]">
              Neuen Fall anlegen / Foto importieren
            </h2>
            <p className="text-xs text-[#78746B] tabular-nums">
              Neue Fallnummer: {nextCaseNumber}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fenster schließen"
            className="rounded-lg p-1.5 text-[#78746B] hover:bg-[#F3EFE7] hover:text-[#23221F]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          {/* Direct Offline ZIP Bridge from Mobile Field App */}
          <div className="flex flex-col gap-3 rounded-xl border border-[#CFE0D7] bg-[#F4F8F6] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <FolderArchive className="mt-0.5 h-5 w-5 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-[#213B30]">
                  Übergabe-Paket (.zip) aus Außenteam importieren
                </p>
                <p className="text-xs text-[#4C6358]">
                  Liest Fallnamen und alle Original-Fingerabdrücke automatisch ein.
                </p>
              </div>
            </div>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => void handleZipSelect(e.target.files)}
              className="sr-only"
            />
            <button
              type="button"
              disabled={zipImporting}
              onClick={() => zipInputRef.current?.click()}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#4A6B5D] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#3B574B] disabled:opacity-60 whitespace-nowrap"
            >
              {zipImporting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>Wird eingelesen…</span>
                </>
              ) : (
                <>
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>ZIP-Paket wählen</span>
                </>
              )}
            </button>
          </div>

          {/* Smart single-field quick name entry */}
          <div className="space-y-1.5">
            <label htmlFor="quick-name-input" className="block text-sm font-medium text-[#23221F]">
              Vollständiger Name (automatische Aufteilung)
            </label>
            <input
              id="quick-name-input"
              type="text"
              value={quickInput}
              onChange={(e) => handleQuickNameChange(e.target.value)}
              placeholder="z. B. Max Mustermann oder Mustermann, Max"
              autoFocus
              className="w-full rounded-xl border border-[#DFD9CC] bg-[#FAF8F4] px-3.5 py-2.5 text-sm text-[#23221F] placeholder:text-[#888379] focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
            />
            <p className="text-xs text-[#78746B]">
              Vor- und Nachname werden automatisch erkannt. Bei vertauschter Reihenfolge genügt ein
              Klick auf „Tauschen“.
            </p>
          </div>

          {/* Parsed Nachname / Vorname + 1-click swap */}
          <div className="grid grid-cols-1 items-end gap-3 rounded-xl border border-[#ECE7DC] bg-[#FAF8F4] p-4 sm:grid-cols-[1fr_auto_1fr]">
            <div>
              <label htmlFor="case-lastname" className="block text-xs font-medium text-[#5F5C55]">
                Nachname *
              </label>
              <input
                id="case-lastname"
                type="text"
                value={lastName}
                onChange={(e) => {
                  setLastName(e.target.value);
                  setErrorMsg(null);
                }}
                placeholder="Mustermann"
                className="mt-1 w-full rounded-lg border border-[#DCD6C9] bg-white px-3 py-2 text-sm font-medium text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={handleSwapNames}
              aria-label="Vorname und Nachname tauschen"
              title="Vor- und Nachname tauschen"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#D8D1C3] bg-white px-3 py-2 text-xs font-medium text-[#3A3833] transition-colors hover:bg-[#EFEBE2] whitespace-nowrap"
            >
              <ArrowLeftRight className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
              <span>Tauschen</span>
            </button>

            <div>
              <label htmlFor="case-firstname" className="block text-xs font-medium text-[#5F5C55]">
                Vorname
              </label>
              <input
                id="case-firstname"
                type="text"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="Max"
                className="mt-1 w-full rounded-lg border border-[#DCD6C9] bg-white px-3 py-2 text-sm font-medium text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
              />
            </div>
          </div>

          {/* Capture Date */}
          <div>
            <label htmlFor="case-date" className="block text-sm font-medium text-[#23221F]">
              Aufnahmedatum
            </label>
            <input
              id="case-date"
              type="date"
              value={capturedAt}
              onChange={(e) => setCapturedAt(e.target.value)}
              className="mt-1 w-full max-w-[220px] rounded-xl border border-[#DFD9CC] bg-white px-3.5 py-2 text-sm text-[#23221F] tabular-nums focus:border-[#4A6B5D] focus:outline-none"
            />
          </div>

          {/* Photo upload section */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-[#23221F]">
                Fingerabdruck-Fotos ({pendingPhotos.length})
              </span>
              <button
                type="button"
                onClick={handleAddSamplePhoto}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4A6B5D] hover:underline"
              >
                <Fingerprint className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Beispiel-Abdruck für Test hinzufügen</span>
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={(e) => handleFileSelect(e.target.files)}
              className="sr-only"
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#D8D1C3] bg-[#FCFBF8] px-4 py-5 text-center transition-colors hover:border-[#4A6B5D] hover:bg-[#F5F9F7]"
            >
              <Upload className="h-5 w-5 text-[#5F5C55]" aria-hidden="true" />
              <span className="mt-2 text-sm font-medium text-[#23221F]">
                Fotos vom Computer auswählen
              </span>
              <span className="mt-0.5 text-xs text-[#78746B]">
                Ein oder mehrere Fingerabdruck-Bilder (JPG oder PNG)
              </span>
            </button>

            {pendingPhotos.length > 0 && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {pendingPhotos.map((photo) => (
                  <div
                    key={photo.id}
                    className="relative overflow-hidden rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] p-2"
                  >
                    <img
                      src={photo.dataUrl}
                      alt={photo.label}
                      referrerPolicy="no-referrer"
                      className="h-24 w-full rounded-lg object-contain bg-white"
                    />
                    <div className="mt-1.5 flex items-center justify-between gap-1">
                      <span className="truncate text-xs font-medium text-[#3A3833]">
                        {photo.label}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingPhotos((prev) => prev.filter((item) => item.id !== photo.id))
                        }
                        aria-label={`${photo.label} entfernen`}
                        className="rounded p-1 text-[#888379] hover:text-[#B42318]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {pendingPhotos.length === 0 && (
              <p className="flex items-center gap-1.5 text-xs text-[#78746B]">
                <ImagePlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Wenn Sie noch kein Foto hochladen, wird automatisch ein Beispiel-Abdruck zum
                  sofortigen Ausprobieren angelegt.
                </span>
              </p>
            )}
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-[#E7C6C3] bg-[#FDF5F4] px-3.5 py-2.5 text-xs font-medium text-[#9B2C2C]"
            >
              {errorMsg}
            </div>
          )}

          {/* Footer buttons */}
          <div className="flex items-center justify-end gap-3 border-t border-[#EFEBE2] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[#DFD9CC] bg-white px-4 py-2.5 text-sm font-medium text-[#46443F] hover:bg-[#F3EFE7]"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              className="rounded-xl bg-[#4A6B5D] px-5 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#3B574B]"
            >
              Fall anlegen & öffnen
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
