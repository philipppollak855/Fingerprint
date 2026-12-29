import type { CaseItem, FingerprintPhoto, SeriesRole, SeriesSensorMode } from '../types';
import { DEFAULT_FINE_TUNE } from '../types';
import { formatDisplayName } from './caseLogic';

export interface IncomingFieldCapture {
  captureId: string;
  originalDataUrl: string;
  fingerLabel?: string;
  qualityScore?: number;
  captureSource?: 'skin' | 'inkpad';
  selectedChannelMode?: 'auto' | 'gb' | 'green' | 'blue';
  capturedAt?: string;
  captureGroupId?: string;
  seriesRole?: SeriesRole;
  seriesIndex?: number;
  angleDeltaDeg?: number;
  torchUsed?: boolean;
  isHardCaseSeries?: boolean;
  sensorMode?: SeriesSensorMode;
}

export interface IncomingFieldCase {
  caseId: string;
  lastName: string;
  firstName: string;
  title?: string;
  createdAt: string;
  captures?: IncomingFieldCapture[];
}

export interface MergeFieldResult {
  mergedCases: CaseItem[];
  changed: boolean;
  addedCaseCount: number;
  addedPhotoCount: number;
  highlightCaseId: string | null;
  summaryMessage: string | null;
}

function toFingerprintPhoto(
  cap: IncomingFieldCapture,
  caseId: string,
  fallbackDate: string,
  index: number,
  selectByDefault: boolean,
): FingerprintPhoto {
  const isInkpad = cap.captureSource === 'inkpad';
  return {
    id: cap.captureId || `field-photo-${caseId}-${index}`,
    label: cap.fingerLabel || `Aufnahme ${index + 1}`,
    capturedAt: (cap.capturedAt || fallbackDate).slice(0, 10),
    quality: (cap.qualityScore ?? 85) >= 65 ? 'Sehr scharf' : 'Gut geeignet',
    originalDataUrl: cap.originalDataUrl,
    selectedForProcessing: selectByDefault,
    captureSource: cap.captureSource,
    captureGroupId: cap.captureGroupId,
    seriesRole: cap.seriesRole,
    seriesIndex: cap.seriesIndex,
    angleDeltaDeg: cap.angleDeltaDeg,
    torchUsed: cap.torchUsed,
    isHardCaseSeries: cap.isHardCaseSeries,
    sensorMode: cap.sensorMode,
    fineTune: isInkpad
      ? {
          ...DEFAULT_FINE_TUNE,
          captureProfile: 'inkpad',
          channelMode: cap.selectedChannelMode ?? DEFAULT_FINE_TUNE.channelMode,
          suppressCreases: false,
        }
      : {
          ...DEFAULT_FINE_TUNE,
          channelMode: cap.selectedChannelMode ?? DEFAULT_FINE_TUNE.channelMode,
        },
  };
}

/**
 * Merges synced cases from the mobile field team into the Desktop Office App case list.
 * - New caseIds are inserted at the top as status "neu".
 * - Existing caseIds have any NEW captureIds appended without touching already-processed photos.
 *   If a completed case receives additional fingers later, its status re-opens to "in_bearbeitung".
 */
export function mergeIncomingFieldCases(
  existing: CaseItem[],
  incoming: IncomingFieldCase[],
): MergeFieldResult {
  const result = existing.map((c) => ({ ...c, photos: [...c.photos] }));
  const indexByCaseNumber = new Map<string, number>();
  result.forEach((c, idx) => indexByCaseNumber.set(c.caseNumber, idx));

  let addedCaseCount = 0;
  let addedPhotoCount = 0;
  let highlightCaseId: string | null = null;
  const updatedNames: string[] = [];
  const createdCases: CaseItem[] = [];

  for (const item of incoming) {
    if (!item?.caseId || !Array.isArray(item.captures) || item.captures.length === 0) {
      continue;
    }

    const capturedDate = (item.createdAt || new Date().toISOString()).slice(0, 10);
    const existingIdx = indexByCaseNumber.get(item.caseId);

    if (existingIdx !== undefined) {
      // Incremental merge: append any newly captured fingers onto the existing case
      const currentCase = result[existingIdx];
      const knownPhotoIds = new Set(currentCase.photos.map((p) => p.id));
      const newPhotos: FingerprintPhoto[] = [];

      item.captures.forEach((cap, idx) => {
        if (!cap?.originalDataUrl) return;
        const photoId = cap.captureId || `field-photo-${item.caseId}-${idx}`;
        if (knownPhotoIds.has(photoId)) return;
        knownPhotoIds.add(photoId);
        newPhotos.push(toFingerprintPhoto(cap, item.caseId, capturedDate, idx, true));
      });

      if (newPhotos.length > 0) {
        result[existingIdx] = {
          ...currentCase,
          status: currentCase.status === 'erledigt' ? 'in_bearbeitung' : currentCase.status,
          photos: [...currentCase.photos, ...newPhotos],
        };
        addedPhotoCount += newPhotos.length;
        highlightCaseId = currentCase.id;
        updatedNames.push(formatDisplayName(currentCase));
      }
      continue;
    }

    // Brand-new case from field team
    const validCaptures = item.captures.filter((c) => Boolean(c?.originalDataUrl));
    if (validCaptures.length === 0) continue;

    const firstGroupId = validCaptures[0]?.captureGroupId;

    const newCase: CaseItem = {
      id: `synced-${item.caseId}`,
      caseNumber: item.caseId,
      firstName: item.firstName || '',
      lastName: item.lastName || 'Unbekannt',
      capturedAt: capturedDate,
      status: 'neu',
      photos: validCaptures.map((cap, idx) =>
        toFingerprintPhoto(
          cap,
          item.caseId,
          capturedDate,
          idx,
          firstGroupId ? cap.captureGroupId === firstGroupId : idx === 0,
        ),
      ),
    };
    createdCases.push(newCase);
    indexByCaseNumber.set(newCase.caseNumber, -1); // prevent duplicate within same batch
    addedCaseCount++;
    addedPhotoCount += newCase.photos.length;
    if (!highlightCaseId) {
      highlightCaseId = newCase.id;
    }
  }

  const changed = addedCaseCount > 0 || addedPhotoCount > 0;
  const mergedCases = createdCases.length > 0 ? [...createdCases, ...result] : result;

  let summaryMessage: string | null = null;
  if (addedCaseCount > 0 && updatedNames.length === 0) {
    summaryMessage =
      addedCaseCount === 1
        ? `1 neuer Fall aus dem Außenteam empfangen (${formatDisplayName(createdCases[0])}).`
        : `${addedCaseCount} neue Fälle aus dem Außenteam empfangen.`;
  } else if (addedCaseCount === 0 && updatedNames.length > 0) {
    summaryMessage =
      addedPhotoCount === 1
        ? `1 nachgereichter Fingerabdruck für ${updatedNames[0]} empfangen.`
        : `${addedPhotoCount} nachgereichte Fingerabdrücke (${updatedNames.join(', ')}) empfangen.`;
  } else if (addedCaseCount > 0 && updatedNames.length > 0) {
    summaryMessage = `${addedCaseCount} neue Fälle und ${addedPhotoCount} Aufnahmen aus dem Außenteam übernommen.`;
  }

  return {
    mergedCases,
    changed,
    addedCaseCount,
    addedPhotoCount,
    highlightCaseId,
    summaryMessage,
  };
}
