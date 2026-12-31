import type { FingerprintPhoto } from '../types';

export interface MergeCloudPhotosParams {
  localPhotos: FingerprintPhoto[];
  cloudPhotos: FingerprintPhoto[];
  /** True when the case has unsynced local changes, an upload in flight, or just wrote to Cloud */
  protectCaseLocally: boolean;
  /** Photo IDs explicitly edited by the user in this browser session */
  locallyEditedPhotoIds: ReadonlySet<string>;
}

export interface MergeCloudPhotosResult {
  photos: FingerprintPhoto[];
  addedPhotoCount: number;
}

/**
 * Reconciles incoming Firestore cloud photos with local desktop/mobile office state.
 *
 * Guarantees:
 * - Local photo array order is preserved so indices/carousels never jump unexpectedly.
 * - Any photo edited locally (selection toggled, template picked, fine-tuned, or rendered)
 *   or belonging to a recently-written case NEVER has its `selectedForProcessing` or edits
 *   reverted by a stale Firestore `onSnapshot` cache echo.
 * - Brand-new photos uploaded by the mobile field team are cleanly appended at the end.
 */
export function mergeCloudCasePhotosPreservingLocal({
  localPhotos,
  cloudPhotos,
  protectCaseLocally,
  locallyEditedPhotoIds,
}: MergeCloudPhotosParams): MergeCloudPhotosResult {
  const cloudById = new Map(cloudPhotos.map((p) => [p.id, p]));
  const mergedPhotos: FingerprintPhoto[] = [];
  const seenIds = new Set<string>();

  // 1. Walk existing local photos first to preserve stable ordering
  for (const localP of localPhotos) {
    seenIds.add(localP.id);
    const cloudP = cloudById.get(localP.id);
    if (!cloudP) {
      // Local-only photo not yet uploaded to cloud
      mergedPhotos.push(localP);
      continue;
    }

    const keepLocalEdits =
      protectCaseLocally ||
      locallyEditedPhotoIds.has(localP.id) ||
      Boolean(localP.finalPreviewDataUrl) ||
      Boolean(localP.aiInkPrintDataUrl) ||
      (Array.isArray(localP.selectedTemplates) && localP.selectedTemplates.length > 0);

    const mergedAiInk = localP.aiInkPrintDataUrl ?? cloudP.aiInkPrintDataUrl;

    mergedPhotos.push({
      ...cloudP,
      captureGroupId: cloudP.captureGroupId ?? localP.captureGroupId,
      seriesRole: cloudP.seriesRole ?? localP.seriesRole,
      seriesIndex: cloudP.seriesIndex ?? localP.seriesIndex,
      angleDeltaDeg: cloudP.angleDeltaDeg ?? localP.angleDeltaDeg,
      torchUsed: cloudP.torchUsed ?? localP.torchUsed,
      isHardCaseSeries: cloudP.isHardCaseSeries ?? localP.isHardCaseSeries,
      sensorMode: cloudP.sensorMode ?? localP.sensorMode,
      excludedFromFusion:
        keepLocalEdits || typeof localP.excludedFromFusion === 'boolean'
          ? localP.excludedFromFusion
          : cloudP.excludedFromFusion,
      forcedIntoFusion:
        keepLocalEdits || typeof localP.forcedIntoFusion === 'boolean'
          ? localP.forcedIntoFusion
          : cloudP.forcedIntoFusion,
      manualAlignment: localP.manualAlignment ?? cloudP.manualAlignment,
      selectedForProcessing: keepLocalEdits
        ? localP.selectedForProcessing
        : cloudP.selectedForProcessing,
      templateId: keepLocalEdits ? (localP.templateId ?? cloudP.templateId) : cloudP.templateId,
      selectedTemplates:
        localP.selectedTemplates && localP.selectedTemplates.length > 0
          ? localP.selectedTemplates
          : cloudP.selectedTemplates,
      cardText: localP.cardText ?? cloudP.cardText,
      fineTune: keepLocalEdits ? localP.fineTune : cloudP.fineTune,
      fingertipMask: keepLocalEdits
        ? (localP.fingertipMask ?? cloudP.fingertipMask)
        : cloudP.fingertipMask,
      processedMode: keepLocalEdits
        ? (localP.processedMode ?? cloudP.processedMode)
        : cloudP.processedMode,
      aiQualityNote: keepLocalEdits
        ? (localP.aiQualityNote ?? cloudP.aiQualityNote)
        : cloudP.aiQualityNote,
      approvedForHandover: keepLocalEdits
        ? (localP.approvedForHandover ?? cloudP.approvedForHandover)
        : cloudP.approvedForHandover,
      processedBaseDataUrl: localP.processedBaseDataUrl,
      finalPreviewDataUrl: localP.finalPreviewDataUrl,
      aiInkPrintDataUrl: mergedAiInk,
      exportJpgDataUrl: localP.exportJpgDataUrl,
      exportTransparentPngDataUrl: localP.exportTransparentPngDataUrl,
      exportSvgDataUrl: localP.exportSvgDataUrl,
      exportInkJpgDataUrl: localP.exportInkJpgDataUrl ?? mergedAiInk,
      exportCardPngDataUrl: localP.exportCardPngDataUrl,
    });
  }

  // 2. Append any genuinely new photos arriving from the field app via cloud
  let addedPhotoCount = 0;
  for (const cloudP of cloudPhotos) {
    if (seenIds.has(cloudP.id)) continue;
    seenIds.add(cloudP.id);
    mergedPhotos.push(cloudP);
    addedPhotoCount++;
  }

  return { photos: mergedPhotos, addedPhotoCount };
}

/**
 * Resolves which photo should be active for editing without unexpectedly snapping back
 * to the 1st photo when the user explicitly focused or selected the 2nd/Nth photo.
 */
export function resolveActiveWorkingPhotoId(
  workingPhotos: ReadonlyArray<{ id: string }>,
  currentActiveId: string | null | undefined,
  preferredPhotoId?: string | null,
): string {
  if (workingPhotos.length === 0) return '';
  if (currentActiveId && workingPhotos.some((p) => p.id === currentActiveId)) {
    return currentActiveId;
  }
  if (preferredPhotoId && workingPhotos.some((p) => p.id === preferredPhotoId)) {
    return preferredPhotoId;
  }
  return workingPhotos[0].id;
}

/**
 * Resolves a stable photo index from a focused photo ID so carousel position never
 * snaps back to index 0 when photos update or get re-rendered.
 */
export function resolveFocusedPhotoIndex(
  photos: ReadonlyArray<{ id: string }>,
  focusedPhotoId: string | null | undefined,
): number {
  if (photos.length === 0) return 0;
  if (focusedPhotoId) {
    const idx = photos.findIndex((p) => p.id === focusedPhotoId);
    if (idx >= 0) return idx;
  }
  return 0;
}
