import JSZip from 'jszip';
import type { FieldCapture, FieldCase, FieldSettings } from '../field/types';
import { sanitizePathSegment } from '../utils/caseLogic';
import { normalizeSyncEndpoint } from '../utils/syncEndpoints';
import { buildAuthHeaders } from './authTokenStore';

/**
 * Office Sync & Transfer Service
 * ----------------------------------------------------------------------------
 * Uploads full-resolution original captures one-by-one (stripping contrastPreviewDataUrl)
 * so large multi-finger cases never hit payload size limits, attaches the Bearer token
 * when configured, and supports desktop-compatible ZIP fallback export.
 */

export interface SyncResult {
  ok: boolean;
  offline?: boolean;
  unauthorized?: boolean;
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
 * Strips `contrastPreviewDataUrl` before uploading so network bandwidth and server
 * payload size stay minimal while full-resolution originals arrive intact.
 */
function stripCaptureForUpload(cap: FieldCapture) {
  return {
    captureId: cap.captureId,
    originalDataUrl: cap.originalDataUrl,
    fingerType: cap.fingerType,
    fingerSide: cap.fingerSide,
    fingerLabel: cap.fingerLabel,
    qualityScore: cap.qualityScore,
    qualityLabel: cap.qualityLabel,
    capturedAt: cap.capturedAt,
    width: cap.width,
    height: cap.height,
  };
}

async function uploadCaseCapturesIndividually(params: {
  endpoint: string;
  fieldCase: FieldCase;
  onProgress?: (percent: number) => void;
}): Promise<{ ok: boolean; status?: number; message?: string }> {
  const { endpoint, fieldCase, onProgress } = params;
  const total = Math.max(1, fieldCase.captures.length);

  for (let i = 0; i < fieldCase.captures.length; i++) {
    const singleCapture = stripCaptureForUpload(fieldCase.captures[i]);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        caseId: fieldCase.caseId,
        lastName: fieldCase.lastName,
        firstName: fieldCase.firstName,
        title: fieldCase.title,
        createdAt: fieldCase.createdAt,
        status: 'completed',
        syncStatus: 'synced',
        captures: [singleCapture],
      }),
    });

    if (!res.ok) {
      let msg =
        res.status === 401
          ? 'Der Geräte-Sicherheitsschlüssel wurde vom Büro-Server nicht akzeptiert. Bitte in den Einstellungen prüfen.'
          : 'Das Büro konnte die Daten gerade nicht entgegennehmen. Der Fall bleibt sicher auf dem Gerät gespeichert.';
      try {
        const errJson = (await res.json()) as { message?: string };
        if (errJson?.message) msg = errJson.message;
      } catch {
        // use default German message
      }
      return { ok: false, status: res.status, message: msg };
    }

    onProgress?.(Math.min(96, Math.round(((i + 1) / total) * 90) + 6));
  }

  onProgress?.(100);
  return { ok: true };
}

/**
 * Sends a completed field case to the office desktop system.
 * - Respects `settings.offlineSimulation` and browser connectivity.
 * - Uploads each original photo individually (without contrastPreviewDataUrl) to avoid payload limits.
 * - Automatically appends `/api/sync-case` when only a base company URL is configured.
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
    const endpoint = normalizeSyncEndpoint(settings.officeServerUrl);
    if (!endpoint) {
      return {
        ok: false,
        message:
          'Bitte hinterlegen Sie in den Einstellungen eine gültige Büro-Adresse oder wechseln Sie auf den Demo-Modus.',
      };
    }

    try {
      onProgress?.(10);
      const upload = await uploadCaseCapturesIndividually({
        endpoint,
        fieldCase,
        onProgress,
      });

      if (!upload.ok) {
        return {
          ok: false,
          unauthorized: upload.status === 401,
          message:
            upload.message ||
            'Das Büro konnte die Daten gerade nicht entgegennehmen. Der Fall bleibt sicher auf dem Gerät gespeichert.',
        };
      }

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

  // Demo-Sync progression: mirrors captures individually to local /api/sync-case so AbdruckAtelier receives them live
  onProgress?.(14);
  await wait(160);
  try {
    await uploadCaseCapturesIndividually({
      endpoint: '/api/sync-case',
      fieldCase,
      onProgress,
    });
  } catch {
    onProgress?.(70);
    await wait(180);
    onProgress?.(100);
  }

  return {
    ok: true,
    syncedAt: new Date().toISOString(),
    message: 'Fall ist sicher im Büro angekommen.',
  };
}

/**
 * Exports a field case as a desktop-app-compatible ZIP archive containing:
 * - `case.json` matching { caseId, lastName, firstName, createdAt, status, syncStatus, captures[] }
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
