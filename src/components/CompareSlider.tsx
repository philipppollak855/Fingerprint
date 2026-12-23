import { useCallback, useRef, useState } from 'react';
import { Eye, Layers, MoveHorizontal, SlidersHorizontal } from 'lucide-react';
import type { StyleTemplateId, ViewerMode } from '../types';

interface CompareSliderProps {
  originalDataUrl: string;
  resultDataUrl: string;
  /** Optional 1:1 pixel-aligned result image for split slider (e.g. when resultDataUrl is a framed card) */
  splitResultDataUrl?: string;
  redOverlayDataUrl: string;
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
  templateId,
  viewerMode,
  onViewerModeChange,
  photoLabel,
}: CompareSliderProps) {
  const [splitPercent, setSplitPercent] = useState(50);
  const [overlayOpacity, setOverlayOpacity] = useState(65);
  const stageRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPercent(Math.max(4, Math.min(96, Math.round(pct))));
  }, []);

  const isTransparentPreview = templateId === 'engraving-transparent';

  return (
    <div className="space-y-4">
      {/* Mode switcher */}
      <div className="flex flex-col items-center gap-2">
        <div
          role="tablist"
          aria-label="Ansichtsmodus für Echtheitsprüfung"
          className="inline-flex flex-wrap justify-center rounded-xl bg-[#F1EDE4] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewerMode === 'split'}
            onClick={() => onViewerModeChange('split')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-all whitespace-nowrap ${
              viewerMode === 'split'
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
            aria-selected={viewerMode === 'overlay'}
            onClick={() => onViewerModeChange('overlay')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-all whitespace-nowrap ${
              viewerMode === 'overlay'
                ? 'bg-white text-[#23221F] shadow-xs'
                : 'text-[#625E56] hover:text-[#23221F]'
            }`}
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Deckungs-Prüfung</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={viewerMode === 'result'}
            onClick={() => onViewerModeChange('result')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-all whitespace-nowrap ${
              viewerMode === 'result'
                ? 'bg-white text-[#23221F] shadow-xs'
                : 'text-[#625E56] hover:text-[#23221F]'
            }`}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Endergebnis</span>
          </button>
        </div>

        <p className="text-center text-xs text-[#78746B]">
          {viewerMode === 'split' && 'Regler ziehen, um Original und Freistellung zu vergleichen'}
          {viewerMode === 'overlay' &&
            'Schieberegler ziehen, um Originalfoto und 1:1 rote Linien direkt zu vergleichen'}
          {viewerMode === 'result' &&
            (isTransparentPreview
              ? 'Saubere Vorschau auf Weiß – die Export-PNG wird vollständig transparent gespeichert'
              : templateId === 'memorial-card'
                ? 'Druckfertige Ansicht der edlen Erinnerungskarte'
                : 'Fertige Druck- und Übergabeansicht')}
        </p>
      </div>

      {/* Main visual stage — always clean solid white/alabaster, never distracting checkerboards */}
      <div
        ref={stageRef}
        data-testid="compare-viewer-stage"
        onPointerDown={(e) => {
          if (viewerMode !== 'split' && viewerMode !== 'overlay') return;
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateSplitFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if ((viewerMode !== 'split' && viewerMode !== 'overlay') || !draggingRef.current) return;
          updateSplitFromClientX(e.clientX);
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
        className={`relative mx-auto flex aspect-[4/4.8] max-h-[540px] w-full max-w-[480px] select-none items-center justify-center overflow-hidden rounded-2xl border border-[#DFD9CC] ${
          viewerMode === 'result' && templateId === 'memorial-card'
            ? 'bg-[#EFE9DC] p-3'
            : 'bg-white'
        } ${viewerMode === 'split' || viewerMode === 'overlay' ? 'cursor-ew-resize touch-none' : ''}`}
      >
        {/* MODE 1: SPLIT BEFORE / AFTER */}
        {viewerMode === 'split' && (
          <>
            {/* Background layer: processed result on pure white (zero checkerboards) */}
            <div className="absolute inset-0 flex items-center justify-center bg-white">
              <img
                src={splitResultDataUrl || resultDataUrl}
                alt={`Aufbereitetes Ergebnis (${photoLabel})`}
                referrerPolicy="no-referrer"
                draggable={false}
                className="h-full w-full object-contain p-3"
              />
            </div>

            {/* Clipped foreground layer: original photo */}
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

            {/* Corner labels */}
            <span className="pointer-events-none absolute top-3 left-3 rounded-md bg-[#23221F]/80 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
              Originalfoto
            </span>
            <span className="pointer-events-none absolute top-3 right-3 rounded-md bg-[#4A6B5D]/90 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
              Freigestellt
            </span>

            {/* Vertical divider line + handle */}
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

            {/* Corner labels */}
            <span className="pointer-events-none absolute top-3 left-3 rounded-md bg-[#23221F]/80 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
              Originalfoto
            </span>
            <span className="pointer-events-none absolute top-3 right-3 rounded-md bg-[#9B2C2C]/90 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
              1:1 Linien (Rot)
            </span>

            {/* Vertical divider line + drag handle */}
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
          <div className="flex h-full w-full items-center justify-center p-2">
            <img
              src={resultDataUrl}
              alt={`Endergebnis (${photoLabel})`}
              referrerPolicy="no-referrer"
              draggable={false}
              className={`h-full w-full object-contain ${
                templateId === 'memorial-card'
                  ? 'rounded-lg shadow-md'
                  : 'p-2'
              }`}
            />
          </div>
        )}
      </div>

      {/* Contextual control slider beneath stage */}
      {viewerMode === 'split' && (
        <div className="mx-auto flex max-w-[480px] items-center gap-3 px-1">
          <label
            htmlFor="split-position-slider"
            className="text-xs font-medium text-[#5F5C55] whitespace-nowrap"
          >
            Schieberegler
          </label>
          <input
            id="split-position-slider"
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
      )}

      {viewerMode === 'overlay' && (
        <div className="mx-auto max-w-[480px] space-y-2.5 rounded-xl border border-[#EAE5DA] bg-[#FAF8F4] px-4 py-3">
          <div className="flex items-center gap-3">
            <label
              htmlFor="overlay-split-slider"
              className="w-28 text-xs font-medium text-[#23221F] whitespace-nowrap"
            >
              Schieberegler
            </label>
            <input
              id="overlay-split-slider"
              data-testid="overlay-split-slider"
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
          <div className="flex items-center gap-3">
            <label
              htmlFor="overlay-opacity-slider"
              className="w-28 text-xs font-medium text-[#5F5C55] whitespace-nowrap"
            >
              Deckkraft (Rot)
            </label>
            <input
              id="overlay-opacity-slider"
              data-testid="overlay-opacity-slider"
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
      )}
    </div>
  );
}
