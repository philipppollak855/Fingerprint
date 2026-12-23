import JSZip from 'jszip';
import type { FieldCase, FieldSettings } from '../field/types';
import { sanitizePathSegment } from '../utils/caseLogic';

/**
 * Office Sync & Transfer Service
 * ----------------------------------------------------------------------------
 * All office synchronization and desktop-compatible export calls are cleanly
 * encapsulated here so Supabase, Firebase, or a private company server can be
 * connected later by replacing only `syncCaseToOffice`.
 */

export interface SyncResult {
  ok: boolean;
  offline?: boolean;
  syncedAt?: string;
  message: string;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mimeMatch = /data:([^;]+);base64/i.exec(header || '');
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const binary = atob(base64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sends a completed field case to the office desktop system.
 * - Respects `settings.offlineSimulation` and browser connectivity so offline queuing can be tested.
 * - In Demo mode: simulates realistic staged transfer with progress feedback.
 * - In Custom Server mode: POSTs the full case payload to `settings.officeServerUrl`.
 */
export async function syncCaseToOffice(params: {
  fieldCase: FieldCase;
  settings: FieldSettings;
  onProgress?: (percent: number) => void;
}): Promise<SyncResult> {
  const { fieldCase, settings, onProgress } = params;

  const isOffline =
    settings.offlineSimulation ||
    (typeof navigator !== 'undefined' && navigator.onLine === false);

  if (isOffline) {
    return {
      ok: false,
      offline: true,
      message:
        'Keine Verbindung zum Büro. Der Fall bleibt sicher auf diesem Gerät gespeichert und wird gesendet, sobald wieder Netz besteht.',
    };
  }

  if (settings.syncMode === 'custom') {
    const endpoint = settings.officeServerUrl.trim();
    if (!endpoint) {
      return {
        ok: false,
        message:
          'Bitte hinterlegen Sie in den Einstellungen eine gültige Büro-Adresse oder wechseln Sie auf den Demo-Modus.',
      };
    }

    try {
      onProgress?.(25);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          caseId: fieldCase.caseId,
          lastName: fieldCase.lastName,
          firstName: fieldCase.firstName,
          title: fieldCase.title,
          createdAt: fieldCase.createdAt,
          status: fieldCase.status,
          syncStatus: 'synced',
          captures: fieldCase.captures,
        }),
      });
      onProgress?.(85);

      if (!response.ok) {
        return {
          ok: false,
          message:
            'Das Büro konnte die Daten gerade nicht entgegennehmen. Der Fall bleibt sicher auf dem Gerät gespeichert.',
        };
      }
      onProgress?.(100);
      return {
        ok: true,
        syncedAt: new Date().toISOString(),
        message: 'Fall wurde vollständig ans Büro übertragen.',
      };
    } catch {
      return {
        ok: false,
        offline: true,
        message:
          'Die Büro-Adresse ist derzeit nicht erreichbar. Der Fall bleibt sicher im lokalen Tresor gespeichert.',
      };
    }
  }

  // Clean Demo-Sync progression (also mirrors to local office server so AbdruckAtelier receives the case live)
  onProgress?.(18);
  await wait(220);
  onProgress?.(54);
  try {
    await fetch('/api/sync-case', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        caseId: fieldCase.caseId,
        lastName: fieldCase.lastName,
        firstName: fieldCase.firstName,
        title: fieldCase.title,
        createdAt: fieldCase.createdAt,
        status: 'completed',
        syncStatus: 'synced',
        captures: fieldCase.captures,
      }),
    });
  } catch {
    // Keep Demo-Sync working smoothly even if running purely static
  }
  onProgress?.(86);
  await wait(200);
  onProgress?.(100);

  return {
    ok: true,
    syncedAt: new Date().toISOString(),
    message: 'Fall ist sicher im Büro angekommen.',
  };
}

/**
 * Exports a field case as a desktop-app-compatible ZIP archive containing:
 * - `case.json` matching the exact schema { caseId, lastName, firstName, createdAt, status, syncStatus, captures[] }
 * - `original/` with unmodified full-resolution original photographs
 * - `vorschau/` with high-contrast ridge previews
 */
export async function exportCaseAsDesktopZip(fieldCase: FieldCase): Promise<{
  filename: string;
  fileCount: number;
}> {
  const zip = new JSZip();
  const baseSlug = `${sanitizePathSegment(fieldCase.lastName)}_${sanitizePathSegment(
    fieldCase.firstName || 'Person',
  )}`;

  const origFolder = zip.folder('original');
  const previewFolder = zip.folder('vorschau');

  const manifestCaptures = fieldCase.captures.map((cap, index) => {
    const fingerSlug = sanitizePathSegment(cap.fingerLabel || `Abdruck_${index + 1}`);
    const origFilename = `${baseSlug}_${index + 1}_${fingerSlug}_Original.jpg`;
    const previewFilename = `${baseSlug}_${index + 1}_${fingerSlug}_Kontrast.jpg`;

    origFolder?.file(origFilename, dataUrlToBlob(cap.originalDataUrl));
    if (cap.contrastPreviewDataUrl) {
      previewFolder?.file(previewFilename, dataUrlToBlob(cap.contrastPreviewDataUrl));
    }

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
      originalFile: `original/${origFilename}`,
      contrastPreviewFile: `vorschau/${previewFilename}`,
    };
  });

  const manifest = {
    caseId: fieldCase.caseId,
    lastName: fieldCase.lastName,
    firstName: fieldCase.firstName,
    title: fieldCase.title || '',
    createdAt: fieldCase.createdAt,
    status: fieldCase.status,
    syncStatus: fieldCase.syncStatus,
    captures: manifestCaptures,
  };

  zip.file('case.json', JSON.stringify(manifest, null, 2));

  const blob = await zip.generateAsync({ type: 'blob' });
  const datePart = fieldCase.createdAt.slice(0, 10);
  const filename = `Fallpaket_${baseSlug}_${datePart}.zip`;

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 5000);

  return {
    filename,
    fileCount: fieldCase.captures.length * 2 + 1,
  };
}
