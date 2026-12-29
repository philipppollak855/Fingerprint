import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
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
const NATIVE_REF_PREFIX = 'capfs://';

function isNativeAndroidOrIos(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

function stripDataUrlPrefix(dataUrl: string): { mime: string; base64: string } | null {
  const match = /^data:([^;]+);base64,(.+)$/i.exec((dataUrl || '').trim());
  if (!match) return null;
  return { mime: match[1], base64: match[2] };
}

function safeFileSegment(raw: string): string {
  return (raw || 'item').replace(/[^A-Za-z0-9_-]+/g, '_');
}

const writtenNativePaths = new Set<string>();

/**
 * On native Android/iOS (Capacitor), stores unmodified full-resolution fingerprint photos
 * inside the app's private Directory.Data folder (invisible to the public photo gallery and
 * protected from WebView IndexedDB cache cleanup).
 */
async function offloadOriginalsToNativeFs(cases: FieldCase[]): Promise<FieldCase[]> {
  if (!isNativeAndroidOrIos()) return cases;

  const storedCases: FieldCase[] = [];
  for (const fieldCase of cases) {
    const storedCaptures = [];
    for (const cap of fieldCase.captures) {
      if (cap.originalDataUrl.startsWith(NATIVE_REF_PREFIX)) {
        storedCaptures.push(cap);
        continue;
      }
      const parsed = stripDataUrlPrefix(cap.originalDataUrl);
      if (!parsed) {
        storedCaptures.push(cap);
        continue;
      }

      const relPath = `tresor/${safeFileSegment(fieldCase.caseId)}/${safeFileSegment(cap.captureId)}.jpg`;
      if (writtenNativePaths.has(relPath)) {
        storedCaptures.push({
          ...cap,
          originalDataUrl: `${NATIVE_REF_PREFIX}${parsed.mime}|${relPath}`,
        });
        continue;
      }
      try {
        await Filesystem.writeFile({
          path: relPath,
          data: parsed.base64,
          directory: Directory.Data,
          recursive: true,
        });
        writtenNativePaths.add(relPath);
        storedCaptures.push({
          ...cap,
          originalDataUrl: `${NATIVE_REF_PREFIX}${parsed.mime}|${relPath}`,
        });
      } catch {
        // Fallback to storing Data URL directly in IndexedDB if native write fails
        storedCaptures.push(cap);
      }
    }
    storedCases.push({ ...fieldCase, captures: storedCaptures });
  }
  return storedCases;
}

async function hydrateOriginalsFromNativeFs(cases: FieldCase[]): Promise<FieldCase[]> {
  if (!isNativeAndroidOrIos()) return cases;

  const hydratedCases: FieldCase[] = [];
  for (const fieldCase of cases) {
    const hydratedCaptures = [];
    for (const cap of fieldCase.captures) {
      if (!cap.originalDataUrl.startsWith(NATIVE_REF_PREFIX)) {
        hydratedCaptures.push(cap);
        continue;
      }
      const rest = cap.originalDataUrl.slice(NATIVE_REF_PREFIX.length);
      const [mime, relPath] = rest.split('|');
      try {
        const readRes = await Filesystem.readFile({
          path: relPath,
          directory: Directory.Data,
        });
        const base64 = typeof readRes.data === 'string' ? readRes.data : '';
        hydratedCaptures.push({
          ...cap,
          originalDataUrl: base64
            ? `data:${mime || 'image/jpeg'};base64,${base64}`
            : cap.contrastPreviewDataUrl,
        });
      } catch {
        hydratedCaptures.push({
          ...cap,
          originalDataUrl: cap.contrastPreviewDataUrl || cap.originalDataUrl,
        });
      }
    }
    hydratedCases.push({ ...fieldCase, captures: hydratedCaptures });
  }
  return hydratedCases;
}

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
  const raw = await idbGet<FieldCase[]>(KEY_CASES);
  if (!raw) return null;
  return hydrateOriginalsFromNativeFs(raw);
}

export async function saveVaultCases(cases: FieldCase[]): Promise<void> {
  const prepared = await offloadOriginalsToNativeFs(cases);
  await idbSet(KEY_CASES, prepared);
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
