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
}

export interface WritableFilePayload {
  filename: string;
  dataUrl: string;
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
          "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2' | Select-Object DeviceID,VolumeName | ConvertTo-Json -Compress",
        ],
        { timeout: 3500 },
      );

      const trimmed = stdout.trim();
      if (trimmed) {
        const parsed = JSON.parse(trimmed) as
          | { DeviceID?: string; VolumeName?: string }
          | Array<{ DeviceID?: string; VolumeName?: string }>;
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
      });
    }
  }

  return drives;
}

/**
 * Writes finished handover files + attachments directly onto a verified removable USB drive.
 */
export async function writeHandoverToLocalUsb(params: {
  drivePath: string;
  folderName: string;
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

  const safeFolder = sanitizeFsSegment(params.folderName, 'Fingerabdruck');
  const targetDir = resolveConfinedPath(matched.mountPath, safeFolder);
  fs.mkdirSync(targetDir, { recursive: true });

  let written = 0;
  for (const file of params.files) {
    const buf = decodeDataUrlToBuffer(file.dataUrl);
    if (!buf) continue;
    const safeName = sanitizeFilename(file.filename, `Datei_${written + 1}`);
    const outPath = resolveConfinedPath(targetDir, safeName);
    fs.writeFileSync(outPath, buf);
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
 */
export function writeCaseToLocalArchive(params: {
  archiveBaseDir: string;
  segments: string[];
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

  const caseDir = resolveConfinedPath(baseDir, ...safeSegments);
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
