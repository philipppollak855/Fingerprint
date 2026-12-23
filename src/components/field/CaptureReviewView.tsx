import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  Contrast,
  Eye,
  Plus,
  RotateCcw,
} from 'lucide-react';
import type { FingerSide, FingerType } from '../../field/types';
import { formatFingerTag } from '../../field/nameParser';
import type { RawCapturedShot } from './CameraAssistantView';

interface CaptureReviewViewProps {
  personDisplayName: string;
  existingCaptureCount: number;
  shot: RawCapturedShot;
  onRetake: () => void;
  onSaveAndNextFinger: (meta: {
    fingerType?: FingerType;
    fingerSide?: FingerSide;
    fingerLabel: string;
  }) => void;
  onFinishAndSend: (meta: {
    fingerType?: FingerType;
    fingerSide?: FingerSide;
    fingerLabel: string;
  }) => void;
}

const FINGER_TYPES: FingerType[] = ['Daumen', 'Zeigefinger', 'Mittelfinger'];
const FINGER_SIDES: FingerSide[] = ['Links', 'Rechts'];

export function CaptureReviewView({
  personDisplayName,
  existingCaptureCount,
  shot,
  onRetake,
  onSaveAndNextFinger,
  onFinishAndSend,
}: CaptureReviewViewProps) {
  const [viewMode, setViewMode] = useState<'contrast' | 'original'>('contrast');
  const [fingerType, setFingerType] = useState<FingerType | undefined>(undefined);
  const [fingerSide, setFingerSide] = useState<FingerSide | undefined>(undefined);

  const currentMeta = {
    fingerType,
    fingerSide,
    fingerLabel: formatFingerTag(fingerType, fingerSide),
  };

  const totalAfterSave = existingCaptureCount + 1;

  return (
    <div className="flex min-h-screen flex-col bg-[#F7F5F0] text-[#23221F]">
      {/* Compact 56px top bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-[#E5E0D5] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-3xl items-center justify-between px-4 sm:px-6">
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold text-[#23221F]">
              Aufnahme prüfen
            </h1>
            <p className="truncate text-xs text-[#6E6A61]">{personDisplayName}</p>
          </div>
          <span className="shrink-0 rounded-lg bg-[#EDF3F0] px-2.5 py-1 text-xs font-semibold text-[#2D4D3F] tabular-nums">
            {existingCaptureCount === 0
              ? '1. Abdruck'
              : `Bereits ${existingCaptureCount} im Fall`}
          </span>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-between gap-5 px-4 py-5 pb-8 sm:px-6">
        <div className="space-y-4">
          {/* Large image review stage + Original / Linien toggle */}
          <div className="overflow-hidden rounded-3xl border border-[#E5E0D5] bg-white shadow-xs">
            <div className="relative aspect-[4/4.3] max-h-[420px] w-full bg-[#151615]">
              <img
                src={
                  viewMode === 'contrast' && shot.contrastPreviewDataUrl
                    ? shot.contrastPreviewDataUrl
                    : shot.originalDataUrl
                }
                alt={`Aufgenommener Fingerabdruck (${viewMode === 'contrast' ? 'Linien-Vorschau' : 'Original'})`}
                referrerPolicy="no-referrer"
                className="h-full w-full object-contain"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EFEBE2] px-4 py-3">
              {/* Honest quality feedback (warning when ridges are not clearly visible) */}
              {shot.qualityLevel === 'poor' || shot.qualityScore < 46 ? (
                <div
                  role="alert"
                  className="flex items-center gap-2 text-sm font-semibold text-[#9A3412]"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 text-[#C2410C]" aria-hidden="true" />
                  <span>{shot.qualityLabel}</span>
                </div>
              ) : (
                <div className="flex items-center gap-2 text-sm font-semibold text-[#225838]">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[#2E7D4B]" aria-hidden="true" />
                  <span>{shot.qualityLabel}</span>
                </div>
              )}

              {/* View toggle */}
              <div
                role="tablist"
                aria-label="Vorschaumodus"
                className="inline-flex rounded-xl bg-[#F2EFE8] p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'contrast'}
                  onClick={() => setViewMode('contrast')}
                  className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                    viewMode === 'contrast'
                      ? 'bg-white text-[#23221F] shadow-xs'
                      : 'text-[#615D56]'
                  }`}
                >
                  <Contrast className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Linien-Vorschau</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'original'}
                  onClick={() => setViewMode('original')}
                  className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                    viewMode === 'original'
                      ? 'bg-white text-[#23221F] shadow-xs'
                      : 'text-[#615D56]'
                  }`}
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Original</span>
                </button>
              </div>
            </div>
          </div>

          {/* Optional Finger quick-chips */}
          <div className="rounded-2xl border border-[#E5E0D5] bg-white p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#23221F]">
                Welcher Finger? <span className="font-normal text-[#78746B]">(Optional)</span>
              </h2>
              <span className="text-xs font-medium text-[#4A6B5D]">
                {currentMeta.fingerLabel}
              </span>
            </div>

            <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
              <div className="flex flex-wrap gap-2">
                {FINGER_TYPES.map((type) => {
                  const active = fingerType === type;
                  return (
                    <button
                      key={type}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setFingerType(active ? undefined : type)}
                      className={`min-h-[44px] rounded-xl border px-3.5 text-sm font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                          : 'border-[#DFD9CC] bg-[#FAF8F4] text-[#3A3833] hover:bg-[#EFEBE2]'
                      }`}
                    >
                      {type}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap gap-2 sm:border-l sm:border-[#E5E0D5] sm:pl-2.5">
                {FINGER_SIDES.map((side) => {
                  const active = fingerSide === side;
                  return (
                    <button
                      key={side}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setFingerSide(active ? undefined : side)}
                      className={`min-h-[44px] rounded-xl border px-4 text-sm font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                          : 'border-[#DFD9CC] bg-[#FAF8F4] text-[#3A3833] hover:bg-[#EFEBE2]'
                      }`}
                    >
                      {side}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* 3 Clear Thumb-Zone Actions (>= 56px) */}
        <div className="space-y-3 pt-1">
          {shot.qualityLevel === 'poor' || shot.qualityScore < 46 ? (
            <>
              <button
                type="button"
                onClick={onRetake}
                className="flex min-h-[58px] w-full items-center justify-center gap-2 rounded-2xl bg-[#B45309] px-5 py-3.5 text-[15px] font-semibold text-white shadow-sm transition-colors hover:bg-[#92400E] active:scale-[0.99]"
              >
                <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Nochmal aufnehmen (empfohlen)</span>
              </button>

              <button
                type="button"
                onClick={() => onFinishAndSend(currentMeta)}
                className="flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl border border-[#DAD3C6] bg-white px-5 py-3.5 text-[15px] font-medium text-[#46443F] transition-colors hover:bg-[#F2EFE8] whitespace-nowrap"
              >
                <CloudUpload className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>Trotzdem abschließen & senden</span>
                <span className="rounded-lg bg-[#EFEBE2] px-2 py-0.5 text-xs font-semibold tabular-nums">
                  {totalAfterSave}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onSaveAndNextFinger(currentMeta)}
                className="flex min-h-[54px] w-full items-center justify-center gap-2.5 rounded-2xl border border-[#E5E0D5] bg-[#FAF8F4] px-5 py-3 text-sm font-medium text-[#5F5C55] transition-colors hover:bg-[#EFEBE2]"
              >
                <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Trotzdem speichern & weiteren Finger</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onFinishAndSend(currentMeta)}
                className="flex min-h-[58px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#4A6B5D] px-5 py-3.5 text-[15px] font-semibold text-white shadow-sm transition-colors hover:bg-[#3B574B] active:scale-[0.99] whitespace-nowrap"
              >
                <CloudUpload className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>Fall abschließen & senden</span>
                <span className="rounded-lg bg-white/20 px-2 py-0.5 text-xs font-semibold tabular-nums">
                  {totalAfterSave}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onSaveAndNextFinger(currentMeta)}
                className="flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-5 py-3.5 text-[15px] font-semibold text-[#2A483B] transition-colors hover:bg-[#E1ECE6]"
              >
                <Plus className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>Speichern & weiteren Finger</span>
              </button>

              <button
                type="button"
                onClick={onRetake}
                className="flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl border border-[#DAD3C6] bg-white px-5 py-3.5 text-[15px] font-medium text-[#46443F] transition-colors hover:bg-[#F2EFE8]"
              >
                <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Nochmal aufnehmen</span>
              </button>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
