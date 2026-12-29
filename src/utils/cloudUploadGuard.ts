import type { FieldCase } from '../field/types';

/**
 * Pure, DOM-free Cloud Upload Guard Helpers
 * ---------------------------------------------------------------------------
 * Prevents Firestore mobile/WebView sends from hanging indefinitely on
 * "Wird ans Büro gesendet…", validates outgoing data URLs & required fields,
 * extracts concise diagnostic tags from Firestore errors, and guarantees
 * interrupted uploads never stay permanently stuck in IndexedDB as `'syncing'`.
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

/**
 * Checks whether a stored image URL is a genuine uploadable `data:image/...` payload
 * (and NOT an unresolved `capfs://` native path or empty string).
 */
export function isUsableCloudImageDataUrl(url: string | undefined | null): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  return trimmed.length >= 20 && /^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed);
}

/**
 * Selects the best uploadable Data URL for a capture (preferring full-res original,
 * gracefully falling back to contrastPreview if original is an unresolved native ref).
 */
export function selectUploadableCaptureDataUrl(cap: {
  originalDataUrl?: string | null;
  contrastPreviewDataUrl?: string | null;
}): string | null {
  if (isUsableCloudImageDataUrl(cap.originalDataUrl)) {
    return cap.originalDataUrl!.trim();
  }
  if (isUsableCloudImageDataUrl(cap.contrastPreviewDataUrl)) {
    return cap.contrastPreviewDataUrl!.trim();
  }
  return null;
}

/**
 * Extracts a short, human-readable diagnostic tag (code + step/collection) from a raw
 * Firebase error, CloudUploadTimeoutError, or handleFirestoreError JSON payload so
 * real-device issues can be identified immediately without dumping raw JSON.
 */
export function extractCloudErrorDiagnostic(err: unknown): string | null {
  if (err instanceof CloudUploadTimeoutError) {
    return `Zeitüberschreitung · ${err.step}`;
  }

  if (
    err &&
    typeof err === 'object' &&
    'firestoreStatus' in err &&
    typeof (err as { firestoreStatus?: unknown }).firestoreStatus === 'string'
  ) {
    const restErr = err as {
      httpStatus?: number;
      firestoreStatus: string;
      operation?: string;
      path?: string;
      message?: string;
    };
    const pathTail = restErr.path
      ? restErr.path.split('/').filter(Boolean).slice(-2).join('/')
      : '';
    const codeTag =
      typeof restErr.httpStatus === 'number' && restErr.httpStatus > 0
        ? `${restErr.firestoreStatus} (${restErr.httpStatus})`
        : restErr.firestoreStatus;
    return [restErr.operation, pathTail, codeTag].filter(Boolean).join(' · ') || null;
  }

  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (!raw.trim()) return null;

  try {
    const parsed = JSON.parse(raw) as {
      error?: string;
      operationType?: string;
      path?: string | null;
    };
    if (parsed && typeof parsed.error === 'string') {
      const inner = parsed.error;
      const op = parsed.operationType ? parsed.operationType.toUpperCase() : '';
      const pathTail = parsed.path
        ? parsed.path.split('/').filter(Boolean).slice(-2).join('/')
        : '';
      const shortErr = inner
        .replace(/^FirebaseError:\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      return [op, pathTail, shortErr].filter(Boolean).join(' · ');
    }
  } catch {
    // Not JSON — inspect plain error string below
  }

  const cleaned = raw
    .replace(/^FirebaseError:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  return cleaned || null;
}
