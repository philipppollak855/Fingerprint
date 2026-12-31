import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { PointPair } from '../types';

type Point = [number, number];
type Side = 'anchor' | 'moving';

interface Props {
  anchorSrc: string;
  movingSrc: string;
  onCancel: () => void;
  onConfirm: (anchorPoints: PointPair, movingPoints: PointPair) => void;
}

/** Click order: each spot is marked on the anchor and right after on the other shot */
const STEPS: { side: Side; pin: number }[] = [
  { side: 'anchor', pin: 1 },
  { side: 'moving', pin: 1 },
  { side: 'anchor', pin: 2 },
  { side: 'moving', pin: 2 },
];
const SIDE_LABELS: Record<Side, string> = { anchor: 'Ankerbild', moving: 'Ausgeschlossenes Bild' };
const PIN_COLORS = ['bg-emerald-500', 'bg-amber-500'];
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
/** Pointer travel in px from which a press moves the picture instead of setting a point */
const DRAG_THRESHOLD = 5;

function PointImage({
  side,
  src,
  points,
  activePin,
  onPick,
}: {
  side: Side;
  src: string;
  points: (Point | undefined)[];
  /** Pin expected on this side next, if it is this side's turn */
  activePin: number | null;
  onPick: (point: Point) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  /** Zoom factor and offset of the picture's centre from the viewport's centre in px */
  const [view, setView] = useState({ zoom: MIN_ZOOM, x: 0, y: 0 });
  const [ratio, setRatio] = useState(0);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const fit = useRef({ width: 0, height: 0 });
  const drag = useRef<{ x: number; y: number; fromX: number; fromY: number; moved: boolean } | null>(
    null,
  );
  const width = ratio ? Math.min(box.width, box.height * ratio) : 0;
  fit.current = { width, height: ratio ? width / ratio : 0 };

  /** Keeps part of the picture in sight */
  const place = (zoom: number, x: number, y: number) => {
    const maxX = (fit.current.width * zoom) / 2;
    const maxY = (fit.current.height * zoom) / 2;
    return {
      zoom,
      x: Math.min(maxX, Math.max(-maxX, x)),
      y: Math.min(maxY, Math.max(-maxY, y)),
    };
  };

  /** The picture spot under the given screen position (default: centre) stays where it is */
  const zoomBy = (factor: number, clientX?: number, clientY?: number) => {
    const rect = viewport.current!.getBoundingClientRect();
    const atX = clientX === undefined ? 0 : clientX - rect.left - rect.width / 2;
    const atY = clientY === undefined ? 0 : clientY - rect.top - rect.height / 2;
    setView((v) => {
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
      const scale = zoom / v.zoom;
      return place(zoom, atX - (atX - v.x) * scale, atY - (atY - v.y) * scale);
    });
  };
  const resetView = () => setView({ zoom: MIN_ZOOM, x: 0, y: 0 });

  useEffect(() => {
    const element = viewport.current!;
    const measure = () => setBox({ width: element.offsetWidth, height: element.offsetHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // React's wheel listener is passive and could not stop the page from scrolling
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.25 : 0.8, e.clientX, e.clientY);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener('wheel', wheel);
    };
  }, []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      fromX: view.x,
      fromY: view.y,
      moved: false,
    };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!start.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    start.moved = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    setView((v) => place(v.zoom, start.fromX + dx, start.fromY + dy));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    drag.current = null;
    if (!start || start.moved || activePin === null) return;
    const rect = image.current!.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) onPick([x, y]);
  };

  const zoomButton = 'rounded-md border border-[#DFD9CC] px-2 py-0.5 text-xs font-semibold';
  return (
    <figure data-testid={`two-point-${side}`} className="flex min-h-0 min-w-0 flex-col gap-1.5">
      <figcaption className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-semibold text-[#23221F]">{SIDE_LABELS[side]}</span>
        <span className="flex items-center gap-1">
          <button type="button" aria-label="Verkleinern" className={zoomButton} onClick={() => zoomBy(0.66)}>
            −
          </button>
          <button type="button" className={zoomButton} onClick={resetView}>
            100%
          </button>
          <button type="button" aria-label="Vergrößern" className={zoomButton} onClick={() => zoomBy(1.5)}>
            +
          </button>
          <span className="w-10 text-right text-[10px] text-[#6E6A61]">{Math.round(view.zoom * 100)}%</span>
        </span>
      </figcaption>
      <div
        ref={viewport}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
        className={`relative min-h-0 flex-1 touch-none overflow-hidden rounded-lg bg-[#23221F] ring-2 ${
          activePin === null ? 'ring-transparent' : 'cursor-crosshair ring-[#4A6B5D]'
        }`}
      >
        <div
          className="absolute left-1/2 top-1/2"
          style={{
            width: width * view.zoom || '100%',
            transform: `translate(calc(-50% + ${view.x}px), calc(-50% + ${view.y}px))`,
          }}
        >
          <img
            ref={image}
            src={src}
            alt={SIDE_LABELS[side]}
            draggable={false}
            onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
            className="block w-full select-none"
          />
          {points.map(
            (point, i) =>
              point && (
                <span
                  key={i}
                  data-testid={`two-point-pin-${side}-${i + 1}`}
                  className="pointer-events-none absolute"
                  style={{ left: `${point[0] * 100}%`, top: `${point[1] * 100}%` }}
                >
                  {/* The ring marks the exact spot; the number sits beside it so ridges stay visible */}
                  <span className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_black]" />
                  <span
                    className={`absolute bottom-2 left-2 flex h-5 w-5 items-center justify-center rounded-full border border-white text-[11px] font-bold text-black ${PIN_COLORS[i]}`}
                  >
                    {i + 1}
                  </span>
                </span>
              ),
          )}
        </div>
      </div>
    </figure>
  );
}

/** Lets staff mark the same two spots on the anchor and on a rejected shot */
export default function TwoPointAlignModal({ anchorSrc, movingSrc, onCancel, onConfirm }: Props) {
  const [clicks, setClicks] = useState<Point[]>([]);
  const step = STEPS[clicks.length];
  const pick = (point: Point) => setClicks((done) => [...done, point].slice(0, STEPS.length));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
      if (e.key === 'Backspace') setClicks((done) => done.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const button = 'rounded-lg border border-[#DFD9CC] px-3 py-1.5 text-xs font-semibold disabled:opacity-40';
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="2 Punkte setzen"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3"
    >
      <div className="flex h-full w-full max-w-[1600px] flex-col gap-2 rounded-xl bg-white p-3">
        <div
          data-testid="two-point-step"
          aria-live="polite"
          className="flex items-center gap-2 rounded-lg bg-[#F0F5F2] px-3 py-2 text-sm font-semibold text-[#1E3A2E]"
        >
          {step ? (
            <>
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-black ${PIN_COLORS[step.pin - 1]}`}
              >
                {step.pin}
              </span>
              Schritt {clicks.length + 1} von 4: Punkt {step.pin} im Bild „{SIDE_LABELS[step.side]}“
              anklicken
              {step.side === 'moving' && ' (dieselbe Stelle wie links)'}
            </>
          ) : (
            'Alle Punkte gesetzt – jetzt ausrichten.'
          )}
        </div>
        <p className="text-[11px] text-[#6E6A61]">
          Gabelungen oder Linienenden wählen, Punkt 1 und 2 möglichst weit auseinander. Mausrad:
          Zoom · Ziehen: Bild verschieben · Rücktaste: letzten Punkt zurücknehmen
        </p>
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">
          {(['anchor', 'moving'] as const).map((side) => (
            <PointImage
              key={side}
              side={side}
              src={side === 'anchor' ? anchorSrc : movingSrc}
              points={side === 'anchor' ? [clicks[0], clicks[2]] : [clicks[1], clicks[3]]}
              activePin={step?.side === side ? step.pin : null}
              onPick={pick}
            />
          ))}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={clicks.length === 0}
            onClick={() => setClicks((done) => done.slice(0, -1))}
            className={button}
          >
            Letzten Punkt zurück
          </button>
          <button
            type="button"
            disabled={clicks.length === 0}
            onClick={() => setClicks([])}
            className={button}
          >
            Zurücksetzen
          </button>
          <button type="button" onClick={onCancel} className={button}>
            Abbrechen
          </button>
          <button
            type="button"
            disabled={step !== undefined}
            onClick={() => onConfirm([clicks[0], clicks[2]], [clicks[1], clicks[3]])}
            className="rounded-lg bg-[#1E3A2E] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
          >
            Ausrichten &amp; Fusionieren
          </button>
        </div>
      </div>
    </div>
  );
}
