import { useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Download,
  Fingerprint,
  Flashlight,
  HardDrive,
  ImagePlus,
  KeyRound,
  Layers,
  Loader2,
  LogIn,
  MoveHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  Sliders,
  Smartphone,
  Sparkles,
  Trash2,
  Type,
  Usb,
  Users,
  X,
} from 'lucide-react';
import type {
  AdminSettings,
  CaseFilterTab,
  CaseItem,
  FineTuneSettings,
  FingerprintPhoto,
  MemorialCardText,
  RidgeChannelMode,
  StyleTemplateId,
  ViewerMode,
  WorkflowStep,
} from '../../types';
import { DEFAULT_FINE_TUNE, STYLE_TEMPLATES } from '../../types';
import { nextSeriesInclusion } from '../../utils/seriesInclusion';
import {
  buildUsbFolderName,
  formatCardFullName,
  formatDisplayName,
  formatGermanDate,
} from '../../utils/caseLogic';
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
} from '../../utils/cardText';
import type { ForensicDiagnostics } from '../../utils/fingerprintExtractor';
import {
  applyConfidencePostMaskToAiInk,
  fuseSeriesPhotoDataUrls,
  processFingerprintOutputs,
  rasterizeSvgDataUrlToWhitePng,
  type SeriesFusionBundle,
} from '../../utils/imageProcessor';
import { SOURCE_OWNER_PALETTE } from '../../utils/multiViewFusion';
import {
  deduplicateOfficeProcessingUnits,
  getSeriesMembersForPhoto,
  getSeriesRoleLabel,
} from '../../utils/seriesGrouping';
import {
  ALL_STYLE_TEMPLATE_IDS,
  getPhotoSelectedTemplates,
  getTemplateShortLabel,
  resolveEffectiveAiInk,
  resolvePreviewTemplate,
  shouldAutoGenerateAiInk,
  toggleTemplateSelection,
} from '../../utils/templateSelection';
import {
  resolveActiveWorkingPhotoId,
  resolveFocusedPhotoIndex,
} from '../../utils/photoSelection';
import {
  requestAiInkHandprint,
  requestAutomaticExtraction,
} from '../../services/geminiService';
import {
  collectCaseExportFiles,
  downloadHandoverZip,
  fetchLocalDesktopCapabilities,
  isDirectoryPickerSupported,
  loadIncludeOriginalsPreference,
  saveIncludeOriginalsPreference,
  shareOrDownloadSelectedFiles,
  writeArchiveToDrive,
  writeHandoverToLocalBackendUsb,
  writeHandoverToUsb,
  type LocalDesktopCapabilities,
} from '../../services/storageService';
import { StatusBadge } from '../CaseSidebar';
import { PWAInstallButton } from '../PWAInstallButton';
import { UsbDrivePickerModal } from '../UsbDrivePickerModal';
import FusionProgressBar from '../FusionProgressBar';

const Fingerprint3DViewer = lazy(() => import('../Fingerprint3DViewer'));

type MobileOfficeStep = 0 | 1 | 2 | 3;

interface MobileOfficeWizardProps {
  cases: CaseItem[];
  totalCount: number;
  archivedCount: number;
  selectedCase: CaseItem | null;
  activeStep: WorkflowStep;
  searchQuery: string;
  filterTab: CaseFilterTab;
  settings: AdminSettings;
  cloudUserEmail: string | null;
  cloudSigningIn: boolean;
  syncChecking: boolean;
  onSelectCase: (id: string) => void;
  onSearchChange: (q: string) => void;
  onFilterChange: (tab: CaseFilterTab) => void;
  onNavigateDesktopStep: (step: WorkflowStep) => void;
  onTogglePhotoSelection: (photoId: string) => void;
  onAddPhotos: (newPhotos: FingerprintPhoto[]) => void;
  onUpdatePhoto: (photoId: string, updater: (p: FingerprintPhoto) => FingerprintPhoto) => void;
  onMarkHandoverState: (update: {
    usbSaved?: boolean;
    archiveSaved?: boolean;
    completed?: boolean;
  }) => void;
  onOpenNewCase: () => void;
  onOpenSettings: () => void;
  onOpenAiSettings?: () => void;
  onOpenRename: () => void;
  onToggleArchive: () => void;
  onRequestDelete: () => void;
  onCheckSync: () => void;
  onCloudSignIn: () => void;
  onOpenMobileApp?: () => void;
  onOpenTeam?: () => void;
  teamBadgeCount?: number;
}

const MOBILE_KEY_ERROR_CODES = new Set([
  'NOT_CONFIGURED',
  'KEY_INVALID',
  'QUOTA_OR_BILLING',
  'MODEL_UNAVAILABLE',
]);

const MOBILE_STEPS: { id: MobileOfficeStep; label: string }[] = [
  { id: 0, label: '1. Fälle' },
  { id: 1, label: '2. Fotos' },
  { id: 2, label: '3. Vorlagen' },
  { id: 3, label: '4. Übergabe' },
];

const CASES_PER_PAGE = 4;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Datei konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

export function MobileOfficeWizard({
  cases,
  totalCount,
  archivedCount,
  selectedCase,
  activeStep,
  searchQuery,
  filterTab,
  settings,
  cloudUserEmail,
  cloudSigningIn,
  syncChecking,
  onSelectCase,
  onSearchChange,
  onFilterChange,
  onNavigateDesktopStep,
  onTogglePhotoSelection,
  onAddPhotos,
  onUpdatePhoto,
  onMarkHandoverState,
  onOpenNewCase,
  onOpenSettings,
  onOpenAiSettings,
  onOpenRename,
  onToggleArchive,
  onRequestDelete,
  onCheckSync,
  onCloudSignIn,
  onOpenMobileApp,
  onOpenTeam,
  teamBadgeCount = 0,
}: MobileOfficeWizardProps) {
  const [step, setStep] = useState<MobileOfficeStep>(selectedCase ? 0 : 0);
  const [casePage, setCasePage] = useState(0);
  const [focusedPhotoId, setFocusedPhotoId] = useState<string | null>(null);

  // Step 3 state
  const [viewerMode, setViewerMode] = useState<ViewerMode>('result');
  const [splitPos, setSplitPos] = useState(50);
  const [fineTuneSheetOpen, setFineTuneSheetOpen] = useState(false);
  const [cardTextSheetOpen, setCardTextSheetOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiErrorCode, setAiErrorCode] = useState<string | null>(null);
  const [renderBusy, setRenderBusy] = useState(false);
  const [redOverlayMap, setRedOverlayMap] = useState<Record<string, string>>({});
  const [confidenceOverlayMap, setConfidenceOverlayMap] = useState<Record<string, string>>({});
  const [diagnosticsMap, setDiagnosticsMap] = useState<Record<string, ForensicDiagnostics>>({});
  const [fusionBundleMap, setFusionBundleMap] = useState<Record<string, SeriesFusionBundle>>({});
  const [seriesViewSource, setSeriesViewSource] = useState<'fused' | 'single_best'>('fused');
  const [showConfidenceMap, setShowConfidenceMap] = useState(false);
  const [showSourceMap, setShowSourceMap] = useState(false);
  const [showPostMaskOverlay, setShowPostMaskOverlay] = useState(false);
  const [pendingHighRiskInk, setPendingHighRiskInk] = useState<{
    photo: FingerprintPhoto;
    svgDataUrl: string;
    tplList: StyleTemplateId[];
    targetPreview: StyleTemplateId;
    cardTextOverride?: MemorialCardText;
  } | null>(null);
  const diagnosticsRef = useRef<Record<string, ForensicDiagnostics>>({});
  const fusionBundleRef = useRef<Record<string, SeriesFusionBundle>>({});
  const seriesViewSourceRef = useRef<'fused' | 'single_best'>(seriesViewSource);
  const renderJobRef = useRef(0);
  const viewerStageRef = useRef<HTMLDivElement>(null);
  const draggingSplitRef = useRef(false);

  // Step 4 state
  const [variantIdx, setVariantIdx] = useState(0);
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const [includeOriginals, setIncludeOriginals] = useState<boolean>(() =>
    loadIncludeOriginalsPreference(),
  );
  const [exportBusy, setExportBusy] = useState<'usb' | 'archive' | 'share' | 'zip' | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [caseMenuOpen, setCaseMenuOpen] = useState(false);
  const [usbModalOpen, setUsbModalOpen] = useState(false);
  const [localCaps, setLocalCaps] = useState<LocalDesktopCapabilities | null>(null);
  const [selectedDrivePath, setSelectedDrivePath] = useState('');
  const [scanningDrives, setScanningDrives] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  async function refreshMobileDrives() {
    setScanningDrives(true);
    try {
      const caps = await fetchLocalDesktopCapabilities();
      setLocalCaps(caps);
      setSelectedDrivePath((prev) =>
        prev && caps.removableDrives.some((d) => d.mountPath === prev)
          ? prev
          : caps.removableDrives[0]?.mountPath ?? '',
      );
    } finally {
      setScanningDrives(false);
    }
  }

  // Sync step if user jumps from desktop or external state
  useEffect(() => {
    if (!selectedCase && step > 0) {
      setStep(0);
    }
  }, [selectedCase, step]);

  // Reset focused photo ONLY when switching to a genuinely different case ID
  const lastCaseIdRef = useRef<string | null>(selectedCase?.id ?? null);
  useEffect(() => {
    const nextCaseId = selectedCase?.id ?? null;
    if (nextCaseId !== lastCaseIdRef.current) {
      lastCaseIdRef.current = nextCaseId;
      setFocusedPhotoId(null);
    }
  }, [selectedCase?.id]);

  // Reset pagination on filter/search change
  const totalCasePages = Math.max(1, Math.ceil(cases.length / CASES_PER_PAGE));
  useEffect(() => {
    setCasePage((p) => Math.min(p, Math.max(0, totalCasePages - 1)));
  }, [totalCasePages, filterTab, searchQuery]);

  const pagedCases = cases.slice(casePage * CASES_PER_PAGE, (casePage + 1) * CASES_PER_PAGE);

  const photos = selectedCase?.photos ?? [];
  const safePhotoIdx = resolveFocusedPhotoIndex(photos, focusedPhotoId);
  const currentPhoto = photos[safePhotoIdx] ?? null;

  const workingPhotos = useMemo(() => {
    const sel = photos.filter((p) => p.selectedForProcessing);
    const units = deduplicateOfficeProcessingUnits(sel.length > 0 ? sel : photos);
    return units.length > 0 ? units : photos.slice(0, 1);
  }, [photos]);

  const activeProcessPhotoId = resolveActiveWorkingPhotoId(
    workingPhotos,
    focusedPhotoId,
    currentPhoto?.id,
  );
  const activeProcessPhoto =
    workingPhotos.find((p) => p.id === activeProcessPhotoId) ?? workingPhotos[0] ?? null;

  const activeSeriesMembers = useMemo(
    () => (activeProcessPhoto ? getSeriesMembersForPhoto(photos, activeProcessPhoto) : []),
    [photos, activeProcessPhoto],
  );
  const isHardCaseSeries = activeSeriesMembers.length >= 2;
  const currentPhotoSeriesMembers = useMemo(
    () => (currentPhoto ? getSeriesMembersForPhoto(photos, currentPhoto) : []),
    [photos, currentPhoto],
  );

  function updateMobileSplitFromClientX(clientX: number) {
    const el = viewerStageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.round(((clientX - rect.left) / rect.width) * 100);
    setSplitPos(Math.max(0, Math.min(100, pct)));
  }

  // Local immediate state for Step 3 so tapping templates or dragging sliders NEVER flickers
  // or snaps back to 'classic-white' during async renders or cloud sync updates.
  const [localSelectedTemplates, setLocalSelectedTemplates] = useState<StyleTemplateId[]>(() =>
    getPhotoSelectedTemplates(activeProcessPhoto),
  );
  const [localPreviewTemplate, setLocalPreviewTemplate] = useState<StyleTemplateId>(() => {
    const list = getPhotoSelectedTemplates(activeProcessPhoto);
    return activeProcessPhoto?.templateId && list.includes(activeProcessPhoto.templateId)
      ? activeProcessPhoto.templateId
      : list[0] ?? 'classic-white';
  });
  const [localFineTune, setLocalFineTune] = useState<FineTuneSettings>(() =>
    activeProcessPhoto?.fineTune ? { ...activeProcessPhoto.fineTune } : { ...DEFAULT_FINE_TUNE },
  );
  const [localCardText, setLocalCardText] = useState<MemorialCardText>(() =>
    activeProcessPhoto?.cardText ? { ...activeProcessPhoto.cardText } : {},
  );

  // Resync local Step 3 controls ONLY when switching to a different photo ID
  const syncedPhotoIdRef = useRef<string | null>(activeProcessPhoto?.id ?? null);
  useEffect(() => {
    const nextId = activeProcessPhoto?.id ?? null;
    if (nextId !== syncedPhotoIdRef.current) {
      syncedPhotoIdRef.current = nextId;
      const list = getPhotoSelectedTemplates(activeProcessPhoto);
      setLocalSelectedTemplates(list);
      setLocalPreviewTemplate(
        activeProcessPhoto?.templateId && list.includes(activeProcessPhoto.templateId)
          ? activeProcessPhoto.templateId
          : list[0] ?? 'classic-white',
      );
      setLocalFineTune(
        activeProcessPhoto?.fineTune ? { ...activeProcessPhoto.fineTune } : { ...DEFAULT_FINE_TUNE },
      );
      setLocalCardText(
        activeProcessPhoto?.cardText ? { ...activeProcessPhoto.cardText } : {},
      );
    }
  }, [activeProcessPhoto]);

  const selectedTemplates = localSelectedTemplates;
  const previewTemplate = localPreviewTemplate;

  const activeProcessPhotoRef = useRef<FingerprintPhoto | null>(activeProcessPhoto);
  const selectedTemplatesRef = useRef<StyleTemplateId[]>(selectedTemplates);
  const previewTemplateRef = useRef<StyleTemplateId>(previewTemplate);
  const localFineTuneRef = useRef<FineTuneSettings>(localFineTune);
  const localCardTextRef = useRef<MemorialCardText>(localCardText);
  const aiInkByPhotoRef = useRef<Record<string, string>>({});
  const cardRenderedAiInkRef = useRef<Record<string, string | null>>({});
  const aiInkRunningRef = useRef(false);

  activeProcessPhotoRef.current = activeProcessPhoto;
  selectedTemplatesRef.current = selectedTemplates;
  previewTemplateRef.current = previewTemplate;
  localFineTuneRef.current = localFineTune;
  localCardTextRef.current = localCardText;
  seriesViewSourceRef.current = seriesViewSource;
  if (activeProcessPhoto?.aiInkPrintDataUrl) {
    aiInkByPhotoRef.current[activeProcessPhoto.id] = activeProcessPhoto.aiInkPrintDataUrl;
  }

  const fullName = selectedCase ? formatCardFullName(selectedCase) : '';

  const renderPhotoOutputs = async (
    photo: FingerprintPhoto,
    tpl: StyleTemplateId,
    tplList: StyleTemplateId[],
    tune: FineTuneSettings,
    mode: 'ai' | 'local',
    mask = photo.fingertipMask ?? null,
    note?: string,
    cardTextOverride?: MemorialCardText,
    aiInkOverride?: string | null,
    seriesOptions?: {
      membersOverride?: FingerprintPhoto[];
      viewSourceOverride?: 'fused' | 'single_best';
    },
  ) => {
    const effectiveCardText = cardTextOverride ?? localCardTextRef.current;
    const effectiveAiInk = resolveEffectiveAiInk(
      aiInkOverride,
      photo.aiInkPrintDataUrl,
      aiInkByPhotoRef.current[photo.id],
    );
    if (effectiveAiInk) {
      aiInkByPhotoRef.current[photo.id] = effectiveAiInk;
    }
    const job = ++renderJobRef.current;
    setRenderBusy(true);
    try {
      const members =
        seriesOptions?.membersOverride ?? getSeriesMembersForPhoto(photos, photo);
      const viewSource = seriesOptions?.viewSourceOverride ?? seriesViewSourceRef.current;
      const inkpadMode = (tune.captureProfile ?? photo.captureSource) === 'inkpad';
      const suppressCreases = inkpadMode ? false : (tune.suppressCreases ?? true);
      const channelMode = tune.channelMode ?? 'auto';

      let fusionBundle: SeriesFusionBundle | null = null;
      if (members.length >= 2) {
        fusionBundle = await fuseSeriesPhotoDataUrls({
          photos: members,
          explicitMask: mask,
          channelMode,
          suppressCreases,
          inkpadMode,
        });
        if (job !== renderJobRef.current) return null;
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

      const bundle = await processFingerprintOutputs({
        sourceDataUrl: fusionBundle?.anchorDataUrl || photo.originalDataUrl,
        templateId: tpl,
        selectedTemplates: tplList,
        fullName,
        cardText: effectiveCardText,
        fineTune: tune,
        fingertipMask: mask,
        existingAiInkDataUrl: effectiveAiInk,
        overrideRidgeField,
      });
      if (job !== renderJobRef.current) return null;
      if (tpl === 'memorial-card' || tplList.includes('memorial-card')) {
        const cardApp = resolveMemorialCardAppearance(effectiveCardText, Boolean(effectiveAiInk));
        cardRenderedAiInkRef.current[photo.id] =
          cardApp.useAiInkPrint && effectiveAiInk ? effectiveAiInk : null;
      }
      setRedOverlayMap((prev) => ({ ...prev, [photo.id]: bundle.redOverlayDataUrl }));
      setConfidenceOverlayMap((prev) => ({
        ...prev,
        [photo.id]: bundle.confidenceOverlayDataUrl,
      }));
      diagnosticsRef.current[photo.id] = bundle.diagnostics;
      setDiagnosticsMap((prev) => ({ ...prev, [photo.id]: bundle.diagnostics }));
      if (bundle.diagnostics.aiHallucinationRisk !== 'high') {
        setPendingHighRiskInk((prev) => (prev?.photo.id === photo.id ? null : prev));
      }
      onUpdatePhoto(photo.id, (cur) => {
        const keptAiInk =
          aiInkOverride === null
            ? undefined
            : effectiveAiInk || cur.aiInkPrintDataUrl || aiInkByPhotoRef.current[photo.id];
        return {
          ...cur,
          processedBaseDataUrl: photo.originalDataUrl,
          processedMode: mode,
          fingertipMask: bundle.usedMask,
          aiQualityNote: note !== undefined ? note : cur.aiQualityNote,
          templateId: tpl,
          selectedTemplates: tplList,
          fineTune: tune,
          cardText: effectiveCardText,
          aiInkPrintDataUrl: keptAiInk,
          finalPreviewDataUrl:
            tpl === 'ink-handprint' && keptAiInk ? keptAiInk : bundle.finalPreviewDataUrl,
          exportJpgDataUrl: bundle.exportJpgDataUrl,
          exportInkJpgDataUrl: keptAiInk || bundle.exportInkJpgDataUrl || cur.exportInkJpgDataUrl,
          exportTransparentPngDataUrl: bundle.exportTransparentPngDataUrl,
          exportSvgDataUrl: bundle.exportSvgDataUrl,
          exportCardPngDataUrl: bundle.exportCardPngDataUrl || cur.exportCardPngDataUrl,
        };
      });
      return bundle;
    } finally {
      if (job === renderJobRef.current) setRenderBusy(false);
    }
  };

  async function runMobileAiInkGeneration(
    photo: FingerprintPhoto,
    svgDataUrl: string,
    tplList: StyleTemplateId[],
    targetPreview: StyleTemplateId,
    cardTextOverride?: MemorialCardText,
    options?: { allowHighRiskOverride?: boolean },
  ) {
    const diag = diagnosticsRef.current[photo.id];
    if (diag && diag.aiHallucinationRisk === 'high' && !options?.allowHighRiskOverride) {
      setPendingHighRiskInk({
        photo,
        svgDataUrl,
        tplList,
        targetPreview,
        cardTextOverride,
      });
      return;
    }

    setPendingHighRiskInk(null);
    aiInkRunningRef.current = true;
    setAiError(null);
    setAiErrorCode(null);
    setAiBusy(true);
    try {
      const svgLinesPngDataUrl = await rasterizeSvgDataUrlToWhitePng(svgDataUrl, 1200);
      const res = await requestAiInkHandprint({
        svgLinesImageDataUrl: svgLinesPngDataUrl,
        customInstruction: settings.templateInstructions['ink-handprint'],
      });
      if (res.ok && res.imageDataUrl) {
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
            fineTune: localFineTuneRef.current,
            overrideRidgeField: activeFusion?.fused.field,
            overrideUnreadableMask: activeFusion?.fused.residualUnreadableMask,
          });
          generatedUrl = postMasked.dataUrl;
          postMaskAlignmentStatus = postMasked.alignmentStatus;
          postMaskAlignmentIou = postMasked.alignmentIou;
          postMaskErasedOverlayDataUrl = postMasked.erasedOverlayDataUrl;
        } catch {
          // fallback to raw AI image
        }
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

        // Persist immediately so reloads, template switches, or cloud echoes can never lose it.
        onUpdatePhoto(photo.id, (cur) => {
          const livePrev =
            activeProcessPhotoRef.current?.id === photo.id
              ? previewTemplateRef.current
              : (cur.templateId ?? targetPreview);
          return {
            ...cur,
            processedMode: 'ai',
            selectedTemplates: cur.selectedTemplates ?? tplList,
            aiInkPrintDataUrl: generatedUrl,
            exportInkJpgDataUrl: generatedUrl,
            postMaskAlignmentStatus,
            postMaskAlignmentIou,
            postMaskErasedOverlayDataUrl,
            postMaskAlignmentConfirmed:
              postMaskAlignmentStatus === 'mismatch_warning' ? false : undefined,
            ...(overrideAudit ? { aiOverrideAudit: overrideAudit } : {}),
            ...(overrideNote ? { aiQualityNote: overrideNote } : {}),
            finalPreviewDataUrl:
              livePrev === 'ink-handprint' ? generatedUrl : cur.finalPreviewDataUrl,
          };
        });

        // Read LIVE refs (user may have tapped memorial-card while AI generation was running)
        const isSameActive = activeProcessPhotoRef.current?.id === photo.id;
        const livePhoto =
          isSameActive && activeProcessPhotoRef.current ? activeProcessPhotoRef.current : photo;
        const livePreview = isSameActive ? previewTemplateRef.current : targetPreview;
        const liveTemplates = isSameActive ? selectedTemplatesRef.current : tplList;

        const shouldUpdateCard =
          targetPreview === 'memorial-card' ||
          tplList.includes('memorial-card') ||
          livePreview === 'memorial-card' ||
          liveTemplates.includes('memorial-card') ||
          Boolean(livePhoto.exportCardPngDataUrl);

        if (shouldUpdateCard) {
          const mergedList =
            liveTemplates.includes('memorial-card') || targetPreview !== 'memorial-card'
              ? liveTemplates
              : [...liveTemplates, 'memorial-card' as StyleTemplateId];
          await renderPhotoOutputs(
            { ...livePhoto, aiInkPrintDataUrl: generatedUrl },
            livePreview,
            mergedList,
            localFineTuneRef.current,
            'ai',
            livePhoto.fingertipMask ?? null,
            livePhoto.aiQualityNote,
            cardTextOverride ?? localCardTextRef.current,
            generatedUrl,
          );
        }
      } else {
        setAiErrorCode(res.code ?? null);
        setAiError(
          res.message ||
            'Der KI-Tintenabdruck konnte aus den SVG-Linien nicht erstellt werden. Bitte erneut versuchen.',
        );
      }
    } catch {
      setAiErrorCode('SVG_PREP_ERROR');
      setAiError(
        'Die SVG-Linien konnten für den KI-Tintenabdruck nicht vorbereitet werden. Bitte erneut versuchen.',
      );
    } finally {
      aiInkRunningRef.current = false;
      setAiBusy(false);
    }
  }

  async function handleMobileGenerateAiInkForCard() {
    if (!activeProcessPhoto) return;
    const nextCardText: MemorialCardText = {
      ...localCardText,
      printSource: 'ai-ink',
      cardBackground: 'white',
    };
    const nextTemplates = selectedTemplates.includes('memorial-card')
      ? selectedTemplates
      : [...selectedTemplates, 'memorial-card' as StyleTemplateId];
    setLocalCardText(nextCardText);
    setLocalSelectedTemplates(nextTemplates);
    setLocalPreviewTemplate('memorial-card');
    setViewerMode('result');
    onUpdatePhoto(activeProcessPhoto.id, (p) => ({
      ...p,
      cardText: nextCardText,
      templateId: 'memorial-card',
      selectedTemplates: nextTemplates,
    }));

    let svgUrl = activeProcessPhoto.exportSvgDataUrl;
    if (!svgUrl) {
      const bundle = await renderPhotoOutputs(
        activeProcessPhoto,
        'memorial-card',
        nextTemplates,
        localFineTune,
        activeProcessPhoto.processedMode || 'local',
        activeProcessPhoto.fingertipMask ?? null,
        undefined,
        nextCardText,
      );
      svgUrl = bundle?.exportSvgDataUrl;
    }
    if (svgUrl) {
      await runMobileAiInkGeneration(
        { ...activeProcessPhoto, cardText: nextCardText },
        svgUrl,
        nextTemplates,
        'memorial-card',
        nextCardText,
      );
    }
  }

  function handleMobileCardTextChange(patch: Partial<MemorialCardText>) {
    if (!activeProcessPhoto) return;
    const nextCardText: MemorialCardText = { ...localCardText, ...patch };
    setLocalCardText(nextCardText);
    const nextTemplates = selectedTemplates.includes('memorial-card')
      ? selectedTemplates
      : [...selectedTemplates, 'memorial-card' as StyleTemplateId];
    setLocalSelectedTemplates(nextTemplates);
    setLocalPreviewTemplate('memorial-card');
    setViewerMode('result');
    onUpdatePhoto(activeProcessPhoto.id, (p) => ({
      ...p,
      cardText: nextCardText,
      templateId: 'memorial-card',
      selectedTemplates: nextTemplates,
    }));
    void renderPhotoOutputs(
      activeProcessPhoto,
      'memorial-card',
      nextTemplates,
      localFineTune,
      activeProcessPhoto.processedMode || 'local',
      activeProcessPhoto.fingertipMask ?? null,
      undefined,
      nextCardText,
    );
  }

  function handleMobileResetCardText() {
    if (!activeProcessPhoto) return;
    const emptyText: MemorialCardText = {};
    setLocalCardText(emptyText);
    onUpdatePhoto(activeProcessPhoto.id, (p) => ({
      ...p,
      cardText: emptyText,
    }));
    void renderPhotoOutputs(
      activeProcessPhoto,
      'memorial-card',
      selectedTemplates,
      localFineTune,
      activeProcessPhoto.processedMode || 'local',
      activeProcessPhoto.fingertipMask ?? null,
      undefined,
      emptyText,
    );
  }

  // Auto-process active photo when entering Step 3
  const autoDoneRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (step !== 2 || !activeProcessPhoto) return;
    if (activeProcessPhoto.finalPreviewDataUrl) return;
    if (autoDoneRef.current.has(activeProcessPhoto.id)) return;
    autoDoneRef.current.add(activeProcessPhoto.id);
    const tplList = getPhotoSelectedTemplates(activeProcessPhoto);
    const tplPreview =
      activeProcessPhoto.templateId && tplList.includes(activeProcessPhoto.templateId)
        ? activeProcessPhoto.templateId
        : tplList[0] ?? 'classic-white';
    void renderPhotoOutputs(
      activeProcessPhoto,
      tplPreview,
      tplList,
      activeProcessPhoto.fineTune,
      'local',
      activeProcessPhoto.fingertipMask ?? null,
      undefined,
      activeProcessPhoto.cardText ?? {},
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, activeProcessPhoto?.id]);

  // Automatically re-render the memorial card whenever a saved AI ink print is available
  // and hasn't been baked into the current white card yet.
  useEffect(() => {
    if (step !== 2 || !activeProcessPhoto || aiBusy || renderBusy) return;
    const savedAiInk =
      activeProcessPhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activeProcessPhoto.id];
    if (!savedAiInk) return;
    const wantsCard =
      previewTemplate === 'memorial-card' || selectedTemplates.includes('memorial-card');
    if (!wantsCard) return;
    const appearance = resolveMemorialCardAppearance(localCardText, true);
    if (!appearance.useAiInkPrint) return;
    if (cardRenderedAiInkRef.current[activeProcessPhoto.id] === savedAiInk) return;

    cardRenderedAiInkRef.current[activeProcessPhoto.id] = savedAiInk;
    void renderPhotoOutputs(
      { ...activeProcessPhoto, aiInkPrintDataUrl: savedAiInk },
      previewTemplate,
      selectedTemplates,
      localFineTune,
      activeProcessPhoto.processedMode || 'ai',
      activeProcessPhoto.fingertipMask ?? null,
      activeProcessPhoto.aiQualityNote,
      localCardText,
      savedAiInk,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    step,
    activeProcessPhoto?.id,
    activeProcessPhoto?.aiInkPrintDataUrl,
    previewTemplate,
    selectedTemplates,
    aiBusy,
  ]);

  // Hydrate crisp red 1:1 overlay & series fusion bundle when opening Step 3 on an already-processed photo
  useEffect(() => {
    if (step !== 2 || !activeProcessPhoto || !activeProcessPhoto.finalPreviewDataUrl) return;
    const needsSeries = isHardCaseSeries && !fusionBundleMap[activeProcessPhoto.id];
    const needsOverlay = viewerMode === 'overlay' && !redOverlayMap[activeProcessPhoto.id];
    if (!needsSeries && !needsOverlay) return;
    const activeFusion = fusionBundleRef.current[activeProcessPhoto.id];
    const run = async () => {
      let fusionBundle = activeFusion ?? null;
      if (isHardCaseSeries && !fusionBundle) {
        const inkpadMode =
          (localFineTune.captureProfile ?? activeProcessPhoto.captureSource) === 'inkpad';
        fusionBundle = await fuseSeriesPhotoDataUrls({
          photos: activeSeriesMembers,
          explicitMask: activeProcessPhoto.fingertipMask,
          channelMode: localFineTune.channelMode ?? 'auto',
          suppressCreases: inkpadMode ? false : (localFineTune.suppressCreases ?? true),
          inkpadMode,
        });
        fusionBundleRef.current[activeProcessPhoto.id] = fusionBundle;
        setFusionBundleMap((prev) => ({
          ...prev,
          [activeProcessPhoto.id]: fusionBundle!,
        }));
      }
      const bundle = await processFingerprintOutputs({
        sourceDataUrl: fusionBundle?.anchorDataUrl || activeProcessPhoto.originalDataUrl,
        templateId: previewTemplate,
        selectedTemplates,
        fullName,
        cardText: localCardText,
        fineTune: localFineTune,
        fingertipMask: activeProcessPhoto.fingertipMask,
        existingAiInkDataUrl:
          activeProcessPhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activeProcessPhoto.id],
        overrideRidgeField: fusionBundle
          ? seriesViewSource === 'single_best'
            ? fusionBundle.fused.bestSingleField
            : fusionBundle.fused.field
          : undefined,
      });
      setRedOverlayMap((prev) => ({
        ...prev,
        [activeProcessPhoto.id]: bundle.redOverlayDataUrl,
      }));
      setConfidenceOverlayMap((prev) => ({
        ...prev,
        [activeProcessPhoto.id]: bundle.confidenceOverlayDataUrl,
      }));
      diagnosticsRef.current[activeProcessPhoto.id] = bundle.diagnostics;
      setDiagnosticsMap((prev) => ({
        ...prev,
        [activeProcessPhoto.id]: bundle.diagnostics,
      }));
    };
    void run().catch(() => {
      // fallback to transparent PNG
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, viewerMode, activeProcessPhoto?.id, isHardCaseSeries]);

  // Step 4 export files
  const { finishedFiles: allFinishedFiles } = useMemo(
    () => (selectedCase ? collectCaseExportFiles(selectedCase) : { finishedFiles: [], originalFiles: [] }),
    [selectedCase],
  );

  useEffect(() => {
    const valid = new Set(allFinishedFiles.map((f) => f.id));
    setSelectedFileIds((prev) => {
      const kept = prev.filter((id) => valid.has(id));
      const added = allFinishedFiles.map((f) => f.id).filter((id) => !prev.includes(id));
      if (kept.length === 0) return allFinishedFiles.map((f) => f.id);
      return added.length > 0 ? [...kept, ...added] : kept;
    });
    setVariantIdx((i) => Math.min(i, Math.max(0, allFinishedFiles.length - 1)));
  }, [allFinishedFiles]);

  const chosenFinishedFiles = useMemo(
    () => allFinishedFiles.filter((f) => selectedFileIds.includes(f.id)),
    [allFinishedFiles, selectedFileIds],
  );
  const allExportSelected =
    allFinishedFiles.length > 0 && selectedFileIds.length === allFinishedFiles.length;

  function jumpToStep(target: MobileOfficeStep) {
    if (target > 0 && !selectedCase) return;
    // If the user is viewing photo 2 (or N) in Step 2 ("2. Fotos") and advances directly to
    // Step 3 ("3. Vorlagen"), ensure that viewed photo is selected for processing so it stays active
    // instead of silently snapping back to photo 1.
    if (step === 1 && target === 2 && currentPhoto) {
      setFocusedPhotoId(currentPhoto.id);
      if (!currentPhoto.selectedForProcessing) {
        onTogglePhotoSelection(currentPhoto.id);
      }
    }
    setStep(target);
    setExportNotice(null);
    setCaseMenuOpen(false);
    if (target === 1 && activeStep !== 1) onNavigateDesktopStep(1);
    if (target === 2 && activeStep !== 2) onNavigateDesktopStep(2);
    if (target === 3 && activeStep !== 3) onNavigateDesktopStep(3);
  }

  async function handleToggleTemplate(tplId: StyleTemplateId) {
    if (!activeProcessPhoto) return;
    const wasSelected = selectedTemplates.includes(tplId);
    const nextList = toggleTemplateSelection(selectedTemplates, tplId);
    const nextPreview = resolvePreviewTemplate(nextList, previewTemplate, tplId);
    selectedTemplatesRef.current = nextList;
    previewTemplateRef.current = nextPreview;
    setLocalSelectedTemplates(nextList);
    setLocalPreviewTemplate(nextPreview);
    if (nextPreview === 'memorial-card' || nextPreview === 'ink-handprint') {
      setViewerMode('result');
    }
    const bundle = await renderPhotoOutputs(
      activeProcessPhoto,
      nextPreview,
      nextList,
      localFineTune,
      activeProcessPhoto.processedMode || 'local',
    );
    const hasExistingAiInk = Boolean(
      activeProcessPhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activeProcessPhoto.id],
    );
    if (
      shouldAutoGenerateAiInk({
        templateId: tplId,
        wasSelected,
        hasExistingAiInk,
        isAlreadyRunning: aiInkRunningRef.current,
        hasSvg: Boolean(bundle?.exportSvgDataUrl),
      }) &&
      bundle?.exportSvgDataUrl
    ) {
      void runMobileAiInkGeneration(
        activeProcessPhoto,
        bundle.exportSvgDataUrl,
        nextList,
        nextPreview,
      );
    }
  }

  async function handleSelectAllTemplates() {
    if (!activeProcessPhoto) return;
    const allOn = selectedTemplates.length === ALL_STYLE_TEMPLATE_IDS.length;
    const nextList: StyleTemplateId[] = allOn ? [previewTemplate] : [...ALL_STYLE_TEMPLATE_IDS];
    const nextPreview: StyleTemplateId = allOn ? previewTemplate : 'memorial-card';
    selectedTemplatesRef.current = nextList;
    previewTemplateRef.current = nextPreview;
    setLocalSelectedTemplates(nextList);
    setLocalPreviewTemplate(nextPreview);
    if (nextPreview === 'memorial-card') setViewerMode('result');
    const bundle = await renderPhotoOutputs(
      activeProcessPhoto,
      nextPreview,
      nextList,
      localFineTune,
      activeProcessPhoto.processedMode || 'local',
    );
    const hasExistingAiInk = Boolean(
      activeProcessPhoto.aiInkPrintDataUrl || aiInkByPhotoRef.current[activeProcessPhoto.id],
    );
    if (!allOn && !hasExistingAiInk && !aiInkRunningRef.current && bundle?.exportSvgDataUrl) {
      void runMobileAiInkGeneration(
        activeProcessPhoto,
        bundle.exportSvgDataUrl,
        nextList,
        nextPreview,
      );
    }
  }

  async function handleAiRefine() {
    if (!activeProcessPhoto) return;
    setAiError(null);
    setAiErrorCode(null);
    if (previewTemplate === 'ink-handprint') {
      const baseSvg =
        activeProcessPhoto.exportSvgDataUrl ||
        (
          await renderPhotoOutputs(
            activeProcessPhoto,
            'ink-handprint',
            selectedTemplates,
            localFineTune,
            activeProcessPhoto.processedMode || 'local',
          )
        )?.exportSvgDataUrl;
      if (baseSvg) {
        await runMobileAiInkGeneration(
          activeProcessPhoto,
          baseSvg,
          selectedTemplates,
          'ink-handprint',
        );
      } else {
        setAiErrorCode('SVG_MISSING');
        setAiError('SVG-Linien sind noch nicht bereit. Bitte kurz warten und erneut tippen.');
      }
      return;
    }

    setAiBusy(true);
    try {
      const res = await requestAutomaticExtraction({
        imageDataUrl: activeProcessPhoto.originalDataUrl,
        templateId: previewTemplate,
        customInstruction: settings.templateInstructions[previewTemplate],
      });
      if (res.ok && res.fingertipMask) {
        await renderPhotoOutputs(
          activeProcessPhoto,
          previewTemplate,
          selectedTemplates,
          {
            ...activeProcessPhoto.fineTune,
            contrast: res.recommendedContrast ?? activeProcessPhoto.fineTune.contrast,
            brightness: res.recommendedBrightness ?? activeProcessPhoto.fineTune.brightness,
            edgeSoftness: activeProcessPhoto.fineTune.edgeSoftness,
          },
          'ai',
          res.fingertipMask,
          res.qualityNote,
        );
      } else {
        setAiErrorCode(res.code ?? null);
        setAiError(
          res.message ||
            'Die automatische Finger-Erkennung ist gerade nicht verfügbar. Bitte prüfen Sie Ihren KI-Schlüssel.',
        );
      }
    } finally {
      setAiBusy(false);
    }
  }

  async function handleUploadFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const added: FingerprintPhoto[] = [];
    const todayIso = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      if (!f.type.startsWith('image/')) continue;
      const dataUrl = await readFileAsDataUrl(f);
      added.push({
        id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: `Aufnahme ${photos.length + added.length + 1}`,
        capturedAt: todayIso,
        quality: 'Sehr scharf',
        originalDataUrl: dataUrl,
        selectedForProcessing: true,
        fineTune: { ...DEFAULT_FINE_TUNE },
      });
    }
    if (added.length > 0) {
      onAddPhotos(added);
      setFocusedPhotoId(added[0].id);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  const defaultAttachments = useMemo(
    () => settings.standardAttachments.filter((a) => a.enabledByDefault),
    [settings.standardAttachments],
  );

  async function runExportAction(kind: 'usb' | 'archive' | 'share' | 'zip') {
    if (!selectedCase || chosenFinishedFiles.length === 0) return;
    setExportNotice(null);
    setExportBusy(kind);
    try {
      if (kind === 'share') {
        const res = await shareOrDownloadSelectedFiles({
          caseItem: selectedCase,
          selectedFileIds,
          includeOriginals,
        });
        if (!res.cancelled && res.ok) {
          setExportNotice(`${res.fileCount} Dateien übertragen.`);
          onMarkHandoverState({ completed: true });
        }
      } else if (kind === 'zip') {
        const res = await downloadHandoverZip({
          caseItem: selectedCase,
          settings,
          selectedAttachments: defaultAttachments,
          selectedFileIds,
          includeOriginals,
        });
        setExportNotice(`ZIP (${res.fileCount} Dateien) gespeichert.`);
        onMarkHandoverState({ usbSaved: true, archiveSaved: true, completed: true });
      } else if (kind === 'usb') {
        setExportBusy(null);
        setUsbModalOpen(true);
        void refreshMobileDrives();
        return;
      } else if (kind === 'archive') {
        const res = await writeArchiveToDrive({
          caseItem: selectedCase,
          settings,
          selectedFileIds,
        });
        if (!res.cancelled) {
          if (res.ok) {
            setExportNotice(`${res.fileCount ?? 0} Dateien im Firmenarchiv abgelegt.`);
            onMarkHandoverState({ archiveSaved: true, completed: true });
          } else {
            const zip = await downloadHandoverZip({
              caseItem: selectedCase,
              settings,
              selectedAttachments: defaultAttachments,
              selectedFileIds,
              includeOriginals,
            });
            setExportNotice(`Archiv-Paket (${zip.fileCount} Dateien) als ZIP geladen.`);
            onMarkHandoverState({ archiveSaved: true, completed: true });
          }
        }
      }
    } finally {
      setExportBusy(null);
    }
  }

  const currentVariant = allFinishedFiles[variantIdx] ?? null;

  return (
    <div
      data-testid="mobile-office-wizard"
      className="flex h-[100dvh] w-full flex-col overflow-hidden bg-[#F7F5F0] text-[#23221F]"
    >
      {/* Compact 48px Top Bar */}
      <header className="shrink-0 border-b border-[#E5E0D5] bg-white pt-[env(safe-area-inset-top)]">
        <div className="flex h-12 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#4A6B5D] text-white">
            <Fingerprint className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold leading-tight text-[#23221F]">
              {step === 0 || !selectedCase ? 'AbdruckAtelier' : formatDisplayName(selectedCase)}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!cloudUserEmail ? (
            <button
              type="button"
              disabled={cloudSigningIn}
              onClick={onCloudSignIn}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#4A6B5D] px-2.5 text-[11px] font-semibold text-white whitespace-nowrap"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Login</span>
            </button>
          ) : (
            <span
              title={cloudUserEmail}
              className="inline-flex h-8 items-center gap-1 px-1.5 text-[11px] font-medium text-[#215C38]"
            >
              <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
          )}

          <button
            type="button"
            disabled={syncChecking}
            onClick={onCheckSync}
            aria-label="Neue Aufnahmen prüfen"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#4D4A44] hover:bg-[#F2EFE8]"
          >
            <RefreshCw
              className={`h-4 w-4 ${syncChecking ? 'animate-spin text-[#4A6B5D]' : ''}`}
              aria-hidden="true"
            />
          </button>

          {selectedCase && step > 0 && (
            <button
              type="button"
              onClick={() => setCaseMenuOpen((o) => !o)}
              aria-label="Fall-Optionen"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#4D4A44] hover:bg-[#F2EFE8]"
            >
              <Pencil className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          {onOpenMobileApp && (
            <button
              type="button"
              onClick={onOpenMobileApp}
              aria-label="Zur Kamera-App wechseln"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#355A4B] hover:bg-[#EDF3F0]"
            >
              <Smartphone className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          <PWAInstallButton compact />

          {onOpenTeam && (
            <button
              type="button"
              onClick={onOpenTeam}
              aria-label="Benutzer-ID und Teamverwaltung"
              className="relative flex h-9 w-9 items-center justify-center rounded-lg text-[#355A4B] hover:bg-[#EDF3F0]"
            >
              <Users className="h-4 w-4" aria-hidden="true" />
              {teamBadgeCount > 0 && (
                <span className="absolute top-1 right-1 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[#2D4A3E] px-1 text-[9px] font-bold text-white">
                  {teamBadgeCount}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Admin-Einstellungen"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#4D4A44] hover:bg-[#F2EFE8]"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        </div>
      </header>

      {/* Quick Case Management Popover (Rename / Archive / Delete) */}
      {caseMenuOpen && selectedCase && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#E5E0D5] bg-[#FAF8F4] px-3 py-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setCaseMenuOpen(false);
                onOpenRename();
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#DDD7CA] bg-white px-2.5 text-xs font-medium text-[#23221F]"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Name</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCaseMenuOpen(false);
                onToggleArchive();
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#DDD7CA] bg-white px-2.5 text-xs font-medium text-[#23221F]"
            >
              {selectedCase.archived ? (
                <ArchiveRestore className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
              ) : (
                <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{selectedCase.archived ? 'Aktivieren' : 'Archiv'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCaseMenuOpen(false);
                onRequestDelete();
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#EBCACA] bg-[#FDF2F2] px-2.5 text-xs font-medium text-[#9A3434]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Löschen</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => setCaseMenuOpen(false)}
            aria-label="Optionen schließen"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6E6A61]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* 44px Direct-Jump 4-Step Navigation Bar */}
      <nav
        aria-label="Büro-Schritte"
        className="grid h-11 shrink-0 grid-cols-4 gap-1 border-b border-[#EAE5DA] bg-[#FCFBF8] px-2 py-1.5"
      >
        {MOBILE_STEPS.map((item) => {
          const isCurrent = step === item.id;
          const disabled = item.id > 0 && !selectedCase;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`mobile-office-step-${item.id}`}
              disabled={disabled}
              aria-current={isCurrent ? 'step' : undefined}
              onClick={() => jumpToStep(item.id)}
              className={`flex items-center justify-center rounded-lg px-1 text-[11px] font-semibold transition-colors whitespace-nowrap disabled:opacity-40 ${
                isCurrent
                  ? 'bg-[#4A6B5D] text-white shadow-xs'
                  : 'text-[#5F5C55] hover:bg-[#EFEBE2]'
              }`}
            >
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* ZERO-SCROLL ACTIVE STEP STAGE */}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 py-2.5">
        {/* STEP 0: CASE PICKER (PAGED, ZERO SCROLL) */}
        {step === 0 && (
          <div className="flex min-h-0 flex-1 flex-col gap-2.5">
            <div className="flex shrink-0 items-center gap-2">
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-[#858077]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder="Name suchen…"
                  className="h-9 w-full rounded-xl border border-[#DFD9CC] bg-white pl-8 pr-3 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={onOpenNewCase}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-[#4A6B5D] px-3 text-xs font-semibold text-white whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Neu</span>
              </button>
            </div>

            <div className="grid shrink-0 grid-cols-4 gap-1 rounded-xl bg-[#EFEBE2] p-1">
              {(
                [
                  { id: 'alle', label: `Aktiv (${totalCount})` },
                  { id: 'neu', label: 'Neu' },
                  { id: 'erledigt', label: 'Erledigt' },
                  { id: 'archiv', label: `Archiv (${archivedCount})` },
                ] as { id: CaseFilterTab; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onFilterChange(tab.id)}
                  className={`h-7 rounded-lg text-[11px] font-medium transition-colors truncate ${
                    filterTab === tab.id
                      ? 'bg-white text-[#23221F] shadow-xs'
                      : 'text-[#5F5C55]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex min-h-0 flex-1 flex-col justify-start gap-2 overflow-hidden">
              {pagedCases.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-[#D8D1C3] bg-white p-5 text-center">
                  <p className="text-sm font-medium text-[#23221F]">Keine Fälle in dieser Ansicht</p>
                  <button
                    type="button"
                    onClick={onOpenNewCase}
                    className="mt-3 inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#4A6B5D] px-4 text-xs font-semibold text-white"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>Neuer Fall / Foto importieren</span>
                  </button>
                </div>
              ) : (
                pagedCases.map((item) => {
                  const active = selectedCase?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectCase(item.id);
                        setFocusedPhotoId(null);
                        jumpToStep(1);
                      }}
                      className={`flex items-center justify-between gap-2 rounded-2xl border px-3.5 py-3 text-left transition-colors ${
                        active
                          ? 'border-[#4A6B5D] bg-[#F3F8F5]'
                          : 'border-[#E5E0D5] bg-white hover:border-[#CFC8B9]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-semibold text-[#23221F]">
                            {formatDisplayName(item)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#6E6A61] tabular-nums">
                          {item.caseNumber} · {formatGermanDate(item.capturedAt)} ·{' '}
                          {item.photos.length} {item.photos.length === 1 ? 'Foto' : 'Fotos'}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <StatusBadge status={item.status} />
                        <ChevronRight className="h-4 w-4 text-[#858077]" aria-hidden="true" />
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {totalCasePages > 1 && (
              <div className="flex shrink-0 items-center justify-between rounded-xl border border-[#E5E0D5] bg-white px-3 py-1.5">
                <button
                  type="button"
                  disabled={casePage === 0}
                  onClick={() => setCasePage((p) => Math.max(0, p - 1))}
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-[#3E3C37] disabled:opacity-35"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Zurück</span>
                </button>
                <span className="text-xs font-medium text-[#6E6A61] tabular-nums">
                  Seite {casePage + 1} / {totalCasePages}
                </span>
                <button
                  type="button"
                  disabled={casePage >= totalCasePages - 1}
                  onClick={() => setCasePage((p) => Math.min(totalCasePages - 1, p + 1))}
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-[#3E3C37] disabled:opacity-35"
                >
                  <span>Weiter</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* STEP 1: PHOTO PICKER (SINGLE-STAGE CAROUSEL, ZERO SCROLL) */}
        {step === 1 && selectedCase && (
          <div className="flex min-h-0 flex-1 flex-col gap-2.5">
            <div className="flex shrink-0 items-center justify-between">
              <p className="text-xs font-semibold text-[#5F5C55] tabular-nums">
                Aufnahme {photos.length > 0 ? safePhotoIdx + 1 : 0} von {photos.length}
                {currentPhoto ? ` · ${currentPhoto.label}` : ''}
              </p>
              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => void handleUploadFiles(e.target.files)}
                  className="sr-only"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#D8D1C3] bg-white px-2.5 text-xs font-medium text-[#23221F]"
                >
                  <ImagePlus className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                  <span>+ Foto</span>
                </button>
              </div>
            </div>

            {currentPhoto ? (
              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[#E5E0D5] bg-white">
                <div className="relative flex min-h-0 flex-1 items-center justify-center bg-[#F4F1EA] p-2">
                  <img
                    src={currentPhoto.originalDataUrl}
                    alt={currentPhoto.label}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-contain"
                  />

                  {photos.length > 1 && (
                    <>
                      <button
                        type="button"
                        aria-label="Vorheriges Foto"
                        onClick={() => {
                          const prevIdx = (safePhotoIdx - 1 + photos.length) % photos.length;
                          setFocusedPhotoId(photos[prevIdx]?.id ?? null);
                        }}
                        className="absolute top-1/2 left-2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-[#23221F] shadow-sm"
                      >
                        <ChevronLeft className="h-5 w-5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Nächstes Foto"
                        onClick={() => {
                          const nextIdx = (safePhotoIdx + 1) % photos.length;
                          setFocusedPhotoId(photos[nextIdx]?.id ?? null);
                        }}
                        className="absolute top-1/2 right-2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-[#23221F] shadow-sm"
                      >
                        <ChevronRight className="h-5 w-5" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>

                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#EFEBE2] px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate text-sm font-semibold text-[#23221F]">
                        {currentPhoto.label}
                      </p>
                      {currentPhotoSeriesMembers.length >= 2 && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#CFE0D7] bg-[#EDF3F0] px-1.5 py-0.5 text-[10px] font-semibold text-[#234335]">
                          <Layers className="h-3 w-3" aria-hidden="true" />
                          <span>Serie · {currentPhotoSeriesMembers.length}</span>
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#6E6A61]">
                      {currentPhotoSeriesMembers.length >= 2
                        ? `${getSeriesRoleLabel(currentPhoto.seriesRole, currentPhoto.seriesIndex)} · Automatische Fusion`
                        : currentPhoto.quality}
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="mobile-photo-select-btn"
                    onClick={() => {
                      setFocusedPhotoId(currentPhoto.id);
                      onTogglePhotoSelection(currentPhoto.id);
                    }}
                    className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      currentPhoto.selectedForProcessing
                        ? 'bg-[#4A6B5D] text-white'
                        : 'border border-[#D8D1C3] bg-[#FAF8F4] text-[#3A3833]'
                    }`}
                  >
                    <Check className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {currentPhoto.selectedForProcessing ? 'Ausgewählt' : 'Auswählen'}
                    </span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-[#D8D1C3] bg-white p-6 text-center text-sm text-[#6E6A61]">
                Noch keine Fotos vorhanden. Tippen Sie oben auf „+ Foto“.
              </div>
            )}
          </div>
        )}

        {/* STEP 2: MULTI-TEMPLATE SELECTION & LIVE VIEWER (ZERO SCROLL) */}
        {step === 2 && selectedCase && activeProcessPhoto && (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            {/* Compact selected-photo switcher when 2+ photos are selected */}
            {workingPhotos.length > 1 && (
              <div
                data-testid="mobile-photo-switcher"
                className="flex shrink-0 items-center gap-1 overflow-x-auto rounded-xl bg-[#EFEBE2] p-0.5"
              >
                {workingPhotos.map((p, idx) => {
                  const isCurrent = p.id === activeProcessPhoto.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      data-testid={`mobile-photo-tab-${idx}`}
                      aria-pressed={isCurrent}
                      onClick={() => setFocusedPhotoId(p.id)}
                      className={`flex h-7 flex-1 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        isCurrent
                          ? 'bg-white text-[#23221F] shadow-xs'
                          : 'text-[#5F5C55] hover:text-[#23221F]'
                      }`}
                    >
                      {p.finalPreviewDataUrl && (
                        <Check className="h-3 w-3 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
                      )}
                      <span className="truncate">{p.label}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Multi-select template bar */}
            <div className="flex shrink-0 items-center gap-1">
              {STYLE_TEMPLATES.map((tpl) => {
                const checked = selectedTemplates.includes(tpl.id);
                const activePrev = previewTemplate === tpl.id;
                const compactLabel =
                  tpl.id === 'ink-handprint' ? 'Tinte' : getTemplateShortLabel(tpl.id);
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    data-testid={`mobile-tpl-${tpl.id}`}
                    onClick={() => void handleToggleTemplate(tpl.id)}
                    className={`flex h-9 flex-1 items-center justify-center gap-1 rounded-xl border px-1 text-[11px] font-semibold transition-all whitespace-nowrap ${
                      checked
                        ? activePrev
                          ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                          : 'border-[#4A6B5D] bg-[#EDF3F0] text-[#233E33]'
                        : 'border-[#E2DCD0] bg-white text-[#5F5C55]'
                    }`}
                  >
                    {checked && <Check className="h-3 w-3 shrink-0 stroke-[2.5]" aria-hidden="true" />}
                    <span className="truncate">{compactLabel}</span>
                  </button>
                );
              })}
              <button
                type="button"
                data-testid="mobile-tpl-all"
                onClick={() => void handleSelectAllTemplates()}
                className="h-9 shrink-0 rounded-xl border border-[#D8D1C3] bg-[#FAF8F4] px-2 text-[11px] font-semibold text-[#2E5040] whitespace-nowrap"
              >
                Alle
              </button>
            </div>

            {/* Compact Hard-Case Series Fusion Bar (Mobile Office) */}
            {isHardCaseSeries && fusionBundleMap[activeProcessPhoto.id] && (() => {
              const mobileFusion = fusionBundleMap[activeProcessPhoto.id];
              return (
                <div
                  data-testid="mobile-office-series-bar"
                  className="shrink-0 space-y-1.5 rounded-xl border border-[#CFE0D7] bg-[#F4F8F5] px-2.5 py-2 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate font-semibold text-[#1E3A2E] tabular-nums">
                      Lesbar: {mobileFusion.fused.fusedReadablePercent} % (Einzel:{' '}
                      {mobileFusion.fused.bestSingleReadablePercent} %,{' '}
                      {mobileFusion.fused.readableGainPercent > 0
                        ? `+${mobileFusion.fused.readableGainPercent} %`
                        : '±0 %'}
                      )
                    </span>
                    <div className="inline-flex shrink-0 rounded-md bg-[#E4EDE7] p-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSeriesViewSource('fused');
                          seriesViewSourceRef.current = 'fused';
                          setShowSourceMap(false);
                          void renderPhotoOutputs(
                            activeProcessPhoto,
                            previewTemplate,
                            selectedTemplates,
                            localFineTune,
                            activeProcessPhoto.processedMode || 'local',
                            activeProcessPhoto.fingertipMask ?? null,
                            undefined,
                            undefined,
                            undefined,
                            { membersOverride: activeSeriesMembers, viewSourceOverride: 'fused' },
                          );
                        }}
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          seriesViewSource === 'fused'
                            ? 'bg-white text-[#1E3A2E]'
                            : 'text-[#4B6358]'
                        }`}
                      >
                        Fusion
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSeriesViewSource('single_best');
                          seriesViewSourceRef.current = 'single_best';
                          setShowSourceMap(false);
                          void renderPhotoOutputs(
                            activeProcessPhoto,
                            previewTemplate,
                            selectedTemplates,
                            localFineTune,
                            activeProcessPhoto.processedMode || 'local',
                            activeProcessPhoto.fingertipMask ?? null,
                            undefined,
                            undefined,
                            undefined,
                            {
                              membersOverride: activeSeriesMembers,
                              viewSourceOverride: 'single_best',
                            },
                          );
                        }}
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          seriesViewSource === 'single_best'
                            ? 'bg-white text-[#1E3A2E]'
                            : 'text-[#4B6358]'
                        }`}
                      >
                        Einzel
                      </button>
                    </div>
                  </div>
                  {mobileFusion.fused.fusionFallbackUsed && (
                    <p
                      data-testid="mobile-office-series-fallback-note"
                      className="rounded-lg border border-[#E6D7BE] bg-[#FCF8EF] px-2 py-1 text-[10px] font-medium text-[#6F4E1E]"
                    >
                      Zusatzwinkel wichen zu stark ab – das beste Einzelbild (
                      {mobileFusion.fused.bestSingleReadablePercent} %) wird unverändert verwendet.
                    </p>
                  )}
                  <div className="flex items-center gap-1 overflow-x-auto">
                    {mobileFusion.fused.members.map((m, idx) => {
                      const rgb = SOURCE_OWNER_PALETTE[idx % SOURCE_OWNER_PALETTE.length];
                      const isExcludedUser = m.status === 'excluded_user';
                      const isActiveM = m.status === 'anchor' || m.status === 'aligned';
                      return (
                        <button
                          key={m.photoId}
                          type="button"
                          onClick={() => {
                            const target = activeSeriesMembers.find((x) => x.id === m.photoId);
                            if (!target) return;
                            const activeCount = activeSeriesMembers.filter(
                              (x) => !x.excludedFromFusion,
                            ).length;
                            const inclusion = nextSeriesInclusion(target, m.status);
                            if (inclusion.excludedFromFusion && activeCount <= 1) return;
                            const nextMembers = activeSeriesMembers.map((x) =>
                              x.id === m.photoId ? { ...x, ...inclusion } : x,
                            );
                            onUpdatePhoto(m.photoId, (cur) => ({ ...cur, ...inclusion }));
                            void renderPhotoOutputs(
                              activeProcessPhoto,
                              previewTemplate,
                              selectedTemplates,
                              localFineTune,
                              activeProcessPhoto.processedMode || 'local',
                              activeProcessPhoto.fingertipMask ?? null,
                              undefined,
                              undefined,
                              undefined,
                              { membersOverride: nextMembers, viewSourceOverride: seriesViewSource },
                            );
                          }}
                          className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                            isExcludedUser
                              ? 'border-[#DFD9CC] bg-white/60 text-[#888379] line-through'
                              : 'border-[#C6DCCF] bg-white text-[#23221F]'
                          }`}
                        >
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{
                              backgroundColor: isActiveM
                                ? `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`
                                : '#B5AFA4',
                            }}
                          />
                          {m.torchUsed && (
                            <Flashlight className="h-2.5 w-2.5 text-[#8A6D3B]" aria-hidden="true" />
                          )}
                          <span>{getSeriesRoleLabel(m.seriesRole, m.seriesIndex)}</span>
                          {m.status === 'excluded_alignment' && (
                            <span>
                              {activeSeriesMembers.some((x) => x.id === m.photoId && x.forcedIntoFusion)
                                ? '· passt nicht'
                                : '· trotzdem nutzen'}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Live Viewer Stage (flex-1 min-h-0 guarantees zero overflow) */}
            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[#E5E0D5] bg-white">
              <div
                ref={viewerStageRef}
                onPointerDown={(e) => {
                  if (viewerMode !== 'split' && viewerMode !== 'overlay') return;
                  if ((e.target as HTMLElement).tagName === 'INPUT') return;
                  draggingSplitRef.current = true;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  updateMobileSplitFromClientX(e.clientX);
                }}
                onPointerMove={(e) => {
                  if ((viewerMode !== 'split' && viewerMode !== 'overlay') || !draggingSplitRef.current)
                    return;
                  updateMobileSplitFromClientX(e.clientX);
                }}
                onPointerUp={() => {
                  draggingSplitRef.current = false;
                }}
                onPointerCancel={() => {
                  draggingSplitRef.current = false;
                }}
                className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#F7F5F0] p-2 transition-all ${
                  cardTextSheetOpen ? 'pb-[228px]' : ''
                } ${
                  viewerMode === 'split' || viewerMode === 'overlay' ? 'touch-none select-none' : ''
                }`}
              >
                {renderBusy && !activeProcessPhoto.finalPreviewDataUrl ? (
                  <div className="flex items-center gap-2 text-xs text-[#5F5C55]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#4A6B5D]" aria-hidden="true" />
                    <span>Wird freigestellt…</span>
                  </div>
                ) : viewerMode === '3d' && activeProcessPhoto.finalPreviewDataUrl ? (
                  <Suspense fallback={<span className="text-xs text-[#5F5C55]">3D wird geladen…</span>}>
                    <Fingerprint3DViewer
                      imageUrl={
                        redOverlayMap[activeProcessPhoto.id] ||
                        activeProcessPhoto.exportTransparentPngDataUrl ||
                        activeProcessPhoto.finalPreviewDataUrl
                      }
                    />
                  </Suspense>
                ) : viewerMode === 'overlay' ? (
                  <div className="relative h-full w-full">
                    <img
                      src={
                        fusionBundleMap[activeProcessPhoto.id]
                          ? seriesViewSource === 'single_best'
                            ? fusionBundleMap[activeProcessPhoto.id].bestSingleDataUrl
                            : fusionBundleMap[activeProcessPhoto.id].anchorDataUrl
                          : activeProcessPhoto.originalDataUrl
                      }
                      alt="Original"
                      referrerPolicy="no-referrer"
                      draggable={false}
                      className="h-full w-full object-contain"
                    />
                    {(redOverlayMap[activeProcessPhoto.id] ||
                      activeProcessPhoto.exportTransparentPngDataUrl) && (
                      <div
                        className="pointer-events-none absolute inset-0 overflow-hidden"
                        style={{ clipPath: `inset(0 0 0 ${splitPos}%)` }}
                      >
                        <img
                          src={
                            redOverlayMap[activeProcessPhoto.id] ||
                            activeProcessPhoto.exportTransparentPngDataUrl
                          }
                          alt="Deckungsprüfung"
                          referrerPolicy="no-referrer"
                          draggable={false}
                          className="h-full w-full object-contain opacity-85"
                        />
                      </div>
                    )}
                    <span className="pointer-events-none absolute top-1.5 left-1.5 rounded bg-[#23221F]/75 px-1.5 py-0.5 text-[10px] font-medium text-white">
                      Original
                    </span>
                    <span className="pointer-events-none absolute top-1.5 right-1.5 rounded bg-[#9B2C2C]/85 px-1.5 py-0.5 text-[10px] font-medium text-white">
                      1:1 Rot
                    </span>
                    <div
                      className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#9B2C2C]"
                      style={{ left: `${splitPos}%` }}
                    >
                      <div className="absolute top-1/2 left-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-[#9B2C2C] text-white shadow">
                        <MoveHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      </div>
                    </div>
                    <input
                      type="range"
                      data-testid="mobile-overlay-split-slider"
                      aria-label="1:1 Schieberegler"
                      min={0}
                      max={100}
                      value={splitPos}
                      onChange={(e) => setSplitPos(Number(e.target.value))}
                      className="absolute inset-x-3 bottom-2 z-10 accent-[#9B2C2C]"
                    />
                  </div>
                ) : viewerMode === 'split' ? (
                  <div className="relative h-full w-full select-none">
                    <img
                      src={
                        fusionBundleMap[activeProcessPhoto.id]
                          ? seriesViewSource === 'single_best'
                            ? fusionBundleMap[activeProcessPhoto.id].bestSingleDataUrl
                            : fusionBundleMap[activeProcessPhoto.id].anchorDataUrl
                          : activeProcessPhoto.originalDataUrl
                      }
                      alt="Original"
                      referrerPolicy="no-referrer"
                      draggable={false}
                      className="h-full w-full object-contain"
                    />
                    <div
                      className="pointer-events-none absolute inset-0 overflow-hidden bg-white"
                      style={{ clipPath: `inset(0 0 0 ${splitPos}%)` }}
                    >
                      <img
                        src={
                          previewTemplate === 'memorial-card'
                            ? activeProcessPhoto.exportJpgDataUrl ||
                              activeProcessPhoto.finalPreviewDataUrl
                            : previewTemplate === 'ink-handprint'
                              ? activeProcessPhoto.aiInkPrintDataUrl ||
                                activeProcessPhoto.exportInkJpgDataUrl ||
                                activeProcessPhoto.finalPreviewDataUrl
                              : activeProcessPhoto.finalPreviewDataUrl
                        }
                        alt="Freigestellt"
                        referrerPolicy="no-referrer"
                        draggable={false}
                        className="h-full w-full object-contain"
                      />
                    </div>
                    <div
                      className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#4A6B5D]"
                      style={{ left: `${splitPos}%` }}
                    >
                      <div className="absolute top-1/2 left-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-[#4A6B5D] text-white shadow">
                        <MoveHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      </div>
                    </div>
                    <input
                      type="range"
                      data-testid="mobile-split-slider"
                      aria-label="Vorher Nachher Regler"
                      min={5}
                      max={95}
                      value={splitPos}
                      onChange={(e) => setSplitPos(Number(e.target.value))}
                      className="absolute inset-x-3 bottom-2 z-10 accent-[#4A6B5D]"
                    />
                  </div>
                ) : showSourceMap && fusionBundleMap[activeProcessPhoto.id]?.sourceOwnerOverlayDataUrl ? (
                  <div
                    data-testid="mobile-office-source-map-stage"
                    className="relative h-full w-full bg-[#F4F0E8]"
                  >
                    <img
                      src={
                        fusionBundleMap[activeProcessPhoto.id].anchorDataUrl ||
                        activeProcessPhoto.originalDataUrl
                      }
                      alt="Ankeraufnahme für Quellen-Karte"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-contain"
                    />
                    <img
                      src={fusionBundleMap[activeProcessPhoto.id].sourceOwnerOverlayDataUrl}
                      alt="Quellen-Karte nach Aufnahmewinkel"
                      referrerPolicy="no-referrer"
                      className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                    />
                    <div className="pointer-events-none absolute inset-x-2 bottom-2 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-0.5 rounded-lg bg-[#23221F]/85 px-2 py-1 text-[10px] font-medium text-white">
                      {fusionBundleMap[activeProcessPhoto.id].fused.members
                        .filter((m) => m.status === 'anchor' || m.status === 'aligned')
                        .map((m, idx) => {
                          const rgb = SOURCE_OWNER_PALETTE[idx % SOURCE_OWNER_PALETTE.length];
                          return (
                            <span key={m.photoId} className="inline-flex items-center gap-1">
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})` }}
                              />
                              {getSeriesRoleLabel(m.seriesRole, m.seriesIndex)} ({m.contributedAreaPercent}%)
                            </span>
                          );
                        })}
                    </div>
                  </div>
                ) : showConfidenceMap && confidenceOverlayMap[activeProcessPhoto.id] ? (
                  <div
                    data-testid="mobile-office-confidence-stage"
                    className="relative h-full w-full bg-[#F4F0E8]"
                  >
                    <img
                      src={
                        fusionBundleMap[activeProcessPhoto.id]?.anchorDataUrl ||
                        activeProcessPhoto.originalDataUrl
                      }
                      alt="Original für Prüf-Karte"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-contain"
                    />
                    <img
                      src={confidenceOverlayMap[activeProcessPhoto.id]}
                      alt="Prüf-Karte Liniensicherheit"
                      referrerPolicy="no-referrer"
                      className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                    />
                    <div className="pointer-events-none absolute inset-x-2 bottom-2 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-0.5 rounded-lg bg-[#23221F]/85 px-2 py-1 text-[10px] font-medium text-white">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-[#24A148]" />
                        Sicher ({diagnosticsMap[activeProcessPhoto.id]?.readablePercent ?? 0}%)
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-[#DC2626]" />
                        Glanz ({diagnosticsMap[activeProcessPhoto.id]?.clippedPercent ?? 0}%)
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="relative h-full w-full">
                    <img
                      src={
                        previewTemplate === 'memorial-card'
                          ? activeProcessPhoto.exportCardPngDataUrl ||
                            activeProcessPhoto.finalPreviewDataUrl
                          : previewTemplate === 'engraving-transparent'
                            ? activeProcessPhoto.exportTransparentPngDataUrl ||
                              activeProcessPhoto.finalPreviewDataUrl
                            : previewTemplate === 'ink-handprint'
                              ? activeProcessPhoto.aiInkPrintDataUrl ||
                                activeProcessPhoto.exportInkJpgDataUrl ||
                                activeProcessPhoto.finalPreviewDataUrl
                              : activeProcessPhoto.exportJpgDataUrl ||
                                activeProcessPhoto.finalPreviewDataUrl
                      }
                      alt={getTemplateShortLabel(previewTemplate)}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-contain"
                    />
                    {showPostMaskOverlay &&
                      previewTemplate === 'ink-handprint' &&
                      activeProcessPhoto.postMaskErasedOverlayDataUrl && (
                        <img
                          src={activeProcessPhoto.postMaskErasedOverlayDataUrl}
                          alt="Ausgeblendete Schutzzonen"
                          referrerPolicy="no-referrer"
                          className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                        />
                      )}
                  </div>
                )}
                {!aiBusy &&
                  Boolean(activeProcessPhoto.aiInkPrintDataUrl) &&
                  activeProcessPhoto.postMaskAlignmentStatus === 'mismatch_warning' &&
                  !activeProcessPhoto.postMaskAlignmentConfirmed && (
                    <div
                      role="alert"
                      data-testid="mobile-ai-postmask-mismatch-warning"
                      className="absolute inset-x-2 top-2 z-25 space-y-1.5 rounded-xl border border-[#D9822B] bg-[#FDF5EC]/96 px-2.5 py-2 text-[11px] text-[#6B3E17] shadow-sm"
                    >
                      <div className="flex items-start gap-1.5">
                        <AlertTriangle
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B45309]"
                          aria-hidden="true"
                        />
                        <p className="leading-snug">
                          <strong>KI-Form weicht vom Original ab</strong> – bitte manuell in der
                          Prüf-Karte vergleichen.
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 pl-5">
                        <button
                          type="button"
                          onClick={() => {
                            setViewerMode('result');
                            setShowConfidenceMap(true);
                          }}
                          className="rounded-md border border-[#D4B896] bg-white px-2 py-1 text-[10px] font-semibold text-[#2E5040]"
                        >
                          Prüf-Karte
                        </button>
                        <button
                          type="button"
                          data-testid="mobile-ai-postmask-mismatch-confirm-btn"
                          onClick={() =>
                            onUpdatePhoto(activeProcessPhoto.id, (cur) => ({
                              ...cur,
                              postMaskAlignmentConfirmed: true,
                            }))
                          }
                          className="rounded-md border border-[#C6A27E] bg-[#F7E8D8] px-2 py-1 text-[10px] font-semibold text-[#562F0E]"
                        >
                          Abgleich bestätigt
                        </button>
                      </div>
                    </div>
                  )}
                {!aiBusy &&
                  diagnosticsMap[activeProcessPhoto.id]?.aiHallucinationRisk === 'high' &&
                  (pendingHighRiskInk?.photo.id === activeProcessPhoto.id ||
                    previewTemplate === 'ink-handprint') && (
                    <div
                      role="alert"
                      data-testid="mobile-ai-authenticity-warning"
                      className="absolute inset-x-2 bottom-2 z-20 space-y-1.5 rounded-xl border border-[#DFB995] bg-[#FDF7F0]/95 px-2.5 py-2 text-[11px] text-[#6B3E17] shadow-sm"
                    >
                      <div className="flex items-start gap-1.5">
                        <AlertTriangle
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B45309]"
                          aria-hidden="true"
                        />
                        <p className="leading-snug">
                          <strong>KI-Echtheitsschutz:</strong> Nur{' '}
                          {diagnosticsMap[activeProcessPhoto.id]?.readablePercent ?? 0} % sicher (Kern{' '}
                          {diagnosticsMap[activeProcessPhoto.id]?.largestCorePercent ?? 0} %). Erst Prüf-Karte /
                          Farbkanal testen.
                        </p>
                      </div>
                      {!activeProcessPhoto.aiInkPrintDataUrl && (
                        <div className="flex items-center gap-1.5 pl-5">
                          <button
                            type="button"
                            data-testid="mobile-ai-authenticity-override-btn"
                            onClick={() => {
                              const svg =
                                pendingHighRiskInk?.svgDataUrl ||
                                activeProcessPhoto.exportSvgDataUrl;
                              if (!svg) return;
                              void runMobileAiInkGeneration(
                                pendingHighRiskInk?.photo ?? activeProcessPhoto,
                                svg,
                                pendingHighRiskInk?.tplList ?? selectedTemplates,
                                pendingHighRiskInk?.targetPreview ?? previewTemplate,
                                pendingHighRiskInk?.cardTextOverride,
                                { allowHighRiskOverride: true },
                              );
                            }}
                            className="rounded-md border border-[#C6A27E] bg-[#F7E8D8] px-2 py-1 text-[10px] font-semibold text-[#562F0E]"
                          >
                            Trotzdem erstellen
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setViewerMode('result');
                              setShowConfidenceMap(true);
                            }}
                            className="rounded-md border border-[#D4B896] bg-white px-2 py-1 text-[10px] font-semibold text-[#562F0E]"
                          >
                            Prüf-Karte
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                {!aiBusy &&
                  diagnosticsMap[activeProcessPhoto.id]?.aiHallucinationRisk === 'medium' &&
                  previewTemplate === 'ink-handprint' && (
                    <div
                      role="status"
                      data-testid="mobile-ai-authenticity-caution"
                      className="absolute inset-x-2 bottom-2 z-20 flex items-center justify-between gap-2 rounded-xl border border-[#E5D4A1] bg-[#FDFBF2]/95 px-2.5 py-1.5 text-[10px] text-[#6B561B] shadow-xs"
                    >
                      <span>
                        <strong>Hinweis:</strong>{' '}
                        {diagnosticsMap[activeProcessPhoto.id]?.readablePercent ?? 0} % lesbar — unklare Zonen
                        bleiben automatisch weiß.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setViewerMode('result');
                          setShowConfidenceMap(true);
                        }}
                        className="shrink-0 rounded border border-[#DFC989] bg-white px-1.5 py-0.5 font-semibold text-[#5E4A14]"
                      >
                        Prüf
                      </button>
                    </div>
                  )}
                {!aiBusy && activeProcessPhoto.aiOverrideAudit?.manualOverride && (
                  <div
                    data-testid="mobile-ai-override-audit-badge"
                    className="absolute top-2 left-2 z-20 rounded-md border border-[#DFC5A4] bg-[#FAF4EB]/95 px-2 py-0.5 text-[10px] font-semibold text-[#6B441C] shadow-xs"
                  >
                    Manuelle KI-Freigabe ({activeProcessPhoto.aiOverrideAudit.readablePercent} %)
                  </div>
                )}
                {aiBusy && (
                  <div
                    role="status"
                    className="absolute inset-x-2 top-2 z-20 flex items-center gap-2 rounded-xl border border-[#C6D8CE] bg-[#EFF5F1]/95 px-2.5 py-1.5 text-[11px] font-medium text-[#1D3E30] shadow-xs"
                  >
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#2F4F42]" aria-hidden="true" />
                    <span>
                      {previewTemplate === 'ink-handprint'
                        ? 'KI erstellt Tintenabdruck aus SVG…'
                        : 'KI analysiert Fingerkuppe…'}
                    </span>
                  </div>
                )}
                {aiError && (
                  <div
                    role="alert"
                    className="absolute inset-x-2 bottom-2 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6C0B8] bg-[#FDF1EE]/95 px-2.5 py-1.5 text-[11px] font-medium text-[#8B3224] shadow-xs"
                  >
                    <span className="min-w-0 flex-1">{aiError}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {onOpenAiSettings && aiErrorCode && MOBILE_KEY_ERROR_CODES.has(aiErrorCode) && (
                        <button
                          type="button"
                          onClick={() => {
                            setAiError(null);
                            onOpenAiSettings();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#D4B4A2] bg-white px-2 py-1 text-[10px] font-semibold text-[#5E2816]"
                        >
                          <KeyRound className="h-3 w-3" aria-hidden="true" />
                          <span>KI-Schlüssel</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setAiError(null);
                          setAiErrorCode(null);
                        }}
                        aria-label="Hinweis schließen"
                        className="shrink-0 opacity-70 hover:opacity-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Compact viewer + refine bar */}
              <div className="flex shrink-0 items-center justify-between gap-1.5 border-t border-[#EFEBE2] bg-white px-2.5 py-2">
                <div className="inline-flex rounded-lg bg-[#F2EFE8] p-0.5">
                  {(
                    [
                      { id: 'result', label: 'Ansicht' },
                      { id: 'split', label: 'Vergleich' },
                      { id: 'overlay', label: '1:1' },
                      { id: '3d', label: '3D' },
                    ] as { id: ViewerMode; label: string }[]
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setShowConfidenceMap(false);
                        setShowSourceMap(false);
                        setViewerMode(m.id);
                      }}
                      className={`h-7 rounded-md px-2 text-[11px] font-semibold ${
                        !showConfidenceMap && !showSourceMap && viewerMode === m.id
                          ? 'bg-white text-[#23221F] shadow-xs'
                          : 'text-[#615D56]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                  {confidenceOverlayMap[activeProcessPhoto.id] && (
                    <button
                      type="button"
                      data-testid="mobile-office-confidence-toggle"
                      aria-pressed={showConfidenceMap}
                      onClick={() => {
                        setViewerMode('result');
                        setShowSourceMap(false);
                        setShowConfidenceMap((v) => !v);
                      }}
                      className={`inline-flex h-7 items-center gap-0.5 rounded-md px-2 text-[11px] font-semibold ${
                        showConfidenceMap
                          ? 'bg-white text-[#1F3A2E] shadow-xs'
                          : 'text-[#615D56]'
                      }`}
                    >
                      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      <span>Prüf</span>
                    </button>
                  )}
                  {isHardCaseSeries && fusionBundleMap[activeProcessPhoto.id]?.sourceOwnerOverlayDataUrl && (
                    <button
                      type="button"
                      data-testid="mobile-office-source-map-toggle"
                      aria-pressed={showSourceMap}
                      onClick={() => {
                        setViewerMode('result');
                        setShowConfidenceMap(false);
                        setShowSourceMap((v) => !v);
                      }}
                      className={`inline-flex h-7 items-center gap-0.5 rounded-md px-2 text-[11px] font-semibold ${
                        showSourceMap
                          ? 'bg-white text-[#1F3A2E] shadow-xs'
                          : 'text-[#615D56]'
                      }`}
                    >
                      <Layers className="h-3 w-3" aria-hidden="true" />
                      <span>Quellen</span>
                    </button>
                  )}
                  {previewTemplate === 'ink-handprint' &&
                    activeProcessPhoto.postMaskErasedOverlayDataUrl &&
                    !showConfidenceMap && (
                      <button
                        type="button"
                        data-testid="mobile-office-postmask-overlay-toggle"
                        aria-pressed={showPostMaskOverlay}
                        onClick={() => {
                          setViewerMode('result');
                          setShowPostMaskOverlay((v) => !v);
                        }}
                        className={`inline-flex h-7 items-center gap-0.5 rounded-md px-2 text-[11px] font-semibold ${
                          showPostMaskOverlay
                            ? 'bg-white text-[#6B3E17] shadow-xs'
                            : 'text-[#615D56]'
                        }`}
                      >
                        <span>Maske</span>
                      </button>
                    )}
                </div>

                <div className="flex items-center gap-1">
                  {(previewTemplate === 'memorial-card' ||
                    selectedTemplates.includes('memorial-card')) && (
                    <button
                      type="button"
                      data-testid="mobile-card-text-btn"
                      onClick={() => {
                        setFineTuneSheetOpen(false);
                        setLocalPreviewTemplate('memorial-card');
                        setShowConfidenceMap(false);
                        setViewerMode('result');
                        setCardTextSheetOpen(true);
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#4A6B5D]/45 bg-[#EDF3F0] px-2 text-[11px] font-semibold text-[#233E33]"
                    >
                      <Type className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Karte</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={() => void handleAiRefine()}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#4A6B5D]/40 bg-[#EDF3F0] px-2 text-[11px] font-semibold text-[#233E33] disabled:opacity-50"
                  >
                    {aiBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>KI</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCardTextSheetOpen(false);
                      setFineTuneSheetOpen(true);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#D8D1C3] bg-[#FAF8F4] px-2 text-[11px] font-semibold text-[#23221F]"
                  >
                    <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Fein</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* STEP 3: ALL GENERATED TEMPLATES + SELECTIVE EXPORT (ZERO SCROLL) */}
        {step === 3 && selectedCase && (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            {/* Selection summary bar + optional Original image toggle */}
            <div className="flex shrink-0 items-center justify-between gap-1.5">
              <p className="truncate text-xs font-semibold text-[#23221F] tabular-nums">
                {chosenFinishedFiles.length} / {allFinishedFiles.length} Vorlagen
              </p>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={includeOriginals}
                  data-testid="mobile-include-originals-toggle"
                  onClick={() => {
                    const next = !includeOriginals;
                    setIncludeOriginals(next);
                    saveIncludeOriginalsPreference(next);
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    includeOriginals
                      ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#233E33]'
                      : 'border-[#D8D1C3] bg-white text-[#5F5C55]'
                  }`}
                >
                  <Check
                    className={`h-3 w-3 stroke-[2.75] ${
                      includeOriginals ? 'text-[#4A6B5D]' : 'text-transparent'
                    }`}
                    aria-hidden="true"
                  />
                  <span>+ Original</span>
                </button>
                <button
                  type="button"
                  data-testid="mobile-handover-toggle-all"
                  onClick={() =>
                    setSelectedFileIds(allExportSelected ? [] : allFinishedFiles.map((f) => f.id))
                  }
                  className="rounded-lg border border-[#D8D1C3] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#2E5040] whitespace-nowrap"
                >
                  {allExportSelected ? 'Keine' : 'Alle'}
                </button>
              </div>
            </div>

            {/* Interactive preview carousel of all generated templates on the case */}
            {currentVariant ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[#E5E0D5] bg-white">
                <div className="relative flex min-h-0 flex-1 items-center justify-center bg-[#FAF8F4] p-2">
                  <img
                    src={currentVariant.dataUrl}
                    alt={currentVariant.description}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-contain"
                  />
                  {allFinishedFiles.length > 1 && (
                    <>
                      <button
                        type="button"
                        aria-label="Vorherige Vorlage"
                        onClick={() =>
                          setVariantIdx(
                            (i) => (i - 1 + allFinishedFiles.length) % allFinishedFiles.length,
                          )
                        }
                        className="absolute top-1/2 left-2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-[#23221F] shadow-sm"
                      >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Nächste Vorlage"
                        onClick={() =>
                          setVariantIdx((i) => (i + 1) % allFinishedFiles.length)
                        }
                        className="absolute top-1/2 right-2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-[#23221F] shadow-sm"
                      >
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>

                {/* Strip of all variants with individual checkboxes */}
                <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-[#EFEBE2] bg-white px-2.5 py-2">
                  {allFinishedFiles.map((file, idx) => {
                    const checked = selectedFileIds.includes(file.id);
                    const isFocused = idx === variantIdx;
                    return (
                      <div
                        key={file.id}
                        className={`flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] ${
                          isFocused
                            ? 'border-[#4A6B5D] bg-[#EDF3F0]'
                            : 'border-[#E2DCD0] bg-[#FAF8F4]'
                        }`}
                      >
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          onClick={() =>
                            setSelectedFileIds((prev) =>
                              prev.includes(file.id)
                                ? prev.filter((x) => x !== file.id)
                                : [...prev, file.id],
                            )
                          }
                          className={`flex h-4 w-4 items-center justify-center rounded border ${
                            checked
                              ? 'border-[#4A6B5D] bg-[#4A6B5D] text-white'
                              : 'border-[#BDB6A8] bg-white text-transparent'
                          }`}
                        >
                          <Check className="h-3 w-3 stroke-[2.75]" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setVariantIdx(idx)}
                          className="font-medium text-[#23221F] whitespace-nowrap"
                        >
                          {file.templateId ? getTemplateShortLabel(file.templateId) : file.photoLabel}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-[#D8D1C3] bg-white p-5 text-center text-xs text-[#6E6A61]">
                <p>Bitte in Schritt 3 zuerst eine Vorlage erstellen.</p>
                <button
                  type="button"
                  onClick={() => jumpToStep(2)}
                  className="mt-2 rounded-lg bg-[#4A6B5D] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  Zu Schritt 3
                </button>
              </div>
            )}

            {exportNotice && (
              <p
                role="status"
                className="shrink-0 rounded-xl bg-[#ECF6EF] px-3 py-1.5 text-center text-xs font-medium text-[#1F4B30]"
              >
                {exportNotice}
              </p>
            )}

            {/* 2x2 Ergonomic Export Grid */}
            <div className="grid shrink-0 grid-cols-2 gap-2">
              <button
                type="button"
                disabled={exportBusy !== null || chosenFinishedFiles.length === 0}
                onClick={() => void runExportAction('usb')}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-[#4A6B5D] px-3 text-xs font-semibold text-white disabled:opacity-45 whitespace-nowrap"
              >
                {exportBusy === 'usb' ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Usb className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>Auf USB-Stick</span>
              </button>

              <button
                type="button"
                disabled={exportBusy !== null || chosenFinishedFiles.length === 0}
                onClick={() => void runExportAction('archive')}
                className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[#4A6B5D] bg-white px-3 text-xs font-semibold text-[#233E33] disabled:opacity-45 whitespace-nowrap"
              >
                {exportBusy === 'archive' ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <HardDrive className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>Firmenarchiv</span>
              </button>

              <button
                type="button"
                disabled={exportBusy !== null || chosenFinishedFiles.length === 0}
                onClick={() => void runExportAction('share')}
                className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[#D8D1C3] bg-[#FAF8F4] px-3 text-xs font-semibold text-[#23221F] disabled:opacity-45 whitespace-nowrap"
              >
                {exportBusy === 'share' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Share2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>Übertragen / Teilen</span>
              </button>

              <button
                type="button"
                disabled={exportBusy !== null || chosenFinishedFiles.length === 0}
                onClick={() => void runExportAction('zip')}
                className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#23221F] px-3 text-xs font-semibold text-white disabled:opacity-45 whitespace-nowrap"
              >
                {exportBusy === 'zip' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>ZIP-Paket</span>
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Pinned Bottom Thumb-Zone Navigation Bar (56px) */}
      <footer className="flex h-14 shrink-0 items-center justify-between gap-2 border-t border-[#E5E0D5] bg-white px-3">
        {step === 0 ? (
          <button
            type="button"
            disabled={!selectedCase}
            onClick={() => jumpToStep(1)}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#4A6B5D] px-4 text-sm font-semibold text-white disabled:opacity-45"
          >
            <span>
              {selectedCase
                ? `Weiter: ${formatDisplayName(selectedCase)}`
                : 'Bitte Fall auswählen'}
            </span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => jumpToStep((step - 1) as MobileOfficeStep)}
              className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[#DFD9CC] bg-[#FAF8F4] px-4 text-xs font-semibold text-[#3E3C37] whitespace-nowrap"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Zurück</span>
            </button>

            {step < 3 ? (
              (() => {
                const blockedByPostMaskMismatch =
                  step === 2 &&
                  Boolean(
                    selectedCase?.photos.some(
                      (p) =>
                        Boolean(p.aiInkPrintDataUrl) &&
                        p.postMaskAlignmentStatus === 'mismatch_warning' &&
                        !p.postMaskAlignmentConfirmed,
                    ),
                  );
                return (
                  <button
                    type="button"
                    disabled={blockedByPostMaskMismatch}
                    onClick={() => jumpToStep((step + 1) as MobileOfficeStep)}
                    className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#4A6B5D] px-4 text-sm font-semibold text-white whitespace-nowrap disabled:cursor-not-allowed disabled:bg-[#C6C2B8]"
                  >
                    <span>
                      {blockedByPostMaskMismatch
                        ? 'Erst KI-Form prüfen'
                        : step === 1
                          ? 'Weiter: Vorlagen'
                          : 'Weiter: Übergabe'}
                    </span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                );
              })()
            ) : (
              <button
                type="button"
                onClick={() => {
                  onToggleArchive();
                  jumpToStep(0);
                }}
                className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-4 text-xs font-semibold text-[#233E33] whitespace-nowrap"
              >
                <Archive className="h-4 w-4" aria-hidden="true" />
                <span>
                  {selectedCase?.archived ? 'Aus Archiv holen' : 'Abschließen & archivieren'}
                </span>
              </button>
            )}
          </>
        )}
      </footer>

      {/* Compact Live-Preview Fine-Tuning Drawer (keeps fingerprint visible above while sliding!) */}
      {fineTuneSheetOpen && activeProcessPhoto && (
        <div
          role="dialog"
          aria-modal="false"
          aria-label="Feinjustierung"
          className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col justify-end"
        >
          <div className="pointer-events-auto w-full rounded-t-3xl border-t border-[#DED8CB] bg-white/97 px-4 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[0_-12px_32px_rgba(0,0,0,0.14)] backdrop-blur-md space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-[#23221F]">Feinjustierung</h3>
                {renderBusy && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#4A6B5D]" aria-hidden="true" />
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextTune = { ...DEFAULT_FINE_TUNE };
                    setLocalFineTune(nextTune);
                    onUpdatePhoto(activeProcessPhoto.id, (p) => ({ ...p, fineTune: nextTune }));
                    void renderPhotoOutputs(
                      activeProcessPhoto,
                      previewTemplate,
                      selectedTemplates,
                      nextTune,
                      activeProcessPhoto.processedMode || 'local',
                    );
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#DDD7CA] bg-[#FAF8F4] px-2.5 text-[11px] font-medium text-[#5F5C55]"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>Standard</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFineTuneSheetOpen(false)}
                  className="h-8 rounded-lg bg-[#4A6B5D] px-3.5 text-xs font-semibold text-white"
                >
                  Fertig
                </button>
              </div>
            </div>

            {(
              [
                { key: 'contrast', label: 'Linien-Stärke & Kontrast', min: 15, max: 95 },
                { key: 'brightness', label: 'Helligkeit (Hintergrund)', min: 15, max: 90 },
                { key: 'edgeSoftness', label: 'Rand-Weichzeichnung', min: 0, max: 80 },
              ] as const
            ).map((slider) => (
              <div key={slider.key} className="space-y-0.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#3A3833]">{slider.label}</span>
                  <span className="font-semibold text-[#4A6B5D] tabular-nums">
                    {localFineTune[slider.key]} %
                  </span>
                </div>
                <input
                  type="range"
                  data-testid={`mobile-finetune-${slider.key}`}
                  min={slider.min}
                  max={slider.max}
                  value={localFineTune[slider.key]}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    const nextTune: FineTuneSettings = {
                      ...localFineTune,
                      [slider.key]: val,
                    };
                    setLocalFineTune(nextTune);
                    onUpdatePhoto(activeProcessPhoto.id, (p) => ({
                      ...p,
                      fineTune: nextTune,
                      templateId: previewTemplate,
                      selectedTemplates,
                    }));
                    void renderPhotoOutputs(
                      activeProcessPhoto,
                      previewTemplate,
                      selectedTemplates,
                      nextTune,
                      activeProcessPhoto.processedMode || 'local',
                    );
                  }}
                  className="atelier-slider w-full"
                />
              </div>
            ))}

            <div className="grid grid-cols-[1fr_auto] items-center gap-2 border-t border-[#EFEBE2] pt-2.5">
              <div className="space-y-1">
                <span className="block text-[11px] font-medium text-[#3A3833]">
                  Farbkanal (Schwierige Haut)
                </span>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'green', label: 'Grün' },
                      { id: 'blue', label: 'Blau' },
                    ] as { id: RidgeChannelMode; label: string }[]
                  ).map((opt) => {
                    const active = (localFineTune.channelMode ?? 'auto') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`mobile-office-channel-${opt.id}`}
                        aria-pressed={active}
                        onClick={() => {
                          const nextTune: FineTuneSettings = {
                            ...localFineTune,
                            channelMode: opt.id,
                          };
                          setLocalFineTune(nextTune);
                          onUpdatePhoto(activeProcessPhoto.id, (p) => ({
                            ...p,
                            fineTune: nextTune,
                          }));
                          void renderPhotoOutputs(
                            activeProcessPhoto,
                            previewTemplate,
                            selectedTemplates,
                            nextTune,
                            activeProcessPhoto.processedMode || 'local',
                          );
                        }}
                        className={`h-7 rounded-lg border text-[11px] font-semibold ${
                          active
                            ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                            : 'border-[#DDD7CA] bg-[#FAF8F4] text-[#5F5C55]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-4 flex flex-col gap-1">
                <button
                  type="button"
                  role="switch"
                  aria-checked={localFineTune.captureProfile === 'inkpad'}
                  data-testid="mobile-office-inkpad-mode-toggle"
                  onClick={() => {
                    const nextInkpad = localFineTune.captureProfile !== 'inkpad';
                    const nextTune: FineTuneSettings = {
                      ...localFineTune,
                      captureProfile: nextInkpad ? 'inkpad' : 'skin',
                      suppressCreases: nextInkpad ? false : true,
                    };
                    setLocalFineTune(nextTune);
                    onUpdatePhoto(activeProcessPhoto.id, (p) => ({
                      ...p,
                      fineTune: nextTune,
                    }));
                    void renderPhotoOutputs(
                      activeProcessPhoto,
                      previewTemplate,
                      selectedTemplates,
                      nextTune,
                      activeProcessPhoto.processedMode || 'local',
                    );
                  }}
                  className={`inline-flex h-7 items-center justify-center rounded-lg border px-2 text-[10px] font-semibold whitespace-nowrap ${
                    localFineTune.captureProfile === 'inkpad'
                      ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                      : 'border-[#DDD7CA] bg-[#FAF8F4] text-[#5F5C55]'
                  }`}
                >
                  <span>Tuschpad (Papier)</span>
                </button>
                <button
                  type="button"
                  role="switch"
                  disabled={localFineTune.captureProfile === 'inkpad'}
                  aria-checked={
                    localFineTune.captureProfile !== 'inkpad' &&
                    localFineTune.suppressCreases !== false
                  }
                  data-testid="mobile-office-suppress-creases-toggle"
                  onClick={() => {
                    const nextTune: FineTuneSettings = {
                      ...localFineTune,
                      suppressCreases: localFineTune.suppressCreases === false,
                    };
                    setLocalFineTune(nextTune);
                    onUpdatePhoto(activeProcessPhoto.id, (p) => ({
                      ...p,
                      fineTune: nextTune,
                    }));
                    void renderPhotoOutputs(
                      activeProcessPhoto,
                      previewTemplate,
                      selectedTemplates,
                      nextTune,
                      activeProcessPhoto.processedMode || 'local',
                    );
                  }}
                  className={`inline-flex h-7 items-center justify-center rounded-lg border px-2 text-[10px] font-semibold whitespace-nowrap disabled:opacity-45 ${
                    localFineTune.captureProfile !== 'inkpad' &&
                    localFineTune.suppressCreases !== false
                      ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                      : 'border-[#DDD7CA] bg-[#FAF8F4] text-[#5F5C55]'
                  }`}
                >
                  <span>Falten dämpfen</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Compact Live-Preview Memorial Card Text Drawer (keeps card visible above while typing) */}
      {cardTextSheetOpen && activeProcessPhoto && (
        <div
          role="dialog"
          aria-modal="false"
          aria-label="Kartentext gestalten"
          data-testid="mobile-card-text-drawer"
          className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col justify-end"
        >
          <div className="pointer-events-auto w-full rounded-t-3xl border-t border-[#DED8CB] bg-white/97 px-4 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[0_-12px_32px_rgba(0,0,0,0.14)] backdrop-blur-md space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-[#23221F]">Karte & Abdruck gestalten</h3>
                {renderBusy && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#4A6B5D]" aria-hidden="true" />
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleMobileResetCardText}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#DDD7CA] bg-[#FAF8F4] px-2 text-[11px] font-medium text-[#5F5C55]"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>Standard</span>
                </button>
                <button
                  type="button"
                  data-testid="mobile-card-text-done"
                  onClick={() => setCardTextSheetOpen(false)}
                  className="h-8 rounded-lg bg-[#4A6B5D] px-3 text-xs font-semibold text-white"
                >
                  Fertig
                </button>
              </div>
            </div>

            {(() => {
              const mobileCardTransform = resolveCardPrintTransform(localCardText);
              const mobileCardAppearance = resolveMemorialCardAppearance(
                localCardText,
                Boolean(activeProcessPhoto.aiInkPrintDataUrl),
              );
              return (
                <>
                  <div className="space-y-1.5 rounded-xl border border-[#ECE4D4] bg-[#FCFBF7] p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold text-[#3B3934]">
                        Abdruck &amp; Kartenfarbe
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleMobileCardTextChange({ cardBackground: 'white' })}
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                            mobileCardAppearance.effectiveBackground === 'white'
                              ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                              : 'border-[#DDD7CA] bg-white text-[#57534B]'
                          }`}
                        >
                          Weiß
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMobileCardTextChange({ cardBackground: 'ivory' })}
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                            mobileCardAppearance.effectiveBackground === 'ivory'
                              ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                              : 'border-[#DDD7CA] bg-white text-[#57534B]'
                          }`}
                        >
                          Elfenbein
                        </button>
                      </div>
                    </div>

                    {activeProcessPhoto.aiInkPrintDataUrl ? (
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            handleMobileCardTextChange({
                              printSource: 'ai-ink',
                              cardBackground: 'white',
                            })
                          }
                          className={`inline-flex items-center justify-center gap-1 rounded-lg border py-1 text-[11px] font-semibold ${
                            mobileCardAppearance.useAiInkPrint
                              ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                              : 'border-[#DDD7CA] bg-white text-[#57534B]'
                          }`}
                        >
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          <span>KI-Tintenabdruck</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleMobileCardTextChange({
                              printSource: 'vector',
                              cardBackground: 'auto',
                            })
                          }
                          className={`rounded-lg border py-1 text-[11px] font-semibold ${
                            !mobileCardAppearance.useAiInkPrint
                              ? 'border-[#4A6B5D] bg-[#EDF3F0] text-[#1F3A2E]'
                              : 'border-[#DDD7CA] bg-white text-[#57534B]'
                          }`}
                        >
                          Klassisch (Linien)
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={aiBusy}
                        onClick={() => void handleMobileGenerateAiInkForCard()}
                        className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#4A6B5D]/40 bg-[#EDF3F0] py-1.5 text-[11px] font-semibold text-[#1F3A2E] disabled:opacity-60"
                      >
                        {aiBusy ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>
                          {aiBusy
                            ? 'KI-Tintenabdruck wird erzeugt…'
                            : 'KI-Tintenabdruck für Karte erzeugen'}
                        </span>
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#ECE4D4] bg-[#FCFBF7] p-2.5">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-semibold text-[#3B3934]">
                      <span>Abdruck-Größe</span>
                      <button
                        type="button"
                        onClick={() =>
                          handleMobileCardTextChange({ printScale: DEFAULT_CARD_PRINT_SCALE })
                        }
                        className="tabular-nums text-[#4A6B5D]"
                      >
                        {mobileCardTransform.scalePercent} %
                      </button>
                    </div>
                    <input
                      type="range"
                      data-testid="mobile-card-print-scale-slider"
                      aria-label="Abdruck-Größe auf der Karte"
                      min={MIN_CARD_PRINT_SCALE}
                      max={MAX_CARD_PRINT_SCALE}
                      step={2}
                      value={mobileCardTransform.scalePercent}
                      onChange={(e) =>
                        handleMobileCardTextChange({ printScale: Number(e.target.value) })
                      }
                      className="h-1.5 w-full accent-[#4A6B5D]"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-semibold text-[#3B3934]">
                      <span>Drehen</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          aria-label="90 Grad nach links drehen"
                          onClick={() =>
                            handleMobileCardTextChange({
                              printRotationDeg: normalizeCardRotationDeg(
                                mobileCardTransform.rotationDeg - 90,
                              ),
                            })
                          }
                          className="rounded border border-[#DDD7CA] bg-white p-0.5 text-[#4D4A43]"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleMobileCardTextChange({
                              printRotationDeg: DEFAULT_CARD_PRINT_ROTATION,
                            })
                          }
                          className="min-w-[2.2rem] text-center tabular-nums text-[#4A6B5D]"
                        >
                          {mobileCardTransform.rotationDeg}°
                        </button>
                        <button
                          type="button"
                          aria-label="90 Grad nach rechts drehen"
                          onClick={() =>
                            handleMobileCardTextChange({
                              printRotationDeg: normalizeCardRotationDeg(
                                mobileCardTransform.rotationDeg + 90,
                              ),
                            })
                          }
                          className="rounded border border-[#DDD7CA] bg-white p-0.5 text-[#4D4A43]"
                        >
                          <RotateCw className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <input
                      type="range"
                      data-testid="mobile-card-print-rotation-slider"
                      aria-label="Abdruck auf der Karte drehen"
                      min={MIN_CARD_PRINT_ROTATION}
                      max={MAX_CARD_PRINT_ROTATION}
                      step={1}
                      value={mobileCardTransform.rotationDeg}
                      onChange={(e) =>
                        handleMobileCardTextChange({ printRotationDeg: Number(e.target.value) })
                      }
                      className="h-1.5 w-full accent-[#4A6B5D]"
                    />
                  </div>
                </div>
                </>
              );
            })()}

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-0.5">
                <span className="text-[10px] font-semibold text-[#5F5C55]">Kopfzeile oben</span>
                <input
                  type="text"
                  data-testid="mobile-card-text-topline"
                  value={localCardText.topLine ?? ''}
                  onChange={(e) => handleMobileCardTextChange({ topLine: e.target.value })}
                  placeholder="z. B. In stiller Trauer"
                  maxLength={60}
                  className="h-8 w-full rounded-lg border border-[#DDD7CA] bg-[#FAF8F4] px-2.5 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block space-y-0.5">
                <span className="text-[10px] font-semibold text-[#5F5C55]">Hauptzeile / Name</span>
                <input
                  type="text"
                  data-testid="mobile-card-text-title"
                  value={localCardText.title !== undefined ? localCardText.title : fullName}
                  onChange={(e) => handleMobileCardTextChange({ title: e.target.value })}
                  placeholder={fullName || 'Name'}
                  maxLength={70}
                  className="h-8 w-full rounded-lg border border-[#DDD7CA] bg-[#FAF8F4] px-2.5 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block space-y-0.5">
                <span className="text-[10px] font-semibold text-[#5F5C55]">Unterzeile (z. B. Daten)</span>
                <input
                  type="text"
                  data-testid="mobile-card-text-subtitle"
                  value={
                    localCardText.subtitle !== undefined
                      ? localCardText.subtitle
                      : DEFAULT_MEMORIAL_SUBTITLE
                  }
                  onChange={(e) => handleMobileCardTextChange({ subtitle: e.target.value })}
                  placeholder="* 12.04.1942  † 18.12.2026"
                  maxLength={80}
                  className="h-8 w-full rounded-lg border border-[#DDD7CA] bg-[#FAF8F4] px-2.5 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block space-y-0.5">
                <span className="text-[10px] font-semibold text-[#5F5C55]">2. Unterzeile / Spruch</span>
                <input
                  type="text"
                  data-testid="mobile-card-text-footer"
                  value={localCardText.footerLine ?? ''}
                  onChange={(e) => handleMobileCardTextChange({ footerLine: e.target.value })}
                  placeholder="z. B. Für immer im Herzen"
                  maxLength={120}
                  className="h-8 w-full rounded-lg border border-[#DDD7CA] bg-[#FAF8F4] px-2.5 text-xs text-[#23221F] focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
                />
              </label>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {MEMORIAL_CARD_SUBTITLE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    handleMobileCardTextChange({
                      subtitle: preset.subtitle,
                      ...(preset.footerLine !== undefined ? { footerLine: preset.footerLine } : {}),
                    })
                  }
                  className="shrink-0 rounded-lg border border-[#DDD7CA] bg-[#FAF8F4] px-2.5 py-1 text-[11px] font-medium text-[#3E3C37] active:bg-[#EDF3F0]"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {/* Large Internal USB Drive Picker Modal */}
      {selectedCase && (
        <UsbDrivePickerModal
          open={usbModalOpen}
          caseName={formatCardFullName(selectedCase)}
          targetFolderName={buildUsbFolderName(selectedCase, settings.usbFolderPrefix)}
          fileCount={chosenFinishedFiles.length}
          attachmentCount={defaultAttachments.length}
          drives={localCaps?.removableDrives ?? []}
          selectedDrivePath={selectedDrivePath}
          scanning={scanningDrives}
          writing={exportBusy === 'usb'}
          localBackendAvailable={Boolean(localCaps?.available)}
          fsSupported={isDirectoryPickerSupported()}
          onSelectDrive={setSelectedDrivePath}
          onRefreshDrives={() => void refreshMobileDrives()}
          onConfirmWrite={async (drivePath) => {
            setExportBusy('usb');
            try {
              const res = await writeHandoverToLocalBackendUsb({
                drivePath,
                caseItem: selectedCase,
                settings,
                selectedAttachments: defaultAttachments,
                selectedFileIds,
                includeOriginals,
              });
              if (res.ok) {
                setUsbModalOpen(false);
                setExportNotice(`${res.fileCount ?? 0} Dateien auf USB-Stick gespeichert.`);
                onMarkHandoverState({ usbSaved: true, completed: true });
              } else {
                setExportNotice(res.errorMessage || 'Schreiben auf USB-Stick fehlgeschlagen.');
              }
            } finally {
              setExportBusy(null);
            }
          }}
          onFallbackZip={() => {
            setUsbModalOpen(false);
            void runExportAction('zip');
          }}
          onManualBrowserFolder={async () => {
            setExportBusy('usb');
            try {
              const res = await writeHandoverToUsb({
                caseItem: selectedCase,
                settings,
                selectedAttachments: defaultAttachments,
                selectedFileIds,
                includeOriginals,
              });
              if (!res.cancelled && res.ok) {
                setUsbModalOpen(false);
                setExportNotice(`${res.fileCount ?? 0} Dateien im gewählten Ordner gespeichert.`);
                onMarkHandoverState({ usbSaved: true, completed: true });
              }
            } finally {
              setExportBusy(null);
            }
          }}
          onClose={() => setUsbModalOpen(false)}
        />
      )}
      <FusionProgressBar />
    </div>
  );
}
