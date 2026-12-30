import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { subscribeFusionProgress } from '../utils/fusionClient';
import type { FusionProgress } from '../utils/multiViewFusion';

export default function FusionProgressBar() {
  const [progress, setProgress] = useState<FusionProgress | null>(null);
  useEffect(() => subscribeFusionProgress(setProgress), []);
  if (!progress) return null;

  const percent = Math.round(((progress.currentFrame + 0.5) / (progress.totalFrames + 1)) * 100);
  return (
    <div
      role="status"
      data-testid="fusion-progress"
      className="pointer-events-none fixed inset-x-3 bottom-4 z-[100] mx-auto max-w-sm rounded-2xl bg-[#151A17]/95 p-3 text-white shadow-xl"
    >
      <p className="flex items-center gap-2 text-xs font-semibold">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
        {progress.label}
      </p>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/15">
        <div
          className="h-full animate-pulse rounded-full bg-[#4ADE80] transition-all duration-300"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
