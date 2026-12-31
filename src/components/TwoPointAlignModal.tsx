import { useState, type MouseEvent } from 'react';
import type { PointPair } from '../types';

type Point = [number, number];

interface Props {
  anchorSrc: string;
  movingSrc: string;
  onCancel: () => void;
  onConfirm: (anchorPoints: PointPair, movingPoints: PointPair) => void;
}

function PointImage({
  title,
  src,
  points,
  onPick,
}: {
  title: string;
  src: string;
  points: Point[];
  onPick: (point: Point) => void;
}) {
  const pick = (e: MouseEvent<HTMLImageElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    onPick([(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height]);
  };
  return (
    <figure className="flex min-w-0 flex-col items-center gap-1">
      <figcaption className="text-xs font-semibold text-[#23221F]">
        {title} · {points.length}/2
      </figcaption>
      <div className="relative inline-block">
        <img
          src={src}
          alt={title}
          onClick={pick}
          draggable={false}
          className="block max-h-[65vh] max-w-full cursor-crosshair select-none"
        />
        {points.map(([x, y], i) => (
          <span
            key={i}
            className="pointer-events-none absolute flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-[#B3401F]/80 text-[10px] font-bold text-white"
            style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
          >
            {i + 1}
          </span>
        ))}
      </div>
    </figure>
  );
}

/** Lets staff mark the same two spots on the anchor and on a rejected shot */
export default function TwoPointAlignModal({ anchorSrc, movingSrc, onCancel, onConfirm }: Props) {
  const [anchor, setAnchor] = useState<Point[]>([]);
  const [moving, setMoving] = useState<Point[]>([]);
  const complete = anchor.length === 2 && moving.length === 2;
  // A third click starts over
  const add = (points: Point[], point: Point) => (points.length < 2 ? [...points, point] : [point]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="2 Punkte setzen"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <div className="flex max-h-full w-full max-w-5xl flex-col gap-3 overflow-auto rounded-xl bg-white p-4">
        <p className="text-xs text-[#4B6358]">
          Klicken Sie auf beiden Bildern dieselben zwei Stellen in derselben Reihenfolge an, möglichst
          weit auseinander (z. B. Linienende oder Gabelung).
        </p>
        <div className="grid grid-cols-2 gap-3">
          <PointImage
            title="Ankerbild"
            src={anchorSrc}
            points={anchor}
            onPick={(p) => setAnchor((points) => add(points, p))}
          />
          <PointImage
            title="Ausgeschlossenes Bild"
            src={movingSrc}
            points={moving}
            onPick={(p) => setMoving((points) => add(points, p))}
          />
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setAnchor([]);
              setMoving([]);
            }}
            className="rounded-lg border border-[#DFD9CC] px-3 py-1.5 text-xs font-semibold"
          >
            Punkte löschen
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[#DFD9CC] px-3 py-1.5 text-xs font-semibold"
          >
            Abbrechen
          </button>
          <button
            type="button"
            disabled={!complete}
            onClick={() => onConfirm(anchor as PointPair, moving as PointPair)}
            className="rounded-lg bg-[#1E3A2E] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
          >
            Ausrichten &amp; Fusionieren
          </button>
        </div>
      </div>
    </div>
  );
}
