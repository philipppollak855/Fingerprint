import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  Eye,
  Layers,
  Maximize2,
  Minimize2,
  MoveHorizontal,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { StyleTemplateId, ViewerMode } from '../types';
import type { ForensicDiagnostics } from '../utils/fingerprintExtractor';

const Fingerprint3DViewer = lazy(() => import('./Fingerprint3DViewer'));

export interface SourceMapLegendItem {
  label: string;
  colorCss: string;
  percent: number;
}

interface CompareSliderProps {
  originalDataUrl: string;
  resultDataUrl: string;
  /** Optional 1:1 pixel-aligned result image for split slider (e.g. when resultDataUrl is a framed card) */
  splitResultDataUrl?: string;
  redOverlayDataUrl: string;
  /** High resolution print on transparency for the 3D view */
  printDataUrl?: string;
  confidenceOverlayDataUrl?: string;
  showConfidenceMap?: boolean;
  onToggleConfidenceMap?: () => void;
  sourceMapOverlayDataUrl?: string;
  showSourceMap?: boolean;
  onToggleSourceMap?: () => void;
  sourceMapLegend?: SourceMapLegendItem[];
  residualGlarePercent?: number;
  postMaskOverlayDataUrl?: string;
  showPostMaskOverlay?: boolean;
  onTogglePostMaskOverlay?: () => void;
  diagnostics?: ForensicDiagnostics | null;
  templateId: StyleTemplateId;
  viewerMode: ViewerMode;
  onViewerModeChange: (mode: ViewerMode) => void;
  photoLabel: string;
}

export function CompareSlider({
  originalDataUrl,
  resultDataUrl,
  splitResultDataUrl,
  redOverlayDataUrl,
  printDataUrl,
  confidenceOverlayDataUrl,
  showConfidenceMap = false,
  onToggleConfidenceMap,
  sourceMapOverlayDataUrl,
  showSourceMap = false,
  onToggleSourceMap,
  sourceMapLegend,
  residualGlarePercent,
  postMaskOverlayDataUrl,
  showPostMaskOverlay = false,
  onTogglePostMaskOverlay,
  diagnostics,
  templateId,
  viewerMode,
  onViewerModeChange,
  photoLabel,
}: CompareSliderProps) {
  const [splitPercent, setSplitPercent] = useState(50);
  const [overlayOpacity, setOverlayOpacity] = useState(65);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const postMaskAvailable = Boolean(templateId === 'ink-handprint' && postMaskOverlayDataUrl);
  const postMaskActive = Boolean(postMaskAvailable && showPostMaskOverlay);

  const inlineStageRef = useRef<HTMLDivElement>(null);
  const fullscreenStageRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  const updateSplitFromClientX = useCallback((clientX: number, fullscreen: boolean) => {
    const el = fullscreen ? fullscreenStageRef.current : inlineStageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    const minVal = viewerMode === 'overlay' ? 0 : 4;
    const maxVal = viewerMode === 'overlay' ? 100 : 96;
    setSplitPercent(Math.max(minVal, Math.min(maxVal, Math.round(pct))));
  }, [viewerMode]);

  const isTransparentPreview = templateId === 'engraving-transparent';
  const sourceMapActive = Boolean(showSourceMap && sourceMapOverlayDataUrl);
  const confidenceActive = Boolean(!sourceMapActive && showConfidenceMap && confidenceOverlayDataUrl);
  const specialOverlayActive = confidenceActive || sourceMapActive;

  const selectViewerTab = (mode: ViewerMode) => {
    if (confidenceActive && onToggleConfidenceMap) {
      onToggleConfidenceMap();
    }
    if (sourceMapActive && onToggleSourceMap) {
      onToggleSourceMap();
    }
    onViewerModeChange(mode);
  };

  const renderModeTabs = (compact = false) => (
    <div
      role="tablist"
      aria-label="Ansichtsmodus für Echtheitsprüfung"
      className="inline-flex flex-wrap justify-center rounded-xl bg-[#F1EDE4] p-1"
    >
      <button
        type="button"
        role="tab"
        aria-selected={!specialOverlayActive && viewerMode === 'split'}
        onClick={() => selectViewerTab('split')}
        className={`inline-flex items-center gap-1.5 rounded-lg ${
          compact ? 'px-3 py-1.5' : 'px-3.5 py-2'
        } text-xs font-medium transition-all whitespace-nowrap ${
          !specialOverlayActive && viewerMode === 'split'
            ? 'bg-white text-[#23221F] shadow-xs'
            : 'text-[#625E56] hover:text-[#23221F]'
        }`}
      >
        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Vergleich</span>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={!specialOverlayActive && viewerMode === 'overlay'}
        onClick={() => selectViewerTab('overlay')}
        className={`inline-flex items-center gap-1.5 rounded-lg ${
          compact ? 'px-3 py-1.5' : 'px-3.5 py-2'
        } text-xs font-medium transition-all whitespace-nowrap ${
          !specialOverlayActive && viewerMode === 'overlay'
            ? 'bg-white text-[#23221F] shadow-xs'
            : 'text-[#625E56] hover:text-[#23221F]'
        }`}
      >
        <Layers className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Deckungs-Prüfung (1:1)</span>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={!specialOverlayActive && viewerMode === 'result'}
        onClick={() => selectViewerTab('result')}
        className={`inline-flex items-center gap-1.5 rounded-lg ${
          compact ? 'px-3 py-1.5' : 'px-3.5 py-2'
        } text-xs font-medium transition-all whitespace-nowrap ${
          !specialOverlayActive && viewerMode === 'result'
            ? 'bg-white text-[#23221F] shadow-xs'
            : 'text-[#625E56] hover:text-[#23221F]'
        }`}
      >
        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Endergebnis</span>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={!specialOverlayActive && viewerMode === '3d'}
        onClick={() => selectViewerTab('3d')}
        className={`inline-flex items-center gap-1.5 rounded-lg ${
          compact ? 'px-3 py-1.5' : 'px-3.5 py-2'
        } text-xs font-medium transition-all whitespace-nowrap ${
          !specialOverlayActive && viewerMode === '3d'
            ? 'bg-white text-[#23221F] shadow-xs'
            : 'text-[#625E56] hover:text-[#23221F]'
        }`}
      >
        <Box className="h-3.5 w-3.5" aria-hidden="true" />
        <span>3D-Ansicht</span>
      </button>
    </div>
  );

  const renderStage = (fullscreen: boolean) => (
    <div
      ref={fullscreen ? fullscreenStageRef : inlineStageRef}
      data-testid={fullscreen ? 'compare-fullscreen-stage' : 'compare-viewer-stage'}
      onPointerDown={(e) => {
        if (specialOverlayActive || (viewerMode !== 'split' && viewerMode !== 'overlay')) return;
        draggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        updateSplitFromClientX(e.clientX, fullscreen);
      }}
      onPointerMove={(e) => {
        if (specialOverlayActive || (viewerMode !== 'split' && viewerMode !== 'overlay') || !draggingRef.current) return;
        updateSplitFromClientX(e.clientX, fullscreen);
      }}
      onPointerUp={() => {
        draggingRef.current = false;
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
      }}
      className={`relative mx-auto flex select-none items-center justify-center overflow-hidden rounded-2xl border border-[#DFD9CC] ${
        fullscreen
          ? 'h-full w-full max-w-[1160px]'
          : 'aspect-[4/4.8] max-h-[540px] w-full max-w-[480px]'
      } ${
        !specialOverlayActive && viewerMode === 'result' && templateId === 'memorial-card'
          ? 'bg-[#EFE9DC] p-3'
          : 'bg-white'
      } ${!specialOverlayActive && (viewerMode === 'split' || viewerMode === 'overlay') ? 'cursor-ew-resize touch-none' : ''}`}
    >
      {/* SOURCE OWNER MAP MODE: WHICH ANGLE CONTRIBUTED EACH REGION */}
      {sourceMapActive && sourceMapOverlayDataUrl ? (
        <div
          data-testid="office-source-map-stage"
          className="relative h-full w-full bg-[#F4F0E8]"
        >
          <img
            src={originalDataUrl}
            alt={`Ankeraufnahme für Quellen-Karte (${photoLabel})`}
            referrerPolicy="no-referrer"
            draggable={false}
            className="absolute inset-0 h-full w-full object-contain p-3"
          />
          <img
            src={sourceMapOverlayDataUrl}
            alt={`Quellen-Karte nach Aufnahmewinkel (${photoLabel})`}
            referrerPolicy="no-referrer"
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full object-contain p-3"
          />
          <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-xl bg-[#23221F]/85 px-3 py-1.5 text-[11px] font-medium text-white backdrop-blur-xs">
            {(sourceMapLegend ?? []).map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: item.colorCss }}
                />
                {item.label} ({item.percent} %)
              </span>
            ))}
            {typeof residualGlarePercent === 'number' && residualGlarePercent > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#DC2626]" />
                Rest-Lücke ({residualGlarePercent} %)
              </span>
            )}
          </div>
        </div>
      ) : confidenceActive && confidenceOverlayDataUrl ? (
        <div
          data-testid="office-confidence-stage"
          className="relative h-full w-full bg-[#F4F0E8]"
        >
          <img
            src={originalDataUrl}
            alt={`Originalaufnahme für Prüf-Karte (${photoLabel})`}
            referrerPolicy="no-referrer"
            draggable={false}
            className="absolute inset-0 h-full w-full object-contain p-3"
          />
          <img
            src={confidenceOverlayDataUrl}
            alt={`Prüf-Karte Liniensicherheit (${photoLabel})`}
            referrerPolicy="no-referrer"
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full object-contain p-3"
          />
          <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-xl bg-[#23221F]/85 px-3 py-1.5 text-[11px] font-medium text-white backdrop-blur-xs">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#24A148]" />
              Sicher ({diagnostics ? `${diagnostics.readablePercent} %` : 'klar'}
              {diagnostics ? ` · Kern ${diagnostics.largestCorePercent} %` : ''})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#E0A11B]" />
              Schwach
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#DC2626]" />
              Glanz/Falte ({diagnostics ? `${diagnostics.clippedPercent} %` : '0 %'})
            </span>
          </div>
        </div>
      ) : (
        <>
          {/* MODE 1: SPLIT BEFORE / AFTER */}
          {viewerMode === 'split' && (
            <>
              <div className="absolute inset-0 flex items-center justify-center bg-white">
                <img
                  src={splitResultDataUrl || resultDataUrl}
                  alt={`Aufbereitetes Ergebnis (${photoLabel})`}
                  referrerPolicy="no-referrer"
                  draggable={false}
                  className="h-full w-full object-contain p-3"
                />
                {postMaskActive && postMaskOverlayDataUrl && (
                  <img
                    src={postMaskOverlayDataUrl}
                    alt={`Ausgeblendete Schutzzonen (${photoLabel})`}
                    referrerPolicy="no-referrer"
                    draggable={false}
                    className="pointer-events-none absolute inset-0 h-full w-full object-contain p-3"
                  />
                )}
              </div>

              <div
                className="absolute inset-0 flex items-center justify-center bg-[#F4F0E8]"
                style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
              >
                <img
                  src={originalDataUrl}
                  alt={`Originalaufnahme (${photoLabel})`}
                  referrerPolicy="no-referrer"
                  draggable={false}
                  className="h-full w-full object-contain p-3"
                />
              </div>

              <span className="pointer-events-none absolute top-3 left-3 rounded-md bg-[#23221F]/80 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
                Originalfoto
              </span>
              <span className="pointer-events-none absolute top-3 right-3 rounded-md bg-[#4A6B5D]/90 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
                {templateId === 'ink-handprint' ? 'Tintenabdruck' : 'Freigestellt'}
              </span>

              <div
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#4A6B5D] shadow-sm"
                style={{ left: `${splitPercent}%` }}
              >
                <div className="absolute top-1/2 left-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-[#4A6B5D] text-white shadow-md">
                  <MoveHorizontal className="h-4 w-4" aria-hidden="true" />
                </div>
              </div>
            </>
          )}

          {/* MODE 2: 1:1 RED OVERLAY ALIGNMENT CHECK WITH HORIZONTAL WIPE SLIDER */}
          {viewerMode === 'overlay' && (
            <div className="relative h-full w-full bg-[#F4F0E8]">
              <img
                src={originalDataUrl}
                alt={`Originalaufnahme für Deckungsprüfung (${photoLabel})`}
                referrerPolicy="no-referrer"
                draggable={false}
                className="absolute inset-0 h-full w-full object-contain p-3"
              />
              <div
                className="pointer-events-none absolute inset-0"
                style={{ clipPath: `inset(0 0 0 ${splitPercent}%)` }}
              >
                <img
                  src={redOverlayDataUrl}
                  alt={`Rot eingefärbte freigestellte Linien (${photoLabel})`}
                  referrerPolicy="no-referrer"
                  draggable={false}
                  style={{ opacity: overlayOpacity / 100 }}
                  className="h-full w-full object-contain p-3 transition-opacity duration-75"
                />
              </div>

              <span className="pointer-events-none absolute top-3 left-3 rounded-md bg-[#23221F]/80 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
                Originalfoto
              </span>
              <span className="pointer-events-none absolute top-3 right-3 rounded-md bg-[#9B2C2C]/90 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
                1:1 Linien (Rot)
              </span>

              <div
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#9B2C2C] shadow-sm"
                style={{ left: `${splitPercent}%` }}
              >
                <div className="absolute top-1/2 left-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-[#9B2C2C] text-white shadow-md">
                  <MoveHorizontal className="h-4 w-4" aria-hidden="true" />
                </div>
              </div>
            </div>
          )}

          {/* MODE 3: STANDALONE FINAL RESULT */}
          {viewerMode === 'result' && (
            <div className="relative flex h-full w-full items-center justify-center p-2">
              <img
                src={resultDataUrl}
                alt={`Endergebnis (${photoLabel})`}
                referrerPolicy="no-referrer"
                draggable={false}
                className={`h-full w-full object-contain ${
                  templateId === 'memorial-card' ? 'rounded-lg shadow-md' : 'p-2'
                }`}
              />
              {postMaskActive && postMaskOverlayDataUrl && (
                <>
                  <img
                    src={postMaskOverlayDataUrl}
                    alt={`Ausgeblendete Schutzzonen (${photoLabel})`}
                    referrerPolicy="no-referrer"
                    draggable={false}
                    className="pointer-events-none absolute inset-0 h-full w-full object-contain p-4"
                  />
                  <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-xl bg-[#23221F]/85 px-3 py-1.5 text-[11px] font-medium text-white backdrop-blur-xs">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#D97706]" />
                      Unsichere Zone ausgeblendet
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#DC2626]" />
                      Glanzstelle bereinigt
                    </span>
                  </div>
                </>
              )}
            </div>
          )}

          {viewerMode === '3d' && (
            <Suspense fallback={<span className="text-xs text-[#78746B]">3D wird geladen…</span>}>
              <Fingerprint3DViewer
                imageUrl={printDataUrl || redOverlayDataUrl || splitResultDataUrl || resultDataUrl}
              />
            </Suspense>
          )}
        </>
      )}
    </div>
  );

  const renderSliders = (fullscreen: boolean) => {
    if (specialOverlayActive) return null;
    const idPrefix = fullscreen ? 'fs-' : '';
    if (viewerMode === 'split') {
      return (
        <div
          className={`mx-auto flex items-center gap-3 px-1 ${
            fullscreen ? 'w-full max-w-2xl' : 'max-w-[480px]'
          }`}
        >
          <label
            htmlFor={`${idPrefix}split-position-slider`}
            className="text-xs font-medium text-[#5F5C55] whitespace-nowrap"
          >
            Schieberegler
          </label>
          <input
            id={`${idPrefix}split-position-slider`}
            data-testid={fullscreen ? 'fullscreen-split-slider' : 'split-position-slider'}
            type="range"
            min={4}
            max={96}
            value={splitPercent}
            onChange={(e) => setSplitPercent(Number(e.target.value))}
            aria-label="Vorher-Nachher-Vergleichsposition"
            className="atelier-slider flex-1"
          />
          <span className="w-10 text-right text-xs font-medium text-[#5F5C55] tabular-nums">
            {splitPercent} %
          </span>
        </div>
      );
    }

    if (viewerMode === 'overlay') {
      return (
        <div
          className={`mx-auto rounded-xl border border-[#EAE5DA] bg-[#FAF8F4] px-4 py-2.5 ${
            fullscreen
              ? 'flex w-full max-w-4xl flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-6'
              : 'max-w-[480px] space-y-2.5 py-3'
          }`}
        >
          <div className="flex flex-1 items-center gap-3">
            <label
              htmlFor={`${idPrefix}overlay-split-slider`}
              className="w-24 shrink-0 text-xs font-medium text-[#23221F] whitespace-nowrap"
            >
              Schieberegler
            </label>
            <input
              id={`${idPrefix}overlay-split-slider`}
              data-testid={fullscreen ? 'fullscreen-overlay-split-slider' : 'overlay-split-slider'}
              type="range"
              min={0}
              max={100}
              value={splitPercent}
              onChange={(e) => setSplitPercent(Number(e.target.value))}
              aria-label="Schieberegler für 1:1 Deckungsprüfung"
              className="atelier-slider flex-1"
            />
            <span className="w-10 text-right text-xs font-semibold text-[#9B2C2C] tabular-nums">
              {splitPercent} %
            </span>
          </div>
          <div className="flex flex-1 items-center gap-3">
            <label
              htmlFor={`${idPrefix}overlay-opacity-slider`}
              className="w-24 shrink-0 text-xs font-medium text-[#5F5C55] whitespace-nowrap"
            >
              Deckkraft (Rot)
            </label>
            <input
              id={`${idPrefix}overlay-opacity-slider`}
              data-testid={fullscreen ? 'fullscreen-overlay-opacity-slider' : 'overlay-opacity-slider'}
              type="range"
              min={10}
              max={100}
              value={overlayOpacity}
              onChange={(e) => setOverlayOpacity(Number(e.target.value))}
              aria-label="Deckkraft der roten Überlagerung in Prozent"
              className="atelier-slider flex-1"
            />
            <span className="w-10 text-right text-xs font-medium text-[#5F5C55] tabular-nums">
              {overlayOpacity} %
            </span>
          </div>
        </div>
      );
    }

    return null;
  };

  return (
    <div className="space-y-4">
      {/* Mode switcher + Prüf-Karte + Fullscreen trigger */}
      <div className="flex flex-col items-center gap-2">
        <div className="flex flex-wrap items-center justify-center gap-2">
          {renderModeTabs(false)}
          {confidenceOverlayDataUrl && onToggleConfidenceMap && (
            <button
              type="button"
              data-testid="office-confidence-toggle"
              aria-pressed={confidenceActive}
              onClick={onToggleConfidenceMap}
              title="Liniensicherheit und Spiegelungen direkt auf dem Originalfoto prüfen"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                confidenceActive
                  ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E] shadow-xs'
                  : 'border-[#D8D1C3] bg-white text-[#2E5040] hover:bg-[#EDF3F0]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Prüf-Karte</span>
            </button>
          )}
          {sourceMapOverlayDataUrl && onToggleSourceMap && (
            <button
              type="button"
              data-testid="office-source-map-toggle"
              aria-pressed={sourceMapActive}
              onClick={onToggleSourceMap}
              title="Zeigt farbig, welcher Aufnahmewinkel der Härtefall-Serie welchen Bereich geliefert hat"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                sourceMapActive
                  ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E] shadow-xs'
                  : 'border-[#D8D1C3] bg-white text-[#2E5040] hover:bg-[#EDF3F0]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Quellen-Karte</span>
            </button>
          )}
          {postMaskAvailable && onTogglePostMaskOverlay && !specialOverlayActive && (
            <button
              type="button"
              data-testid="office-postmask-overlay-toggle"
              aria-pressed={postMaskActive}
              onClick={onTogglePostMaskOverlay}
              title="Zeigt an, welche unsicheren oder glänzenden Stellen im KI-Tintenabdruck zum Echtheitsschutz weiß gelassen wurden"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                postMaskActive
                  ? 'border-[#B45309] bg-[#FDF7F0] text-[#6B3E17] shadow-xs'
                  : 'border-[#D8D1C3] bg-white text-[#5F5C55] hover:bg-[#FAF8F4]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Schutz-Maske</span>
            </button>
          )}
          <button
            type="button"
            data-testid="compare-fullscreen-btn"
            onClick={() => setIsFullscreen(true)}
            title="Prüfansicht im Vollbild öffnen"
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#D8D1C3] bg-white px-3 py-2 text-xs font-medium text-[#2E5040] transition-colors hover:bg-[#EDF3F0] whitespace-nowrap"
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Vollbild</span>
          </button>
        </div>

        <p className="text-center text-xs text-[#78746B]">
          {sourceMapActive
            ? 'Farbkarte zeigt pro Bereich, welcher Aufnahmewinkel die klarsten Hautlinien geliefert hat (Rot = Rest-Lücke)'
            : confidenceActive
              ? 'Grün = sicher erkannte Hautlinien · Gelb = schwach · Rot = Spiegelung oder Falte ohne echte Linien'
              : viewerMode === '3d'
                ? 'Ziehen dreht, Mausrad oder zwei Finger zoomen, Umschalt + Ziehen rollt'
                : viewerMode === 'split'
                ? 'Regler ziehen, um Original und Freistellung zu vergleichen'
                : viewerMode === 'overlay'
                  ? 'Schieberegler ziehen, um Originalfoto und 1:1 rote Linien direkt zu vergleichen'
                  : isTransparentPreview
                    ? 'Saubere Vorschau auf Weiß – die Export-PNG wird vollständig transparent gespeichert'
                    : templateId === 'ink-handprint'
                      ? 'Realistischer Tintenabdruck auf neutralem Papier – wie klassisch per Hand abgenommen'
                      : templateId === 'memorial-card'
                        ? 'Druckfertige Ansicht der edlen Erinnerungskarte'
                        : 'Fertige Druck- und Übergabeansicht'}
        </p>
      </div>

      {/* Inline stage */}
      {renderStage(false)}

      {/* Inline sliders */}
      {renderSliders(false)}

      {/* Optional Fullscreen Inspection Modal (with live mode tabs & Schieberegler) */}
      {isFullscreen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Vollbild-Echtheitsprüfung – ${photoLabel}`}
          data-testid="compare-fullscreen-modal"
          className="fixed inset-0 z-50 flex flex-col bg-[#F7F5F0] p-4 sm:p-5"
        >
          {/* Top Fullscreen Bar */}
          <div className="mx-auto flex w-full max-w-[1280px] shrink-0 flex-wrap items-center justify-between gap-3 pb-3">
            <div className="flex items-center gap-2.5">
              <span className="text-sm font-semibold text-[#23221F]">
                Vollbild-Prüfung · {photoLabel}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {renderModeTabs(true)}
              {confidenceOverlayDataUrl && onToggleConfidenceMap && (
                <button
                  type="button"
                  aria-pressed={confidenceActive}
                  onClick={onToggleConfidenceMap}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    confidenceActive
                      ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                      : 'border-[#D8D1C3] bg-white text-[#2E5040] hover:bg-[#EDF3F0]'
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Prüf-Karte</span>
                </button>
              )}
              {sourceMapOverlayDataUrl && onToggleSourceMap && (
                <button
                  type="button"
                  aria-pressed={sourceMapActive}
                  onClick={onToggleSourceMap}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    sourceMapActive
                      ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                      : 'border-[#D8D1C3] bg-white text-[#2E5040] hover:bg-[#EDF3F0]'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Quellen-Karte</span>
                </button>
              )}
              {postMaskAvailable && onTogglePostMaskOverlay && !specialOverlayActive && (
                <button
                  type="button"
                  aria-pressed={postMaskActive}
                  onClick={onTogglePostMaskOverlay}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    postMaskActive
                      ? 'border-[#B45309] bg-[#FDF7F0] text-[#6B3E17]'
                      : 'border-[#D8D1C3] bg-white text-[#5F5C55] hover:bg-[#FAF8F4]'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Schutz-Maske</span>
                </button>
              )}
            </div>

            <button
              type="button"
              data-testid="compare-fullscreen-close-btn"
              onClick={() => setIsFullscreen(false)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#D8D1C3] bg-white px-3.5 py-2 text-xs font-semibold text-[#23221F] transition-colors hover:bg-[#EFEBE2] whitespace-nowrap"
            >
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Vollbild schließen</span>
              <X className="ml-0.5 h-3.5 w-3.5 text-[#78746B]" aria-hidden="true" />
            </button>
          </div>

          {/* Maximized Stage */}
          <div className="min-h-0 flex-1 py-1">{renderStage(true)}</div>

          {/* Bottom Fullscreen Sliders */}
          <div className="mx-auto w-full max-w-[1280px] shrink-0 pt-3">
            {renderSliders(true)}
          </div>
        </div>
      )}
    </div>
  );
}
