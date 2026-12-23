import JSZip from 'jszip';
import type { AdminSettings, CaseItem, FingerprintPhoto, StandardAttachment } from '../types';
import {
  buildArchivePathSegments,
  buildUsbFolderName,
  sanitizePathSegment,
} from '../utils/caseLogic';

/**
 * Storage & Filesystem Service
 * ----------------------------------------------------------------------------
 * All persistence (IndexedDB / localStorage) and filesystem export calls
 * (File System Access API / JSZip fallback) are encapsulated here so that a
 * future desktop wrapper (Tauri / Electron) can drop in native OS dialogs
 * without touching any UI component.
 */

const DB_NAME = 'AbdruckAtelierDB';
const DB_VERSION = 1;
const STORE_KV = 'kv';
const KEY_CASES = 'cases_v1';
const KEY_SETTINGS = 'admin_settings_v1';
const LS_SETTINGS_BACKUP = 'abdruckatelier_settings_meta_v1';

interface DirectoryHandleLike {
  name: string;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<DirectoryHandleLike>;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<{
    createWritable(): Promise<{
      write(data: Blob | Uint8Array | string): Promise<void>;
      close(): Promise<void>;
    }>;
  }>;
}

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      id?: string;
      mode?: 'read' | 'readwrite';
    }) => Promise<DirectoryHandleLike>;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB nicht verfügbar'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openDatabase();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const store = tx.objectStore(STORE_KV);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const store = tx.objectStore(STORE_KV);
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Fallback silently if private browsing blocks IndexedDB
  }
}

export async function loadPersistedCases(): Promise<CaseItem[] | null> {
  return idbGet<CaseItem[]>(KEY_CASES);
}

export async function savePersistedCases(cases: CaseItem[]): Promise<void> {
  await idbSet(KEY_CASES, cases);
}

export async function loadPersistedAdminSettings(): Promise<AdminSettings | null> {
  const fromDb = await idbGet<AdminSettings>(KEY_SETTINGS);
  if (fromDb) return fromDb;
  try {
    const raw = localStorage.getItem(LS_SETTINGS_BACKUP);
    if (raw) return JSON.parse(raw) as AdminSettings;
  } catch {
    // ignore
  }
  return null;
}

export async function savePersistedAdminSettings(settings: AdminSettings): Promise<void> {
  await idbSet(KEY_SETTINGS, settings);
  try {
    localStorage.setItem(LS_SETTINGS_BACKUP, JSON.stringify(settings));
  } catch {
    // ignore quota error when large PDF attachments are stored in IndexedDB
  }
}

/**
 * Converts a data URL (data:mime/type;base64,...) into a Blob for writing to disk or ZIP.
 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mimeMatch = /data:([^;]+);base64/i.exec(header || '');
  const mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  const binary = atob(base64 || '');
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export function isDirectoryPickerSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export interface GeneratedExportFile {
  filename: string;
  dataUrl: string;
  description: string;
}

/**
 * Collects the clean list of ready-to-deliver files for a case's processed photos.
 */
export function collectCaseExportFiles(caseItem: CaseItem): {
  finishedFiles: GeneratedExportFile[];
  originalFiles: GeneratedExportFile[];
} {
  const safeBase = `${sanitizePathSegment(caseItem.lastName)}_${sanitizePathSegment(caseItem.firstName)}`;
  const finishedFiles: GeneratedExportFile[] = [];
  const originalFiles: GeneratedExportFile[] = [];

  const targetPhotos: FingerprintPhoto[] = caseItem.photos.filter(
    (p) => p.selectedForProcessing || p.finalPreviewDataUrl,
  );
  const activePhotos = targetPhotos.length > 0 ? targetPhotos : caseItem.photos.slice(0, 1);

  activePhotos.forEach((photo, index) => {
    const fingerSeg = sanitizePathSegment(photo.label || `Abdruck_${index + 1}`);

    originalFiles.push({
      filename: `${safeBase}_${fingerSeg}_Original.jpg`,
      dataUrl: photo.originalDataUrl,
      description: `Originalaufnahme (${photo.label})`,
    });

    if (photo.exportJpgDataUrl) {
      finishedFiles.push({
        filename: `${safeBase}_${fingerSeg}_Klassisch.jpg`,
        dataUrl: photo.exportJpgDataUrl,
        description: `Klassisch Reinweiß – Bilddatei (${photo.label})`,
      });
    }

    if (photo.exportTransparentPngDataUrl) {
      finishedFiles.push({
        filename: `${safeBase}_${fingerSeg}_Gravur_Transparent.png`,
        dataUrl: photo.exportTransparentPngDataUrl,
        description: `Freigestellt ohne Hintergrund für Schmuck & Gravur (${photo.label})`,
      });
    }

    if (photo.exportCardPngDataUrl) {
      finishedFiles.push({
        filename: `${safeBase}_${fingerSeg}_Erinnerungskarte.png`,
        dataUrl: photo.exportCardPngDataUrl,
        description: `Edle Erinnerungskarte druckfertig (${photo.label})`,
      });
    }
  });

  // Include all other unedited originals in 01_Original for complete archival safety
  caseItem.photos.forEach((photo, index) => {
    if (!activePhotos.some((p) => p.id === photo.id)) {
      const fingerSeg = sanitizePathSegment(photo.label || `Abdruck_${index + 1}`);
      originalFiles.push({
        filename: `${safeBase}_${fingerSeg}_Original.jpg`,
        dataUrl: photo.originalDataUrl,
        description: `Weitere Originalaufnahme (${photo.label})`,
      });
    }
  });

  return { finishedFiles, originalFiles };
}

async function writeFileToDir(
  dirHandle: DirectoryHandleLike,
  filename: string,
  blob: Blob,
): Promise<void> {
  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}

export interface FilesystemActionResult {
  ok: boolean;
  cancelled?: boolean;
  folderName?: string;
  fileCount?: number;
  errorMessage?: string;
}

/**
 * Opens OS directory picker for the USB stick, creates "Fingerabdruck_Nachname_Vorname",
 * and writes all finished fingerprint files plus selected standard PDF attachments.
 */
export async function writeHandoverToUsb(params: {
  caseItem: CaseItem;
  settings: AdminSettings;
  selectedAttachments: StandardAttachment[];
}): Promise<FilesystemActionResult> {
  if (!isDirectoryPickerSupported() || !window.showDirectoryPicker) {
    return {
      ok: false,
      errorMessage:
        'Ihr Browser erlaubt keinen direkten Ordnerzugriff. Nutzen Sie einfach den Button „Übergabe-Paket als ZIP herunterladen“.',
    };
  }

  try {
    const rootHandle = await window.showDirectoryPicker({
      id: 'abdruck-usb-stick',
      mode: 'readwrite',
    });

    const folderName = buildUsbFolderName(params.caseItem, params.settings.usbFolderPrefix);
    const targetDir = await rootHandle.getDirectoryHandle(folderName, { create: true });

    const { finishedFiles } = collectCaseExportFiles(params.caseItem);
    let written = 0;

    for (const file of finishedFiles) {
      await writeFileToDir(targetDir, file.filename, dataUrlToBlob(file.dataUrl));
      written++;
    }

    for (const attachment of params.selectedAttachments) {
      await writeFileToDir(targetDir, attachment.name, dataUrlToBlob(attachment.dataUrl));
      written++;
    }

    return {
      ok: true,
      folderName: `${rootHandle.name}/${folderName}`,
      fileCount: written,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      errorMessage:
        'Der direkte Schreibzugriff wurde vom Browser blockiert (z. B. im Vorschaufenster). Bitte nutzen Sie alternativ den Download als ZIP-Paket.',
    };
  }
}

/**
 * Opens OS directory picker for the company archive drive, creates the configured
 * folder hierarchy (e.g. 2026/Mustermann_Max_2026-12-23/) with 01_Original and 02_Fertig,
 * and saves all original & processed files neatly.
 */
export async function writeArchiveToDrive(params: {
  caseItem: CaseItem;
  settings: AdminSettings;
}): Promise<FilesystemActionResult> {
  if (!isDirectoryPickerSupported() || !window.showDirectoryPicker) {
    return {
      ok: false,
      errorMessage:
        'Ihr Browser erlaubt keinen direkten Ordnerzugriff. Nutzen Sie einfach den Button „Übergabe-Paket als ZIP herunterladen“.',
    };
  }

  try {
    const rootHandle = await window.showDirectoryPicker({
      id: 'abdruck-firmenarchiv',
      mode: 'readwrite',
    });

    const segments = buildArchivePathSegments(params.settings.archivePathSyntax, params.caseItem);
    let currentDir = rootHandle;
    for (const segment of segments) {
      currentDir = await currentDir.getDirectoryHandle(segment, { create: true });
    }

    const origDir = await currentDir.getDirectoryHandle('01_Original', { create: true });
    const doneDir = await currentDir.getDirectoryHandle('02_Fertig', { create: true });

    const { originalFiles, finishedFiles } = collectCaseExportFiles(params.caseItem);
    let written = 0;

    for (const file of originalFiles) {
      await writeFileToDir(origDir, file.filename, dataUrlToBlob(file.dataUrl));
      written++;
    }

    for (const file of finishedFiles) {
      await writeFileToDir(doneDir, file.filename, dataUrlToBlob(file.dataUrl));
      written++;
    }

    return {
      ok: true,
      folderName: `${rootHandle.name}/${segments.join('/')}`,
      fileCount: written,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      errorMessage:
        'Der direkte Zugriff auf das Archiv-Laufwerk wurde vom Browser blockiert. Bitte nutzen Sie alternativ den Download als ZIP-Paket.',
    };
  }
}

/**
 * Reliable browser fallback: generates a complete ZIP archive containing the exact
 * USB-Stick folder structure AND the Firmenarchiv folder structure (01_Original & 02_Fertig).
 */
export async function downloadHandoverZip(params: {
  caseItem: CaseItem;
  settings: AdminSettings;
  selectedAttachments: StandardAttachment[];
}): Promise<{ ok: boolean; zipFilename: string; fileCount: number }> {
  const zip = new JSZip();
  const { finishedFiles, originalFiles } = collectCaseExportFiles(params.caseItem);

  const usbFolderName = buildUsbFolderName(params.caseItem, params.settings.usbFolderPrefix);
  const usbFolder = zip.folder(`USB-Stick/${usbFolderName}`);

  let fileCount = 0;
  if (usbFolder) {
    for (const file of finishedFiles) {
      usbFolder.file(file.filename, dataUrlToBlob(file.dataUrl));
      fileCount++;
    }
    for (const att of params.selectedAttachments) {
      usbFolder.file(att.name, dataUrlToBlob(att.dataUrl));
      fileCount++;
    }
  }

  const archiveSegments = buildArchivePathSegments(
    params.settings.archivePathSyntax,
    params.caseItem,
  );
  const archiveBase = `Firmenarchiv/${archiveSegments.join('/')}`;
  const origFolder = zip.folder(`${archiveBase}/01_Original`);
  const doneFolder = zip.folder(`${archiveBase}/02_Fertig`);

  if (origFolder) {
    for (const file of originalFiles) {
      origFolder.file(file.filename, dataUrlToBlob(file.dataUrl));
      fileCount++;
    }
  }
  if (doneFolder) {
    for (const file of finishedFiles) {
      doneFolder.file(file.filename, dataUrlToBlob(file.dataUrl));
      fileCount++;
    }
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  const zipFilename = `${usbFolderName}_Uebergabepaket.zip`;

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = zipFilename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 5000);

  return { ok: true, zipFilename, fileCount };
}
