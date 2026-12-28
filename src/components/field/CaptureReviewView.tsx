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

const FINGER_TYPES: { id: FingerType; short: string }[] = [
  { id: 'Daumen', short: 'Daumen' },
  { id: 'Zeigefinger', short: 'Zeige' },
  { id: 'Mittelfinger', short: 'Mittel' },
];
const FINGER_SIDES: { id: FingerSide; short: string }[] = [
  { id: 'Links', short: 'L' },
  { id: 'Rechts', short: 'R' },
];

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
  const isPoor = shot.qualityLevel === 'poor' || shot.qualityScore < 46;

  return (
    <div
      data-testid="capture-review-view"
      className="flex h-[100dvh] flex-col overflow-hidden bg-[#F7F5F0] text-[#23221F] lg:h-auto lg:min-h-screen lg:overflow-visible"
    >
      {/* Compact top bar */}
      <header className="shrink-0 border-b border-[#E5E0D5] bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur-md lg:sticky lg:top-0 lg:z-30">
        <div className="mx-auto flex h-13 max-w-3xl items-center justify-between px-3.5 sm:px-6 lg:h-14">
          <div className="min-w-0">
            <h1 className="truncate text-[15px] font-semibold text-[#23221F] lg:text-base">
              Aufnahme prüfen
            </h1>
            <p className="truncate text-[11px] text-[#6E6A61] lg:text-xs">{personDisplayName}</p>
          </div>
          <span className="shrink-0 rounded-lg bg-[#EDF3F0] px-2.5 py-1 text-[11px] font-semibold text-[#2D4D3F] tabular-nums lg:text-xs">
            {existingCaptureCount === 0
              ? '1. Abdruck'
              : `Bereits ${existingCaptureCount} im Fall`}
          </span>
        </div>
      </header>

      {/* Mobile step-jump bar */}
      <nav
        aria-label="Aufnahme-Schritte"
        className="shrink-0 grid grid-cols-3 gap-1 border-b border-[#E5E0D5] bg-[#FAF8F4] px-2.5 py-1.5 lg:hidden"
      >
        <span className="flex min-h-[34px] items-center justify-center rounded-xl border border-[#E8E3D8] bg-[#F5F2EB] px-2 text-xs font-medium text-[#78746B]">
          1. Name
        </span>
        <button
          type="button"
          onClick={onRetake}
          className="flex min-h-[34px] items-center justify-center rounded-xl border border-[#DDD7CA] bg-white px-2 text-xs font-medium text-[#3E3C37]"
        >
          2. Kamera
        </button>
        <span className="flex min-h-[34px] items-center justify-center rounded-xl bg-[#4A6B5D] px-2 text-xs font-semibold text-white">
          3. Prüfen
        </span>
      </nav>

      <main className="mx-auto flex w-full max-w-3xl flex-1 min-h-0 flex-col gap-2.5 px-3.5 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-6 lg:gap-5 lg:py-5 lg:pb-8">
        {/* Flexible Image Stage (auto-fits remaining height with zero scroll) */}
        <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-2xl border border-[#E5E0D5] bg-white shadow-xs lg:flex-none lg:rounded-3xl">
          <div className="relative flex-1 min-h-0 w-full bg-[#151615] lg:aspect-[4/4.2] lg:max-h-[420px]">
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

          <div className="shrink-0 flex items-center justify-between gap-2 border-t border-[#EFEBE2] px-3 py-2 lg:px-4 lg:py-3">
            {isPoor ? (
              <div
                role="alert"
                className="flex items-center gap-1.5 min-w-0 text-xs font-semibold text-[#9A3412] lg:text-sm"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#C2410C]" aria-hidden="true" />
                <span className="truncate">{shot.qualityLabel}</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 min-w-0 text-xs font-semibold text-[#225838] lg:text-sm">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#2E7D4B]" aria-hidden="true" />
                <span className="truncate">{shot.qualityLabel}</span>
              </div>
            )}

            <div
              role="tablist"
              aria-label="Vorschaumodus"
              className="inline-flex shrink-0 rounded-xl bg-[#F2EFE8] p-0.5 lg:p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'contrast'}
                onClick={() => setViewMode('contrast')}
                className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap lg:min-h-[36px] lg:px-3 lg:text-xs ${
                  viewMode === 'contrast'
                    ? 'bg-white text-[#23221F] shadow-xs'
                    : 'text-[#615D56]'
                }`}
              >
                <Contrast className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Linien</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'original'}
                onClick={() => setViewMode('original')}
                className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap lg:min-h-[36px] lg:px-3 lg:text-xs ${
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

        {/* Compact single-row optional finger chips */}
        <div className="shrink-0 rounded-2xl border border-[#E5E0D5] bg-white px-3 py-2.5 space-y-2 lg:p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#23221F] lg:text-sm">
              Finger <span className="font-normal text-[#78746B]">(optional)</span>
            </span>
            <span className="truncate text-xs font-medium text-[#4A6B5D]">
              {currentMeta.fingerLabel}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {FINGER_TYPES.map((item) => {
              const active = fingerType === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFingerType(active ? undefined : item.id)}
                  className={`flex-1 min-h-[38px] rounded-xl border px-2 text-xs font-medium transition-colors whitespace-nowrap lg:min-h-[44px] lg:px-3.5 lg:text-sm ${
                    active
                      ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                      : 'border-[#DFD9CC] bg-[#FAF8F4] text-[#3A3833] hover:bg-[#EFEBE2]'
                  }`}
                >
                  <span className="lg:hidden">{item.short}</span>
                  <span className="hidden lg:inline">{item.id}</span>
                </button>
              );
            })}

            <div className="h-6 w-px bg-[#E5E0D5] mx-0.5 shrink-0" aria-hidden="true" />

            {FINGER_SIDES.map((item) => {
              const active = fingerSide === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFingerSide(active ? undefined : item.id)}
                  className={`min-h-[38px] min-w-[38px] rounded-xl border px-2.5 text-xs font-semibold transition-colors whitespace-nowrap lg:min-h-[44px] lg:px-4 lg:text-sm ${
                    active
                      ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                      : 'border-[#DFD9CC] bg-[#FAF8F4] text-[#3A3833] hover:bg-[#EFEBE2]'
                  }`}
                >
                  <span className="lg:hidden">{item.short}</span>
                  <span className="hidden lg:inline">{item.id}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Thumb-zone actions (compact 2-row block -> zero scroll) */}
        <div className="shrink-0 space-y-2">
          {isPoor ? (
            <>
              <button
                type="button"
                onClick={onRetake}
                className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl bg-[#B45309] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[#92400E] lg:min-h-[58px] lg:text-[15px]"
              >
                <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Nochmal aufnehmen (empfohlen)</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onFinishAndSend(currentMeta)}
                  className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#DAD3C6] bg-white px-3 text-xs font-semibold text-[#46443F] hover:bg-[#F2EFE8] lg:min-h-[54px] lg:text-sm"
                >
                  <CloudUpload className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Trotzdem senden ({totalAfterSave})</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSaveAndNextFinger(currentMeta)}
                  className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] px-3 text-xs font-medium text-[#5F5C55] hover:bg-[#EFEBE2] lg:min-h-[54px] lg:text-sm"
                >
                  <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Weiterer Finger</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onFinishAndSend(currentMeta)}
                className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-[#4A6B5D] px-5 text-[15px] font-semibold text-white shadow-sm hover:bg-[#3B574B] active:scale-[0.99] lg:min-h-[58px]"
              >
                <CloudUpload className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>Fall abschließen &amp; senden</span>
                <span className="rounded-lg bg-white/20 px-2 py-0.5 text-xs font-semibold tabular-nums">
                  {totalAfterSave}
                </span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onSaveAndNextFinger(currentMeta)}
                  className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-3 text-xs font-semibold text-[#2A483B] hover:bg-[#E1ECE6] lg:min-h-[54px] lg:text-sm"
                >
                  <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Weiterer Finger</span>
                </button>

                <button
                  type="button"
                  onClick={onRetake}
                  className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#DAD3C6] bg-white px-3 text-xs font-medium text-[#46443F] hover:bg-[#F2EFE8] lg:min-h-[54px] lg:text-sm"
                >
                  <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Nochmal</span>
                </button>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
