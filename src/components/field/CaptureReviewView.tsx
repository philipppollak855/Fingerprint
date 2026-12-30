import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  Contrast,
  Eye,
  ImagePlus,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { FingerSide, FingerType } from '../../field/types';
import type { RidgeChannelMode } from '../../types';
import { formatFingerTag } from '../../field/nameParser';
import { createContrastPreviewDataUrl } from '../../field/cameraProcessor';
import { evaluateCompletedSeries } from '../../field/hardCasePolicy';
import { getSeriesRoleLabel } from '../../utils/seriesGrouping';
import type { RawCapturedShot } from './CameraAssistantView';

interface CaptureReviewViewProps {
  personDisplayName: string;
  existingCaptureCount: number;
  shot: RawCapturedShot;
  series?: RawCapturedShot[] | null;
  onRemoveSeriesShot?: (index: number) => void;
  onRetake: () => void;
  onReplaceShot?: (nextShot: RawCapturedShot, seriesIndex?: number) => void;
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

const CHANNEL_OPTIONS: { id: RidgeChannelMode; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'green', label: 'Grün' },
  { id: 'blue', label: 'Blau' },
];

export function CaptureReviewView({
  personDisplayName,
  existingCaptureCount,
  shot,
  series,
  onRemoveSeriesShot,
  onRetake,
  onReplaceShot,
  onSaveAndNextFinger,
  onFinishAndSend,
}: CaptureReviewViewProps) {
  const isSeries = Boolean(series && series.length >= 2);
  const [selectedSeriesIdx, setSelectedSeriesIdx] = useState(0);
  const safeSeriesIdx = isSeries
    ? Math.max(0, Math.min(selectedSeriesIdx, (series?.length ?? 1) - 1))
    : 0;
  const activeShot = isSeries && series ? series[safeSeriesIdx] ?? shot : shot;

  // Two base views ('contrast' = Linien, 'original' = Original) + independent Prüf-Bereiche overlay toggle
  const [baseView, setBaseView] = useState<'contrast' | 'original'>('contrast');
  const [showConfidenceOverlay, setShowConfidenceOverlay] = useState<boolean>(false);
  const [channelMode, setChannelMode] = useState<RidgeChannelMode>(
    activeShot.selectedChannelMode ?? 'auto',
  );
  const [inkpadMode, setInkpadMode] = useState<boolean>(activeShot.captureSource === 'inkpad');
  const [activePreviewUrl, setActivePreviewUrl] = useState<string>(activeShot.contrastPreviewDataUrl);
  const [activeConfidenceUrl, setActiveConfidenceUrl] = useState<string | undefined>(
    activeShot.confidenceOverlayDataUrl,
  );
  const [activeDiagnostics, setActiveDiagnostics] = useState(activeShot.diagnostics);
  const [isRecomputing, setIsRecomputing] = useState(false);
  const [fingerType, setFingerType] = useState<FingerType | undefined>(undefined);
  const [fingerSide, setFingerSide] = useState<FingerSide | undefined>(undefined);
  const inkPadInputRef = useRef<HTMLInputElement>(null);
  const recomputeReqRef = useRef(0);

  useEffect(() => {
    setActivePreviewUrl(activeShot.contrastPreviewDataUrl);
    setActiveConfidenceUrl(activeShot.confidenceOverlayDataUrl);
    setActiveDiagnostics(activeShot.diagnostics);
    setInkpadMode(activeShot.captureSource === 'inkpad');
    setChannelMode(activeShot.selectedChannelMode ?? 'auto');
  }, [activeShot]);

  useEffect(() => {
    if (isSeries && series && selectedSeriesIdx >= series.length) {
      setSelectedSeriesIdx(Math.max(0, series.length - 1));
    }
  }, [isSeries, series, selectedSeriesIdx]);

  async function recomputeWithChannel(nextMode: RidgeChannelMode, nextInkpad: boolean) {
    const reqId = ++recomputeReqRef.current;
    setChannelMode(nextMode);
    setInkpadMode(nextInkpad);

    // Show brief loading spinner only if computation takes > 100 ms
    const spinnerTimer = window.setTimeout(() => {
      if (recomputeReqRef.current === reqId) {
        setIsRecomputing(true);
      }
    }, 100);

    try {
      const updated = await createContrastPreviewDataUrl(activeShot.originalDataUrl, 68, 'normal', {
        channelMode: nextInkpad ? 'auto' : nextMode,
        inkpadMode: nextInkpad,
      });
      if (recomputeReqRef.current !== reqId) return;

      setActivePreviewUrl(updated.previewDataUrl);
      setActiveConfidenceUrl(updated.confidenceOverlayDataUrl);
      setActiveDiagnostics(updated.diagnostics);

      onReplaceShot?.(
        {
          ...activeShot,
          contrastPreviewDataUrl: updated.previewDataUrl,
          confidenceOverlayDataUrl: updated.confidenceOverlayDataUrl,
          qualityScore: updated.qualityScore,
          qualityLabel: updated.qualityLabel,
          qualityLevel: updated.qualityLevel,
          highlightClippingDetected: updated.highlightClippingDetected,
          diagnostics: updated.diagnostics,
          captureSource: nextInkpad ? 'inkpad' : 'skin',
          selectedChannelMode: nextInkpad ? 'auto' : nextMode,
        },
        isSeries ? safeSeriesIdx : undefined,
      );
    } catch {
      // keep existing preview on error
    } finally {
      window.clearTimeout(spinnerTimer);
      if (recomputeReqRef.current === reqId) {
        setIsRecomputing(false);
      }
    }
  }

  function handleChannelChange(nextMode: RidgeChannelMode) {
    void recomputeWithChannel(nextMode, false);
  }

  function handleToggleInkpadMode() {
    const nextInkpad = !inkpadMode;
    void recomputeWithChannel(nextInkpad ? 'auto' : channelMode, nextInkpad);
  }

  async function handleImportInkPadPhoto(files: FileList | null) {
    if (!files || files.length === 0 || !onReplaceShot) return;
    const file = files[0];
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl) return;
      try {
        const preview = await createContrastPreviewDataUrl(dataUrl, 68, 'normal', {
          channelMode: 'auto',
          inkpadMode: true,
        });
        setInkpadMode(true);
        setChannelMode('auto');
        onReplaceShot({
          originalDataUrl: dataUrl,
          contrastPreviewDataUrl: preview.previewDataUrl,
          confidenceOverlayDataUrl: preview.confidenceOverlayDataUrl,
          qualityScore: preview.qualityScore,
          qualityLabel: preview.qualityLabel,
          qualityLevel: preview.qualityLevel,
          highlightClippingDetected: preview.highlightClippingDetected,
          diagnostics: preview.diagnostics,
          captureSource: 'inkpad',
          selectedChannelMode: 'auto',
          width: preview.width,
          height: preview.height,
        });
      } catch {
        // ignore invalid file
      }
    };
    reader.readAsDataURL(file);
  }

  const currentMeta = {
    fingerType,
    fingerSide,
    fingerLabel: formatFingerTag(fingerType, fingerSide),
  };

  const addedCount = isSeries && series ? series.length : 1;
  const totalAfterSave = existingCaptureCount + addedCount;

  const seriesCombinedReadable =
    shot.combinedReadableEstimatePercent ??
    (isSeries && series
      ? Math.max(...series.map((s) => s.diagnostics?.readablePercent ?? 0))
      : activeDiagnostics?.readablePercent ?? 60);
  const seriesRemainingGlare =
    shot.remainingGlarePercent ?? activeDiagnostics?.clippedPercent ?? 0;
  const seriesEval = isSeries
    ? evaluateCompletedSeries({
        combinedReadablePercent: seriesCombinedReadable,
        remainingGlarePercent: seriesRemainingGlare,
        shotCount: series?.length,
      })
    : null;
  const seriesNotice = shot.seriesNotice ?? null;

  const highRisk = activeDiagnostics?.aiHallucinationRisk === 'high';
  const mediumRisk = activeDiagnostics?.aiHallucinationRisk === 'medium';
  const isPoor = isSeries
    ? Boolean(seriesEval?.recommendAlternative)
    : activeShot.qualityLevel === 'poor' ||
      activeShot.qualityScore < 46 ||
      (!inkpadMode && Boolean(activeShot.highlightClippingDetected)) ||
      highRisk;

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

      <main className="mx-auto flex w-full max-w-3xl flex-1 min-h-0 flex-col gap-2.5 px-3.5 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-6 lg:gap-4 lg:py-5 lg:pb-8">
        {/* Series thumbnail strip when 2-4 guided angles were captured */}
        {isSeries && series && (
          <div
            data-testid="review-series-strip"
            className="shrink-0 space-y-1.5 rounded-2xl border border-[#DCE5DF] bg-white px-3 py-2"
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#234334]">
                <Layers className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                <span>
                  Härtefall-Serie · {series.length} Winkel
                  {series.some((s) => s.torchUsed) ? ' (mit Licht)' : ''}
                </span>
              </span>
              <span className="font-medium text-[#5F5C55] tabular-nums">
                Lesbar ~{seriesCombinedReadable} %
              </span>
            </div>
            <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
              {series.map((item, idx) => {
                const selected = idx === safeSeriesIdx;
                return (
                  <div key={`${item.seriesRole ?? 'shot'}-${idx}`} className="relative shrink-0">
                    <button
                      type="button"
                      data-testid={`review-series-thumb-${idx}`}
                      onClick={() => setSelectedSeriesIdx(idx)}
                      className={`flex items-center gap-1.5 rounded-xl border p-1 pr-2 text-left transition-colors ${
                        selected
                          ? 'border-[#4A6B5D] bg-[#EDF3F0]'
                          : 'border-[#E5E0D5] bg-[#FAF8F4] hover:bg-[#F2EFE8]'
                      }`}
                    >
                      <img
                        src={item.contrastPreviewDataUrl}
                        alt={getSeriesRoleLabel(item.seriesRole, item.seriesIndex)}
                        className="h-9 w-8 rounded-lg object-cover bg-[#181715]"
                      />
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold text-[#23221F] leading-tight">
                          {getSeriesRoleLabel(item.seriesRole, item.seriesIndex)}
                        </p>
                        {typeof item.angleDeltaDeg === 'number' && Math.abs(item.angleDeltaDeg) >= 1 && (
                          <p className="text-[10px] text-[#6E6A61] tabular-nums">
                            {item.angleDeltaDeg > 0 ? '+' : ''}
                            {Math.round(item.angleDeltaDeg)}°
                          </p>
                        )}
                      </div>
                    </button>
                    {onRemoveSeriesShot && series.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onRemoveSeriesShot(idx)}
                        aria-label={`${getSeriesRoleLabel(item.seriesRole, item.seriesIndex)} entfernen`}
                        className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-[#E5E0D5] bg-white text-[#6E6A61] shadow-xs hover:bg-[#FDF2F2] hover:text-[#B42318]"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {seriesNotice && (
              <p className="rounded-lg bg-[#FAF8F4] px-2.5 py-1 text-[11px] text-[#5F5C55]">
                {seriesNotice}
              </p>
            )}
          </div>
        )}

        {/* Flexible Image Stage (auto-fits remaining height with zero scroll) */}
        <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-2xl border border-[#E5E0D5] bg-white shadow-xs lg:flex-none lg:rounded-3xl">
          <div className="relative flex-1 min-h-0 w-full bg-[#151615] lg:aspect-[4/4.2] lg:max-h-[420px]">
            <img
              data-testid="review-stage-base-img"
              src={
                baseView === 'contrast' && activePreviewUrl
                  ? activePreviewUrl
                  : activeShot.originalDataUrl
              }
              alt={`Aufgenommener Fingerabdruck (${
                baseView === 'contrast' ? 'Linien-Vorschau' : 'Original'
              })`}
              referrerPolicy="no-referrer"
              className="h-full w-full object-contain"
            />
            {showConfidenceOverlay && activeConfidenceUrl && (
              <img
                data-testid="review-confidence-overlay-img"
                src={activeConfidenceUrl}
                alt="Prüf-Bereiche: Grün für echte Hautlinien, Gelb für Falten, Rot für Glanz oder fehlende Bereiche"
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              />
            )}

            {/* Brief loading indicator when channel recalculation takes > 100 ms */}
            {isRecomputing && (
              <div
                data-testid="review-channel-loading"
                className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 backdrop-blur-[1px]"
              >
                <div className="inline-flex items-center gap-2 rounded-full bg-black/80 px-3 py-1.5 text-xs font-medium text-white">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>Kanal wird berechnet…</span>
                </div>
              </div>
            )}

            {/* Compact legend overlay when Prüf-Bereiche is active */}
            {showConfidenceOverlay && (
              <div
                data-testid="review-confidence-legend"
                className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-2.5 rounded-full bg-black/75 px-3 py-1 text-[11px] font-medium text-white backdrop-blur-md whitespace-nowrap"
              >
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#16A34A]" />
                  <span>Linien</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#D97706]" />
                  <span>Falten</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#DC2626]" />
                  <span>Glanz/Leer</span>
                </span>
                {activeDiagnostics && (
                  <span
                    data-testid="review-live-diagnostics"
                    className="border-l border-white/25 pl-2 font-semibold tabular-nums"
                  >
                    {activeDiagnostics.readablePercent} % · Kern {activeDiagnostics.largestCorePercent} %
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Base View Tabs (Linien | Original) + Independent Prüf-Bereiche Overlay Toggle */}
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-[#EFEBE2] px-3 py-2 lg:px-4 lg:py-3">
            {isPoor ? (
              <div
                role="alert"
                className="flex items-start gap-1.5 min-w-0 text-xs font-semibold text-[#9A3412] lg:text-sm"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#C2410C]" aria-hidden="true" />
                <span className="leading-snug">{activeShot.qualityLabel}</span>
              </div>
            ) : (
              <div className="flex items-start gap-1.5 min-w-0 text-xs font-semibold text-[#225838] lg:text-sm">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#2E7D4B]" aria-hidden="true" />
                <span className="leading-snug">
                  {isSeries ? `Serie bereit (${series?.length} Winkel)` : activeShot.qualityLabel}
                </span>
              </div>
            )}

            <div className="flex shrink-0 items-center gap-1.5">
              <div
                role="tablist"
                aria-label="Basisansicht"
                className="inline-flex shrink-0 rounded-xl bg-[#F2EFE8] p-0.5 lg:p-1"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="review-tab-contrast"
                  aria-selected={baseView === 'contrast'}
                  onClick={() => setBaseView('contrast')}
                  className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap lg:min-h-[36px] lg:px-3 lg:text-xs ${
                    baseView === 'contrast'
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
                  data-testid="review-tab-original"
                  aria-selected={baseView === 'original'}
                  onClick={() => setBaseView('original')}
                  className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap lg:min-h-[36px] lg:px-3 lg:text-xs ${
                    baseView === 'original'
                      ? 'bg-white text-[#23221F] shadow-xs'
                      : 'text-[#615D56]'
                  }`}
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Original</span>
                </button>
              </div>

              {activeConfidenceUrl && (
                <button
                  type="button"
                  data-testid="review-toggle-confidence"
                  aria-pressed={showConfidenceOverlay}
                  onClick={() => setShowConfidenceOverlay((v) => !v)}
                  className={`inline-flex min-h-[34px] items-center gap-1 rounded-xl border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap lg:min-h-[38px] lg:px-3 lg:text-xs ${
                    showConfidenceOverlay
                      ? 'border-[#2D4D3F] bg-[#4A6B5D] text-white shadow-xs'
                      : 'border-[#DDD7CA] bg-white text-[#3E3C37] hover:bg-[#F5F2EB]'
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Prüf-Bereiche</span>
                </button>
              )}
            </div>
          </div>

          {/* Always-visible live color channel switcher & Paper/Ink Tuschpad profile bar */}
          <div
            data-testid="review-channel-bar"
            className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-[#F4F0E8] bg-[#FAF8F4] px-3 py-1.5 text-[11px] text-[#5F5C55] lg:px-4"
          >
            <span className="font-medium tabular-nums">
              {inkpadMode ? (
                <span data-testid="review-inkpad-badge" className="font-semibold text-[#2A483B]">
                  Tuschpad
                </span>
              ) : (
                <>
                  Kanal:{' '}
                  <strong className="font-semibold text-[#23221F]">
                    {activeDiagnostics
                      ? activeDiagnostics.selectedChannel === 'green'
                        ? 'Grün'
                        : activeDiagnostics.selectedChannel === 'blue'
                          ? 'Blau'
                          : 'Grün+Blau'
                      : channelMode === 'green'
                        ? 'Grün'
                        : channelMode === 'blue'
                          ? 'Blau'
                          : 'Auto'}
                  </strong>
                </>
              )}
              {activeDiagnostics && (
                <span
                  data-testid="review-channel-metrics"
                  className="ml-1.5 text-[#5F5C55]"
                >
                  · Lesbar {activeDiagnostics.readablePercent} % · Kern{' '}
                  {activeDiagnostics.largestCorePercent} %
                </span>
              )}
            </span>

            <div className="inline-flex items-center gap-1">
              {CHANNEL_OPTIONS.map((ch) => {
                const isActive = !inkpadMode && channelMode === ch.id;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    data-testid={`review-channel-${ch.id}`}
                    aria-pressed={isActive}
                    onClick={() => handleChannelChange(ch.id)}
                    className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                      isActive
                        ? 'bg-[#4A6B5D] text-white'
                        : 'bg-white text-[#46443F] border border-[#E5E0D5] hover:bg-[#EFEBE2]'
                    }`}
                  >
                    {ch.label}
                  </button>
                );
              })}
              <button
                type="button"
                data-testid="review-inkpad-toggle"
                aria-pressed={inkpadMode}
                onClick={handleToggleInkpadMode}
                className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                  inkpadMode
                    ? 'bg-[#2D4D3F] text-white'
                    : 'bg-white text-[#46443F] border border-[#E5E0D5] hover:bg-[#EFEBE2]'
                }`}
              >
                Tuschpad
              </button>
            </div>
          </div>
        </div>

        {/* Honest fallback advice when specular glare or weak elderly skin leaves large unreadable areas */}
        {isPoor ? (
          <div
            data-testid="review-difficult-skin-hint"
            className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#F0D5B5] bg-[#FEF8F0] px-3 py-2 text-[11px] leading-snug text-[#7C3E0A] lg:px-4 lg:py-2.5 lg:text-xs"
          >
            <p className="min-w-0 flex-1">
              {seriesEval?.notice ||
                'Wenig klare Hautlinien erkannt. Tipp: Mit seitlichem Licht (ohne Blitz) neu aufnehmen, Daumen/Ringfinger testen oder ein Foto vom Stempelkissen-Abdruck laden.'}
            </p>
            {onReplaceShot && (
              <>
                <input
                  ref={inkPadInputRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleImportInkPadPhoto(e.target.files)}
                  className="sr-only"
                />
                <button
                  type="button"
                  data-testid="review-import-inkpad-btn"
                  onClick={() => inkPadInputRef.current?.click()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#D9A773] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#7C3E0A] hover:bg-[#FDF2E4] whitespace-nowrap"
                >
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tuschpad-Foto</span>
                </button>
              </>
            )}
          </div>
        ) : mediumRisk && activeDiagnostics ? (
          <div
            data-testid="review-medium-caution-hint"
            className="shrink-0 rounded-2xl border border-[#EFE2B8] bg-[#FCF9EE] px-3 py-2 text-[11px] leading-snug text-[#6E5310] lg:px-4 lg:py-2 lg:text-xs"
          >
            Teils schwache Linien ({activeDiagnostics.readablePercent} % lesbar, Kern{' '}
            {activeDiagnostics.largestCorePercent} %). Falls möglich, noch einen zweiten Finger als
            Reserve aufnehmen.
          </div>
        ) : null}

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
