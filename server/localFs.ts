import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  isBlockedSystemDrive,
  resolveConfinedPath,
  sanitizeFilename,
  sanitizeFsSegment,
} from './security';

const execFileAsync = promisify(execFile);

export interface RemovableDriveInfo {
  id: string;
  label: string;
  mountPath: string;
  totalBytes?: number;
  freeBytes?: number;
}

export interface WritableFilePayload {
  filename: string;
  dataUrl: string;
}

function readDiskSpaceStats(targetPath: string): { totalBytes?: number; freeBytes?: number } {
  try {
    if (typeof fs.statfsSync === 'function') {
      const stats = fs.statfsSync(targetPath);
      const bsize = Number(stats.bsize);
      const blocks = Number(stats.blocks);
      const bavail = Number(stats.bavail);
      if (Number.isFinite(bsize) && Number.isFinite(blocks) && blocks > 0) {
        return {
          totalBytes: blocks * bsize,
          freeBytes: Number.isFinite(bavail) ? Math.max(0, bavail * bsize) : undefined,
        };
      }
    }
  } catch {
    // Ignore unsupported filesystem stats
  }
  return {};
}

function decodeDataUrlToBuffer(dataUrl: string): Buffer | null {
  const idx = (dataUrl || '').indexOf(',');
  if (idx < 0) return null;
  const header = dataUrl.slice(0, idx);
  if (!/;base64$/i.test(header)) return null;
  const base64 = dataUrl.slice(idx + 1).trim();
  if (!base64) return null;
  return Buffer.from(base64, 'base64');
}

/**
 * Safely detects removable USB drives on Windows, macOS, and Linux without shell injection.
 * System drives (such as Windows C:\ or POSIX /) are strictly excluded.
 */
export async function detectRemovableDrives(): Promise<RemovableDriveInfo[]> {
  const drives: RemovableDriveInfo[] = [];

  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2' | Select-Object DeviceID,VolumeName,Size,FreeSpace | ConvertTo-Json -Compress",
        ],
        { timeout: 3500 },
      );

      const trimmed = stdout.trim();
      if (trimmed) {
        const parsed = JSON.parse(trimmed) as
          | { DeviceID?: string; VolumeName?: string; Size?: number; FreeSpace?: number }
          | Array<{ DeviceID?: string; VolumeName?: string; Size?: number; FreeSpace?: number }>;
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          if (!item?.DeviceID) continue;
          const mountPath = `${item.DeviceID}\\`;
          if (isBlockedSystemDrive(mountPath)) continue;
          drives.push({
            id: item.DeviceID,
            label: item.VolumeName
              ? `${item.VolumeName} (${item.DeviceID})`
              : `USB-Stick (${item.DeviceID})`,
            mountPath,
            totalBytes: typeof item.Size === 'number' && item.Size > 0 ? item.Size : undefined,
            freeBytes:
              typeof item.FreeSpace === 'number' && item.FreeSpace >= 0
                ? item.FreeSpace
                : undefined,
          });
        }
      }
    } else if (process.platform === 'darwin') {
      const volumesRoot = '/Volumes';
      if (fs.existsSync(volumesRoot)) {
        for (const entry of fs.readdirSync(volumesRoot)) {
          const full = path.join(volumesRoot, entry);
          if (isBlockedSystemDrive(full)) continue;
          try {
            const stat = fs.lstatSync(full);
            if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
            drives.push({
              id: full,
              label: `${entry} (Wechseldatenträger)`,
              mountPath: full,
              ...readDiskSpaceStats(full),
            });
          } catch {
            // Skip unreadable mount
          }
        }
      }
    } else if (process.platform === 'linux') {
      // Check /sys/block/*/removable === 1 and map mounted partitions from /proc/mounts
      const removableDevices = new Set<string>();
      if (fs.existsSync('/sys/block')) {
        for (const dev of fs.readdirSync('/sys/block')) {
          try {
            const remFlag = fs.readFileSync(`/sys/block/${dev}/removable`, 'utf8').trim();
            if (remFlag === '1') {
              removableDevices.add(dev);
            }
          } catch {
            // ignore
          }
        }
      }

      if (removableDevices.size > 0 && fs.existsSync('/proc/mounts')) {
        const mounts = fs.readFileSync('/proc/mounts', 'utf8').split('\n');
        for (const line of mounts) {
          const parts = line.split(' ');
          if (parts.length < 2) continue;
          const devPath = parts[0];
          const mountPoint = parts[1].replace(/\\040/g, ' ');
          if (!devPath.startsWith('/dev/')) continue;
          const devName = path.basename(devPath);
          const matchesRemovable = Array.from(removableDevices).some((base) =>
            devName.startsWith(base),
          );
          if (!matchesRemovable || isBlockedSystemDrive(mountPoint)) continue;
          drives.push({
            id: mountPoint,
            label: `${path.basename(mountPoint) || 'USB-Stick'} (${mountPoint})`,
            mountPath: mountPoint,
            ...readDiskSpaceStats(mountPoint),
          });
        }
      }
    }
  } catch {
    // Graceful empty list in restricted sandbox / cloud container
  }

  // Optional explicit local USB mount directory for testing or custom Linux mountpoints
  const customUsbDir = process.env.LOCAL_USB_MOUNT_DIR?.trim();
  if (customUsbDir && !isBlockedSystemDrive(customUsbDir) && fs.existsSync(customUsbDir)) {
    const resolved = path.resolve(customUsbDir);
    if (!drives.some((d) => path.resolve(d.mountPath) === resolved)) {
      drives.push({
        id: resolved,
        label: `USB-Laufwerk (${path.basename(resolved)})`,
        mountPath: resolved,
        ...readDiskSpaceStats(resolved),
      });
    }
  }

  return drives;
}

/**
 * Ensures a directory exists without calling `fs.mkdirSync` on an already-existing
 * directory or Windows drive root (e.g. `G:\`), where Node.js on Windows throws
 * `EPERM: operation not permitted, mkdir 'G:\'`.
 */
export function ensureDirectoryExists(dirPath: string): void {
  const normalized = dirPath.trim();
  try {
    if (fs.existsSync(normalized) && fs.statSync(normalized).isDirectory()) {
      return;
    }
  } catch {
    // Fall through to root check / mkdirSync
  }

  // Windows drive root (e.g. "G:\", "G:/", "G:") can never be created with mkdir
  if (/^[a-zA-Z]:[\\/]?$/.test(normalized)) {
    throw new Error(
      `Das Laufwerk ${normalized} ist nicht erreichbar. Bitte prüfen Sie, ob der USB-Stick korrekt eingesteckt ist.`,
    );
  }

  fs.mkdirSync(normalized, { recursive: true });
}

const CASE_MARKER_FILENAME = '.abdruck-fall.json';

interface FolderCaseMarker {
  caseId?: string;
  caseNumber?: string;
  updatedAt?: string;
}

function readCaseMarkerFromDisk(dirPath: string): FolderCaseMarker | null {
  try {
    const markerPath = path.join(dirPath, CASE_MARKER_FILENAME);
    if (!fs.existsSync(markerPath)) return null;
    const raw = fs.readFileSync(markerPath, 'utf8');
    const parsed = JSON.parse(raw) as FolderCaseMarker;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Guarantees that writing a case folder onto a USB drive or company archive NEVER merges into
 * or overwrites an existing folder belonging to another case (or an unmarked pre-existing folder).
 * - When `writeMarker` is false (customer USB sticks): NEVER creates `.abdruck-fall.json`.
 *   Any pre-existing folder simply advances cleanly to `desiredName_2`, `desiredName_3`, ...
 * - When `writeMarker` is true (internal company archive): reuses the exact same `caseId` folder
 *   safely and creates `_2`, `_3`, ... on any collision with a different case or unmarked folder.
 */
function resolveNonCollidingFsDir(
  parentDir: string,
  desiredName: string,
  caseId?: string,
  caseNumber?: string,
  options: { writeMarker?: boolean } = {},
): string {
  const writeMarker = options.writeMarker !== false;
  const normalizedCaseId = (caseId || '').trim();

  for (let attempt = 1; attempt < 10_000; attempt++) {
    const candidateName = attempt === 1 ? desiredName : `${desiredName}_${attempt}`;
    const candidatePath = resolveConfinedPath(parentDir, candidateName);

    if (!fs.existsSync(candidatePath)) {
      fs.mkdirSync(candidatePath, { recursive: true });
      if (writeMarker && normalizedCaseId) {
        const marker: FolderCaseMarker = {
          caseId: normalizedCaseId,
          caseNumber: caseNumber?.trim() || undefined,
          updatedAt: new Date().toISOString(),
        };
        fs.writeFileSync(
          resolveConfinedPath(candidatePath, CASE_MARKER_FILENAME),
          JSON.stringify(marker, null, 2),
          'utf8',
        );
      }
      return candidatePath;
    }

    if (writeMarker && normalizedCaseId) {
      const existingMarker = readCaseMarkerFromDisk(candidatePath);
      if (existingMarker?.caseId === normalizedCaseId) {
        fs.writeFileSync(
          resolveConfinedPath(candidatePath, CASE_MARKER_FILENAME),
          JSON.stringify(
            {
              caseId: normalizedCaseId,
              caseNumber: caseNumber?.trim() || existingMarker.caseNumber,
              updatedAt: new Date().toISOString(),
            },
            null,
            2,
          ),
          'utf8',
        );
        return candidatePath;
      }
    }
  }

  const fallbackPath = resolveConfinedPath(parentDir, `${desiredName}_${Date.now()}`);
  fs.mkdirSync(fallbackPath, { recursive: true });
  return fallbackPath;
}

/**
 * Writes finished handover files + global attachments directly into the root of a verified
 * removable customer USB drive — NO case subfolder and NEVER any hidden metadata files.
 */
export async function writeHandoverToLocalUsb(params: {
  drivePath: string;
  folderName?: string;
  caseId?: string;
  caseNumber?: string;
  files: WritableFilePayload[];
}): Promise<{ folderPath: string; fileCount: number }> {
  if (isBlockedSystemDrive(params.drivePath)) {
    throw new Error('Systemlaufwerke sind aus Sicherheitsgründen gesperrt.');
  }

  const detected = await detectRemovableDrives();
  const normalizedRequested = path.resolve(params.drivePath);
  const matched = detected.find((d) => path.resolve(d.mountPath) === normalizedRequested);
  if (!matched) {
    throw new Error(
      'Der ausgewählte USB-Stick wurde nicht mehr erkannt. Bitte prüfen Sie die Verbindung.',
    );
  }

  const targetDir = path.resolve(matched.mountPath);
  ensureDirectoryExists(targetDir);

  let written = 0;
  for (const file of params.files) {
    const buf = decodeDataUrlToBuffer(file.dataUrl);
    if (!buf) continue;
    const safeName = sanitizeFilename(file.filename, `Datei_${written + 1}`);
    const outPath = resolveConfinedPath(targetDir, safeName);
    try {
      fs.writeFileSync(outPath, buf);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') {
        throw new Error(
          `Kein Schreibzugriff auf ${targetDir} (${safeName}). Bitte prüfen Sie, ob der USB-Stick schreibgeschützt ist oder eine Datei geöffnet ist.`,
        );
      }
      throw err;
    }
    written++;
  }

  return {
    folderPath: targetDir,
    fileCount: written,
  };
}

/**
 * Writes original and finished files directly into the configured company archive base path
 * without needing a manual browser folder picker dialog.
 * Never overwrites or merges into an existing folder belonging to a different case.
 */
export function writeCaseToLocalArchive(params: {
  archiveBaseDir: string;
  segments: string[];
  caseId?: string;
  caseNumber?: string;
  originalFiles: WritableFilePayload[];
  finishedFiles: WritableFilePayload[];
}): { archivePath: string; fileCount: number } {
  const baseDir = (params.archiveBaseDir || '').trim();
  if (!baseDir) {
    throw new Error('Kein festes Firmenarchiv in der Server-Konfiguration hinterlegt.');
  }
  if (isBlockedSystemDrive(baseDir)) {
    throw new Error('Das konfigurierte Archiv-Verzeichnis liegt auf einem gesperrten Systempfad.');
  }

  const safeSegments = (params.segments || [])
    .map((s) => sanitizeFsSegment(s, ''))
    .filter(Boolean);
  if (safeSegments.length === 0) {
    throw new Error('Ungültige Archiv-Ordnerstruktur.');
  }

  const parentSegments = safeSegments.slice(0, -1);
  const leafSegment = safeSegments[safeSegments.length - 1];
  const parentDir =
    parentSegments.length > 0 ? resolveConfinedPath(baseDir, ...parentSegments) : path.resolve(baseDir);
  ensureDirectoryExists(parentDir);

  const caseDir = resolveNonCollidingFsDir(
    parentDir,
    leafSegment,
    params.caseId,
    params.caseNumber,
  );
  const origDir = resolveConfinedPath(caseDir, '01_Original');
  const doneDir = resolveConfinedPath(caseDir, '02_Fertig');
  fs.mkdirSync(origDir, { recursive: true });
  fs.mkdirSync(doneDir, { recursive: true });

  let written = 0;
  for (const file of params.originalFiles) {
    const buf = decodeDataUrlToBuffer(file.dataUrl);
    if (!buf) continue;
    const safeName = sanitizeFilename(file.filename, `Original_${written + 1}`);
    const outPath = resolveConfinedPath(origDir, safeName);
    fs.writeFileSync(outPath, buf);
    written++;
  }

  for (const file of params.finishedFiles) {
    const buf = decodeDataUrlToBuffer(file.dataUrl);
    if (!buf) continue;
    const safeName = sanitizeFilename(file.filename, `Fertig_${written + 1}`);
    const outPath = resolveConfinedPath(doneDir, safeName);
    fs.writeFileSync(outPath, buf);
    written++;
  }

  return {
    archivePath: caseDir,
    fileCount: written,
  };
}
