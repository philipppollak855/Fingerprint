import JSZip from 'jszip';
import type {
  AdminSettings,
  CaseItem,
  FingerprintPhoto,
  StandardAttachment,
  StyleTemplateId,
} from '../types';
import {
  buildArchivePathSegments,
  buildUsbFolderName,
  ensureUniqueFilename,
  sanitizePathSegment,
} from '../utils/caseLogic';
import { getPhotoSelectedTemplates } from '../utils/templateSelection';
import {
  getSeriesMembersForPhoto,
  getSeriesRoleLabel,
  groupOfficePhotosBySeries,
} from '../utils/seriesGrouping';
import { buildUserScopedStorageKey } from '../utils/teamLogic';
import { buildAuthHeaders } from './authTokenStore';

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
const KEY_DELETED_IDS = 'deleted_case_ids_v1';
const LS_SETTINGS_BACKUP = 'abdruckatelier_settings_meta_v1';
const LS_DELETED_IDS_BACKUP = 'abdruckatelier_deleted_cases_v1';
const LS_INCLUDE_ORIGINALS_KEY = 'abdruckatelier_include_originals_v1';

export function loadIncludeOriginalsPreference(): boolean {
  try {
    return localStorage.getItem(LS_INCLUDE_ORIGINALS_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveIncludeOriginalsPreference(include: boolean): void {
  try {
    localStorage.setItem(LS_INCLUDE_ORIGINALS_KEY, include ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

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
    getFile?: () => Promise<File>;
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

export async function loadPersistedCases(scopeUid?: string | null): Promise<CaseItem[] | null> {
  return idbGet<CaseItem[]>(buildUserScopedStorageKey(KEY_CASES, scopeUid));
}

export async function savePersistedCases(
  cases: CaseItem[],
  scopeUid?: string | null,
): Promise<void> {
  await idbSet(buildUserScopedStorageKey(KEY_CASES, scopeUid), cases);
}

export async function loadDeletedCaseIds(scopeUid?: string | null): Promise<string[]> {
  const dbKey = buildUserScopedStorageKey(KEY_DELETED_IDS, scopeUid);
  const lsKey = buildUserScopedStorageKey(LS_DELETED_IDS_BACKUP, scopeUid);
  const fromDb = await idbGet<string[]>(dbKey);
  let fromLs: string[] = [];
  try {
    const raw = localStorage.getItem(lsKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) fromLs = parsed.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    // ignore
  }
  const merged = new Set<string>([...(Array.isArray(fromDb) ? fromDb : []), ...fromLs]);
  return Array.from(merged);
}

export async function saveDeletedCaseIds(
  ids: string[],
  scopeUid?: string | null,
): Promise<void> {
  const dbKey = buildUserScopedStorageKey(KEY_DELETED_IDS, scopeUid);
  const lsKey = buildUserScopedStorageKey(LS_DELETED_IDS_BACKUP, scopeUid);
  const unique = Array.from(new Set(ids.filter(Boolean))).slice(-500);
  try {
    localStorage.setItem(lsKey, JSON.stringify(unique));
  } catch {
    // ignore
  }
  await idbSet(dbKey, unique);
}

export async function loadPersistedAdminSettings(
  scopeUid?: string | null,
): Promise<AdminSettings | null> {
  const dbKey = buildUserScopedStorageKey(KEY_SETTINGS, scopeUid);
  const lsKey = buildUserScopedStorageKey(LS_SETTINGS_BACKUP, scopeUid);
  const fromDb = await idbGet<AdminSettings>(dbKey);
  if (fromDb) return fromDb;
  try {
    const raw = localStorage.getItem(lsKey);
    if (raw) return JSON.parse(raw) as AdminSettings;
  } catch {
    // ignore
  }
  return null;
}

export async function savePersistedAdminSettings(
  settings: AdminSettings,
  scopeUid?: string | null,
): Promise<void> {
  const dbKey = buildUserScopedStorageKey(KEY_SETTINGS, scopeUid);
  const lsKey = buildUserScopedStorageKey(LS_SETTINGS_BACKUP, scopeUid);
  await idbSet(dbKey, settings);
  try {
    localStorage.setItem(lsKey, JSON.stringify(settings));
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
  id: string;
  photoId: string;
  photoLabel: string;
  captureGroupId?: string;
  templateId?: StyleTemplateId;
  templateTitle?: string;
  filename: string;
  dataUrl: string;
  description: string;
}

/**
 * Collects the clean list of ready-to-deliver files for a case's processed photos,
 * honoring each photo's multi-template selection and optional subset filter.
 */
export function collectCaseExportFiles(
  caseItem: CaseItem,
  selectedFileIds?: string[],
): {
  finishedFiles: GeneratedExportFile[];
  originalFiles: GeneratedExportFile[];
} {
  const safeBase = `${sanitizePathSegment(caseItem.lastName)}_${sanitizePathSegment(caseItem.firstName)}`;
  const allFinished: GeneratedExportFile[] = [];
  const originalFiles: GeneratedExportFile[] = [];
  const usedFinishedNames = new Set<string>();
  const usedOriginalNames = new Set<string>();

  const targetPhotos: FingerprintPhoto[] = caseItem.photos.filter(
    (p) => p.selectedForProcessing || p.finalPreviewDataUrl,
  );
  const activePhotos = targetPhotos.length > 0 ? targetPhotos : caseItem.photos.slice(0, 1);

  // Deduplicate active photos by captureGroupId so a multi-angle hard-case series ALWAYS exports
  // strictly ONE fused result in 02_Fertig (never _Klassisch_2.jpg / _Klassisch_3.jpg),
  // while archiving all angle originals cleanly as _Original_Winkel1.jpg, _Winkel2.jpg, ...
  const activeGroupedEntries = groupOfficePhotosBySeries(activePhotos);
  const emittedOriginalIds = new Set<string>();
  const emittedGroupIds = new Set<string>();

  const hasProcessedOutput = (p: FingerprintPhoto): boolean =>
    Boolean(
      p.exportJpgDataUrl ||
        p.finalPreviewDataUrl ||
        p.exportTransparentPngDataUrl ||
        p.exportSvgDataUrl ||
        p.aiInkPrintDataUrl ||
        p.exportInkJpgDataUrl ||
        p.exportCardPngDataUrl,
    );

  activeGroupedEntries.forEach((entry, index) => {
    const firstPhoto = entry.kind === 'series' ? entry.items[0] : entry.item;
    const seriesMembers = getSeriesMembersForPhoto(caseItem.photos, firstPhoto);
    const isSeries = seriesMembers.length >= 2 && Boolean(firstPhoto.captureGroupId);
    const groupId = isSeries ? firstPhoto.captureGroupId : undefined;

    if (groupId) {
      if (emittedGroupIds.has(groupId)) return;
      emittedGroupIds.add(groupId);
    }

    // Pick the single representative photo that carries the fused processed outputs (preferring lead)
    const photo = isSeries
      ? (seriesMembers.find((m) => hasProcessedOutput(m)) ?? seriesMembers[0])
      : firstPhoto;

    const unitLabel = photo.label || firstPhoto.label || `Abdruck_${index + 1}`;
    const fingerSeg = sanitizePathSegment(unitLabel);
    const chosenTemplates = getPhotoSelectedTemplates(photo);
    const hasExplicitMulti =
      Array.isArray(photo.selectedTemplates) && photo.selectedTemplates.length > 0;

    if (isSeries) {
      seriesMembers.forEach((member, memberIdx) => {
        if (emittedOriginalIds.has(member.id)) return;
        emittedOriginalIds.add(member.id);
        const roleLabel = getSeriesRoleLabel(member.seriesRole);
        originalFiles.push({
          id: `${member.id}::original`,
          photoId: member.id,
          photoLabel: unitLabel,
          captureGroupId: groupId,
          filename: ensureUniqueFilename(
            `${safeBase}_${fingerSeg}_Original_Winkel${memberIdx + 1}.jpg`,
            usedOriginalNames,
          ),
          dataUrl: member.originalDataUrl,
          description: `Originalaufnahme Winkel ${memberIdx + 1} (${roleLabel} – ${unitLabel})`,
        });
      });
    } else if (!emittedOriginalIds.has(photo.id)) {
      emittedOriginalIds.add(photo.id);
      originalFiles.push({
        id: `${photo.id}::original`,
        photoId: photo.id,
        photoLabel: unitLabel,
        filename: ensureUniqueFilename(`${safeBase}_${fingerSeg}_Original.jpg`, usedOriginalNames),
        dataUrl: photo.originalDataUrl,
        description: `Originalaufnahme (${unitLabel})`,
      });
    }

    const includeClassic =
      !hasExplicitMulti || chosenTemplates.includes('classic-white');
    const includeEngraving =
      !hasExplicitMulti || chosenTemplates.includes('engraving-transparent');
    const includeInk = chosenTemplates.includes('ink-handprint');
    const includeCard = chosenTemplates.includes('memorial-card');

    if (photo.exportJpgDataUrl && includeClassic) {
      allFinished.push({
        id: `${photo.id}::classic-white`,
        photoId: photo.id,
        photoLabel: unitLabel,
        captureGroupId: groupId,
        templateId: 'classic-white',
        templateTitle: 'Klassisch Reinweiß',
        filename: ensureUniqueFilename(`${safeBase}_${fingerSeg}_Klassisch.jpg`, usedFinishedNames),
        dataUrl: photo.exportJpgDataUrl,
        description: isSeries
          ? `Klassisch Reinweiß – Fusion aus ${seriesMembers.length} Winkeln (${unitLabel})`
          : `Klassisch Reinweiß – Bilddatei (${unitLabel})`,
      });
    }

    if (photo.exportTransparentPngDataUrl && includeEngraving) {
      allFinished.push({
        id: `${photo.id}::engraving-transparent`,
        photoId: photo.id,
        photoLabel: unitLabel,
        captureGroupId: groupId,
        templateId: 'engraving-transparent',
        templateTitle: 'Gravur & Schmuck (Transparent)',
        filename: ensureUniqueFilename(
          `${safeBase}_${fingerSeg}_Gravur_Transparent.png`,
          usedFinishedNames,
        ),
        dataUrl: photo.exportTransparentPngDataUrl,
        description: `Hochauflösend freigestellt ohne Hintergrund (PNG) – ${unitLabel}`,
      });
    }

    if (photo.exportSvgDataUrl) {
      allFinished.push({
        id: `${photo.id}::vector-svg`,
        photoId: photo.id,
        photoLabel: unitLabel,
        captureGroupId: groupId,
        templateId: 'engraving-transparent',
        templateTitle: 'Vektor-Grafik (SVG)',
        filename: ensureUniqueFilename(
          `${safeBase}_${fingerSeg}_Vektor_Gravur.svg`,
          usedFinishedNames,
        ),
        dataUrl: photo.exportSvgDataUrl,
        description: `Verlustfreie Vektor-Datei (SVG) für Lasergravur, Goldschmied & Großdruck – ${unitLabel}`,
      });
    }

    const inkExportDataUrl = photo.aiInkPrintDataUrl || photo.exportInkJpgDataUrl;
    if (inkExportDataUrl && includeInk) {
      allFinished.push({
        id: `${photo.id}::ink-handprint`,
        photoId: photo.id,
        photoLabel: unitLabel,
        captureGroupId: groupId,
        templateId: 'ink-handprint',
        templateTitle: 'Tintenabdruck (Handabnahme)',
        filename: ensureUniqueFilename(
          `${safeBase}_${fingerSeg}_Tintenabdruck.jpg`,
          usedFinishedNames,
        ),
        dataUrl: inkExportDataUrl,
        description: `Realistischer Tintenabdruck auf neutralem Grund (${unitLabel})`,
      });
    }

    if (photo.exportCardPngDataUrl && (includeCard || !hasExplicitMulti)) {
      allFinished.push({
        id: `${photo.id}::memorial-card`,
        photoId: photo.id,
        photoLabel: unitLabel,
        captureGroupId: groupId,
        templateId: 'memorial-card',
        templateTitle: 'Edle Erinnerungskarte',
        filename: ensureUniqueFilename(
          `${safeBase}_${fingerSeg}_Erinnerungskarte.png`,
          usedFinishedNames,
        ),
        dataUrl: photo.exportCardPngDataUrl,
        description: `Edle Erinnerungskarte druckfertig (${unitLabel})`,
      });
    }
  });

  // Include all other unedited originals in 01_Original for complete archival safety
  caseItem.photos.forEach((photo, index) => {
    if (!emittedOriginalIds.has(photo.id)) {
      emittedOriginalIds.add(photo.id);
      const fingerSeg = sanitizePathSegment(photo.label || `Abdruck_${index + 1}`);
      originalFiles.push({
        id: `${photo.id}::original`,
        photoId: photo.id,
        photoLabel: photo.label,
        captureGroupId: photo.captureGroupId,
        filename: ensureUniqueFilename(`${safeBase}_${fingerSeg}_Original.jpg`, usedOriginalNames),
        dataUrl: photo.originalDataUrl,
        description: `Weitere Originalaufnahme (${photo.label})`,
      });
    }
  });

  const finishedFiles =
    Array.isArray(selectedFileIds)
      ? allFinished.filter((f) => selectedFileIds.includes(f.id))
      : allFinished;

  return { finishedFiles, originalFiles };
}

/**
 * Resolves the exact list of image files to place in a customer handover folder / USB / share
 * package, optionally appending the unmodified original photo(s) alongside the chosen templates.
 */
export function selectExportFilesForHandover(
  caseItem: CaseItem,
  selectedFileIds?: string[],
  includeOriginals = false,
): GeneratedExportFile[] {
  const { finishedFiles, originalFiles } = collectCaseExportFiles(caseItem, selectedFileIds);
  if (!includeOriginals) return finishedFiles;
  const activePhotoIds = new Set(finishedFiles.map((f) => f.photoId));
  const activeGroupIds = new Set(
    finishedFiles
      .map((f) => f.captureGroupId)
      .filter((gid): gid is string => Boolean(gid)),
  );
  const matchingOriginals =
    activePhotoIds.size > 0
      ? originalFiles.filter(
          (orig) =>
            activePhotoIds.has(orig.photoId) ||
            Boolean(orig.captureGroupId && activeGroupIds.has(orig.captureGroupId)),
        )
      : originalFiles;
  return [...finishedFiles, ...matchingOriginals];
}

const BROWSER_CASE_MARKER = '.abdruck-fall.json';

async function writeFileToDir(
  dirHandle: DirectoryHandleLike,
  filename: string,
  blob: Blob | string,
): Promise<void> {
  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}

/**
 * Resolves a non-colliding child directory via the Browser File System Access API.
 * Never merges or overwrites an existing folder belonging to a different case or an unmarked folder.
 * When `writeMarker` is false (customer USB sticks), NO `.abdruck-fall.json` file is ever written;
 * any existing folder name simply advances cleanly to `_2`, `_3`, ...
 */
async function resolveNonCollidingBrowserDir(
  parentDir: DirectoryHandleLike,
  desiredName: string,
  caseId: string,
  caseNumber?: string,
  options: { writeMarker?: boolean } = {},
): Promise<{ dir: DirectoryHandleLike; folderName: string }> {
  const writeMarker = options.writeMarker !== false;
  const normalizedCaseId = caseId.trim();
  const markerContent = JSON.stringify(
    {
      caseId: normalizedCaseId,
      caseNumber: caseNumber?.trim() || undefined,
      updatedAt: new Date().toISOString(),
    },
    null,
    2,
  );

  for (let attempt = 1; attempt < 10_000; attempt++) {
    const candidate = attempt === 1 ? desiredName : `${desiredName}_${attempt}`;
    let existingDir: DirectoryHandleLike | null = null;
    try {
      existingDir = await parentDir.getDirectoryHandle(candidate, { create: false });
    } catch {
      existingDir = null;
    }

    if (!existingDir) {
      const created = await parentDir.getDirectoryHandle(candidate, { create: true });
      if (writeMarker && normalizedCaseId) {
        await writeFileToDir(created, BROWSER_CASE_MARKER, markerContent).catch(() => {});
      }
      return { dir: created, folderName: candidate };
    }

    // Existing folder found: only reuse on internal archive when marker matches the exact same caseId
    if (writeMarker && normalizedCaseId) {
      try {
        const markerHandle = await existingDir.getFileHandle(BROWSER_CASE_MARKER, { create: false });
        if (typeof markerHandle.getFile === 'function') {
          const markerFile = await markerHandle.getFile();
          const parsed = JSON.parse(await markerFile.text()) as { caseId?: string };
          if (parsed?.caseId === normalizedCaseId) {
            await writeFileToDir(existingDir, BROWSER_CASE_MARKER, markerContent).catch(() => {});
            return { dir: existingDir, folderName: candidate };
          }
        }
      } catch {
        // No marker or unreadable -> treat as foreign folder and advance to _2, _3, ...
      }
    }
  }

  const fallbackName = `${desiredName}_${Date.now()}`;
  const created = await parentDir.getDirectoryHandle(fallbackName, { create: true });
  return { dir: created, folderName: fallbackName };
}

export interface FilesystemActionResult {
  ok: boolean;
  cancelled?: boolean;
  folderName?: string;
  fileCount?: number;
  errorMessage?: string;
}

/**
 * Opens OS directory picker for the USB stick and copies all selected fingerprint files
 * plus globally active standard attachments directly into the chosen USB root (no subfolder).
 */
export async function writeHandoverToUsb(params: {
  caseItem: CaseItem;
  settings: AdminSettings;
  selectedAttachments: StandardAttachment[];
  selectedFileIds?: string[];
  includeOriginals?: boolean;
}): Promise<FilesystemActionResult> {
  if (!isDirectoryPickerSupported() || !window.showDirectoryPicker) {
    return {
      ok: false,
      errorMessage:
        'Ihr Browser erlaubt keinen direkten Ordnerzugriff. Nutzen Sie einfach den Button „Als ZIP laden“.',
    };
  }

  try {
    const rootHandle = await window.showDirectoryPicker({
      id: 'abdruck-usb-stick',
      mode: 'readwrite',
    });

    const handoverFiles = selectExportFilesForHandover(
      params.caseItem,
      params.selectedFileIds,
      Boolean(params.includeOriginals),
    );
    let written = 0;

    for (const file of handoverFiles) {
      await writeFileToDir(rootHandle, file.filename, dataUrlToBlob(file.dataUrl));
      written++;
    }

    for (const attachment of params.selectedAttachments) {
      await writeFileToDir(rootHandle, attachment.name, dataUrlToBlob(attachment.dataUrl));
      written++;
    }

    return {
      ok: true,
      folderName: rootHandle.name,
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
 * unique folder hierarchy (e.g. 2026/Mustermann_Max_2026-12-23_FA-2026-001/) with 01_Original
 * and 02_Fertig, and never overwrites or merges a different case's existing folder.
 */
export async function writeArchiveToDrive(params: {
  caseItem: CaseItem;
  settings: AdminSettings;
  selectedFileIds?: string[];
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
    const parentSegments = segments.slice(0, -1);
    const leafSegment = segments[segments.length - 1];

    let parentDir = rootHandle;
    for (const segment of parentSegments) {
      parentDir = await parentDir.getDirectoryHandle(segment, { create: true });
    }

    const { dir: caseDir, folderName: resolvedLeaf } = await resolveNonCollidingBrowserDir(
      parentDir,
      leafSegment,
      params.caseItem.id,
      params.caseItem.caseNumber,
    );

    const origDir = await caseDir.getDirectoryHandle('01_Original', { create: true });
    const doneDir = await caseDir.getDirectoryHandle('02_Fertig', { create: true });

    const { originalFiles, finishedFiles } = collectCaseExportFiles(
      params.caseItem,
      params.selectedFileIds,
    );
    let written = 0;

    for (const file of originalFiles) {
      await writeFileToDir(origDir, file.filename, dataUrlToBlob(file.dataUrl));
      written++;
    }

    for (const file of finishedFiles) {
      await writeFileToDir(doneDir, file.filename, dataUrlToBlob(file.dataUrl));
      written++;
    }

    const finalSegments = [...parentSegments, resolvedLeaf];
    return {
      ok: true,
      folderName: `${rootHandle.name}/${finalSegments.join('/')}`,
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
  selectedFileIds?: string[];
  includeOriginals?: boolean;
}): Promise<{ ok: boolean; zipFilename: string; fileCount: number }> {
  const zip = new JSZip();
  const { finishedFiles, originalFiles } = collectCaseExportFiles(
    params.caseItem,
    params.selectedFileIds,
  );
  const usbHandoverFiles = selectExportFilesForHandover(
    params.caseItem,
    params.selectedFileIds,
    Boolean(params.includeOriginals),
  );

  const usbFolderName = buildUsbFolderName(params.caseItem, params.settings.usbFolderPrefix);
  const usbFolder = zip.folder('USB-Stick');

  let fileCount = 0;
  if (usbFolder) {
    for (const file of usbHandoverFiles) {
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

/**
 * Shares selected finished fingerprint files directly via the native mobile/desktop Share sheet
 * when supported, or triggers direct browser downloads for the chosen files.
 */
export async function shareOrDownloadSelectedFiles(params: {
  caseItem: CaseItem;
  selectedFileIds?: string[];
  includeOriginals?: boolean;
}): Promise<{ ok: boolean; method: 'share' | 'download'; fileCount: number; cancelled?: boolean }> {
  const filesToShare = selectExportFilesForHandover(
    params.caseItem,
    params.selectedFileIds,
    Boolean(params.includeOriginals),
  );
  if (filesToShare.length === 0) {
    return { ok: false, method: 'download', fileCount: 0 };
  }

  const shareFiles = filesToShare.map((f) => {
    const blob = dataUrlToBlob(f.dataUrl);
    return new File([blob], f.filename, { type: blob.type || 'image/png' });
  });

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: shareFiles })
  ) {
    try {
      await navigator.share({
        title: `Fingerabdrücke – ${params.caseItem.firstName} ${params.caseItem.lastName}`.trim(),
        files: shareFiles,
      });
      return { ok: true, method: 'share', fileCount: shareFiles.length };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { ok: false, method: 'share', fileCount: 0, cancelled: true };
      }
      // Fall through to direct download
    }
  }

  for (const file of filesToShare) {
    const blob = dataUrlToBlob(file.dataUrl);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  return { ok: true, method: 'download', fileCount: filesToShare.length };
}

// ---------------------------------------------------------------------------
// Local Desktop OS Backend (Direct USB-Stick & Fixed Company Archive)
// ---------------------------------------------------------------------------

export interface RemovableDriveInfo {
  id: string;
  label: string;
  mountPath: string;
  totalBytes?: number;
  freeBytes?: number;
}

export interface LocalDesktopCapabilities {
  available: boolean;
  authRequired?: boolean;
  removableDrives: RemovableDriveInfo[];
  archiveConfigured: boolean;
  archiveBasePath: string;
}

export async function fetchLocalDesktopCapabilities(): Promise<LocalDesktopCapabilities> {
  try {
    const res = await fetch('/api/local/capabilities', {
      headers: buildAuthHeaders(),
    });
    if (res.status === 401) {
      return {
        available: false,
        authRequired: true,
        removableDrives: [],
        archiveConfigured: false,
        archiveBasePath: '',
      };
    }
    if (!res.ok) {
      return {
        available: false,
        removableDrives: [],
        archiveConfigured: false,
        archiveBasePath: '',
      };
    }
    const data = (await res.json()) as {
      removableDrives?: RemovableDriveInfo[];
      archiveConfigured?: boolean;
      archiveBasePath?: string;
    };
    return {
      available: true,
      removableDrives: Array.isArray(data.removableDrives) ? data.removableDrives : [],
      archiveConfigured: Boolean(data.archiveConfigured),
      archiveBasePath: typeof data.archiveBasePath === 'string' ? data.archiveBasePath : '',
    };
  } catch {
    return {
      available: false,
      removableDrives: [],
      archiveConfigured: false,
      archiveBasePath: '',
    };
  }
}

export async function writeHandoverToLocalBackendUsb(params: {
  drivePath: string;
  caseItem: CaseItem;
  settings: AdminSettings;
  selectedAttachments: StandardAttachment[];
  selectedFileIds?: string[];
  includeOriginals?: boolean;
}): Promise<FilesystemActionResult> {
  try {
    const handoverFiles = selectExportFilesForHandover(
      params.caseItem,
      params.selectedFileIds,
      Boolean(params.includeOriginals),
    );
    const files = [
      ...handoverFiles.map((f) => ({ filename: f.filename, dataUrl: f.dataUrl })),
      ...params.selectedAttachments.map((att) => ({ filename: att.name, dataUrl: att.dataUrl })),
    ];

    const res = await fetch('/api/local/write-usb', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        drivePath: params.drivePath,
        caseId: params.caseItem.id,
        caseNumber: params.caseItem.caseNumber,
        files,
      }),
    });

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      folderName?: string;
      fileCount?: number;
      message?: string;
    } | null;

    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        errorMessage:
          data?.message || 'Direktes Beschreiben des USB-Sticks ist fehlgeschlagen.',
      };
    }

    return {
      ok: true,
      folderName: data.folderName || params.drivePath,
      fileCount: data.fileCount ?? files.length,
    };
  } catch {
    return {
      ok: false,
      errorMessage: 'Der lokale Büro-Dienst war beim Beschreiben des USB-Sticks nicht erreichbar.',
    };
  }
}

export async function writeArchiveToLocalBackend(params: {
  caseItem: CaseItem;
  settings: AdminSettings;
  selectedFileIds?: string[];
}): Promise<FilesystemActionResult> {
  try {
    const segments = buildArchivePathSegments(params.settings.archivePathSyntax, params.caseItem);
    const { originalFiles, finishedFiles } = collectCaseExportFiles(
      params.caseItem,
      params.selectedFileIds,
    );

    const res = await fetch('/api/local/write-archive', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        segments,
        archiveBasePath: params.settings.archiveBasePath?.trim() || undefined,
        caseId: params.caseItem.id,
        caseNumber: params.caseItem.caseNumber,
        originalFiles: originalFiles.map((f) => ({ filename: f.filename, dataUrl: f.dataUrl })),
        finishedFiles: finishedFiles.map((f) => ({ filename: f.filename, dataUrl: f.dataUrl })),
      }),
    });

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      folderName?: string;
      fileCount?: number;
      message?: string;
    } | null;

    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        errorMessage:
          data?.message || 'Die Ablage auf dem Firmenlaufwerk ist fehlgeschlagen.',
      };
    }

    return {
      ok: true,
      folderName: data.folderName || segments.join('/'),
      fileCount: data.fileCount ?? originalFiles.length + finishedFiles.length,
    };
  } catch {
    return {
      ok: false,
      errorMessage: 'Der lokale Büro-Dienst war beim Archivieren nicht erreichbar.',
    };
  }
}

// ---------------------------------------------------------------------------
// Multi-Seat Office Workspace Sync (Shared cases & admin settings across PCs)
// ---------------------------------------------------------------------------

export interface SharedWorkspaceResult {
  ok: boolean;
  authRequired?: boolean;
  cases: CaseItem[] | null;
  settings: AdminSettings | null;
  casesUpdatedAt: string | null;
  settingsUpdatedAt: string | null;
}

export async function fetchSharedOfficeWorkspace(): Promise<SharedWorkspaceResult> {
  try {
    const res = await fetch('/api/workspace/state', {
      headers: buildAuthHeaders(),
    });
    if (res.status === 401) {
      return {
        ok: false,
        authRequired: true,
        cases: null,
        settings: null,
        casesUpdatedAt: null,
        settingsUpdatedAt: null,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        cases: null,
        settings: null,
        casesUpdatedAt: null,
        settingsUpdatedAt: null,
      };
    }
    const data = (await res.json()) as {
      cases?: CaseItem[] | null;
      settings?: AdminSettings | null;
      casesUpdatedAt?: string | null;
      settingsUpdatedAt?: string | null;
    };
    return {
      ok: true,
      cases: Array.isArray(data.cases) ? data.cases : null,
      settings: data.settings ?? null,
      casesUpdatedAt: data.casesUpdatedAt ?? null,
      settingsUpdatedAt: data.settingsUpdatedAt ?? null,
    };
  } catch {
    return {
      ok: false,
      cases: null,
      settings: null,
      casesUpdatedAt: null,
      settingsUpdatedAt: null,
    };
  }
}

export async function pushSharedOfficeCases(cases: CaseItem[]): Promise<boolean> {
  try {
    const res = await fetch('/api/workspace/cases', {
      method: 'PUT',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ cases }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function pushSharedOfficeSettings(settings: AdminSettings): Promise<boolean> {
  try {
    const res = await fetch('/api/workspace/settings', {
      method: 'PUT',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ settings }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

