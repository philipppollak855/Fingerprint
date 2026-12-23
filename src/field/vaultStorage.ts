import type { FieldCase, FieldSettings } from './types';
import { DEFAULT_FIELD_SETTINGS } from './types';
import { generateRealisticFingerprintPhoto } from '../utils/fingerprintGenerator';
import { createContrastPreviewDataUrl } from './cameraProcessor';

const DB_NAME = 'AbdruckMobilTresorDB';
const DB_VERSION = 1;
const STORE_KV = 'vault_kv';
const KEY_CASES = 'field_cases_v1';
const KEY_SETTINGS = 'field_settings_v1';
const LS_SETTINGS_KEY = 'abdruckmobil_settings_v1';

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB nicht verfügbar'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openVaultDb();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const req = tx.objectStore(STORE_KV).put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Graceful no-op in restricted browser contexts
  }
}

export async function loadVaultCases(): Promise<FieldCase[] | null> {
  return idbGet<FieldCase[]>(KEY_CASES);
}

export async function saveVaultCases(cases: FieldCase[]): Promise<void> {
  await idbSet(KEY_CASES, cases);
}

export async function loadFieldSettings(): Promise<FieldSettings> {
  const fromDb = await idbGet<FieldSettings>(KEY_SETTINGS);
  if (fromDb) return { ...DEFAULT_FIELD_SETTINGS, ...fromDb };
  try {
    const raw = localStorage.getItem(LS_SETTINGS_KEY);
    if (raw) return { ...DEFAULT_FIELD_SETTINGS, ...(JSON.parse(raw) as Partial<FieldSettings>) };
  } catch {
    // ignore
  }
  return { ...DEFAULT_FIELD_SETTINGS };
}

export async function saveFieldSettings(settings: FieldSettings): Promise<void> {
  await idbSet(KEY_SETTINGS, settings);
  try {
    localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
}

/**
 * Seeds two realistic field cases on first launch so the gallery, detail view,
 * office sync, and ZIP export can be experienced immediately.
 */
export async function createSeedFieldCases(): Promise<FieldCase[]> {
  const gruberOrig1 = generateRealisticFingerprintPhoto({
    pattern: 'whorl',
    seed: 14,
    width: 640,
    height: 820,
    tint: 'skin-macro',
  });
  const gruberOrig2 = generateRealisticFingerprintPhoto({
    pattern: 'loop-right',
    seed: 29,
    width: 640,
    height: 820,
    tint: 'warm-paper',
  });
  const steinerOrig1 = generateRealisticFingerprintPhoto({
    pattern: 'loop-left',
    seed: 61,
    width: 640,
    height: 820,
    tint: 'ink-pad',
  });

  const [p1, p2, p3] = await Promise.all([
    createContrastPreviewDataUrl(gruberOrig1),
    createContrastPreviewDataUrl(gruberOrig2),
    createContrastPreviewDataUrl(steinerOrig1),
  ]);

  return [
    {
      caseId: 'FA-2026-101',
      lastName: 'Gruber',
      firstName: 'Johann',
      createdAt: '2026-12-23T08:15:00.000Z',
      status: 'completed',
      syncStatus: 'local_saved',
      captures: [
        {
          captureId: 'cap-101-1',
          originalDataUrl: gruberOrig1,
          contrastPreviewDataUrl: p1.previewDataUrl,
          fingerType: 'Daumen',
          fingerSide: 'Rechts',
          fingerLabel: 'Daumen rechts',
          qualityScore: 91,
          qualityLabel: 'Sehr klare Linien erkannt',
          capturedAt: '2026-12-23T08:16:00.000Z',
          width: p1.width,
          height: p1.height,
        },
        {
          captureId: 'cap-101-2',
          originalDataUrl: gruberOrig2,
          contrastPreviewDataUrl: p2.previewDataUrl,
          fingerType: 'Zeigefinger',
          fingerSide: 'Rechts',
          fingerLabel: 'Zeigefinger rechts',
          qualityScore: 84,
          qualityLabel: 'Sehr klare Linien erkannt',
          capturedAt: '2026-12-23T08:17:30.000Z',
          width: p2.width,
          height: p2.height,
        },
      ],
    },
    {
      caseId: 'FA-2026-100',
      lastName: 'Steiner',
      firstName: 'Franz',
      createdAt: '2026-12-22T14:40:00.000Z',
      status: 'completed',
      syncStatus: 'synced',
      syncedAt: '2026-12-22T14:42:00.000Z',
      captures: [
        {
          captureId: 'cap-100-1',
          originalDataUrl: steinerOrig1,
          contrastPreviewDataUrl: p3.previewDataUrl,
          fingerType: 'Daumen',
          fingerSide: 'Links',
          fingerLabel: 'Daumen links',
          qualityScore: 88,
          qualityLabel: 'Sehr klare Linien erkannt',
          capturedAt: '2026-12-22T14:41:00.000Z',
          width: p3.width,
          height: p3.height,
        },
      ],
    },
  ];
}
