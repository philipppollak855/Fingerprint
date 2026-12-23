import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Contrast,
  Loader2,
  RotateCcw,
  Sliders,
  Sparkles,
} from 'lucide-react';
import type {
  AdminSettings,
  CaseItem,
  FineTuneSettings,
  FingerprintPhoto,
  FingertipMaskRect,
  StyleTemplateId,
  ViewerMode,
} from '../types';
import { DEFAULT_FINE_TUNE, STYLE_TEMPLATES } from '../types';
import { formatCardFullName } from '../utils/caseLogic';
import { processFingerprintOutputs } from '../utils/imageProcessor';
import { requestAutomaticExtraction } from '../services/geminiService';
import { CompareSlider } from './CompareSlider';

interface StepProcessProps {
  caseItem: CaseItem;
  settings: AdminSettings;
  onUpdatePhoto: (photoId: string, updater: (photo: FingerprintPhoto) => FingerprintPhoto) => void;
  onBackToSelect: () => void;
  onApproveAndContinue: () => void;
}

function TemplateMiniPreview({ templateId }: { templateId: StyleTemplateId }) {
  if (templateId === 'classic-white') {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-[#DFD9CC] bg-white">
        <svg viewBox="0 0 40 48" className="h-8 w-7 text-[#1B1A18]" fill="none">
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
      <div className="checkerboard-bg flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-[#DFD9CC]">
        <svg viewBox="0 0 40 48" className="h-8 w-7 text-[#161615]" fill="none">
          <ellipse cx="20" cy="24" rx="13" ry="18" stroke="currentColor" strokeWidth="1.8" strokeDasharray="8 2.5" />
          <ellipse cx="20" cy="24" rx="9" ry="13" stroke="currentColor" strokeWidth="1.8" />
          <ellipse cx="20" cy="24" rx="5" ry="8" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      </div>
    );
  }
  return (
    <div className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-xl border border-[#C7AD7F] bg-[#FAF6EC] p-1">
      <div className="flex h-full w-full flex-col items-center justify-between rounded-md border border-[#C7AD7F]/60 py-1">
        <svg viewBox="0 0 40 48" className="h-6 w-5 text-[#2E2B26]" fill="none">
          <ellipse cx="20" cy="24" rx="12" ry="17" stroke="currentColor" strokeWidth="1.6" />
          <ellipse cx="20" cy="24" rx="7" ry="11" stroke="currentColor" strokeWidth="1.6" />
        </svg>
        <span className="h-[1.5px] w-5 rounded-full bg-[#A98650]" />
      </div>
    </div>
  );
}

export function StepProcess({
  caseItem,
  settings,
  onUpdatePhoto,
  onBackToSelect,
  onApproveAndContinue,
}: StepProcessProps) {
  const selectedPhotos = caseItem.photos.filter((p) => p.selectedForProcessing);
  const workingPhotos = selectedPhotos.length > 0 ? selectedPhotos : caseItem.photos.slice(0, 1);

  const [activePhotoId, setActivePhotoId] = useState<string>(workingPhotos[0]?.id ?? '');
  const activePhoto =
    workingPhotos.find((p) => p.id === activePhotoId) ?? workingPhotos[0];

  const [selectedTemplate, setSelectedTemplate] = useState<StyleTemplateId>(
    activePhoto?.templateId ?? 'classic-white',
  );
  const [viewerMode, setViewerMode] = useState<ViewerMode>('split');
  const [fineTuneOpen, setFineTuneOpen] = useState(false);
  const [isAiRunning, setIsAiRunning] = useState(false);
  const [isLocalRunning, setIsLocalRunning] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [redOverlayMap, setRedOverlayMap] = useState<Record<string, string>>({});
  const renderJobRef = useRef(0);

  // Sync active photo and template when switching cases
  useEffect(() => {
    if (!workingPhotos.some((p) => p.id === activePhotoId) && workingPhotos[0]) {
      setActivePhotoId(workingPhotos[0].id);
      setSelectedTemplate(workingPhotos[0].templateId ?? 'classic-white');
      setErrorBanner(null);
    }
  }, [caseItem.id, activePhotoId, workingPhotos]);

  const fullName = formatCardFullName(caseItem);

  const applyCanvasRendering = async (
    photo: FingerprintPhoto,
    templateId: StyleTemplateId,
    fineTune: FineTuneSettings,
    mode: 'ai' | 'local',
    fingertipMask?: FingertipMaskRect | null,
    aiQualityNote?: string,
  ) => {
    const jobId = ++renderJobRef.current;
    // ALWAYS extract 1:1 directly from the unmodified original photo!
    const bundle = await processFingerprintOutputs({
      sourceDataUrl: photo.originalDataUrl,
      templateId,
      fullName,
      fineTune,
      fingertipMask,
    });

    if (jobId !== renderJobRef.current) return;

    setRedOverlayMap((prev) => ({
      ...prev,
      [photo.id]: bundle.redOverlayDataUrl,
    }));

    onUpdatePhoto(photo.id, (current) => ({
      ...current,
      processedBaseDataUrl: photo.originalDataUrl,
      processedMode: mode,
      fingertipMask: bundle.usedMask,
      aiQualityNote: aiQualityNote !== undefined ? aiQualityNote : current.aiQualityNote,
      templateId,
      fineTune,
      finalPreviewDataUrl: bundle.finalPreviewDataUrl,
      exportJpgDataUrl: bundle.exportJpgDataUrl,
      exportTransparentPngDataUrl: bundle.exportTransparentPngDataUrl,
      exportCardPngDataUrl: bundle.exportCardPngDataUrl,
    }));
  };

  // Ensure red overlay exists if a photo was loaded from storage already processed
  useEffect(() => {
    if (!activePhoto || !activePhoto.finalPreviewDataUrl || redOverlayMap[activePhoto.id]) {
      return;
    }
    processFingerprintOutputs({
      sourceDataUrl: activePhoto.originalDataUrl,
      templateId: activePhoto.templateId ?? selectedTemplate,
      fullName,
      fineTune: activePhoto.fineTune,
      fingertipMask: activePhoto.fingertipMask,
    })
      .then((bundle) => {
        setRedOverlayMap((prev) => ({
          ...prev,
          [activePhoto.id]: bundle.redOverlayDataUrl,
        }));
      })
      .catch(() => {
        // ignore background preview hydration error
      });
  }, [activePhoto, fullName, redOverlayMap, selectedTemplate]);

  if (!activePhoto) {
    return null;
  }

  async function handleRunAiExtraction() {
    setErrorBanner(null);
    setIsAiRunning(true);
    try {
      const instruction = settings.templateInstructions[selectedTemplate];
      const result = await requestAutomaticExtraction({
        imageDataUrl: activePhoto.originalDataUrl,
        templateId: selectedTemplate,
        customInstruction: instruction,
      });

      if (!result.ok || !result.fingertipMask) {
        setErrorBanner(
          result.message ||
            'Die automatische Finger-Erkennung ist gerade nicht verfügbar. Nutzen Sie direkt den „Direkt-Kontrast-Modus (ohne KI)“.',
        );
        return;
      }

      const nextFineTune: FineTuneSettings = {
        contrast: result.recommendedContrast ?? activePhoto.fineTune.contrast,
        brightness: result.recommendedBrightness ?? activePhoto.fineTune.brightness,
        edgeSoftness: activePhoto.fineTune.edgeSoftness,
      };

      await applyCanvasRendering(
        activePhoto,
        selectedTemplate,
        nextFineTune,
        'ai',
        result.fingertipMask,
        result.qualityNote,
      );
    } finally {
      setIsAiRunning(false);
    }
  }

  async function handleRunLocalDirectMode(overrideTemplate?: StyleTemplateId) {
    const targetTemplate = overrideTemplate ?? selectedTemplate;
    setErrorBanner(null);
    setIsLocalRunning(true);
    try {
      await applyCanvasRendering(
        activePhoto,
        targetTemplate,
        activePhoto.fineTune,
        'local',
        null,
        '',
      );
    } catch {
      setErrorBanner('Das Bild konnte lokal nicht verarbeitet werden. Bitte prüfen Sie die Datei.');
    } finally {
      setIsLocalRunning(false);
    }
  }

  async function handleTemplateSelect(templateId: StyleTemplateId) {
    setSelectedTemplate(templateId);
    // If photo already has a processed output, immediately re-render in the newly chosen style
    if (activePhoto.finalPreviewDataUrl) {
      const mode = activePhoto.processedMode || 'local';
      await applyCanvasRendering(
        activePhoto,
        templateId,
        activePhoto.fineTune,
        mode,
        activePhoto.fingertipMask,
      );
    }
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
      nextTune,
      mode,
      activePhoto.fingertipMask,
    );
  }

  const hasProcessedAny = workingPhotos.some((p) => Boolean(p.finalPreviewDataUrl));
  const hasCurrentProcessed = Boolean(activePhoto.finalPreviewDataUrl);
  const currentRedOverlay = redOverlayMap[activePhoto.id] || activePhoto.exportTransparentPngDataUrl || '';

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

        {/* Multi-photo switcher if more than 1 selected */}
        {workingPhotos.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-[#EFEBE2] p-1">
            {workingPhotos.map((photo) => {
              const isCurrent = photo.id === activePhoto.id;
              return (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => {
                    setActivePhotoId(photo.id);
                    setSelectedTemplate(photo.templateId ?? selectedTemplate);
                    setErrorBanner(null);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all whitespace-nowrap ${
                    isCurrent
                      ? 'bg-white text-[#23221F] shadow-xs'
                      : 'text-[#5F5C55] hover:text-[#23221F]'
                  }`}
                >
                  {photo.finalPreviewDataUrl && (
                    <Check className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                  )}
                  <span>{photo.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Main 2-column workspace */}
      <div className="grid grid-cols-1 items-start gap-7 xl:grid-cols-[390px_1fr]">
        {/* Left column: Template tiles + Extraction triggers + Fine-tuning */}
        <div className="space-y-5">
          {/* Style Template Selection */}
          <div className="rounded-2xl border border-[#E5E0D5] bg-white p-5">
            <h3 className="text-sm font-semibold text-[#23221F]">Stil-Vorlage wählen</h3>
            <p className="mt-0.5 text-xs text-[#78746B]">
              Ein Klick genügt – alle Einstellungen sind fest für Sie hinterlegt.
            </p>

            <div className="mt-4 space-y-2.5" role="radiogroup" aria-label="Stil-Vorlage">
              {STYLE_TEMPLATES.map((tpl) => {
                const active = selectedTemplate === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => handleTemplateSelect(tpl.id)}
                    className={`flex w-full items-start gap-3.5 rounded-xl border p-3.5 text-left transition-all focus-visible:outline-2 focus-visible:outline-[#4A6B5D] ${
                      active
                        ? 'border-[#4A6B5D] bg-[#F4F8F6] ring-1 ring-[#4A6B5D]/30'
                        : 'border-[#E7E2D8] bg-[#FCFBF9] hover:border-[#CFC8B9]'
                    }`}
                  >
                    <TemplateMiniPreview templateId={tpl.id} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-[#23221F]">{tpl.title}</span>
                        {active && (
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#4A6B5D] text-white">
                            <Check className="h-3 w-3 stroke-[2.5]" aria-hidden="true" />
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs leading-relaxed text-[#5F5C55]">
                        {tpl.subtitle}
                      </p>
                      <p className="mt-1 text-[11px] text-[#888379]">{tpl.outputHint}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Processing Action Card */}
          <div className="rounded-2xl border border-[#E5E0D5] bg-white p-5 space-y-3">
            <button
              type="button"
              disabled={isAiRunning || isLocalRunning}
              onClick={handleRunAiExtraction}
              className="flex w-full items-center justify-center gap-2.5 rounded-xl bg-[#4A6B5D] px-5 py-3.5 text-[15px] font-medium text-white shadow-xs transition-all hover:bg-[#3B574B] disabled:cursor-wait disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D]"
            >
              {isAiRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Wird automatisch freigestellt…</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Jetzt automatisch freistellen</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={isAiRunning || isLocalRunning}
              onClick={() => handleRunLocalDirectMode()}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#D9D2C4] bg-[#FAF8F4] px-4 py-2.5 text-sm font-medium text-[#2F2D29] transition-colors hover:bg-[#F0ECE3] disabled:opacity-60"
            >
              {isLocalRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Direkt-Kontrast wird berechnet…</span>
                </>
              ) : (
                <>
                  <Contrast className="h-4 w-4 shrink-0 text-[#5F5C55]" aria-hidden="true" />
                  <span>Direkt-Kontrast-Modus (ohne KI)</span>
                </>
              )}
            </button>

            <p className="text-xs leading-relaxed text-[#78746B]">
              Bei sehr klaren Aufnahmen oder ohne Internetverbindung liefert der Direkt-Kontrast-Modus
              sofort ein 1:1 originalgetreues Ergebnis direkt auf diesem Computer.
            </p>

            {/* Clear, calm German error message with instant 1-click fallback */}
            {errorBanner && (
              <div
                role="alert"
                className="rounded-xl border border-[#E6C7BA] bg-[#FDF6F2] p-3.5 text-xs leading-relaxed text-[#7C3A24]"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
                  <div className="space-y-2">
                    <p>{errorBanner}</p>
                    <button
                      type="button"
                      onClick={() => handleRunLocalDirectMode()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#23221F] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#3A3833]"
                    >
                      <Contrast className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Jetzt im Direkt-Kontrast-Modus ausführen</span>
                    </button>
                  </div>
                </div>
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

                <button
                  type="button"
                  onClick={() => handleFineTuneChange({ ...DEFAULT_FINE_TUNE })}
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
            {hasCurrentProcessed && (
              <span className="rounded-md border border-[#CFE0D7] bg-[#EDF3F0] px-2.5 py-1 text-xs font-medium text-[#2E5040]">
                {activePhoto.processedMode === 'ai'
                  ? 'Automatisch freigestellt'
                  : 'Im Direkt-Kontrast freigestellt'}
              </span>
            )}
          </div>

          {hasCurrentProcessed && activePhoto.finalPreviewDataUrl ? (
            <div className="space-y-3">
              {activePhoto.aiQualityNote && (
                <p className="rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] px-3.5 py-2 text-xs text-[#4F4C46]">
                  {activePhoto.aiQualityNote}
                </p>
              )}
              <CompareSlider
                originalDataUrl={activePhoto.originalDataUrl}
                resultDataUrl={activePhoto.finalPreviewDataUrl}
                splitResultDataUrl={
                  selectedTemplate === 'memorial-card'
                    ? activePhoto.exportJpgDataUrl || activePhoto.finalPreviewDataUrl
                    : activePhoto.finalPreviewDataUrl
                }
                redOverlayDataUrl={currentRedOverlay}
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
          {!hasProcessedAny && (
            <span className="text-xs text-[#78746B]">
              Bitte stellen Sie mindestens einen Abdruck frei, bevor Sie fortfahren.
            </span>
          )}
          <button
            type="button"
            disabled={!hasProcessedAny}
            onClick={onApproveAndContinue}
            className="inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#4A6B5D] px-6 py-3 text-[15px] font-medium text-white shadow-xs transition-all hover:bg-[#3B574B] disabled:cursor-not-allowed disabled:bg-[#C6C2B8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D] whitespace-nowrap"
          >
            <span>Abdruck übernehmen & zur Übergabe</span>
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
