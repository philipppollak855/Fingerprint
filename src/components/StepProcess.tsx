import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Contrast,
  Flashlight,
  KeyRound,
  Layers,
  Loader2,
  RotateCcw,
  RotateCw,
  Sliders,
  Sparkles,
  Type,
} from 'lucide-react';
import type {
  AdminSettings,
  CaseItem,
  FineTuneSettings,
  FingerprintPhoto,
  ManualAlignment,
  FingertipMaskRect,
  MemorialCardText,
  RidgeChannelMode,
  StyleTemplateId,
  ViewerMode,
} from '../types';
import { DEFAULT_FINE_TUNE, STYLE_TEMPLATES } from '../types';
import { nextSeriesInclusion } from '../utils/seriesInclusion';
import { formatCardFullName } from '../utils/caseLogic';
import type { ForensicDiagnostics } from '../utils/fingerprintExtractor';
import {
  applyConfidencePostMaskToAiInk,
  fuseSeriesPhotoDataUrls,
  processFingerprintOutputs,
  rasterizeSvgDataUrlToWhitePng,
  type SeriesFusionBundle,
} from '../utils/imageProcessor';
import { SOURCE_OWNER_PALETTE } from '../utils/multiViewFusion';
import {
  deduplicateOfficeProcessingUnits,
  getSeriesMembersForPhoto,
  getSeriesRoleLabel,
} from '../utils/seriesGrouping';
import {
  ALL_STYLE_TEMPLATE_IDS,
  getPhotoSelectedTemplates,
  getTemplateShortLabel,
  resolveEffectiveAiInk,
  resolvePreviewTemplate,
  shouldAutoGenerateAiInk,
  toggleTemplateSelection,
} from '../utils/templateSelection';
import { resolveActiveWorkingPhotoId } from '../utils/photoSelection';
import {
  DEFAULT_CARD_PRINT_ROTATION,
  DEFAULT_CARD_PRINT_SCALE,
  DEFAULT_MEMORIAL_SUBTITLE,
  MAX_CARD_PRINT_ROTATION,
  MAX_CARD_PRINT_SCALE,
  MEMORIAL_CARD_SUBTITLE_PRESETS,
  MIN_CARD_PRINT_ROTATION,
  MIN_CARD_PRINT_SCALE,
  normalizeCardRotationDeg,
  resolveCardPrintTransform,
  resolveMemorialCardAppearance,
} from '../utils/cardText';
import {
  requestAiInkHandprint,
  requestAutomaticExtraction,
} from '../services/geminiService';
import { CompareSlider, type SourceMapLegendItem } from './CompareSlider';
import FusionProgressBar from './FusionProgressBar';
import TwoPointAlignModal from './TwoPointAlignModal';

interface StepProcessProps {
  caseItem: CaseItem;
  settings: AdminSettings;
  initialPhotoId?: string | null;
  onUpdatePhoto: (photoId: string, updater: (photo: FingerprintPhoto) => FingerprintPhoto) => void;
  onBackToSelect: () => void;
  onApproveAndContinue: () => void;
  onOpenAiSettings?: () => void;
}

const KEY_ACTION_ERROR_CODES = new Set([
  'NOT_CONFIGURED',
  'KEY_INVALID',
  'QUOTA_OR_BILLING',
  'MODEL_UNAVAILABLE',
]);

function TemplateMiniPreview({ templateId }: { templateId: StyleTemplateId }) {
  if (templateId === 'classic-white') {
    return (
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#DFD9CC] bg-white">
        <svg viewBox="0 0 40 48" className="h-7 w-6 text-[#1B1A18]" fill="none">
          <ellipse cx="20" cy="24" rx="13" ry="18" stroke="currentColor" strokeWidth="1.5" strokeDasharray="6 3" />
          <ellipse cx="20" cy="24" rx="9" ry="13" stroke="currentColor" strokeWidth="1.6" />
          <ellipse cx="20" cy="24" rx="5" ry="8" stroke="currentColor" strokeWidth="1.6" />
          <path d="M20 19v10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </div>
    );
  }
  if (templateId === 'engraving-transparent') {
    return (
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-dashed border-[#C7C1B5] bg-[#FAF8F4]">
        <svg viewBox="0 0 40 48" className="h-7 w-6 text-[#161615]" fill="none">
          <ellipse cx="20" cy="24" rx="13" ry="18" stroke="currentColor" strokeWidth="1.8" strokeDasharray="8 2.5" />
          <ellipse cx="20" cy="24" rx="9" ry="13" stroke="currentColor" strokeWidth="1.8" />
          <ellipse cx="20" cy="24" rx="5" ry="8" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      </div>
    );
  }
  if (templateId === 'ink-handprint') {
    return (
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#D8D4CB] bg-[#F4F3F0]">
        <svg viewBox="0 0 40 48" className="h-7 w-6 text-[#272A30]" fill="none">
          <ellipse cx="20" cy="24" rx="13" ry="18" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.45" strokeDasharray="5 2.5" />
          <ellipse cx="20" cy="24" rx="9.5" ry="13.5" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.78" strokeDasharray="9 1.5" />
          <ellipse cx="20" cy="24" rx="5.5" ry="8.5" stroke="currentColor" strokeWidth="1.75" strokeOpacity="0.92" />
          <path d="M20 19.5v9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      </div>
    );
  }
  return (
    <div className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl border border-[#C7AD7F] bg-[#FAF6EC] p-1">
      <div className="flex h-full w-full flex-col items-center justify-between rounded-md border border-[#C7AD7F]/60 py-1">
        <svg viewBox="0 0 40 48" className="h-5 w-4 text-[#2E2B26]" fill="none">
          <ellipse cx="20" cy="24" rx="12" ry="17" stroke="currentColor" strokeWidth="1.6" />
          <ellipse cx="20" cy="24" rx="7" ry="11" stroke="currentColor" strokeWidth="1.6" />
        </svg>
        <span className="h-[1.5px] w-4 rounded-full bg-[#A98650]" />
      </div>
    </div>
  );
}

export function StepProcess({
  caseItem,
  settings,
  initialPhotoId,
  onUpdatePhoto,
  onBackToSelect,
  onApproveAndContinue,
  onOpenAiSettings,
}: StepProcessProps) {
  const selectedPhotos = useMemo(
    () => caseItem.photos.filter((p) => p.selectedForProcessing),
    [caseItem.photos],
  );
  const workingPhotos = useMemo(() => {
    const baseList = caseItem.photos.length > 0 ? caseItem.photos : selectedPhotos;
    return deduplicateOfficeProcessingUnits(baseList);
  }, [caseItem.photos, selectedPhotos]);
  const preferredDefaultPhotoId = initialPhotoId ?? selectedPhotos[0]?.id ?? workingPhotos[0]?.id ?? null;

  const [activePhotoId, setActivePhotoId] = useState<string>(() =>
    resolveActiveWorkingPhotoId(workingPhotos, null, preferredDefaultPhotoId),
  );
  const activePhoto =
    workingPhotos.find((p) => p.id === activePhotoId) ?? workingPhotos[0];

  const activeSeriesMembers = useMemo(
    () => (activePhoto ? getSeriesMembersForPhoto(caseItem.photos, activePhoto) : []),
    [caseItem.photos, activePhoto],
  );
  const isHardCaseSeries = activeSeriesMembers.length >= 2;

  const [selectedTemplates, setSelectedTemplates] = useState<StyleTemplateId[]>(() =>
    getPhotoSelectedTemplates(activePhoto),
  );
  const [selectedTemplate, setSelectedTemplate] = useState<StyleTemplateId>(
    activePhoto?.templateId ?? getPhotoSelectedTemplates(activePhoto)[0] ?? 'classic-white',
  );
  const [viewerMode, setViewerMode] = useState<ViewerMode>('split');
  const [fineTuneOpen, setFineTuneOpen] = useState(false);
  const [cardTextOpen, setCardTextOpen] = useState(true);
  const [isAiRunning, setIsAiRunning] = useState(false);
  const [isInkAiRunning, setIsInkAiRunning] = useState(false);
  const [isLocalRunning, setIsLocalRunning] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [inkSuccessNotice, setInkSuccessNotice] = useState<string | null>(null);
  const [redOverlayMap, setRedOverlayMap] = useState<Record<string, string>>({});
  const [confidenceOverlayMap, setConfidenceOverlayMap] = useState<Record<string, string>>({});
  const [diagnosticsMap, setDiagnosticsMap] = useState<Record<string, ForensicDiagnostics>>({});
  const [fusionBundleMap, setFusionBundleMap] = useState<Record<string, SeriesFusionBundle>>({});
  const [seriesViewSource, setSeriesViewSource] = useState<'fused' | 'single_best'>('fused');
  const [showConfidenceMap, setShowConfidenceMap] = useState(false);
  const [showSourceMap, setShowSourceMap] = useState(false);
  const [pointAlignId, setPointAlignId] = useState<string | null>(null);
  const [showPostMaskOverlay, setShowPostMaskOverlay] = useState(false);
  const [pendingHighRiskInk, setPendingHighRiskInk] = useState<{
    photo: FingerprintPhoto;
    svgDataUrl: string;
    templatesList: StyleTemplateId[];
    targetPreview: StyleTemplateId;
    cardTextOverride?: MemorialCardText;
  } | null>(null);
  const diagnosticsRef = useRef<Record<string, ForensicDiagnostics>>({});
  const fusionBundleRef = useRef<Record<string, SeriesFusionBundle>>({});
  const seriesViewSourceRef = useRef<'fused' | 'single_best'>(seriesViewSource);
  const renderJobRef = useRef(0);
  const inkAiJobRef = useRef(0);
  const isInkAiRunningRef = useRef(false);
  const activePhotoRef = useRef<FingerprintPhoto | undefined>(activePhoto);
  const selectedTemplateRef = useRef<StyleTemplateId>(selectedTemplate);
  const selectedTemplatesRef = useRef<StyleTemplateId[]>(selectedTemplates);
  const aiInkByPhotoRef = useRef<Record<string, string>>({});
  const cardRenderedAiInkRef = useRef<Record<string, string | null>>({});

  activePhotoRef.current = activePhoto;
  selectedTemplateRef.current = selectedTemplate;
  selectedTemplatesRef.current = selectedTemplates;
  seriesViewSourceRef.current = seriesViewSource;
  if (activePhoto?.aiInkPrintDataUrl) {
    aiInkByPhotoRef.current[activePhoto.id] = activePhoto.aiInkPrintDataUrl;
  }

  // Sync active photo and templates ONLY when switching cases or if active photo is removed
  useEffect(() => {
    const resolvedId = resolveActiveWorkingPhotoId(workingPhotos, activePhotoId, initialPhotoId);
    if (resolvedId && resolvedId !== activePhotoId) {
      const target = workingPhotos.find((p) => p.id === resolvedId) ?? workingPhotos[0];
      if (target) {
        const nextList = getPhotoSelectedTemplates(target);
        const nextTpl = target.templateId ?? nextList[0] ?? 'classic-white';
        setActivePhotoId(target.id);
        setSelectedTemplates(nextList);
        setSelectedTemplate(nextTpl);
        selectedTemplatesRef.current = nextList;
        selectedTemplateRef.current = nextTpl;
        setErrorBanner(null);
        setErrorCode(null);
        setInkSuccessNotice(null);
        setShowConfidenceMap(false);
        setShowSourceMap(false);
        setShowPostMaskOverlay(false);
        setSeriesViewSource('fused');
        setPendingHighRiskInk(null);
      }
    }
  }, [caseItem.id, activePhotoId, initialPhotoId, workingPhotos]);

  const fullName = formatCardFullName(caseItem);

  const applyCanvasRendering = async (
    photo: FingerprintPhoto,
    templateId: StyleTemplateId,
    templatesList: StyleTemplateId[],
    fineTune: FineTuneSettings,
    mode: 'ai' | 'local',
    fingertipMask?: FingertipMaskRect | null,
    aiQualityNote?: string,
    cardTextOverride?: MemorialCardText,
    aiInkOverride?: string | null,
    seriesOptions?: {
      membersOverride?: FingerprintPhoto[];
      viewSourceOverride?: 'fused' | 'single_best';
    },
  ) => {
    const jobId = ++renderJobRef.current;
    const effectiveCardText = cardTextOverride !== undefined ? cardTextOverride : photo.cardText;
    const effectiveAiInk = resolveEffectiveAiInk(
      aiInkOverride,
      photo.aiInkPrintDataUrl,
      aiInkByPhotoRef.current[photo.id],
    );
    if (effectiveAiInk) {
      aiInkByPhotoRef.current[photo.id] = effectiveAiInk;
    }

    const members =
      seriesOptions?.membersOverride ?? getSeriesMembersForPhoto(caseItem.photos, photo);
    const viewSource = seriesOptions?.viewSourceOverride ?? seriesViewSourceRef.current;
    const inkpadMode = (fineTune.captureProfile ?? photo.captureSource) === 'inkpad';
    const suppressCreases = inkpadMode ? false : (fineTune.suppressCreases ?? true);
    const channelMode = fineTune.channelMode ?? 'auto';

    let fusionBundle: SeriesFusionBundle | null = null;
    if (members.length >= 2) {
      fusionBundle = await fuseSeriesPhotoDataUrls({
        photos: members,
        explicitMask: fingertipMask,
        channelMode,
        suppressCreases,
        inkpadMode,
      });
      if (jobId !== renderJobRef.current) return null;
      fusionBundleRef.current[photo.id] = fusionBundle;
      setFusionBundleMap((prev) => ({
        ...prev,
        [photo.id]: fusionBundle!,
      }));
    }

    const overrideRidgeField = fusionBundle
      ? viewSource === 'single_best'
        ? fusionBundle.fused.bestSingleField
        : fusionBundle.fused.field
      : undefined;

    // ALWAYS extract 1:1 directly from unmodified original photo(s) (deterministic fused field for hard-case series)
    const bundle = await processFingerprintOutputs({
      sourceDataUrl: fusionBundle?.anchorDataUrl || photo.originalDataUrl,
      templateId,
      selectedTemplates: templatesList,
      fullName,
      cardText: effectiveCardText,
      fineTune,
      fingertipMask,
      existingAiInkDataUrl: effectiveAiInk,
      overrideRidgeField,
    });

    if (jobId !== renderJobRef.current) return null;

    if (templateId === 'memorial-card' || templatesList.includes('memorial-card')) {
      const cardApp = resolveMemorialCardAppearance(effectiveCardText, Boolean(effectiveAiInk));
      cardRenderedAiInkRef.current[photo.id] =
        cardApp.useAiInkPrint && effectiveAiInk ? effectiveAiInk : null;
    }

    setRedOverlayMap((prev) => ({
      ...prev,
      [photo.id]: bundle.redOverlayDataUrl,
    }));
    setConfidenceOverlayMap((prev) => ({
      ...prev,
      [photo.id]: bundle.confidenceOverlayDataUrl,
    }));
    diagnosticsRef.current[photo.id] = bundle.diagnostics;
    setDiagnosticsMap((prev) => ({
      ...prev,
      [photo.id]: bundle.diagnostics,
    }));
    if (bundle.diagnostics.aiHallucinationRisk !== 'high') {
      setPendingHighRiskInk((prev) => (prev?.photo.id === photo.id ? null : prev));
    }

    onUpdatePhoto(photo.id, (current) => {
      const keptAiInk =
        aiInkOverride === null
          ? undefined
          : effectiveAiInk || current.aiInkPrintDataUrl || aiInkByPhotoRef.current[photo.id];
      return {
        ...current,
        processedBaseDataUrl: photo.originalDataUrl,
        processedMode: mode,
        fingertipMask: bundle.usedMask,
        aiQualityNote: aiQualityNote !== undefined ? aiQualityNote : current.aiQualityNote,
        templateId,
        selectedTemplates: templatesList,
        cardText: effectiveCardText,
        fineTune,
        aiInkPrintDataUrl: keptAiInk,
        finalPreviewDataUrl:
          templateId === 'ink-handprint' && keptAiInk
            ? keptAiInk
            : bundle.finalPreviewDataUrl,
        exportJpgDataUrl: bundle.exportJpgDataUrl,
        exportInkJpgDataUrl: keptAiInk || bundle.exportInkJpgDataUrl || current.exportInkJpgDataUrl,
        exportTransparentPngDataUrl: bundle.exportTransparentPngDataUrl,
        exportSvgDataUrl: bundle.exportSvgDataUrl,
        exportCardPngDataUrl: bundle.exportCardPngDataUrl || current.exportCardPngDataUrl,
      };
    });

    return bundle;
  };

  const triggerAiInkGeneration = async (
    photo: FingerprintPhoto,
    svgDataUrl: string,
    templatesList: StyleTemplateId[],
    targetPreview: StyleTemplateId,
    cardTextOverride?: MemorialCardText,
    options?: { allowHighRiskOverride?: boolean },
  ) => {
    const diag = diagnosticsRef.current[photo.id];
    if (diag && diag.aiHallucinationRisk === 'high' && !options?.allowHighRiskOverride) {
      setPendingHighRiskInk({
        photo,
        svgDataUrl,
        templatesList,
        targetPreview,
        cardTextOverride,
      });
      return;
    }

    setPendingHighRiskInk(null);
    const inkJobId = ++inkAiJobRef.current;
    isInkAiRunningRef.current = true;
    setErrorBanner(null);
    setErrorCode(null);
    setInkSuccessNotice(null);
    setIsInkAiRunning(true);
    try {
      const svgLinesPngDataUrl = await rasterizeSvgDataUrlToWhitePng(svgDataUrl, 1200);
      if (inkJobId !== inkAiJobRef.current) return;

      const res = await requestAiInkHandprint({
        svgLinesImageDataUrl: svgLinesPngDataUrl,
        customInstruction: settings.templateInstructions['ink-handprint'],
      });

      if (inkJobId !== inkAiJobRef.current) return;

      if (!res.ok || !res.imageDataUrl) {
        setErrorCode(res.code ?? null);
        setErrorBanner(
          res.message ||
            'Der KI-Tintenabdruck konnte gerade nicht aus den SVG-Linien erstellt werden. Bitte versuchen Sie es noch einmal.',
        );
        return;
      }

      let generatedUrl = res.imageDataUrl;
      let postMaskAlignmentStatus: 'ok' | 'mismatch_warning' = 'ok';
      let postMaskAlignmentIou: number | undefined;
      let postMaskErasedOverlayDataUrl: string | undefined;
      try {
        const activeFusion = fusionBundleRef.current[photo.id];
        const postMasked = await applyConfidencePostMaskToAiInk({
          aiInkDataUrl: generatedUrl,
          sourceDataUrl: activeFusion?.anchorDataUrl || photo.originalDataUrl,
          explicitMask: photo.fingertipMask,
          fineTune: photo.fineTune,
          overrideRidgeField: activeFusion?.fused.field,
          overrideUnreadableMask: activeFusion?.fused.residualUnreadableMask,
        });
        generatedUrl = postMasked.dataUrl;
        postMaskAlignmentStatus = postMasked.alignmentStatus;
        postMaskAlignmentIou = postMasked.alignmentIou;
        postMaskErasedOverlayDataUrl = postMasked.erasedOverlayDataUrl;
      } catch {
        // Fallback to raw AI output if post-masking canvas fails
      }
      if (inkJobId !== inkAiJobRef.current) return;

      aiInkByPhotoRef.current[photo.id] = generatedUrl;

      const overrideAudit =
        options?.allowHighRiskOverride && diag
          ? {
              manualOverride: true,
              readablePercent: diag.readablePercent,
              largestCorePercent: diag.largestCorePercent,
              clippedPercent: diag.clippedPercent,
              selectedChannel: diag.selectedChannel,
              overriddenAt: new Date().toISOString(),
            }
          : undefined;
      const overrideNote = overrideAudit
        ? `Manuelle KI-Freigabe (${overrideAudit.readablePercent} % lesbar, Kern ${overrideAudit.largestCorePercent} %)`
        : undefined;

      // Immediately persist the generated AI ink print so reloads, template switches, or cloud echoes can never lose it.
      onUpdatePhoto(photo.id, (current) => {
        const currentLivePreview =
          activePhotoRef.current?.id === photo.id
            ? selectedTemplateRef.current
            : (current.templateId ?? targetPreview);
        const previewIsInk = currentLivePreview === 'ink-handprint';
        return {
          ...current,
          processedMode: 'ai',
          selectedTemplates: current.selectedTemplates ?? templatesList,
          aiInkPrintDataUrl: generatedUrl,
          exportInkJpgDataUrl: generatedUrl,
          postMaskAlignmentStatus,
          postMaskAlignmentIou,
          postMaskErasedOverlayDataUrl,
          postMaskAlignmentConfirmed: postMaskAlignmentStatus === 'mismatch_warning' ? false : undefined,
          ...(overrideAudit ? { aiOverrideAudit: overrideAudit } : {}),
          ...(overrideNote ? { aiQualityNote: overrideNote } : {}),
          finalPreviewDataUrl: previewIsInk ? generatedUrl : current.finalPreviewDataUrl,
        };
      });

      // Read LIVE refs (user may have switched to memorial-card while AI generation was running)
      const isSameActive = activePhotoRef.current?.id === photo.id;
      const livePhoto = isSameActive && activePhotoRef.current ? activePhotoRef.current : photo;
      const livePreview = isSameActive ? selectedTemplateRef.current : targetPreview;
      const liveTemplates = isSameActive ? selectedTemplatesRef.current : templatesList;

      const shouldUpdateCard =
        targetPreview === 'memorial-card' ||
        templatesList.includes('memorial-card') ||
        livePreview === 'memorial-card' ||
        liveTemplates.includes('memorial-card') ||
        Boolean(livePhoto.exportCardPngDataUrl);

      if (shouldUpdateCard) {
        const mergedTemplates =
          liveTemplates.includes('memorial-card') || targetPreview !== 'memorial-card'
            ? liveTemplates
            : [...liveTemplates, 'memorial-card' as StyleTemplateId];
        await applyCanvasRendering(
          { ...livePhoto, aiInkPrintDataUrl: generatedUrl },
          livePreview,
          mergedTemplates,
          livePhoto.fineTune,
          'ai',
          livePhoto.fingertipMask,
          livePhoto.aiQualityNote,
          cardTextOverride !== undefined ? cardTextOverride : livePhoto.cardText,
          generatedUrl,
        );
      }

      setInkSuccessNotice(
        livePreview === 'memorial-card' || targetPreview === 'memorial-card'
          ? 'KI-Tintenabdruck wurde gespeichert und direkt in die weiße Erinnerungskarte eingesetzt.'
          : shouldUpdateCard
            ? 'KI-Tintenabdruck wurde gespeichert und auch in der Erinnerungskarte übernommen.'
            : 'KI-Tintenabdruck wurde aus den SVG-Linien erstellt und automatisch gespeichert.',
      );
    } catch {
      if (inkJobId === inkAiJobRef.current) {
        setErrorCode('SVG_PREP_ERROR');
        setErrorBanner(
          'Die SVG-Linien konnten für den KI-Tintenabdruck nicht vorbereitet werden. Bitte versuchen Sie es erneut.',
        );
      }
    } finally {
      if (inkJobId === inkAiJobRef.current) {
        isInkAiRunningRef.current = false;
        setIsInkAiRunning(false);
      }
    }
  };

  // Automatically extract unprocessed photos immediately on open so the user sees the clean result without hunting for buttons
  const autoExtractedIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!activePhoto || activePhoto.finalPreviewDataUrl || isAiRunning || isLocalRunning) {
      return;
    }
    if (autoExtractedIdsRef.current.has(activePhoto.id)) return;
    autoExtractedIdsRef.current.add(activePhoto.id);
    setIsLocalRunning(true);
    const list = getPhotoSelectedTemplates(activePhoto);
    void applyCanvasRendering(
      activePhoto,
      selectedTemplate,
      list,
      activePhoto.fineTune,
      'local',
      activePhoto.fingertipMask ?? null,
    )
      .catch(() => {
        // user can still trigger manually
      })
      .finally(() => {
        setIsLocalRunning(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePhoto?.id]);

  // Automatically re-render the memorial card whenever a saved AI ink print is available
  // and hasn't yet been baked into the current white memorial card (e.g. after switching order or reload).
  useEffect(() => {
    if (!activePhoto || isInkAiRunning || isAiRunning || isLocalRunning) return;
    const savedAiInk = activePhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activePhoto.id];
    if (!savedAiInk) return;
    const wantsCard =
      selectedTemplate === 'memorial-card' || selectedTemplates.includes('memorial-card');
    if (!wantsCard) return;
    const appearance = resolveMemorialCardAppearance(activePhoto.cardText, true);
    if (!appearance.useAiInkPrint) return;
    if (cardRenderedAiInkRef.current[activePhoto.id] === savedAiInk) return;

    cardRenderedAiInkRef.current[activePhoto.id] = savedAiInk;
    void applyCanvasRendering(
      { ...activePhoto, aiInkPrintDataUrl: savedAiInk },
      selectedTemplate,
      selectedTemplates,
      activePhoto.fineTune,
      activePhoto.processedMode || 'ai',
      activePhoto.fingertipMask,
      activePhoto.aiQualityNote,
      activePhoto.cardText,
      savedAiInk,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activePhoto?.id,
    activePhoto?.aiInkPrintDataUrl,
    selectedTemplate,
    selectedTemplates,
    isInkAiRunning,
    isAiRunning,
    isLocalRunning,
  ]);

  // Re-render memorial card automatically if the person's name was edited in the office header
  const lastRenderedNameRef = useRef(fullName);
  useEffect(() => {
    if (lastRenderedNameRef.current === fullName) return;
    lastRenderedNameRef.current = fullName;
    if (
      activePhoto &&
      activePhoto.finalPreviewDataUrl &&
      (selectedTemplate === 'memorial-card' || selectedTemplates.includes('memorial-card'))
    ) {
      void applyCanvasRendering(
        activePhoto,
        selectedTemplate,
        selectedTemplates,
        activePhoto.fineTune,
        activePhoto.processedMode || 'local',
        activePhoto.fingertipMask,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullName]);

  // Ensure red overlay, series fusion bundle & high-res SVG exist if a photo was loaded already processed
  useEffect(() => {
    if (!activePhoto || !activePhoto.finalPreviewDataUrl) {
      return;
    }
    const needsSeriesFusion = isHardCaseSeries && !fusionBundleMap[activePhoto.id];
    if (!needsSeriesFusion && redOverlayMap[activePhoto.id] && activePhoto.exportSvgDataUrl) {
      return;
    }
    const existingAiInk = activePhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activePhoto.id];
    const runHydrate = async () => {
      let fusionBundle: SeriesFusionBundle | null = null;
      if (isHardCaseSeries) {
        const inkpadMode =
          (activePhoto.fineTune.captureProfile ?? activePhoto.captureSource) === 'inkpad';
        fusionBundle = await fuseSeriesPhotoDataUrls({
          photos: activeSeriesMembers,
          explicitMask: activePhoto.fingertipMask,
          channelMode: activePhoto.fineTune.channelMode ?? 'auto',
          suppressCreases: inkpadMode ? false : (activePhoto.fineTune.suppressCreases ?? true),
          inkpadMode,
        });
        fusionBundleRef.current[activePhoto.id] = fusionBundle;
        setFusionBundleMap((prev) => ({
          ...prev,
          [activePhoto.id]: fusionBundle!,
        }));
      }
      const bundle = await processFingerprintOutputs({
        sourceDataUrl: fusionBundle?.anchorDataUrl || activePhoto.originalDataUrl,
        templateId: activePhoto.templateId ?? selectedTemplate,
        selectedTemplates: getPhotoSelectedTemplates(activePhoto),
        fullName,
        cardText: activePhoto.cardText,
        fineTune: activePhoto.fineTune,
        fingertipMask: activePhoto.fingertipMask,
        existingAiInkDataUrl: existingAiInk,
        overrideRidgeField: fusionBundle
          ? seriesViewSource === 'single_best'
            ? fusionBundle.fused.bestSingleField
            : fusionBundle.fused.field
          : undefined,
      });
      setRedOverlayMap((prev) => ({
        ...prev,
        [activePhoto.id]: bundle.redOverlayDataUrl,
      }));
      setConfidenceOverlayMap((prev) => ({
        ...prev,
        [activePhoto.id]: bundle.confidenceOverlayDataUrl,
      }));
      diagnosticsRef.current[activePhoto.id] = bundle.diagnostics;
      setDiagnosticsMap((prev) => ({
        ...prev,
        [activePhoto.id]: bundle.diagnostics,
      }));
      if (!activePhoto.exportSvgDataUrl) {
        onUpdatePhoto(activePhoto.id, (cur) => {
          const keptAiInk = cur.aiInkPrintDataUrl || existingAiInk;
          return {
            ...cur,
            aiInkPrintDataUrl: keptAiInk,
            exportJpgDataUrl: bundle.exportJpgDataUrl,
            ...(keptAiInk || bundle.exportInkJpgDataUrl
              ? { exportInkJpgDataUrl: keptAiInk || bundle.exportInkJpgDataUrl }
              : {}),
            exportTransparentPngDataUrl: bundle.exportTransparentPngDataUrl,
            exportSvgDataUrl: bundle.exportSvgDataUrl,
            ...(bundle.exportCardPngDataUrl
              ? { exportCardPngDataUrl: bundle.exportCardPngDataUrl }
              : {}),
          };
        });
      }
    };
    void runHydrate().catch(() => {
      // ignore background preview hydration error
    });
  }, [
    activePhoto,
    activeSeriesMembers,
    fullName,
    fusionBundleMap,
    isHardCaseSeries,
    onUpdatePhoto,
    redOverlayMap,
    selectedTemplate,
    seriesViewSource,
  ]);

  if (!activePhoto) {
    return null;
  }

  async function handleRunAiExtraction() {
    if (selectedTemplate === 'ink-handprint') {
      setErrorBanner(null);
      setErrorCode(null);
      setInkSuccessNotice(null);
      const nextTemplates = selectedTemplates.includes('ink-handprint')
        ? selectedTemplates
        : [...selectedTemplates, 'ink-handprint' as StyleTemplateId];
      const baseSvg =
        activePhoto.exportSvgDataUrl ||
        (
          await applyCanvasRendering(
            activePhoto,
            'ink-handprint',
            nextTemplates,
            activePhoto.fineTune,
            activePhoto.processedMode || 'local',
            activePhoto.fingertipMask,
          )
        )?.exportSvgDataUrl;

      if (baseSvg) {
        await triggerAiInkGeneration(activePhoto, baseSvg, nextTemplates, 'ink-handprint');
      } else {
        setErrorCode('SVG_MISSING');
        setErrorBanner(
          'Die SVG-Linien dieses Abdrucks konnten noch nicht erstellt werden. Bitte zuerst kurz freistellen.',
        );
      }
      return;
    }

    setErrorBanner(null);
    setErrorCode(null);
    setInkSuccessNotice(null);
    setIsAiRunning(true);
    try {
      const instruction = settings.templateInstructions[selectedTemplate];
      const result = await requestAutomaticExtraction({
        imageDataUrl: activePhoto.originalDataUrl,
        templateId: selectedTemplate,
        customInstruction: instruction,
      });

      if (!result.ok || !result.fingertipMask) {
        setErrorCode(result.code ?? null);
        setErrorBanner(
          result.message ||
            'Die automatische Finger-Erkennung ist gerade nicht verfügbar. Nutzen Sie direkt den „Direkt-Kontrast-Modus (ohne KI)“.',
        );
        return;
      }

      const nextFineTune: FineTuneSettings = {
        ...activePhoto.fineTune,
        contrast: result.recommendedContrast ?? activePhoto.fineTune.contrast,
        brightness: result.recommendedBrightness ?? activePhoto.fineTune.brightness,
        edgeSoftness: activePhoto.fineTune.edgeSoftness,
      };

      const bundle = await applyCanvasRendering(
        activePhoto,
        selectedTemplate,
        selectedTemplates,
        nextFineTune,
        'ai',
        result.fingertipMask,
        result.qualityNote,
      );

      const hasExistingAiInk = Boolean(
        activePhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activePhoto.id],
      );
      if (
        bundle &&
        selectedTemplates.includes('ink-handprint') &&
        !hasExistingAiInk &&
        !isInkAiRunningRef.current
      ) {
        void triggerAiInkGeneration(
          activePhoto,
          bundle.exportSvgDataUrl,
          selectedTemplates,
          selectedTemplate,
        );
      }
    } finally {
      setIsAiRunning(false);
    }
  }

  async function handleRunLocalDirectMode(overrideTemplate?: StyleTemplateId) {
    const targetTemplate = overrideTemplate ?? selectedTemplate;
    setErrorBanner(null);
    setErrorCode(null);
    setInkSuccessNotice(null);
    setIsLocalRunning(true);
    try {
      await applyCanvasRendering(
        activePhoto,
        targetTemplate,
        selectedTemplates,
        activePhoto.fineTune,
        'local',
        null,
        '',
        undefined,
        undefined,
      );
    } catch {
      setErrorBanner('Das Bild konnte lokal nicht verarbeitet werden. Bitte prüfen Sie die Datei.');
    } finally {
      setIsLocalRunning(false);
    }
  }

  async function handleToggleTemplate(templateId: StyleTemplateId) {
    const wasSelected = selectedTemplates.includes(templateId);
    const nextList = toggleTemplateSelection(selectedTemplates, templateId);
    const nextPreview = resolvePreviewTemplate(nextList, selectedTemplate, templateId);
    selectedTemplatesRef.current = nextList;
    selectedTemplateRef.current = nextPreview;
    setSelectedTemplates(nextList);
    setSelectedTemplate(nextPreview);
    if (nextPreview === 'memorial-card' || nextPreview === 'ink-handprint') {
      setViewerMode('result');
    }
    const mode = activePhoto.processedMode || 'local';
    const bundle = await applyCanvasRendering(
      activePhoto,
      nextPreview,
      nextList,
      activePhoto.fineTune,
      mode,
      activePhoto.fingertipMask,
    );

    const hasExistingAiInk = Boolean(
      activePhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activePhoto.id],
    );
    if (
      shouldAutoGenerateAiInk({
        templateId,
        wasSelected,
        hasExistingAiInk,
        isAlreadyRunning: isInkAiRunningRef.current,
        hasSvg: Boolean(bundle?.exportSvgDataUrl),
      }) &&
      bundle?.exportSvgDataUrl
    ) {
      void triggerAiInkGeneration(activePhoto, bundle.exportSvgDataUrl, nextList, nextPreview);
    }
  }

  async function handleSelectAllTemplates() {
    const allSelected = selectedTemplates.length === ALL_STYLE_TEMPLATE_IDS.length;
    const nextList: StyleTemplateId[] = allSelected ? [selectedTemplate] : [...ALL_STYLE_TEMPLATE_IDS];
    const nextPreview = allSelected ? selectedTemplate : 'memorial-card';
    selectedTemplatesRef.current = nextList;
    selectedTemplateRef.current = nextPreview;
    setSelectedTemplates(nextList);
    setSelectedTemplate(nextPreview);
    if (nextPreview === 'memorial-card') {
      setViewerMode('result');
    }
    const mode = activePhoto.processedMode || 'local';
    const bundle = await applyCanvasRendering(
      activePhoto,
      nextPreview,
      nextList,
      activePhoto.fineTune,
      mode,
      activePhoto.fingertipMask,
    );

    const hasExistingAiInk = Boolean(
      activePhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activePhoto.id],
    );
    if (
      !allSelected &&
      !hasExistingAiInk &&
      !isInkAiRunningRef.current &&
      bundle?.exportSvgDataUrl
    ) {
      void triggerAiInkGeneration(activePhoto, bundle.exportSvgDataUrl, nextList, nextPreview);
    }
  }

  async function handlePreviewTemplate(templateId: StyleTemplateId) {
    selectedTemplateRef.current = templateId;
    setSelectedTemplate(templateId);
    if (templateId === 'memorial-card' || templateId === 'ink-handprint') {
      setViewerMode('result');
    }
    const mode = activePhoto.processedMode || 'local';
    await applyCanvasRendering(
      activePhoto,
      templateId,
      selectedTemplates,
      activePhoto.fineTune,
      mode,
      activePhoto.fingertipMask,
    );
  }

  async function handleFineTuneChange(patch: Partial<FineTuneSettings>) {
    const nextTune: FineTuneSettings = {
      ...activePhoto.fineTune,
      ...patch,
    };
    onUpdatePhoto(activePhoto.id, (p) => ({ ...p, fineTune: nextTune }));
    const mode = activePhoto.processedMode || 'local';
    await applyCanvasRendering(
      activePhoto,
      selectedTemplate,
      selectedTemplates,
      nextTune,
      mode,
      activePhoto.fingertipMask,
    );
  }

  async function handleCardTextChange(nextCardText: MemorialCardText) {
    const nextTemplates = selectedTemplates.includes('memorial-card')
      ? selectedTemplates
      : [...selectedTemplates, 'memorial-card' as StyleTemplateId];
    setSelectedTemplates(nextTemplates);
    setSelectedTemplate('memorial-card');
    setViewerMode('result');
    onUpdatePhoto(activePhoto.id, (p) => ({
      ...p,
      cardText: nextCardText,
      templateId: 'memorial-card',
      selectedTemplates: nextTemplates,
    }));
    await applyCanvasRendering(
      activePhoto,
      'memorial-card',
      nextTemplates,
      activePhoto.fineTune,
      activePhoto.processedMode || 'local',
      activePhoto.fingertipMask,
      undefined,
      nextCardText,
    );
  }

  async function handleGenerateAiInkForCard() {
    const nextTemplates = selectedTemplates.includes('memorial-card')
      ? selectedTemplates
      : [...selectedTemplates, 'memorial-card' as StyleTemplateId];
    const nextCardText: MemorialCardText = {
      ...(activePhoto.cardText ?? {}),
      printSource: 'ai-ink',
      cardBackground: 'white',
    };
    setSelectedTemplates(nextTemplates);
    setSelectedTemplate('memorial-card');
    setViewerMode('result');
    onUpdatePhoto(activePhoto.id, (p) => ({
      ...p,
      cardText: nextCardText,
      templateId: 'memorial-card',
      selectedTemplates: nextTemplates,
    }));

    let svgDataUrl = activePhoto.exportSvgDataUrl;
    if (!svgDataUrl) {
      const bundle = await applyCanvasRendering(
        activePhoto,
        'memorial-card',
        nextTemplates,
        activePhoto.fineTune,
        activePhoto.processedMode || 'local',
        activePhoto.fingertipMask,
        undefined,
        nextCardText,
      );
      svgDataUrl = bundle?.exportSvgDataUrl;
    }

    if (svgDataUrl) {
      await triggerAiInkGeneration(
        { ...activePhoto, cardText: nextCardText },
        svgDataUrl,
        nextTemplates,
        'memorial-card',
        nextCardText,
      );
    }
  }

  const showCardTextEditor =
    selectedTemplate === 'memorial-card' || selectedTemplates.includes('memorial-card');
  const currentCardText: MemorialCardText = activePhoto.cardText ?? {};
  const resolvedAiInkPrint = activePhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activePhoto.id];
  const cardTransform = resolveCardPrintTransform(currentCardText);
  const cardAppearance = resolveMemorialCardAppearance(
    currentCardText,
    Boolean(resolvedAiInkPrint),
  );
  const cardTopLineVal = currentCardText.topLine ?? '';
  const cardTitleVal = currentCardText.title !== undefined ? currentCardText.title : fullName;
  const cardSubtitleVal =
    currentCardText.subtitle !== undefined ? currentCardText.subtitle : DEFAULT_MEMORIAL_SUBTITLE;
  const cardFooterVal = currentCardText.footerLine ?? '';

  const hasProcessedAny = workingPhotos.some((p) => Boolean(p.finalPreviewDataUrl));
  const hasUnconfirmedPostMaskMismatch = workingPhotos.some(
    (p) =>
      Boolean(p.aiInkPrintDataUrl) &&
      p.postMaskAlignmentStatus === 'mismatch_warning' &&
      !p.postMaskAlignmentConfirmed,
  );
  const activePhotoHasMismatch =
    Boolean(resolvedAiInkPrint) &&
    activePhoto.postMaskAlignmentStatus === 'mismatch_warning' &&
    !activePhoto.postMaskAlignmentConfirmed;
  const activeFusionBundle = isHardCaseSeries ? fusionBundleMap[activePhoto.id] ?? null : null;
  const activeSourceMapLegend: SourceMapLegendItem[] = activeFusionBundle
    ? activeFusionBundle.fused.members
        .map((m, idx) => {
          const rgb = SOURCE_OWNER_PALETTE[idx % SOURCE_OWNER_PALETTE.length];
          return {
            status: m.status,
            label: getSeriesRoleLabel(m.seriesRole, m.seriesIndex),
            colorCss: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`,
            percent: m.contributedAreaPercent,
          };
        })
        .filter((item) => item.status === 'anchor' || item.status === 'aligned')
        .map(({ label, colorCss, percent }) => ({ label, colorCss, percent }))
    : [];

  async function handleToggleExcludeSeriesMember(memberId: string) {
    if (!activePhoto || !isHardCaseSeries) return;
    const currentlyActiveCount = activeSeriesMembers.filter((m) => !m.excludedFromFusion).length;
    const target = activeSeriesMembers.find((m) => m.id === memberId);
    if (!target) return;
    const status = activeFusionBundle?.fused.members.find((m) => m.photoId === memberId)?.status;
    const inclusion = nextSeriesInclusion(target, status);
    if (inclusion.excludedFromFusion && currentlyActiveCount <= 1) return;

    const nextMembers = activeSeriesMembers.map((m) =>
      m.id === memberId ? { ...m, ...inclusion } : m,
    );
    onUpdatePhoto(memberId, (cur) => ({ ...cur, ...inclusion }));
    setIsLocalRunning(true);
    try {
      await applyCanvasRendering(
        activePhoto,
        selectedTemplate,
        selectedTemplates,
        activePhoto.fineTune,
        activePhoto.processedMode || 'local',
        activePhoto.fingertipMask,
        undefined,
        undefined,
        undefined,
        { membersOverride: nextMembers, viewSourceOverride: seriesViewSource },
      );
    } finally {
      setIsLocalRunning(false);
    }
  }

  async function handleManualAlignment(memberId: string, alignment: ManualAlignment) {
    setPointAlignId(null);
    // Points against another anchor image would contradict the new ones
    const nextMembers = activeSeriesMembers.map((m) => {
      if (m.id === memberId) return { ...m, manualAlignment: alignment, excludedFromFusion: false };
      if (m.manualAlignment && m.manualAlignment.anchorPhotoId !== alignment.anchorPhotoId) {
        return { ...m, manualAlignment: undefined };
      }
      return m;
    });
    nextMembers.forEach((next, i) => {
      if (next === activeSeriesMembers[i]) return;
      const { manualAlignment, excludedFromFusion } = next;
      onUpdatePhoto(next.id, (cur) => ({ ...cur, manualAlignment, excludedFromFusion }));
    });
    setIsLocalRunning(true);
    try {
      await applyCanvasRendering(
        activePhoto,
        selectedTemplate,
        selectedTemplates,
        activePhoto.fineTune,
        activePhoto.processedMode || 'local',
        activePhoto.fingertipMask,
        undefined,
        undefined,
        undefined,
        { membersOverride: nextMembers, viewSourceOverride: seriesViewSource },
      );
    } catch {
      setErrorBanner('Die Fusion mit den gesetzten Punkten ist fehlgeschlagen.');
    } finally {
      setIsLocalRunning(false);
    }
  }

  async function handleSwitchSeriesViewSource(nextSource: 'fused' | 'single_best') {
    if (!activePhoto || !isHardCaseSeries) return;
    setSeriesViewSource(nextSource);
    seriesViewSourceRef.current = nextSource;
    setShowSourceMap(false);
    setIsLocalRunning(true);
    try {
      await applyCanvasRendering(
        activePhoto,
        selectedTemplate,
        selectedTemplates,
        activePhoto.fineTune,
        activePhoto.processedMode || 'local',
        activePhoto.fingertipMask,
        undefined,
        undefined,
        undefined,
        { membersOverride: activeSeriesMembers, viewSourceOverride: nextSource },
      );
    } finally {
      setIsLocalRunning(false);
    }
  }

  const hasCurrentProcessed = Boolean(activePhoto.finalPreviewDataUrl);
  const currentRedOverlay = redOverlayMap[activePhoto.id] || activePhoto.exportTransparentPngDataUrl || '';
  const currentConfidenceOverlay = confidenceOverlayMap[activePhoto.id] || '';
  const currentDiagnostics = diagnosticsMap[activePhoto.id] ?? null;
  const activeChannelMode: RidgeChannelMode = activePhoto.fineTune.channelMode ?? 'auto';
  const inkpadModeEnabled =
    (activePhoto.fineTune.captureProfile ?? activePhoto.captureSource) === 'inkpad';
  const suppressCreasesEnabled = !inkpadModeEnabled && activePhoto.fineTune.suppressCreases !== false;
  const resolvedChannelLabel = inkpadModeEnabled
    ? 'Papier/Tinte'
    : currentDiagnostics?.selectedChannel === 'green'
      ? 'Grün'
      : currentDiagnostics?.selectedChannel === 'blue'
        ? 'Blau'
        : 'Grün+Blau';
  const showHighRiskWarning =
    currentDiagnostics?.aiHallucinationRisk === 'high' &&
    (Boolean(pendingHighRiskInk && pendingHighRiskInk.photo.id === activePhoto.id) ||
      selectedTemplate === 'ink-handprint');
  const showMediumCaution =
    currentDiagnostics?.aiHallucinationRisk === 'medium' &&
    !showHighRiskWarning &&
    (selectedTemplate === 'ink-handprint' || showConfidenceMap);

  return (
    <section aria-labelledby="step-process-heading" className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="step-process-heading" className="text-2xl font-semibold text-[#23221F]">
            2. Aufbereiten & Echtheit prüfen
          </h2>
          <p className="mt-1 text-[15px] text-[#5F5C55]">
            Wählen Sie eine Stil-Vorlage, stellen Sie den Abdruck frei und prüfen Sie die exakte
            Übereinstimmung der Linien.
          </p>
        </div>

        {/* Multi-finger switcher across all photos in the case */}
        {workingPhotos.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-[#EFEBE2] p-1">
            {workingPhotos.map((photo) => {
              const isCurrent = photo.id === activePhoto.id;
              const generatedCount = photo.finalPreviewDataUrl
                ? getPhotoSelectedTemplates(photo).length
                : 0;
              return (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => {
                    const nextList = getPhotoSelectedTemplates(photo);
                    setActivePhotoId(photo.id);
                    setSelectedTemplates(nextList);
                    setSelectedTemplate(photo.templateId ?? nextList[0] ?? 'classic-white');
                    setErrorBanner(null);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all whitespace-nowrap ${
                    isCurrent
                      ? 'bg-white text-[#23221F] shadow-xs'
                      : 'text-[#5F5C55] hover:text-[#23221F]'
                  }`}
                >
                  {generatedCount > 0 && (
                    <Check className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                  )}
                  <span>{photo.label}</span>
                  {generatedCount > 0 && (
                    <span className="rounded bg-[#EDF3F0] px-1.5 py-0.5 text-[10px] font-semibold text-[#2E5040] tabular-nums">
                      {generatedCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Main 2-column workspace */}
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[360px_1fr]">
        {/* Left column: Multi-Template Picker + One-Click Refinement + Optional Fine-Tune */}
        <div className="space-y-4">
          {/* Multi-select Style Template Selection */}
          <div className="rounded-2xl border border-[#E5E0D5] bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#23221F]">1. Vorlagen wählen</h3>
                <p className="text-[11px] text-[#78746B]">
                  Eine oder mehrere gleichzeitig aktivierbar ({selectedTemplates.length} gewählt)
                </p>
              </div>
              <button
                type="button"
                data-testid="select-all-templates-btn"
                onClick={() => void handleSelectAllTemplates()}
                className="rounded-lg border border-[#D8D1C3] bg-[#FAF8F4] px-2.5 py-1 text-xs font-medium text-[#2E5040] transition-colors hover:bg-[#EDF3F0] whitespace-nowrap"
              >
                {selectedTemplates.length === ALL_STYLE_TEMPLATE_IDS.length
                  ? 'Nur aktive'
                  : `Alle ${ALL_STYLE_TEMPLATE_IDS.length} wählen`}
              </button>
            </div>

            <div className="mt-3 space-y-2" role="group" aria-label="Stil-Vorlagen (Mehrfachauswahl)">
              {STYLE_TEMPLATES.map((tpl) => {
                const isSelected = selectedTemplates.includes(tpl.id);
                const isPreviewing = selectedTemplate === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className={`flex w-full items-center gap-3 rounded-xl border p-3 transition-all ${
                      isSelected
                        ? isPreviewing
                          ? 'border-[#4A6B5D] bg-[#F4F8F6] ring-1 ring-[#4A6B5D]/30'
                          : 'border-[#4A6B5D]/60 bg-[#FAFDFB]'
                        : 'border-[#E7E2D8] bg-[#FCFBF9] hover:border-[#CFC8B9]'
                    }`}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={`${tpl.title} ${isSelected ? 'abwählen' : 'auswählen'}`}
                      data-testid={`template-toggle-${tpl.id}`}
                      onClick={() => void handleToggleTemplate(tpl.id)}
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-2 transition-colors ${
                        isSelected
                          ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                          : 'border-[#C9C2B5] bg-white text-transparent hover:border-[#4A6B5D]'
                      }`}
                    >
                      <Check className="h-3.5 w-3.5 stroke-[2.75]" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        isSelected
                          ? void handlePreviewTemplate(tpl.id)
                          : void handleToggleTemplate(tpl.id)
                      }
                      className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-[#4A6B5D]"
                    >
                      <TemplateMiniPreview templateId={tpl.id} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-[#23221F]">
                            {tpl.title}
                          </span>
                          {isPreviewing && (
                            <span className="shrink-0 text-[11px] font-medium text-[#355A4B]">
                              Vorschau
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-[#6E6A61]">{tpl.subtitle}</p>
                      </div>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Decorative Memorial Card Text Customization Panel */}
          {showCardTextEditor && (
            <div
              data-testid="desktop-card-text-panel"
              className="rounded-2xl border border-[#DFD2B8] bg-[#FCFBF7]"
            >
              <button
                type="button"
                aria-expanded={cardTextOpen}
                onClick={() => setCardTextOpen((open) => !open)}
                className="flex w-full items-center justify-between rounded-2xl px-5 py-3.5 text-left text-sm font-semibold text-[#23221F] transition-colors hover:bg-[#F7F3EA]"
              >
                <span className="inline-flex items-center gap-2">
                  <Type className="h-4 w-4 text-[#8A6D3B]" aria-hidden="true" />
                  <span>Karte & Abdruck gestalten</span>
                </span>
                {cardTextOpen ? (
                  <ChevronUp className="h-4 w-4 text-[#78746B]" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[#78746B]" aria-hidden="true" />
                )}
              </button>

              {cardTextOpen && (
                <div className="space-y-3 border-t border-[#ECE4D4] px-4 pt-3.5 pb-4">
                  {/* Card Print Source (AI Ink Print vs Classic Lines) & Card Paper Background */}
                  <div className="space-y-2.5 border-b border-[#ECE4D4] pb-3.5">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-[#3B3934]">
                          Abdruck auf der Karte
                        </span>
                        {activePhoto.aiInkPrintDataUrl && (
                          <button
                            type="button"
                            disabled={isInkAiRunning || isAiRunning}
                            onClick={() => void handleGenerateAiInkForCard()}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#3D5E50] hover:text-[#233E33] disabled:opacity-50"
                          >
                            {isInkAiRunning ? (
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <Sparkles className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>Neu erzeugen</span>
                          </button>
                        )}
                      </div>

                      {activePhoto.aiInkPrintDataUrl ? (
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            data-testid="card-source-ai-ink"
                            onClick={() =>
                              void handleCardTextChange({
                                ...currentCardText,
                                printSource: 'ai-ink',
                                cardBackground: 'white',
                              })
                            }
                            className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                              cardAppearance.useAiInkPrint
                                ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                                : 'border-[#E2DACB] bg-white text-[#57534B] hover:border-[#4A6B5D]/50'
                            }`}
                          >
                            <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>KI-Tintenabdruck</span>
                          </button>
                          <button
                            type="button"
                            data-testid="card-source-vector"
                            onClick={() =>
                              void handleCardTextChange({
                                ...currentCardText,
                                printSource: 'vector',
                                cardBackground: 'auto',
                              })
                            }
                            className={`inline-flex items-center justify-center rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                              !cardAppearance.useAiInkPrint
                                ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                                : 'border-[#E2DACB] bg-white text-[#57534B] hover:border-[#4A6B5D]/50'
                            }`}
                          >
                            Klassisch (Linien)
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          data-testid="card-generate-ai-ink-btn"
                          disabled={isInkAiRunning || isAiRunning}
                          onClick={() => void handleGenerateAiInkForCard()}
                          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-3 py-2 text-xs font-semibold text-[#1F3A2E] transition-colors hover:bg-[#DFECE5] disabled:opacity-60"
                        >
                          {isInkAiRunning ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>
                            {isInkAiRunning
                              ? 'KI-Tintenabdruck wird erzeugt…'
                              : 'KI-Tintenabdruck für Karte erzeugen'}
                          </span>
                        </button>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <span className="block text-[11px] font-semibold text-[#3B3934]">
                        Kartenhintergrund
                      </span>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          data-testid="card-bg-white"
                          onClick={() =>
                            void handleCardTextChange({
                              ...currentCardText,
                              cardBackground: 'white',
                            })
                          }
                          className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                            cardAppearance.effectiveBackground === 'white'
                              ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                              : 'border-[#E2DACB] bg-white text-[#57534B] hover:border-[#4A6B5D]/50'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="h-3 w-3 rounded-full border border-[#D4CEC2] bg-white"
                          />
                          <span>Reinweiß</span>
                        </button>
                        <button
                          type="button"
                          data-testid="card-bg-ivory"
                          onClick={() =>
                            void handleCardTextChange({
                              ...currentCardText,
                              cardBackground: 'ivory',
                            })
                          }
                          className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                            cardAppearance.effectiveBackground === 'ivory'
                              ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                              : 'border-[#E2DACB] bg-white text-[#57534B] hover:border-[#4A6B5D]/50'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="h-3 w-3 rounded-full border border-[#D6C6A6] bg-[#F7F1E3]"
                          />
                          <span>Elfenbein</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Fingerprint Size & Rotation on the Memorial Card */}
                  <div className="space-y-3 border-b border-[#ECE4D4] pb-3.5">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="card-print-scale-slider"
                          className="text-[11px] font-semibold text-[#3B3934]"
                        >
                          Abdruck-Größe
                        </label>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            data-testid="card-print-scale-down"
                            onClick={() =>
                              void handleCardTextChange({
                                ...currentCardText,
                                printScale: Math.max(
                                  MIN_CARD_PRINT_SCALE,
                                  cardTransform.scalePercent - 10,
                                ),
                              })
                            }
                            className="rounded-md border border-[#E2DACB] bg-white px-1.5 py-0.5 text-[11px] font-medium text-[#4D4A43] transition-colors hover:border-[#4A6B5D] hover:text-[#233E33]"
                          >
                            −10%
                          </button>
                          <button
                            type="button"
                            data-testid="card-print-scale-reset"
                            onClick={() =>
                              void handleCardTextChange({
                                ...currentCardText,
                                printScale: DEFAULT_CARD_PRINT_SCALE,
                              })
                            }
                            className="min-w-[3.1rem] rounded-md border border-[#E2DACB] bg-[#F7F3EA] px-1.5 py-0.5 text-center text-[11px] font-semibold tabular-nums text-[#23221F] transition-colors hover:border-[#4A6B5D]"
                            title="Auf 100 % zurücksetzen"
                          >
                            {cardTransform.scalePercent} %
                          </button>
                          <button
                            type="button"
                            data-testid="card-print-scale-up"
                            onClick={() =>
                              void handleCardTextChange({
                                ...currentCardText,
                                printScale: Math.min(
                                  MAX_CARD_PRINT_SCALE,
                                  cardTransform.scalePercent + 10,
                                ),
                              })
                            }
                            className="rounded-md border border-[#E2DACB] bg-white px-1.5 py-0.5 text-[11px] font-medium text-[#4D4A43] transition-colors hover:border-[#4A6B5D] hover:text-[#233E33]"
                          >
                            +10%
                          </button>
                        </div>
                      </div>
                      <input
                        id="card-print-scale-slider"
                        data-testid="card-print-scale-slider"
                        type="range"
                        min={MIN_CARD_PRINT_SCALE}
                        max={MAX_CARD_PRINT_SCALE}
                        step={2}
                        value={cardTransform.scalePercent}
                        onChange={(e) =>
                          void handleCardTextChange({
                            ...currentCardText,
                            printScale: Number(e.target.value),
                          })
                        }
                        className="h-1.5 w-full cursor-pointer accent-[#4A6B5D]"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="card-print-rotation-slider"
                          className="text-[11px] font-semibold text-[#3B3934]"
                        >
                          Abdruck drehen
                        </label>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            data-testid="card-print-rotate-ccw"
                            onClick={() =>
                              void handleCardTextChange({
                                ...currentCardText,
                                printRotationDeg: normalizeCardRotationDeg(
                                  cardTransform.rotationDeg - 90,
                                ),
                              })
                            }
                            className="inline-flex items-center gap-0.5 rounded-md border border-[#E2DACB] bg-white px-1.5 py-0.5 text-[11px] font-medium text-[#4D4A43] transition-colors hover:border-[#4A6B5D] hover:text-[#233E33]"
                            title="Um 90° nach links drehen"
                          >
                            <RotateCcw className="h-3 w-3" aria-hidden="true" />
                            <span>90°</span>
                          </button>
                          <button
                            type="button"
                            data-testid="card-print-rotate-reset"
                            onClick={() =>
                              void handleCardTextChange({
                                ...currentCardText,
                                printRotationDeg: DEFAULT_CARD_PRINT_ROTATION,
                              })
                            }
                            className="min-w-[3.1rem] rounded-md border border-[#E2DACB] bg-[#F7F3EA] px-1.5 py-0.5 text-center text-[11px] font-semibold tabular-nums text-[#23221F] transition-colors hover:border-[#4A6B5D]"
                            title="Drehung auf 0° zurücksetzen"
                          >
                            {cardTransform.rotationDeg}°
                          </button>
                          <button
                            type="button"
                            data-testid="card-print-rotate-cw"
                            onClick={() =>
                              void handleCardTextChange({
                                ...currentCardText,
                                printRotationDeg: normalizeCardRotationDeg(
                                  cardTransform.rotationDeg + 90,
                                ),
                              })
                            }
                            className="inline-flex items-center gap-0.5 rounded-md border border-[#E2DACB] bg-white px-1.5 py-0.5 text-[11px] font-medium text-[#4D4A43] transition-colors hover:border-[#4A6B5D] hover:text-[#233E33]"
                            title="Um 90° nach rechts drehen"
                          >
                            <RotateCw className="h-3 w-3" aria-hidden="true" />
                            <span>90°</span>
                          </button>
                        </div>
                      </div>
                      <input
                        id="card-print-rotation-slider"
                        data-testid="card-print-rotation-slider"
                        type="range"
                        min={MIN_CARD_PRINT_ROTATION}
                        max={MAX_CARD_PRINT_ROTATION}
                        step={1}
                        value={cardTransform.rotationDeg}
                        onChange={(e) =>
                          void handleCardTextChange({
                            ...currentCardText,
                            printRotationDeg: Number(e.target.value),
                          })
                        }
                        className="h-1.5 w-full cursor-pointer accent-[#4A6B5D]"
                      />
                    </div>
                  </div>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[#5F5C55]">
                      Kopfzeile oben (optional)
                    </span>
                    <input
                      type="text"
                      data-testid="card-text-topline"
                      value={cardTopLineVal}
                      maxLength={80}
                      placeholder="z. B. In stiller Trauer"
                      onChange={(e) =>
                        void handleCardTextChange({
                          ...currentCardText,
                          topLine: e.target.value,
                        })
                      }
                      className="w-full rounded-xl border border-[#DFD9CC] bg-white px-3 py-1.5 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[#5F5C55]">
                      Hauptzeile / Name (leer = ohne Name)
                    </span>
                    <input
                      type="text"
                      data-testid="card-text-title"
                      value={cardTitleVal}
                      maxLength={90}
                      placeholder="z. B. Johann Gruber"
                      onChange={(e) =>
                        void handleCardTextChange({
                          ...currentCardText,
                          title: e.target.value,
                        })
                      }
                      className="w-full rounded-xl border border-[#DFD9CC] bg-white px-3 py-1.5 text-xs font-medium text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                    />
                  </label>

                  <div className="space-y-1.5">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-[#5F5C55]">
                        Unterzeile (z. B. Lebensdaten oder Widmung)
                      </span>
                      <input
                        type="text"
                        data-testid="card-text-subtitle"
                        value={cardSubtitleVal}
                        maxLength={100}
                        placeholder="z. B. * 14.03.1942  † 18.12.2026"
                        onChange={(e) =>
                          void handleCardTextChange({
                            ...currentCardText,
                            subtitle: e.target.value,
                          })
                        }
                        className="w-full rounded-xl border border-[#DFD9CC] bg-white px-3 py-1.5 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                      />
                    </label>
                    <div className="flex flex-wrap gap-1">
                      {MEMORIAL_CARD_SUBTITLE_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            void handleCardTextChange({
                              ...currentCardText,
                              subtitle: preset.subtitle,
                              ...(preset.footerLine !== undefined
                                ? { footerLine: preset.footerLine }
                                : {}),
                            })
                          }
                          className="rounded-lg border border-[#E2DACB] bg-white px-2 py-0.5 text-[11px] font-medium text-[#4D4A43] transition-colors hover:border-[#4A6B5D] hover:text-[#233E33]"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[#5F5C55]">
                      2. Unterzeile / Spruch (optional, mehrzeilig)
                    </span>
                    <textarea
                      rows={2}
                      data-testid="card-text-footer"
                      value={cardFooterVal}
                      maxLength={140}
                      placeholder="z. B. Für immer in unseren Herzen"
                      onChange={(e) =>
                        void handleCardTextChange({
                          ...currentCardText,
                          footerLine: e.target.value,
                        })
                      }
                      className="w-full resize-none rounded-xl border border-[#DFD9CC] bg-white px-3 py-1.5 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                    />
                  </label>

                  <button
                    type="button"
                    data-testid="card-reset-all-btn"
                    onClick={() =>
                      void handleCardTextChange({
                        topLine: '',
                        title: fullName,
                        subtitle: DEFAULT_MEMORIAL_SUBTITLE,
                        footerLine: '',
                        printScale: DEFAULT_CARD_PRINT_SCALE,
                        printRotationDeg: DEFAULT_CARD_PRINT_ROTATION,
                      })
                    }
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6B655B] hover:text-[#23221F]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Karte zurücksetzen</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Simplified Processing Action Card */}
          <div className="rounded-2xl border border-[#E5E0D5] bg-white p-4 space-y-2.5">
            <button
              type="button"
              data-testid="run-ai-action-btn"
              disabled={isAiRunning || isInkAiRunning || isLocalRunning}
              onClick={handleRunAiExtraction}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#4A6B5D] px-4 py-3 text-sm font-semibold text-white shadow-xs transition-all hover:bg-[#3B574B] disabled:cursor-wait disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D]"
            >
              {isInkAiRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>KI erstellt Tintenabdruck aus SVG…</span>
                </>
              ) : isAiRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Fingerkuppe wird erkannt…</span>
                </>
              ) : selectedTemplate === 'ink-handprint' ? (
                <>
                  <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {activePhoto.aiInkPrintDataUrl
                      ? 'KI-Tintenabdruck aus SVG neu erstellen'
                      : 'KI-Tintenabdruck aus SVG erstellen'}
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Automatisch verfeinern (KI)</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={isAiRunning || isInkAiRunning || isLocalRunning}
              onClick={() => handleRunLocalDirectMode()}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#DFD9CC] bg-[#FAF8F4] px-4 py-2.5 text-xs font-medium text-[#3A3833] transition-colors hover:bg-[#F0ECE3] disabled:opacity-60"
            >
              {isLocalRunning ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>Wird lokal berechnet…</span>
                </>
              ) : (
                <>
                  <Contrast className="h-3.5 w-3.5 shrink-0 text-[#5F5C55]" aria-hidden="true" />
                  <span>Direkt-Kontrast neu berechnen (offline)</span>
                </>
              )}
            </button>

            {errorBanner && (
              <div
                role="alert"
                data-testid="step-process-ai-error"
                className="rounded-xl border border-[#E6C7BA] bg-[#FDF6F2] p-3 text-xs leading-relaxed text-[#7C3A24] space-y-2"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                  <p>{errorBanner}</p>
                </div>
                {onOpenAiSettings && errorCode && KEY_ACTION_ERROR_CODES.has(errorCode) && (
                  <button
                    type="button"
                    data-testid="open-ai-settings-from-error-btn"
                    onClick={onOpenAiSettings}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4B4A2] bg-white px-3 py-1.5 text-xs font-semibold text-[#5E2816] transition-colors hover:bg-[#FAF0EA]"
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>KI-Schlüssel einrichten</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Collapsible Fine-Tuning Panel */}
          <div className="rounded-2xl border border-[#E5E0D5] bg-white">
            <button
              type="button"
              aria-expanded={fineTuneOpen}
              onClick={() => setFineTuneOpen((open) => !open)}
              className="flex w-full items-center justify-between px-5 py-4 text-left text-sm font-semibold text-[#23221F] hover:bg-[#FAF8F4] rounded-2xl transition-colors"
            >
              <span className="inline-flex items-center gap-2">
                <Sliders className="h-4 w-4 text-[#5F5C55]" aria-hidden="true" />
                <span>Feinjustierung (Optional)</span>
              </span>
              {fineTuneOpen ? (
                <ChevronUp className="h-4 w-4 text-[#78746B]" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#78746B]" aria-hidden="true" />
              )}
            </button>

            {fineTuneOpen && (
              <div className="space-y-4 border-t border-[#EFEBE2] px-5 pt-4 pb-5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="slider-contrast" className="font-medium text-[#3A3833]">
                      Linien-Stärke & Kontrast
                    </label>
                    <span className="text-[#78746B] tabular-nums">
                      {activePhoto.fineTune.contrast} %
                    </span>
                  </div>
                  <input
                    id="slider-contrast"
                    type="range"
                    min={15}
                    max={95}
                    value={activePhoto.fineTune.contrast}
                    onChange={(e) => handleFineTuneChange({ contrast: Number(e.target.value) })}
                    className="atelier-slider w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="slider-brightness" className="font-medium text-[#3A3833]">
                      Helligkeit (Hintergrund klären)
                    </label>
                    <span className="text-[#78746B] tabular-nums">
                      {activePhoto.fineTune.brightness} %
                    </span>
                  </div>
                  <input
                    id="slider-brightness"
                    type="range"
                    min={15}
                    max={90}
                    value={activePhoto.fineTune.brightness}
                    onChange={(e) => handleFineTuneChange({ brightness: Number(e.target.value) })}
                    className="atelier-slider w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="slider-edge" className="font-medium text-[#3A3833]">
                      Rand-Weichzeichnung
                    </label>
                    <span className="text-[#78746B] tabular-nums">
                      {activePhoto.fineTune.edgeSoftness} %
                    </span>
                  </div>
                  <input
                    id="slider-edge"
                    type="range"
                    min={0}
                    max={80}
                    value={activePhoto.fineTune.edgeSoftness}
                    onChange={(e) =>
                      handleFineTuneChange({ edgeSoftness: Number(e.target.value) })
                    }
                    className="atelier-slider w-full"
                  />
                </div>

                <div className="space-y-1.5 border-t border-[#EFEBE2] pt-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#3A3833]">Farbkanal (Schwierige Haut)</span>
                    <span className="text-[11px] text-[#78746B]">
                      {activeChannelMode === 'auto' ? `Auto (${resolvedChannelLabel})` : resolvedChannelLabel}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'auto', label: 'Auto' },
                        { id: 'green', label: 'Grün' },
                        { id: 'blue', label: 'Blau' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`office-channel-${opt.id}`}
                        aria-pressed={activeChannelMode === opt.id}
                        onClick={() => handleFineTuneChange({ channelMode: opt.id })}
                        className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          activeChannelMode === opt.id
                            ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                            : 'border-[#DFD9CC] bg-[#FAF8F4] text-[#5F5C55] hover:border-[#4A6B5D]/60'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] leading-snug text-[#78746B]">
                    Grün klärt gerötete Haut, Blau verstärkt sehr flache Hautlinien.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#EAE5DA] bg-[#FAF8F4] px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#23221F]">Tuschpad-Foto (Papier/Tinte)</p>
                    <p className="text-[11px] leading-snug text-[#78746B]">
                      Für abfotografierte Stempelkissen-Karten: weißes Papier bleibt erhalten, Hautfilter aus.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={inkpadModeEnabled}
                    data-testid="office-inkpad-mode-toggle"
                    onClick={() =>
                      handleFineTuneChange({
                        captureProfile: inkpadModeEnabled ? 'skin' : 'inkpad',
                        suppressCreases: inkpadModeEnabled ? true : false,
                      })
                    }
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                      inkpadModeEnabled ? 'bg-[#4A6B5D]' : 'bg-[#CFC8B9]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                        inkpadModeEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#EAE5DA] bg-[#FAF8F4] px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#23221F]">Tiefenfalten dämpfen</p>
                    <p className="text-[11px] leading-snug text-[#78746B]">
                      {inkpadModeEnabled
                        ? 'Im Tuschpad-Modus automatisch deaktiviert, damit volle Stempellinien erhalten bleiben.'
                        : 'Schwächt tiefe Alters- und Trockenheitsfalten ab, ohne echte Linien zu verändern.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    disabled={inkpadModeEnabled}
                    aria-checked={suppressCreasesEnabled}
                    data-testid="office-suppress-creases-toggle"
                    onClick={() =>
                      handleFineTuneChange({ suppressCreases: !suppressCreasesEnabled })
                    }
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-45 ${
                      suppressCreasesEnabled ? 'bg-[#4A6B5D]' : 'bg-[#CFC8B9]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                        suppressCreasesEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    handleFineTuneChange({
                      ...DEFAULT_FINE_TUNE,
                      channelMode: 'auto',
                      suppressCreases: true,
                      captureProfile: 'skin',
                    })
                  }
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5F5C55] hover:text-[#23221F]"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Standardwerte wiederherstellen</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right column: Dominant Authenticity Verification Viewer */}
        <div className="rounded-2xl border border-[#E5E0D5] bg-white p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[#EFEBE2] pb-3.5">
            <div>
              <h3 className="text-base font-semibold text-[#23221F]">
                Echtheitsprüfung – {activePhoto.label}
              </h3>
              <p className="text-xs text-[#78746B]">
                Prüfen Sie visuell, ob jeder Wirbel und jede Linie 1:1 mit dem Original übereinstimmt.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedTemplates.length > 1 && (
                <div className="inline-flex items-center gap-1 rounded-xl bg-[#EFEBE2] p-1">
                  {selectedTemplates.map((tid) => (
                    <button
                      key={tid}
                      type="button"
                      onClick={() => void handlePreviewTemplate(tid)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        selectedTemplate === tid
                          ? 'bg-white text-[#23221F] shadow-xs'
                          : 'text-[#5F5C55] hover:text-[#23221F]'
                      }`}
                    >
                      {getTemplateShortLabel(tid)}
                    </button>
                  ))}
                </div>
              )}
              {hasCurrentProcessed && (
                <span className="text-xs font-medium text-[#2E5040]">
                  {isInkAiRunning
                    ? 'KI erstellt Tintenabdruck…'
                    : selectedTemplate === 'ink-handprint' && activePhoto.aiInkPrintDataUrl
                      ? 'KI-Tintenabdruck nach Vorbild'
                      : activePhoto.processedMode === 'ai'
                        ? 'Automatisch freigestellt'
                        : 'Direkt-Kontrast'}
                </span>
              )}
            </div>
          </div>

          {hasCurrentProcessed && activePhoto.finalPreviewDataUrl ? (
            <div className="space-y-3">
              {isInkAiRunning && selectedTemplate === 'ink-handprint' && (
                <div className="flex items-center gap-2.5 rounded-xl border border-[#C6D8CE] bg-[#EFF5F1] px-3.5 py-2.5 text-xs font-medium text-[#1D3E30]">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#2F4F42]" aria-hidden="true" />
                  <span>
                    KI verwandelt die SVG-Linien in einen realistischen Tintenabdruck nach Ihrem Vorbild – einen Moment bitte…
                  </span>
                </div>
              )}
              {!isInkAiRunning &&
                inkSuccessNotice &&
                selectedTemplate === 'ink-handprint' &&
                activePhoto.aiInkPrintDataUrl && (
                  <div
                    role="status"
                    data-testid="ink-ai-success-banner"
                    className="flex items-center gap-2 rounded-xl border border-[#B8D8C4] bg-[#EEF7F1] px-3.5 py-2.5 text-xs font-medium text-[#1D4B34]"
                  >
                    <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{inkSuccessNotice}</span>
                  </div>
                )}
              {!isInkAiRunning && errorBanner && selectedTemplate === 'ink-handprint' && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6C7BA] bg-[#FDF6F2] px-3.5 py-2.5 text-xs text-[#7C3A24]"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                    <span>{errorBanner}</span>
                  </div>
                  {onOpenAiSettings && errorCode && KEY_ACTION_ERROR_CODES.has(errorCode) && (
                    <button
                      type="button"
                      onClick={onOpenAiSettings}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#D4B4A2] bg-white px-3 py-1.5 text-xs font-semibold text-[#5E2816] hover:bg-[#FAF0EA]"
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>KI-Schlüssel einrichten</span>
                    </button>
                  )}
                </div>
              )}
              {showHighRiskWarning && currentDiagnostics && (
                <div
                  role="alert"
                  data-testid="ai-authenticity-warning"
                  className="space-y-2.5 rounded-xl border border-[#DFB995] bg-[#FDF7F0] px-4 py-3 text-xs text-[#6B3E17]"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]"
                      aria-hidden="true"
                    />
                    <div className="space-y-1">
                      <p className="font-semibold text-[#562F0E]">
                        KI-Echtheitsschutz: Geringe Liniensicherheit erkannt ({currentDiagnostics.readablePercent} % lesbar,{' '}
                        Kern {currentDiagnostics.largestCorePercent} %, {currentDiagnostics.clippedPercent} % Spiegelung)
                      </p>
                      <p className="leading-relaxed">
                        In überbelichteten oder stark gefalteten Bereichen werden fehlende Linien nach dem KI-Lauf
                        automatisch weiß ausgeblendet. Empfohlen: zuerst in der <strong>Prüf-Karte</strong> kontrollieren,
                        den <strong>Farbkanal (Grün/Blau)</strong> wechseln, einen anderen Finger nutzen oder ein
                        Tuschpad-Foto verwenden.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pl-6">
                    {currentConfidenceOverlay && !showConfidenceMap && (
                      <button
                        type="button"
                        onClick={() => setShowConfidenceMap(true)}
                        className="rounded-lg border border-[#D4B896] bg-white px-3 py-1.5 text-xs font-semibold text-[#562F0E] transition-colors hover:bg-[#FAF1E6]"
                      >
                        Prüf-Karte öffnen
                      </button>
                    )}
                    {!activePhoto.aiInkPrintDataUrl && (
                      <button
                        type="button"
                        data-testid="ai-authenticity-override-btn"
                        disabled={isInkAiRunning || isAiRunning}
                        onClick={() => {
                          const targetSvg =
                            pendingHighRiskInk?.svgDataUrl || activePhoto.exportSvgDataUrl;
                          if (!targetSvg) return;
                          void triggerAiInkGeneration(
                            pendingHighRiskInk?.photo ?? activePhoto,
                            targetSvg,
                            pendingHighRiskInk?.templatesList ?? selectedTemplates,
                            pendingHighRiskInk?.targetPreview ?? selectedTemplate,
                            pendingHighRiskInk?.cardTextOverride,
                            { allowHighRiskOverride: true },
                          );
                        }}
                        className="rounded-lg border border-[#C6A27E] bg-[#F7E8D8] px-3 py-1.5 text-xs font-semibold text-[#562F0E] transition-colors hover:bg-[#F0D9C0] disabled:opacity-50"
                      >
                        Trotzdem KI-Vorschlag erstellen
                      </button>
                    )}
                  </div>
                </div>
              )}
              {showMediumCaution && currentDiagnostics && (
                <div
                  role="status"
                  data-testid="ai-authenticity-caution"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5D4A1] bg-[#FDFBF2] px-3.5 py-2.5 text-xs text-[#6B561B]"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B48418]"
                      aria-hidden="true"
                    />
                    <span>
                      <strong>Hinweis Liniensicherheit:</strong> {currentDiagnostics.readablePercent} % lesbar
                      (Kern {currentDiagnostics.largestCorePercent} %). Unklare Bereiche bleiben im KI-Abdruck
                      automatisch weiß — bitte kurz in der Prüf-Karte kontrollieren.
                    </span>
                  </div>
                  {currentConfidenceOverlay && !showConfidenceMap && (
                    <button
                      type="button"
                      onClick={() => setShowConfidenceMap(true)}
                      className="shrink-0 rounded-lg border border-[#DFC989] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#5E4A14] hover:bg-[#FAF4DF]"
                    >
                      Prüf-Karte
                    </button>
                  )}
                </div>
              )}
              {activePhoto.aiOverrideAudit?.manualOverride && (
                <div
                  data-testid="ai-override-audit-badge"
                  className="flex items-center gap-2 rounded-xl border border-[#DFC5A4] bg-[#FAF4EB] px-3.5 py-2 text-xs font-medium text-[#6B441C]"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#B45309]" aria-hidden="true" />
                  <span>
                    Manuelle KI-Freigabe protokolliert ({activePhoto.aiOverrideAudit.readablePercent} % lesbar, Kern{' '}
                    {activePhoto.aiOverrideAudit.largestCorePercent} % · bitte 1:1 mit Original abgleichen)
                  </span>
                </div>
              )}
              {activePhotoHasMismatch && (
                <div
                  role="alert"
                  data-testid="ai-postmask-mismatch-warning"
                  className="space-y-2.5 rounded-xl border border-[#D9822B] bg-[#FDF5EC] px-4 py-3 text-xs text-[#6B3E17]"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                    <div className="space-y-1">
                      <p className="font-semibold text-[#562F0E]">
                        KI-Form weicht vom Original ab – bitte manuell in der Prüf-Karte vergleichen
                      </p>
                      <p className="leading-relaxed text-[#6B3E17]">
                        Um keine echten Linien durch eine verschobene Maske abzuschneiden, wurde die
                        automatische Schutz-Maskierung ausgesetzt
                        {typeof activePhoto.postMaskAlignmentIou === 'number'
                          ? ` (Form-Deckung ${Math.round(activePhoto.postMaskAlignmentIou * 100)} %)`
                          : ''}
                        . Bitte prüfen Sie das Ergebnis 1:1 gegen das Originalfoto, bevor Sie den
                        Abdruck zur Übergabe freigeben.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pl-6">
                    <button
                      type="button"
                      onClick={() => setShowConfidenceMap(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4CBB9] bg-white px-3 py-1.5 text-xs font-medium text-[#2E5040] hover:bg-[#EDF3F0]"
                    >
                      <span>Prüf-Karte öffnen</span>
                    </button>
                    <button
                      type="button"
                      data-testid="ai-postmask-mismatch-confirm-btn"
                      onClick={() =>
                        onUpdatePhoto(activePhoto.id, (cur) => ({
                          ...cur,
                          postMaskAlignmentConfirmed: true,
                        }))
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6A27E] bg-[#F7E8D8] px-3 py-1.5 text-xs font-semibold text-[#562F0E] hover:bg-[#EFD9C0]"
                    >
                      <span>Manuell geprüft &amp; freigeben</span>
                    </button>
                  </div>
                </div>
              )}
              {activePhoto.aiQualityNote && (
                <p className="rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] px-3.5 py-2 text-xs text-[#4F4C46]">
                  {activePhoto.aiQualityNote}
                </p>
              )}
              {isHardCaseSeries && activeFusionBundle && (
                <div
                  data-testid="office-series-fusion-bar"
                  className="space-y-2.5 rounded-xl border border-[#CFE0D7] bg-[#F4F8F5] px-4 py-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#1E3A2E]">
                        <Layers className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                        <span>Härtefall-Serie · {activeSeriesMembers.length} Winkel</span>
                      </span>
                      <span
                        data-testid="office-series-balance-badge"
                        className="rounded-md border border-[#C6DCCF] bg-white px-2 py-0.5 font-semibold text-[#1E3A2E] tabular-nums"
                      >
                        Lesbar: {activeFusionBundle.fused.fusedReadablePercent} % (Bestes Einzelbild:{' '}
                        {activeFusionBundle.fused.bestSingleReadablePercent} %,{' '}
                        {activeFusionBundle.fused.readableGainPercent > 0
                          ? `+${activeFusionBundle.fused.readableGainPercent} %`
                          : '±0 %'}
                        )
                      </span>
                      {activeFusionBundle.fused.residualClippedPercent > 0 && (
                        <span className="text-[11px] font-medium text-[#7C4716] tabular-nums">
                          Rest-Glanz: {activeFusionBundle.fused.residualClippedPercent} %
                        </span>
                      )}
                    </div>

                    <div
                      role="group"
                      aria-label="Fusions-Quelle wählen"
                      className="inline-flex rounded-lg bg-[#E4EDE7] p-0.5"
                    >
                      <button
                        type="button"
                        data-testid="series-source-fused-btn"
                        aria-pressed={seriesViewSource === 'fused'}
                        onClick={() => void handleSwitchSeriesViewSource('fused')}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          seriesViewSource === 'fused'
                            ? 'bg-white text-[#1E3A2E] shadow-xs'
                            : 'text-[#4B6358] hover:text-[#1E3A2E]'
                        }`}
                      >
                        Fusioniert
                      </button>
                      <button
                        type="button"
                        data-testid="series-source-single-btn"
                        aria-pressed={seriesViewSource === 'single_best'}
                        onClick={() => void handleSwitchSeriesViewSource('single_best')}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          seriesViewSource === 'single_best'
                            ? 'bg-white text-[#1E3A2E] shadow-xs'
                            : 'text-[#4B6358] hover:text-[#1E3A2E]'
                        }`}
                      >
                        Einzelbestbild
                      </button>
                    </div>
                  </div>

                  {activeFusionBundle.fused.fusionFallbackUsed && (
                    <p
                      data-testid="office-series-fallback-note"
                      className="rounded-lg border border-[#E6D7BE] bg-[#FCF8EF] px-2.5 py-1.5 text-[11px] font-medium text-[#6F4E1E]"
                    >
                      Zusatzwinkel wichen zu stark ab – das beste Einzelbild (
                      {activeFusionBundle.fused.bestSingleReadablePercent} %) wird unverändert
                      verwendet.
                    </p>
                  )}

                  {/* Clickable angle chips to inspect status & exclude/include individual shots */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeFusionBundle.fused.members.map((member, idx) => {
                      const rgb = SOURCE_OWNER_PALETTE[idx % SOURCE_OWNER_PALETTE.length];
                      const isExcludedByUser = member.status === 'excluded_user';
                      const isExcludedAuto = member.status === 'excluded_alignment';
                      const isActiveMember =
                        member.status === 'anchor' || member.status === 'aligned';
                      const isForced = activeSeriesMembers.some(
                        (m) => m.id === member.photoId && m.forcedIntoFusion,
                      );
                      const statusLabel =
                        member.status === 'anchor'
                          ? 'Anker'
                          : member.status === 'aligned'
                            ? `${isForced ? 'Erzwungen' : 'Verbunden'} · ${member.contributedAreaPercent} %`
                            : member.status === 'excluded_alignment'
                              ? isForced
                                ? 'Passt nicht · nicht nutzbar'
                                : 'Ausgeschlossen · trotzdem nutzen'
                              : 'Manuell aus';

                      return (
                        <span key={member.photoId} className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          data-testid={`series-angle-chip-${member.photoId}`}
                          aria-pressed={!isExcludedByUser}
                          onClick={() => void handleToggleExcludeSeriesMember(member.photoId)}
                          title="Klicken, um diesen Aufnahmewinkel aus der Fusion ein- oder auszuschließen"
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            isExcludedByUser
                              ? 'border-[#DFD9CC] bg-white/60 text-[#888379] line-through'
                              : isExcludedAuto
                                ? 'border-[#E6C7BA] bg-[#FDF6F2] text-[#8B3A21]'
                                : 'border-[#C6DCCF] bg-white text-[#23221F] hover:border-[#4A6B5D]'
                          }`}
                        >
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{
                              backgroundColor: isActiveMember
                                ? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`
                                : '#B5AFA4',
                            }}
                          />
                          {member.torchUsed && (
                            <Flashlight className="h-3 w-3 text-[#8A6D3B]" aria-hidden="true" />
                          )}
                          <span>{getSeriesRoleLabel(member.seriesRole, member.seriesIndex)}</span>
                          <span className="text-[10px] text-[#6E6A61]">{statusLabel}</span>
                        </button>
                          {isExcludedAuto && (
                            <button
                              type="button"
                              data-testid={`series-two-point-${member.photoId}`}
                              onClick={() => setPointAlignId(member.photoId)}
                              className="rounded-lg border border-[#4A6B5D] bg-white px-2 py-1 text-[11px] font-semibold text-[#1E3A2E] hover:bg-[#F0F5F2]"
                            >
                              2 Punkte setzen
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </div>
                  {(() => {
                    const anchor = activeSeriesMembers.find(
                      (m) => m.id === activeFusionBundle.fused.anchorPhotoId,
                    );
                    const moving = activeSeriesMembers.find((m) => m.id === pointAlignId);
                    if (!anchor || !moving) return null;
                    return (
                      <TwoPointAlignModal
                        key={moving.id}
                        anchorSrc={anchor.originalDataUrl}
                        movingSrc={moving.originalDataUrl}
                        onCancel={() => setPointAlignId(null)}
                        onConfirm={(anchorPoints, movingPoints) =>
                          void handleManualAlignment(moving.id, {
                            anchorPhotoId: anchor.id,
                            anchorPoints,
                            movingPoints,
                          })
                        }
                      />
                    );
                  })()}
                </div>
              )}
              <CompareSlider
                originalDataUrl={
                  activeFusionBundle
                    ? seriesViewSource === 'single_best'
                      ? activeFusionBundle.bestSingleDataUrl
                      : activeFusionBundle.anchorDataUrl
                    : activePhoto.originalDataUrl
                }
                resultDataUrl={
                  selectedTemplate === 'memorial-card'
                    ? activePhoto.exportCardPngDataUrl || activePhoto.finalPreviewDataUrl
                    : selectedTemplate === 'ink-handprint'
                      ? resolvedAiInkPrint ||
                        activePhoto.exportInkJpgDataUrl ||
                        activePhoto.finalPreviewDataUrl
                      : activePhoto.finalPreviewDataUrl
                }
                splitResultDataUrl={
                  selectedTemplate === 'memorial-card'
                    ? activePhoto.exportJpgDataUrl || activePhoto.finalPreviewDataUrl
                    : selectedTemplate === 'ink-handprint'
                      ? resolvedAiInkPrint ||
                        activePhoto.exportInkJpgDataUrl ||
                        activePhoto.finalPreviewDataUrl
                      : activePhoto.finalPreviewDataUrl
                }
                redOverlayDataUrl={currentRedOverlay}
                printDataUrl={activePhoto.exportTransparentPngDataUrl}
                confidenceOverlayDataUrl={currentConfidenceOverlay}
                showConfidenceMap={showConfidenceMap}
                onToggleConfidenceMap={() => {
                  setShowSourceMap(false);
                  setShowConfidenceMap((v) => !v);
                }}
                sourceMapOverlayDataUrl={activeFusionBundle?.sourceOwnerOverlayDataUrl}
                showSourceMap={showSourceMap}
                onToggleSourceMap={() => {
                  setShowConfidenceMap(false);
                  setShowSourceMap((v) => !v);
                }}
                sourceMapLegend={activeSourceMapLegend}
                residualGlarePercent={activeFusionBundle?.fused.residualClippedPercent}
                postMaskOverlayDataUrl={activePhoto.postMaskErasedOverlayDataUrl}
                showPostMaskOverlay={showPostMaskOverlay}
                onTogglePostMaskOverlay={() => setShowPostMaskOverlay((v) => !v)}
                diagnostics={currentDiagnostics}
                templateId={selectedTemplate}
                viewerMode={viewerMode}
                onViewerModeChange={setViewerMode}
                photoLabel={activePhoto.label}
              />
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-4 text-center">
              <div className="relative aspect-[4/4.6] max-h-[440px] w-full max-w-[380px] overflow-hidden rounded-2xl border border-[#E5E0D5] bg-[#F5F2EB] p-3">
                <img
                  src={activePhoto.originalDataUrl}
                  alt={`Originalaufnahme ${activePhoto.label}`}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain"
                />
                <span className="absolute top-3 left-3 rounded-md bg-[#23221F]/80 px-2.5 py-1 text-xs font-medium text-white">
                  Originalaufnahme
                </span>
              </div>
              <p className="mt-4 max-w-md text-sm text-[#5F5C55]">
                Klicken Sie links auf <strong className="font-medium text-[#23221F]">„Jetzt automatisch freistellen“</strong> oder starten Sie den sofortigen{' '}
                <strong className="font-medium text-[#23221F]">„Direkt-Kontrast-Modus“</strong>, um den Vergleichs- und Deckungsprüfer zu öffnen.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Step Navigation Footer */}
      <div className="flex flex-col items-stretch justify-between gap-4 rounded-2xl border border-[#E5E0D5] bg-white px-6 py-4 sm:flex-row sm:items-center">
        <button
          type="button"
          onClick={onBackToSelect}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#DFD9CC] bg-white px-4 py-2.5 text-sm font-medium text-[#46443F] transition-colors hover:bg-[#F5F2EB] whitespace-nowrap"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Zurück zur Auswahl</span>
        </button>

        <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:gap-4">
          {!hasProcessedAny ? (
            <span className="text-xs text-[#78746B]">
              Bitte stellen Sie mindestens einen Abdruck frei, bevor Sie fortfahren.
            </span>
          ) : hasUnconfirmedPostMaskMismatch ? (
            <span className="text-xs font-medium text-[#8A4B16]">
              Bitte zuerst die Abweichung im KI-Abdruck prüfen und bestätigen.
            </span>
          ) : null}
          <button
            type="button"
            disabled={!hasProcessedAny || hasUnconfirmedPostMaskMismatch}
            onClick={onApproveAndContinue}
            className="inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#4A6B5D] px-6 py-3 text-[15px] font-medium text-white shadow-xs transition-all hover:bg-[#3B574B] disabled:cursor-not-allowed disabled:bg-[#C6C2B8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D] whitespace-nowrap"
          >
            <span>Abdruck übernehmen & zur Übergabe</span>
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </div>
      <FusionProgressBar />
    </section>
  );
}
