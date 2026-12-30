import {
  fuseFingerprintSeries,
  type FusedSeriesResult,
  type FuseSeriesOptions,
  type FusionInputFrame,
  type FusionProgress,
} from './multiViewFusion';

export type FusionWorkerMessage =
  | { type: 'progress'; progress: FusionProgress }
  | { type: 'done'; result: FusedSeriesResult }
  | { type: 'error'; message: string };

type Listener = (progress: FusionProgress | null) => void;
const listeners = new Set<Listener>();
const running = new Map<symbol, FusionProgress>();

/** Reports the latest running fusion, null once all are done */
export function subscribeFusionProgress(listener: Listener): () => void {
  listeners.add(listener);
  listener([...running.values()].pop() ?? null);
  return () => listeners.delete(listener);
}

const publish = () => {
  const latest = [...running.values()].pop() ?? null;
  listeners.forEach((listener) => listener(latest));
};

function runInWorker(
  frames: FusionInputFrame[],
  options: FuseSeriesOptions,
  onProgress: (progress: FusionProgress) => void,
): Promise<FusedSeriesResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./fusionWorker.ts', import.meta.url), { type: 'module' });
    const finish = (settle: () => void) => {
      worker.terminate();
      settle();
    };
    worker.onmessage = ({ data }: MessageEvent<FusionWorkerMessage>) => {
      if (data.type === 'progress') onProgress(data.progress);
      else if (data.type === 'done') finish(() => resolve(data.result));
      else finish(() => reject(new Error(data.message)));
    };
    worker.onerror = (event) => finish(() => reject(new Error(event.message)));
    worker.postMessage({ frames, options });
  });
}

/** Runs the fusion off the UI thread; falls back to this thread where workers are unavailable */
export async function fuseSeriesInBackground(
  frames: FusionInputFrame[],
  options: Omit<FuseSeriesOptions, 'aligner' | 'onProgress'>,
): Promise<FusedSeriesResult> {
  const id = Symbol();
  const report = (progress: FusionProgress) => {
    running.set(id, progress);
    publish();
  };
  report({ currentFrame: 0, totalFrames: frames.length, phase: 'prepare', label: 'Bilder werden vorbereitet…' });
  try {
    if (typeof Worker !== 'undefined') {
      try {
        return await runInWorker(frames, options, report);
      } catch (error) {
        console.warn('Fusion-Worker nicht verfügbar, rechne im Hauptthread.', error);
      }
    }
    return fuseFingerprintSeries(frames, { ...options, onProgress: report });
  } finally {
    running.delete(id);
    publish();
  }
}
