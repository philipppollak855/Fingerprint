import fs from 'node:fs';
import path from 'node:path';
import { resolveConfinedPath, sanitizeFsSegment } from './security';

export type StoredSeriesRole = 'base' | 'tilt_left' | 'tilt_right' | 'torch_rot90' | 'extra';
export type StoredSeriesSensorMode = 'gyro' | 'manual_visual';

export interface StoredFieldCapture {
  captureId: string;
  fingerLabel: string;
  fingerType?: string;
  fingerSide?: string;
  qualityScore: number;
  qualityLabel: string;
  capturedAt: string;
  width: number;
  height: number;
  /** Relative path under uploads/, e.g. "FA-2026-102/cap-1.jpg" */
  originalRelPath: string;
  mimeType: string;
  captureSource?: 'skin' | 'inkpad';
  captureGroupId?: string;
  seriesRole?: StoredSeriesRole;
  seriesIndex?: number;
  angleDeltaDeg?: number;
  torchUsed?: boolean;
  isHardCaseSeries?: boolean;
  sensorMode?: StoredSeriesSensorMode;
}

export interface StoredFieldCaseRecord {
  caseId: string;
  lastName: string;
  firstName: string;
  title?: string;
  createdAt: string;
  updatedAt: string;
  captures: StoredFieldCapture[];
}

export interface IncomingFieldCapturePayload {
  captureId: string;
  originalDataUrl: string;
  fingerLabel?: string;
  fingerType?: string;
  fingerSide?: string;
  qualityScore?: number;
  qualityLabel?: string;
  capturedAt?: string;
  width?: number;
  height?: number;
  captureSource?: string;
  captureGroupId?: string;
  seriesRole?: string;
  seriesIndex?: number;
  angleDeltaDeg?: number;
  torchUsed?: boolean;
  isHardCaseSeries?: boolean;
  sensorMode?: string;
}

export interface IncomingFieldCasePayload {
  caseId: string;
  lastName: string;
  firstName?: string;
  title?: string;
  createdAt?: string;
  captures?: IncomingFieldCapturePayload[];
}

export interface HydratedFieldCase extends Omit<StoredFieldCaseRecord, 'captures'> {
  captures: Array<
    Omit<StoredFieldCapture, 'originalRelPath' | 'mimeType'> & {
      originalDataUrl: string;
    }
  >;
}

function ensureDir(dirPath: string) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function atomicWriteJson(filePath: string, data: unknown) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseImageDataUrl(dataUrl: string): { mimeType: string; ext: string; buffer: Buffer } | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    (dataUrl || '').trim(),
  );
  if (!match) return null;
  const rawMime = match[1].toLowerCase();
  const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0) return null;
  return { mimeType, ext, buffer };
}

const VALID_SERIES_ROLES = new Set<StoredSeriesRole>([
  'base',
  'tilt_left',
  'tilt_right',
  'torch_rot90',
  'extra',
]);
const VALID_SENSOR_MODES = new Set<StoredSeriesSensorMode>(['gyro', 'manual_visual']);
const SERIES_GROUP_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

function sanitizeIncomingSeriesFields(rawCap: IncomingFieldCapturePayload): Partial<StoredFieldCapture> {
  const out: Partial<StoredFieldCapture> = {};
  if (rawCap.captureSource === 'skin' || rawCap.captureSource === 'inkpad') {
    out.captureSource = rawCap.captureSource;
  }
  if (typeof rawCap.captureGroupId === 'string' && SERIES_GROUP_ID_RE.test(rawCap.captureGroupId.trim())) {
    out.captureGroupId = rawCap.captureGroupId.trim();
  }
  if (
    typeof rawCap.seriesRole === 'string' &&
    VALID_SERIES_ROLES.has(rawCap.seriesRole as StoredSeriesRole)
  ) {
    out.seriesRole = rawCap.seriesRole as StoredSeriesRole;
  }
  if (
    typeof rawCap.seriesIndex === 'number' &&
    Number.isInteger(rawCap.seriesIndex) &&
    rawCap.seriesIndex >= 0 &&
    rawCap.seriesIndex <= 99
  ) {
    out.seriesIndex = rawCap.seriesIndex;
  }
  if (
    typeof rawCap.angleDeltaDeg === 'number' &&
    Number.isFinite(rawCap.angleDeltaDeg) &&
    rawCap.angleDeltaDeg >= -180 &&
    rawCap.angleDeltaDeg <= 180
  ) {
    out.angleDeltaDeg = Math.round(rawCap.angleDeltaDeg * 10) / 10;
  }
  if (typeof rawCap.torchUsed === 'boolean') {
    out.torchUsed = rawCap.torchUsed;
  }
  if (typeof rawCap.isHardCaseSeries === 'boolean') {
    out.isHardCaseSeries = rawCap.isHardCaseSeries;
  }
  if (
    typeof rawCap.sensorMode === 'string' &&
    VALID_SENSOR_MODES.has(rawCap.sensorMode as StoredSeriesSensorMode)
  ) {
    out.sensorMode = rawCap.sensorMode as StoredSeriesSensorMode;
  }
  return out;
}

export function createDiskStore(baseDataDir: string) {
  const dataDir = path.resolve(baseDataDir);
  const uploadsDir = path.join(dataDir, 'uploads');
  const syncedIndexFile = path.join(dataDir, 'synced-cases.json');
  const officeCasesFile = path.join(dataDir, 'office-cases.json');
  const officeSettingsFile = path.join(dataDir, 'office-settings.json');

  ensureDir(dataDir);
  ensureDir(uploadsDir);

  function readSyncedRecords(): StoredFieldCaseRecord[] {
    const list = readJsonSafe<StoredFieldCaseRecord[]>(syncedIndexFile, []);
    return Array.isArray(list) ? list : [];
  }

  /**
   * Persists an incoming field case and merges any newly uploaded captures into an
   * existing case without losing prior captures or duplicating captureIds.
   * No arbitrary 50-case memory cap; survives server restarts cleanly.
   */
  function upsertSyncedFieldCase(payload: IncomingFieldCasePayload): {
    caseId: string;
    totalCaptures: number;
    addedCaptures: number;
    updatedAt: string;
  } {
    const records = readSyncedRecords();
    const now = new Date().toISOString();
    const safeCaseSeg = sanitizeFsSegment(payload.caseId, 'Fall');
    const caseUploadDir = resolveConfinedPath(uploadsDir, safeCaseSeg);
    ensureDir(caseUploadDir);

    const existingIdx = records.findIndex((r) => r.caseId === payload.caseId);
    const existingRecord: StoredFieldCaseRecord | null =
      existingIdx >= 0 ? records[existingIdx] : null;

    const mergedCaptures: StoredFieldCapture[] = existingRecord
      ? [...existingRecord.captures]
      : [];
    const knownCaptureIds = new Set(mergedCaptures.map((c) => c.captureId));
    let addedCaptures = 0;

    for (const rawCap of payload.captures ?? []) {
      if (!rawCap || typeof rawCap.captureId !== 'string' || !rawCap.captureId.trim()) {
        continue;
      }
      if (knownCaptureIds.has(rawCap.captureId)) {
        continue;
      }
      const parsed = parseImageDataUrl(rawCap.originalDataUrl);
      if (!parsed) continue;

      const safeCapSeg = sanitizeFsSegment(rawCap.captureId, `cap_${Date.now()}`);
      const filename = `${safeCapSeg}.${parsed.ext}`;
      const absFilePath = resolveConfinedPath(caseUploadDir, filename);
      fs.writeFileSync(absFilePath, parsed.buffer);

      mergedCaptures.push({
        captureId: rawCap.captureId,
        fingerLabel: rawCap.fingerLabel || 'Fingerabdruck',
        fingerType: rawCap.fingerType,
        fingerSide: rawCap.fingerSide,
        qualityScore: typeof rawCap.qualityScore === 'number' ? rawCap.qualityScore : 85,
        qualityLabel: rawCap.qualityLabel || 'Sehr klare Linien erkannt',
        capturedAt: rawCap.capturedAt || now,
        width: typeof rawCap.width === 'number' ? rawCap.width : 900,
        height: typeof rawCap.height === 'number' ? rawCap.height : 1160,
        originalRelPath: path.posix.join(safeCaseSeg, filename),
        mimeType: parsed.mimeType,
        ...sanitizeIncomingSeriesFields(rawCap),
      });
      knownCaptureIds.add(rawCap.captureId);
      addedCaptures++;
    }

    const updatedRecord: StoredFieldCaseRecord = {
      caseId: payload.caseId,
      lastName: payload.lastName.trim(),
      firstName: (payload.firstName || '').trim(),
      title: payload.title?.trim() || existingRecord?.title,
      createdAt: existingRecord?.createdAt || payload.createdAt || now,
      updatedAt: now,
      captures: mergedCaptures,
    };

    if (existingIdx >= 0) {
      records.splice(existingIdx, 1);
    }
    records.unshift(updatedRecord);

    atomicWriteJson(syncedIndexFile, records);

    return {
      caseId: updatedRecord.caseId,
      totalCaptures: updatedRecord.captures.length,
      addedCaptures,
      updatedAt: now,
    };
  }

  /**
   * Returns all persisted field cases with full-resolution originals loaded from disk.
   */
  function listHydratedFieldCases(): HydratedFieldCase[] {
    const records = readSyncedRecords();
    return records.map((rec) => {
      const hydratedCaptures = rec.captures
        .map((cap) => {
          try {
            const absPath = resolveConfinedPath(uploadsDir, ...cap.originalRelPath.split('/'));
            if (!fs.existsSync(absPath)) return null;
            const b64 = fs.readFileSync(absPath).toString('base64');
            return {
              captureId: cap.captureId,
              fingerLabel: cap.fingerLabel,
              fingerType: cap.fingerType,
              fingerSide: cap.fingerSide,
              qualityScore: cap.qualityScore,
              qualityLabel: cap.qualityLabel,
              capturedAt: cap.capturedAt,
              width: cap.width,
              height: cap.height,
              originalDataUrl: `data:${cap.mimeType};base64,${b64}`,
              ...(cap.captureSource ? { captureSource: cap.captureSource } : {}),
              ...(cap.captureGroupId ? { captureGroupId: cap.captureGroupId } : {}),
              ...(cap.seriesRole ? { seriesRole: cap.seriesRole } : {}),
              ...(typeof cap.seriesIndex === 'number' ? { seriesIndex: cap.seriesIndex } : {}),
              ...(typeof cap.angleDeltaDeg === 'number'
                ? { angleDeltaDeg: cap.angleDeltaDeg }
                : {}),
              ...(typeof cap.torchUsed === 'boolean' ? { torchUsed: cap.torchUsed } : {}),
              ...(typeof cap.isHardCaseSeries === 'boolean'
                ? { isHardCaseSeries: cap.isHardCaseSeries }
                : {}),
              ...(cap.sensorMode ? { sensorMode: cap.sensorMode } : {}),
            };
          } catch {
            return null;
          }
        })
        .filter((c): c is NonNullable<typeof c> => c !== null);

      return {
        caseId: rec.caseId,
        lastName: rec.lastName,
        firstName: rec.firstName,
        title: rec.title,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
        captures: hydratedCaptures,
      };
    });
  }

  /**
   * Multi-seat office workspace state (cases + admin settings) stored persistently on server disk
   * so all office PCs connected to the server stay synchronized.
   */
  function loadOfficeWorkspace<TCase = unknown, TSettings = unknown>(): {
    cases: TCase[] | null;
    settings: TSettings | null;
    updatedAt: string | null;
  } {
    const casesWrap = readJsonSafe<{ cases: TCase[]; updatedAt: string } | null>(
      officeCasesFile,
      null,
    );
    const settingsWrap = readJsonSafe<{ settings: TSettings; updatedAt: string } | null>(
      officeSettingsFile,
      null,
    );
    return {
      cases: casesWrap?.cases ?? null,
      settings: settingsWrap?.settings ?? null,
      updatedAt: casesWrap?.updatedAt ?? settingsWrap?.updatedAt ?? null,
    };
  }

  function saveOfficeCases(cases: unknown[]): string {
    const updatedAt = new Date().toISOString();
    atomicWriteJson(officeCasesFile, { cases, updatedAt });
    return updatedAt;
  }

  function saveOfficeSettings(settings: unknown): string {
    const updatedAt = new Date().toISOString();
    atomicWriteJson(officeSettingsFile, { settings, updatedAt });
    return updatedAt;
  }

  return {
    dataDir,
    upsertSyncedFieldCase,
    listHydratedFieldCases,
    loadOfficeWorkspace,
    saveOfficeCases,
    saveOfficeSettings,
  };
}
