import JSZip from 'jszip';
import type { CaseItem, CaptureProfile, FingerprintPhoto, SeriesRole, SeriesSensorMode } from '../types';
import { DEFAULT_FINE_TUNE } from '../types';
import { parseFullName } from './caseLogic';

interface ZipCaseManifest {
  caseId?: string;
  lastName?: string;
  firstName?: string;
  createdAt?: string;
  captures?: Array<{
    captureId?: string;
    fingerLabel?: string;
    qualityScore?: number;
    capturedAt?: string;
    originalFile?: string;
    captureSource?: CaptureProfile;
    captureGroupId?: string;
    seriesRole?: SeriesRole;
    seriesIndex?: number;
    angleDeltaDeg?: number;
    torchUsed?: boolean;
    isHardCaseSeries?: boolean;
    sensorMode?: SeriesSensorMode;
  }>;
}

const VALID_ROLES = new Set<SeriesRole>(['base', 'tilt_left', 'tilt_right', 'torch_rot90', 'extra']);
const VALID_SENSORS = new Set<SeriesSensorMode>(['gyro', 'manual_visual']);
const GROUP_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

function inferImageMime(filename: string): string | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return null;
}

function isSafeZipRelativePath(entryPath: string): boolean {
  if (!entryPath) return false;
  if (entryPath.startsWith('/') || entryPath.startsWith('\\')) return false;
  if (/^[a-zA-Z]:/.test(entryPath)) return false;
  const parts = entryPath.split(/[\\/]+/);
  return !parts.some((p) => p === '..');
}

/**
 * Parses a desktop-compatible field handover ZIP (`Fallpaket_*.zip`) exported by AbdruckMobil.
 * Reads `case.json` and extracts full-resolution images from `original/` safely while rejecting
 * path traversal entries. Falls back cleanly to importing plain image entries if `case.json` is absent.
 */
export async function importFieldPackageZip(
  zipInput: ArrayBuffer | Uint8Array | Blob,
  fallbackCaseNumber: string,
  sourceFilename = 'Fallpaket.zip',
): Promise<CaseItem> {
  const zip = await JSZip.loadAsync(zipInput);
  const todayIso = new Date().toISOString().slice(0, 10);

  const manifestEntry = zip.file('case.json');
  const photos: FingerprintPhoto[] = [];
  let caseNumber = fallbackCaseNumber;
  let lastName = '';
  let firstName = '';
  let capturedAt = todayIso;

  if (manifestEntry) {
    const rawJson = await manifestEntry.async('string');
    const manifest = JSON.parse(rawJson) as ZipCaseManifest;
    if (manifest.caseId?.trim()) caseNumber = manifest.caseId.trim();
    if (manifest.lastName?.trim()) lastName = manifest.lastName.trim();
    if (manifest.firstName?.trim()) firstName = manifest.firstName.trim();
    if (manifest.createdAt?.trim()) capturedAt = manifest.createdAt.slice(0, 10);

    let firstGroupId: string | null = null;
    for (let i = 0; i < (manifest.captures ?? []).length; i++) {
      const cap = manifest.captures![i];
      const relPath = cap.originalFile?.trim() || '';
      if (!isSafeZipRelativePath(relPath)) continue;
      const fileEntry = zip.file(relPath);
      if (!fileEntry || fileEntry.dir) continue;
      const mime = inferImageMime(relPath);
      if (!mime) continue;

      const base64 = await fileEntry.async('base64');
      const cleanGroupId =
        typeof cap.captureGroupId === 'string' && GROUP_ID_RE.test(cap.captureGroupId.trim())
          ? cap.captureGroupId.trim()
          : undefined;
      if (photos.length === 0 && cleanGroupId) {
        firstGroupId = cleanGroupId;
      }

      const isSelected =
        photos.length === 0 || (firstGroupId !== null && cleanGroupId === firstGroupId);

      photos.push({
        id: cap.captureId || `zip-photo-${Date.now()}-${i}`,
        label: cap.fingerLabel || `Aufnahme ${i + 1}`,
        capturedAt: (cap.capturedAt || capturedAt).slice(0, 10),
        quality: (cap.qualityScore ?? 85) >= 65 ? 'Sehr scharf' : 'Gut geeignet',
        originalDataUrl: `data:${mime};base64,${base64}`,
        selectedForProcessing: isSelected,
        fineTune: { ...DEFAULT_FINE_TUNE },
        ...(cap.captureSource === 'skin' || cap.captureSource === 'inkpad'
          ? { captureSource: cap.captureSource }
          : {}),
        ...(cleanGroupId ? { captureGroupId: cleanGroupId } : {}),
        ...(cap.seriesRole && VALID_ROLES.has(cap.seriesRole)
          ? { seriesRole: cap.seriesRole }
          : {}),
        ...(typeof cap.seriesIndex === 'number' &&
        Number.isInteger(cap.seriesIndex) &&
        cap.seriesIndex >= 0 &&
        cap.seriesIndex <= 99
          ? { seriesIndex: cap.seriesIndex }
          : {}),
        ...(typeof cap.angleDeltaDeg === 'number' &&
        Number.isFinite(cap.angleDeltaDeg) &&
        cap.angleDeltaDeg >= -180 &&
        cap.angleDeltaDeg <= 180
          ? { angleDeltaDeg: Math.round(cap.angleDeltaDeg * 10) / 10 }
          : {}),
        ...(typeof cap.torchUsed === 'boolean' ? { torchUsed: cap.torchUsed } : {}),
        ...(typeof cap.isHardCaseSeries === 'boolean'
          ? { isHardCaseSeries: cap.isHardCaseSeries }
          : {}),
        ...(cap.sensorMode && VALID_SENSORS.has(cap.sensorMode)
          ? { sensorMode: cap.sensorMode }
          : {}),
      });
    }
  }

  // Fallback: collect images from original/ or root if manifest had none
  if (photos.length === 0) {
    const candidateEntries = Object.values(zip.files).filter(
      (entry) =>
        !entry.dir &&
        isSafeZipRelativePath(entry.name) &&
        !entry.name.toLowerCase().startsWith('vorschau/') &&
        !entry.name.toLowerCase().includes('__macosx') &&
        inferImageMime(entry.name) !== null,
    );

    for (let i = 0; i < candidateEntries.length; i++) {
      const entry = candidateEntries[i];
      const mime = inferImageMime(entry.name)!;
      const base64 = await entry.async('base64');
      photos.push({
        id: `zip-img-${Date.now()}-${i}`,
        label: i === 0 ? 'Daumen rechts' : `Aufnahme ${i + 1}`,
        capturedAt,
        quality: 'Sehr scharf',
        originalDataUrl: `data:${mime};base64,${base64}`,
        selectedForProcessing: i === 0,
        fineTune: { ...DEFAULT_FINE_TUNE },
      });
    }
  }

  if (photos.length === 0) {
    throw new Error(
      'In diesem Übergabe-Paket (ZIP) wurden keine gültigen Fingerabdruck-Bilder gefunden.',
    );
  }

  if (!lastName) {
    const stem = sourceFilename
      .replace(/^Fallpaket_/i, '')
      .replace(/\.zip$/i, '')
      .replace(/_\d{4}-\d{2}-\d{2}$/, '')
      .replace(/_/g, ' ')
      .trim();
    const parsed = parseFullName(stem);
    lastName = parsed.lastName || 'Importierter Fall';
    firstName = parsed.firstName || '';
  }

  return {
    id: `zip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    caseNumber,
    firstName,
    lastName,
    capturedAt,
    status: 'neu',
    photos,
  };
}
