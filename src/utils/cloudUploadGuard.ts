import type { FieldCase } from '../field/types';

/**
 * Pure, DOM-free Cloud Upload Guard Helpers
 * ---------------------------------------------------------------------------
 * Prevents Firestore mobile/WebView sends from hanging indefinitely on
 * "Wird ans Büro gesendet…" and guarantees interrupted uploads never stay
 * permanently stuck in IndexedDB as `syncStatus: 'syncing'`.
 */

export class CloudUploadTimeoutError extends Error {
  readonly code = 'timeout';
  readonly step: string;

  constructor(step: string, timeoutMs: number) {
    super(`Cloud-Upload Zeitüberschreitung (${step}, ${Math.round(timeoutMs / 1000)}s)`);
    this.name = 'CloudUploadTimeoutError';
    this.step = step;
  }
}

/**
 * Races an async operation against a hard deadline, always cleaning up its timer.
 */
export async function withUploadTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  stepLabel: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new CloudUploadTimeoutError(stepLabel, timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Resets any stale `syncStatus: 'syncing'` entries loaded from local storage
 * back to `'local_saved'` so an app restart or interrupted upload never leaves
 * a case permanently frozen on "Wird ans Büro gesendet…".
 */
export function recoverStuckSyncingCases(cases: FieldCase[]): FieldCase[] {
  let changed = false;
  const next = cases.map((item) => {
    if (item.syncStatus !== 'syncing') return item;
    changed = true;
    return {
      ...item,
      syncStatus: 'local_saved' as const,
    };
  });
  return changed ? next : cases;
}

/**
 * Prepares cases before persisting to IndexedDB: transient `'syncing'` status is
 * never written to disk (stored as `'local_saved'` until `'synced'` completes).
 */
export function stripTransientSyncingForStorage(cases: FieldCase[]): FieldCase[] {
  return recoverStuckSyncingCases(cases);
}

/**
 * Computes smooth monotonic upload progress percent in [25..95] across individual photos.
 */
export function computePhotoUploadProgress(completedPhotos: number, totalPhotos: number): number {
  const safeTotal = Math.max(1, totalPhotos);
  const clampedDone = Math.max(0, Math.min(safeTotal, completedPhotos));
  return Math.round(25 + (clampedDone / safeTotal) * 68);
}
