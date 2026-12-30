import { useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Flashlight, ImagePlus, Layers, Trash2, Upload } from 'lucide-react';
import type { CaseItem, FingerprintPhoto } from '../types';
import { DEFAULT_FINE_TUNE } from '../types';
import { formatCardFullName, formatGermanDate } from '../utils/caseLogic';
import {
  getSeriesRoleLabel,
  groupOfficePhotosBySeries,
} from '../utils/seriesGrouping';

interface StepSelectProps {
  caseItem: CaseItem;
  onTogglePhotoSelection: (photoId: string) => void;
  onAddPhotos: (newPhotos: FingerprintPhoto[]) => void;
  onRemovePhoto: (photoId: string) => void;
  onMergeSelectedIntoSeries?: (photoIds: string[]) => void;
  onProceedToProcess: () => void;
}

const FINGER_LABEL_PRESETS = [
  'Daumen rechts',
  'Zeigefinger rechts',
  'Daumen links',
  'Zeigefinger links',
  'Weitere Aufnahme',
];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

export function StepSelect({
  caseItem,
  onTogglePhotoSelection,
  onAddPhotos,
  onRemovePhoto,
  onMergeSelectedIntoSeries,
  onProceedToProcess,
}: StepSelectProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [nextLabel, setNextLabel] = useState(FINGER_LABEL_PRESETS[0]);
  const [previewIdxByGroup, setPreviewIdxByGroup] = useState<Record<string, number>>({});

  const groupedEntries = useMemo(
    () => groupOfficePhotosBySeries(caseItem.photos),
    [caseItem.photos],
  );
  const selectedEntries = useMemo(
    () =>
      groupedEntries.filter((entry) =>
        entry.kind === 'series'
          ? entry.items.some((p) => p.selectedForProcessing)
          : entry.item.selectedForProcessing,
      ),
    [groupedEntries],
  );
  const selectedUnitCount = selectedEntries.length;

  // Allow retrospective merging into 1 fused series whenever 2 or more distinct photos/units are selected
  const mergeCandidatePhotoIds = useMemo(() => {
    if (selectedEntries.length < 2) return [];
    const ids: string[] = [];
    for (const entry of selectedEntries) {
      if (entry.kind === 'series') {
        for (const m of entry.items) ids.push(m.id);
      } else {
        ids.push(entry.item.id);
      }
    }
    return ids.length >= 2 ? ids : [];
  }, [selectedEntries]);

  async function handleFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setUploadError(null);

    const added: FingerprintPhoto[] = [];
    const todayIso = new Date().toISOString().slice(0, 10);

    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (!file.type.startsWith('image/')) {
        setUploadError('Bitte laden Sie ausschließlich Bilddateien (JPG oder PNG) hoch.');
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        added.push({
          id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          label:
            fileList.length === 1
              ? nextLabel
              : `${nextLabel} (${caseItem.photos.length + added.length + 1})`,
          capturedAt: todayIso,
          quality: 'Sehr scharf',
          originalDataUrl: dataUrl,
          selectedForProcessing: true,
          fineTune: { ...DEFAULT_FINE_TUNE },
        });
      } catch {
        setUploadError('Eine der ausgewählten Dateien konnte nicht geladen werden.');
      }
    }

    if (added.length > 0) {
      onAddPhotos(added);
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  return (
    <section aria-labelledby="step-select-heading" className="space-y-6">
      <div className="flex flex-col gap-1">
        <h2 id="step-select-heading" className="text-2xl font-semibold text-[#23221F]">
          1. Gewünschten Abdruck auswählen
        </h2>
        <p className="text-[15px] text-[#5F5C55]">
          Wählen Sie ein oder mehrere Fingerabdruck-Fotos von{' '}
          <strong className="font-medium text-[#23221F]">
            {formatCardFullName(caseItem)}
          </strong>{' '}
          für die Aufbereitung aus.
        </p>
      </div>

      {/* Photo & hard-case series cards grid */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {groupedEntries.map((entry) => {
          if (entry.kind === 'series') {
            const lead = entry.items[0];
            const activeIdx = Math.min(
              previewIdxByGroup[entry.groupId] ?? 0,
              entry.items.length - 1,
            );
            const shownPhoto = entry.items[activeIdx] ?? lead;
            const isSelected = entry.items.some((p) => p.selectedForProcessing);

            return (
              <div
                key={entry.groupId}
                data-testid={`series-card-${entry.groupId}`}
                className={`group flex flex-col overflow-hidden rounded-2xl border bg-white transition-all ${
                  isSelected
                    ? 'border-[#4A6B5D] ring-2 ring-[#4A6B5D]/20 shadow-sm'
                    : 'border-[#E5E0D5] hover:border-[#CFC8B9]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onTogglePhotoSelection(lead.id)}
                  aria-pressed={isSelected}
                  aria-label={`Härtefall-Serie ${entry.label} ${isSelected ? 'abwählen' : 'auswählen'}`}
                  className="relative aspect-[4/4.3] w-full overflow-hidden bg-[#F5F2EB] text-left focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#4A6B5D]"
                >
                  <img
                    src={shownPhoto.originalDataUrl}
                    alt={`Härtefall-Serie ${entry.label} (${getSeriesRoleLabel(shownPhoto.seriesRole, shownPhoto.seriesIndex)})`}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-contain p-3 transition-transform duration-200 group-hover:scale-[1.015]"
                  />
                  {/* Series badges */}
                  <div className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#CFE0D7] bg-[#EDF3F0]/95 px-2 py-0.5 text-[11px] font-semibold text-[#234335] shadow-xs">
                      <Layers className="h-3 w-3" aria-hidden="true" />
                      <span>Härtefall-Serie · {entry.items.length} Winkel</span>
                    </span>
                    {entry.hasTorch && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#E4D3B1] bg-[#FAF4E4]/95 px-2 py-0.5 text-[11px] font-semibold text-[#6B4E19] shadow-xs">
                        <Flashlight className="h-3 w-3" aria-hidden="true" />
                        <span>mit Licht</span>
                      </span>
                    )}
                  </div>
                  {/* Selection indicator */}
                  <div
                    className={`absolute top-3.5 right-3.5 flex h-8 w-8 items-center justify-center rounded-full border-2 transition-all ${
                      isSelected
                        ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white shadow-sm'
                        : 'border-[#CFC8B9] bg-white/90 text-transparent'
                    }`}
                  >
                    <Check className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
                  </div>
                </button>

                {/* Angle thumbnail strip */}
                <div className="flex items-center gap-1.5 border-t border-[#EFEBE2] bg-[#FAF8F4] px-3 py-2">
                  {entry.items.map((member, idx) => {
                    const active = idx === activeIdx;
                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() =>
                          setPreviewIdxByGroup((prev) => ({ ...prev, [entry.groupId]: idx }))
                        }
                        className={`flex flex-1 flex-col items-center gap-0.5 rounded-lg border p-1 transition-colors ${
                          active
                            ? 'border-[#4A6B5D] bg-white shadow-xs'
                            : 'border-transparent hover:border-[#D8D1C3] hover:bg-white/70'
                        }`}
                      >
                        <img
                          src={member.originalDataUrl}
                          alt={getSeriesRoleLabel(member.seriesRole, member.seriesIndex)}
                          referrerPolicy="no-referrer"
                          className="h-9 w-full rounded object-cover"
                        />
                        <span className="truncate text-[10px] font-medium text-[#46443F]">
                          {getSeriesRoleLabel(member.seriesRole, member.seriesIndex)}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Metadata & group selection toggle footer */}
                <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                  <div>
                    <h3 className="text-base font-semibold text-[#23221F]">{entry.label}</h3>
                    <p className="mt-0.5 text-xs text-[#78746B] tabular-nums">
                      Aufgenommen am {formatGermanDate(lead.capturedAt)} · Automatische Fusion im Büro
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-[#F0ECE3] pt-3">
                    <button
                      type="button"
                      onClick={() => onTogglePhotoSelection(lead.id)}
                      className={`flex-1 rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
                        isSelected
                          ? 'bg-[#EDF3F0] text-[#2B493C] hover:bg-[#E2ECE7]'
                          : 'bg-[#F6F3EC] text-[#46443F] hover:bg-[#ECE7DC]'
                      }`}
                    >
                      {isSelected ? 'Serie für Fusion ausgewählt' : 'Serie auswählen'}
                    </button>

                    {groupedEntries.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onRemovePhoto(lead.id)}
                        aria-label={`Serie ${entry.label} entfernen`}
                        title="Gesamte Serie entfernen"
                        className="rounded-xl p-2 text-[#888379] transition-colors hover:bg-[#FDF2F2] hover:text-[#B42318]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          }

          const photo = entry.item;
          const isSelected = photo.selectedForProcessing;
          const qualityStyle =
            photo.quality === 'Sehr scharf'
              ? 'bg-[#EDF3F0] text-[#2F5342] border-[#CFE0D7]'
              : 'bg-[#F5F1E8] text-[#6B5430] border-[#E4DAC7]';

          return (
            <div
              key={photo.id}
              className={`group flex flex-col overflow-hidden rounded-2xl border bg-white transition-all ${
                isSelected
                  ? 'border-[#4A6B5D] ring-2 ring-[#4A6B5D]/20 shadow-sm'
                  : 'border-[#E5E0D5] hover:border-[#CFC8B9]'
              }`}
            >
              {/* Image preview */}
              <button
                type="button"
                onClick={() => onTogglePhotoSelection(photo.id)}
                aria-pressed={isSelected}
                aria-label={`${photo.label} ${isSelected ? 'abwählen' : 'auswählen'}`}
                className="relative aspect-[4/4.3] w-full overflow-hidden bg-[#F5F2EB] text-left focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#4A6B5D]"
              >
                <img
                  src={photo.originalDataUrl}
                  alt={`Fingerabdruck ${photo.label} von ${formatCardFullName(caseItem)}`}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain p-3 transition-transform duration-200 group-hover:scale-[1.015]"
                />
                {/* Selection checkbox indicator */}
                <div
                  className={`absolute top-3.5 right-3.5 flex h-8 w-8 items-center justify-center rounded-full border-2 transition-all ${
                    isSelected
                      ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white shadow-sm'
                      : 'border-[#CFC8B9] bg-white/90 text-transparent'
                  }`}
                >
                  <Check className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
                </div>
              </button>

              {/* Metadata & selection toggle footer */}
              <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-[#23221F]">{photo.label}</h3>
                    <p className="mt-0.5 text-xs text-[#78746B] tabular-nums">
                      Aufgenommen am {formatGermanDate(photo.capturedAt)}
                    </p>
                  </div>
                  <span
                    className={`rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${qualityStyle}`}
                  >
                    {photo.quality}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[#F0ECE3] pt-3">
                  <button
                    type="button"
                    onClick={() => onTogglePhotoSelection(photo.id)}
                    className={`flex-1 rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
                      isSelected
                        ? 'bg-[#EDF3F0] text-[#2B493C] hover:bg-[#E2ECE7]'
                        : 'bg-[#F6F3EC] text-[#46443F] hover:bg-[#ECE7DC]'
                    }`}
                  >
                    {isSelected ? 'Für Bearbeitung ausgewählt' : 'Auswählen'}
                  </button>

                  {groupedEntries.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onRemovePhoto(photo.id)}
                      aria-label={`${photo.label} entfernen`}
                      title="Aufnahme entfernen"
                      className="rounded-xl p-2 text-[#888379] transition-colors hover:bg-[#FDF2F2] hover:text-[#B42318]"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {/* Drag & drop additional photo card */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
          className={`flex flex-col justify-between rounded-2xl border-2 border-dashed p-5 transition-colors ${
            isDragging
              ? 'border-[#4A6B5D] bg-[#EDF3F0]/70'
              : 'border-[#D9D3C5] bg-[#FCFBF8] hover:border-[#BDB5A4]'
          }`}
        >
          <div className="flex flex-1 flex-col items-center justify-center py-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F2EFE7] text-[#5F5C55]">
              <ImagePlus className="h-6 w-6" aria-hidden="true" />
            </div>
            <h3 className="mt-3 text-[15px] font-semibold text-[#23221F]">
              Weitere Fotos nachladen
            </h3>
            <p className="mt-1 max-w-[230px] text-xs leading-relaxed text-[#6E6A61]">
              Ziehen Sie Fotos einfach hierher oder wählen Sie Dateien vom Computer aus.
            </p>
          </div>

          <div className="space-y-2.5 border-t border-[#ECE7DC] pt-3.5">
            <label className="block text-left">
              <span className="text-xs font-medium text-[#6E6A61]">Bezeichnung für Upload</span>
              <select
                value={nextLabel}
                onChange={(e) => setNextLabel(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DFD9CC] bg-white px-3 py-2 text-sm text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
              >
                {FINGER_LABEL_PRESETS.map((preset) => (
                  <option key={preset} value={preset}>
                    {preset}
                  </option>
                ))}
              </select>
            </label>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={(e) => handleFiles(e.target.files)}
              className="sr-only"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#D8D1C3] bg-white px-4 py-2.5 text-sm font-medium text-[#23221F] transition-colors hover:bg-[#F3EFE7]"
            >
              <Upload className="h-4 w-4 text-[#5F5C55]" aria-hidden="true" />
              <span>Foto vom Computer wählen</span>
            </button>
          </div>
        </div>
      </div>

      {uploadError && (
        <div
          role="alert"
          className="rounded-xl border border-[#E7C6C3] bg-[#FDF5F4] px-4 py-3 text-sm text-[#9B2C2C]"
        >
          {uploadError}
        </div>
      )}

      {/* Primary action footer with optional retrospective multi-angle merge */}
      <div className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-[#E5E0D5] bg-white px-6 py-4 lg:flex-row lg:items-center">
        <div>
          <p className="text-sm font-medium text-[#23221F] tabular-nums">
            {selectedUnitCount === 0
              ? 'Bitte wählen Sie mindestens eine Aufnahme aus.'
              : selectedUnitCount === 1
                ? '1 Abdruck für die Aufbereitung ausgewählt'
                : `${selectedUnitCount} Aufnahmen für die Aufbereitung ausgewählt`}
          </p>
          <p className="text-xs text-[#78746B]">
            {mergeCandidatePhotoIds.length >= 2
              ? 'Stammen diese Winkel vom selben Finger? Rechnen Sie sie direkt zu 1 gemeinsamen Abdruck zusammen.'
              : 'Im nächsten Schritt stellen Sie den Abdruck per Klick frei und prüfen die Echtheit.'}
          </p>
        </div>

        <div className="flex w-full flex-col gap-2.5 sm:w-auto sm:flex-row sm:items-center">
          {onMergeSelectedIntoSeries && mergeCandidatePhotoIds.length >= 2 && (
            <button
              type="button"
              data-testid="merge-selected-series-btn"
              onClick={() => onMergeSelectedIntoSeries(mergeCandidatePhotoIds)}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#4A6B5D] bg-[#EDF3F0] px-4 py-3 text-sm font-semibold text-[#1F3F32] transition-colors hover:bg-[#DFEBE4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D] whitespace-nowrap"
            >
              <Layers className="h-4 w-4 shrink-0 text-[#2E5947]" aria-hidden="true" />
              <span>Ausgewählte Winkel zu 1 Abdruck zusammenrechnen</span>
            </button>
          )}

          <button
            type="button"
            disabled={selectedUnitCount === 0}
            onClick={onProceedToProcess}
            className="inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#4A6B5D] px-6 py-3 text-[15px] font-medium text-white shadow-xs transition-all hover:bg-[#3B574B] disabled:cursor-not-allowed disabled:bg-[#C6C2B8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D] whitespace-nowrap"
          >
            <span>Weiter zur Aufbereitung</span>
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
