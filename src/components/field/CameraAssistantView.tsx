import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import {
  ArrowLeft,
  Camera,
  Check,
  Contrast,
  Flashlight,
  FlashlightOff,
  ImagePlus,
  Layers,
  RotateCw,
  Settings2,
  SkipForward,
  SwitchCamera,
  X,
} from 'lucide-react';
import type { SeriesRole, SeriesSensorMode, TriggerSensitivity } from '../../field/types';
import {
  analyzeOvalFrame,
  type CaptureQualityLevel,
  type LiveRingState,
} from '../../field/qualityAnalyzer';
import {
  createContrastPreviewDataUrl,
  renderLiveLineOverlay,
  SimulatedFingerprintCamera,
  type DemoCameraCondition,
} from '../../field/cameraProcessor';
import {
  pickRearCameraLenses,
  selectInitialRearLens,
  type RearLensOption,
} from '../../field/lensSelector';
import {
  evaluateFrozenShot,
  measureNativeFocusSharpness,
  updateHoldTimer,
} from '../../field/freezeVerify';
import {
  loadPreferredStillnessLevel,
  savePreferredStillnessLevel,
  STILLNESS_CONFIG,
  type StillnessLevel,
} from '../../field/stillnessLevel';
import {
  AUTO_ZOOM_DEFAULT_MAX,
  AUTO_ZOOM_DEFAULT_MIN,
  createInitialAutoZoomState,
  evaluateAutoZoom,
  formatZoomLabel,
  getInitialAutoZoom,
  MANUAL_ZOOM_STEPS,
  type AutoZoomTrackerState,
} from '../../field/autoZoomLogic';
import {
  computeExposureCompensationTarget,
  computeNextAdaptiveEv,
  pickSharpestSingleFrame,
} from '../../field/multiFrameStack';
import {
  evaluatePostFreezeHardCase,
  shouldOfferSeriesDuringLive,
  shouldRunTorchStep,
  type LiveBlockerReason,
} from '../../field/hardCasePolicy';
import {
  evaluateTargetAngle,
  type TargetAngleEvaluation,
} from '../../field/orientationGuide';
import {
  canSeriesAutoTrigger,
  createInitialSeriesWorkflowState,
  getActiveSeriesRole,
  getSeriesStepNumber,
  isSeriesActivePhase,
  reduceSeriesWorkflow,
  type SeriesWorkflowEvent,
  type SeriesWorkflowState,
} from '../../field/seriesWorkflow';
import {
  buildFallbackEllipseContour,
  evaluateRelativeViewChange,
  evaluateSeriesFrameMatch,
  extractSeriesReferenceGeometry,
  resolveSeriesGuidanceLine,
  SERIES_REJECT_FEEDBACK,
  SERIES_SCALE_MAX,
  SERIES_SCALE_MIN,
  verifySeriesShotCompatibility,
  type RelativeViewChangeResult,
  type SeriesFrameMatchResult,
  type SeriesReferenceGeometry,
} from '../../field/seriesMatchGuard';
import {
  buildInitialGlareGrid,
  evaluateLiveCoverageGain,
  type InitialGlareGrid,
  type LiveCoverageGain,
} from '../../field/coverageTracker';
import {
  extractSeriesFrameOutline,
  mapOutlineToViewport,
  type SeriesFrameOutline,
} from '../../field/seriesOutline';
import { useRelativeOrientation } from '../../hooks/useRelativeOrientation';
import type { ForensicDiagnostics, RidgeChannelMode } from '../../utils/fingerprintExtractor';
import type { FingerprintPattern } from '../../utils/fingerprintGenerator';

export interface RawCapturedShot {
  originalDataUrl: string;
  contrastPreviewDataUrl: string;
  confidenceOverlayDataUrl?: string;
  qualityScore: number;
  qualityLabel: string;
  qualityLevel?: CaptureQualityLevel;
  highlightClippingDetected?: boolean;
  diagnostics?: ForensicDiagnostics;
  stackedFramesCount?: number;
  captureSource?: 'skin' | 'inkpad';
  selectedChannelMode?: RidgeChannelMode;
  width: number;
  height: number;
  captureGroupId?: string;
  seriesRole?: SeriesRole;
  seriesIndex?: number;
  angleDeltaDeg?: number;
  torchUsed?: boolean;
  isHardCaseSeries?: boolean;
  sensorMode?: SeriesSensorMode;
  seriesNotice?: string;
  combinedReadableEstimatePercent?: number;
  remainingGlarePercent?: number;
}

interface CameraAssistantViewProps {
  personDisplayName: string;
  existingCaptureCount: number;
  sensitivity: TriggerSensitivity;
  seniorSkinMode?: boolean;
  onToggleSeniorSkinMode?: (enabled: boolean) => void;
  onCancel: () => void;
  onCaptured: (shot: RawCapturedShot) => void;
  onSeriesCaptured?: (series: RawCapturedShot[]) => void;
}

const LINE_MODE_INTERVAL_MS = 42; // ~24 FPS keeps mobile GPU & CPU smooth with near-zero latency
const AE_SETTLING_COOLDOWN_MS = 1600; // Wait >=1.5s after any EV change for Android AE loop to settle
/** Minimum time to place the finger after arming a manual series before auto-capture */
const SERIES_ARM_DELAY_MS = 1500;
const DEMO_PATTERNS: FingerprintPattern[] = ['whorl', 'loop-right', 'loop-left', 'arch'];
const PREFERRED_LENS_STORAGE_KEY = 'abdruckmobil_preferred_lens_v1';

/** Traces the shot within the preview's aspect ratio (a high-res still may show more than the video). */
function outlineFromSnapshot(
  source: HTMLCanvasElement,
  previewAspect: number,
): SeriesFrameOutline | null {
  const cropW = Math.min(source.width, source.height * previewAspect);
  const cropH = Math.min(source.height, source.width / previewAspect);
  const scale = Math.min(1, 480 / Math.max(cropW, cropH));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(cropW * scale);
  canvas.height = Math.round(cropH * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(
    source,
    (source.width - cropW) / 2,
    (source.height - cropH) / 2,
    cropW,
    cropH,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return extractSeriesFrameOutline(data, canvas.width, canvas.height);
}

async function captureHighResStillViaImageCapture(
  track: MediaStreamTrack | undefined,
  digitalZoom: number,
  timeoutMs = 950,
): Promise<{ canvas: HTMLCanvasElement; width: number; height: number } | null> {
  if (!track || track.readyState !== 'live') return null;
  const ImageCaptureCtor = (
    window as unknown as {
      ImageCapture?: new (t: MediaStreamTrack) => { takePhoto?: () => Promise<Blob> };
    }
  ).ImageCapture;
  if (typeof ImageCaptureCtor !== 'function') return null;

  try {
    const ic = new ImageCaptureCtor(track);
    if (typeof ic.takePhoto !== 'function') return null;
    const blob = await Promise.race<Blob | null>([
      ic.takePhoto(),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!blob || blob.size < 2048) return null;

    let bmp: ImageBitmap | null = null;
    try {
      if (typeof createImageBitmap === 'function') {
        bmp = await createImageBitmap(blob);
      }
    } catch {
      bmp = null;
    }

    if (bmp) {
      try {
        const vw = bmp.width;
        const vh = bmp.height;
        if (vw < 320 || vh < 320) return null;
        const z = Math.max(1, digitalZoom);
        const cropW = Math.round(vw / z);
        const cropH = Math.round(vh / z);
        const sx = Math.round((vw - cropW) / 2);
        const sy = Math.round((vh - cropH) / 2);
        // Cap extreme 12MP+ stills gently at 2400px longest edge to keep local/sync memory fast while preserving full ridge detail
        const maxEdge = 2400;
        const scale = Math.min(1, maxEdge / Math.max(cropW, cropH));
        const outW = Math.max(320, Math.round(cropW * scale));
        const outH = Math.max(320, Math.round(cropH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(bmp, sx, sy, cropW, cropH, 0, 0, outW, outH);
        return { canvas, width: outW, height: outH };
      } finally {
        bmp.close();
      }
    }
  } catch {
    // Graceful fallback to full-resolution video frame
  }
  return null;
}

export function CameraAssistantView({
  personDisplayName,
  existingCaptureCount,
  sensitivity,
  seniorSkinMode = false,
  onToggleSeniorSkinMode,
  onCancel,
  onCaptured,
  onSeriesCaptured,
}: CameraAssistantViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement>(null);
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const simCamRef = useRef<SimulatedFingerprintCamera | null>(null);
  const hardwareZoomActiveRef = useRef(false);

  const [cameraMode, setCameraMode] = useState<'initializing' | 'live' | 'simulated'>('initializing');
  // Torch always starts strictly OFF (never persisted across sessions/cases via sessionStorage)
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [seniorMode, setSeniorMode] = useState<boolean>(seniorSkinMode);
  const [evSupported, setEvSupported] = useState(false);
  const [userEvOffset, setUserEvOffset] = useState<number | null>(null);
  const [adaptiveEvOffset, setAdaptiveEvOffset] = useState<number | null>(null);
  const [appliedEvValue, setAppliedEvValue] = useState<number | null>(null);
  const [autoZoomEnabled, setAutoZoomEnabled] = useState(true);
  const [manualZoomIndex, setManualZoomIndex] = useState<number>(2);
  const [currentZoom, setCurrentZoom] = useState<number>(1.8); // Smart starting zoom for shadow-free framing
  const [hardwareZoomActive, setHardwareZoomActive] = useState(false);
  const [rearLenses, setRearLenses] = useState<RearLensOption[]>([]);
  const [activeLensId, setActiveLensId] = useState<string>('');
  const [lineMode, setLineMode] = useState(false);
  const [lineContrast, setLineContrast] = useState(65);
  const [autoTriggerEnabled, setAutoTriggerEnabled] = useState(true);
  const [settingsSheetOpen, setSettingsSheetOpen] = useState(false);
  const settingsSheetOpenRef = useRef(false);
  settingsSheetOpenRef.current = settingsSheetOpen;
  const [stillnessLevel, setStillnessLevel] = useState<StillnessLevel>(() =>
    loadPreferredStillnessLevel(),
  );
  const [demoCondition, setDemoCondition] = useState<DemoCameraCondition>('optimal');

  const [ringState, setRingState] = useState<LiveRingState>('red');
  const [guidanceText, setGuidanceText] = useState('Finger mittig in das Oval halten');
  const [steadyOk, setSteadyOk] = useState(false);
  const steadyOkRef = useRef(false);
  steadyOkRef.current = steadyOk;
  const [holdProgress, setHoldProgress] = useState(0); // 0..1
  const [flashActive, setFlashActive] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [frozenFrameDataUrl, setFrozenFrameDataUrl] = useState<string | null>(null);
  const [freezeStatus, setFreezeStatus] = useState<'live' | 'verifying' | 'accepted' | 'refocusing'>('live');
  const [freezeMessage, setFreezeMessage] = useState<string>('');
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 390,
    h: typeof window !== 'undefined' ? window.innerHeight : 844,
  }));

  // Guided hard-case multi-angle / optional LED series state
  const [seriesState, setSeriesState] = useState<SeriesWorkflowState<RawCapturedShot>>(() =>
    createInitialSeriesWorkflowState<RawCapturedShot>(),
  );
  const [gapClosedToast, setGapClosedToast] = useState(false);
  const [baseSeriesGeo, setBaseSeriesGeo] = useState<SeriesReferenceGeometry | null>(null);
  const [liveSeriesGeo, setLiveSeriesGeo] = useState<SeriesReferenceGeometry | null>(null);
  const [liveSeriesMatch, setLiveSeriesMatch] = useState<SeriesFrameMatchResult | null>(null);
  const [liveViewChange, setLiveViewChange] = useState<RelativeViewChangeResult | null>(null);
  const [smoothedScaleRatio, setSmoothedScaleRatio] = useState<number>(1);

  const seriesActiveForSensor = isSeriesActivePhase(seriesState.phase);
  const orientation = useRelativeOrientation(seriesActiveForSensor);

  const seriesStateRef = useRef<SeriesWorkflowState<RawCapturedShot>>(seriesState);
  seriesStateRef.current = seriesState;
  const glareGridRef = useRef<InitialGlareGrid | null>(null);
  const latestCoverageRef = useRef<LiveCoverageGain | null>(null);
  const baseSeriesGeoRef = useRef<SeriesReferenceGeometry | null>(null);
  const smoothedScaleRef = useRef<number>(1);
  const liveViewChangeRef = useRef<RelativeViewChangeResult | null>(null);
  const baseEvalSnapRef = useRef<{
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    medianLagPx: number;
  } | null>(null);
  const seriesStepEnteredAtRef = useRef<number>(0);
  const steadyNonGreenSinceRef = useRef<number | null>(null);
  const pendingManualSeriesRef = useRef<boolean>(false);
  const seriesArmedAtRef = useRef<number>(0);
  const [seriesArmed, setSeriesArmed] = useState(false);
  const [baseOutline, setBaseOutline] = useState<(SeriesFrameOutline & { zoom: number }) | null>(
    null,
  );
  const seriesEmittedRef = useRef<boolean>(false);
  const gapClosedTimerRef = useRef<number | null>(null);
  const orientationRef = useRef(orientation);
  orientationRef.current = orientation;

  const dispatchSeries = useCallback(
    (event: SeriesWorkflowEvent<RawCapturedShot>): SeriesWorkflowState<RawCapturedShot> => {
      const next = reduceSeriesWorkflow(seriesStateRef.current, event);
      const prevPhase = seriesStateRef.current.phase;
      seriesStateRef.current = next;
      if (next.phase !== prevPhase) {
        seriesStepEnteredAtRef.current =
          typeof performance !== 'undefined' ? performance.now() : Date.now();
        greenSinceRef.current = null;
        lastGreenAtRef.current = null;
        setHoldProgress(0);
      }
      setSeriesState(next);
      return next;
    },
    [],
  );

  // Sync orientation sensor fallback ('manual_visual') into workflow state
  useEffect(() => {
    if (!seriesActiveForSensor) return;
    if (orientation.sensorMode !== seriesStateRef.current.sensorMode) {
      dispatchSeries({ type: 'SET_SENSOR_MODE', sensorMode: orientation.sensorMode });
    }
  }, [seriesActiveForSensor, orientation.sensorMode, dispatchSeries]);

  // Keep physical torch strictly aligned with series phase:
  // ALWAYS OFF on single_idle, series_offer, tilt_left, tilt_right, series_torch_confirm;
  // ON only inside series_torch_rot90 (or if user explicitly taps Licht within the current step).
  useEffect(() => {
    if (seriesState.phase === 'series_torch_rot90') {
      setTorchOn(true);
    } else if (
      seriesState.phase === 'series_offer' ||
      seriesState.phase === 'series_tilt_left' ||
      seriesState.phase === 'series_tilt_right' ||
      seriesState.phase === 'series_torch_confirm' ||
      seriesState.phase === 'series_extra' ||
      seriesState.phase === 'series_complete'
    ) {
      setTorchOn(false);
    }
  }, [seriesState.phase]);

  const handleToggleTorch = useCallback(() => {
    setTorchOn((prev) => !prev);
  }, []);

  // Always switch off torch if the page is hidden / backgrounded
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && torchRef.current) {
        setTorchOn(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (gapClosedTimerRef.current !== null) {
        window.clearTimeout(gapClosedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setSeniorMode(seniorSkinMode);
  }, [seniorSkinMode]);

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Refs synced for the RAF/analysis loop without tearing down the camera
  const prevLumaRef = useRef<Float32Array | null>(null);
  const greenSinceRef = useRef<number | null>(null);
  const lastGreenAtRef = useRef<number | null>(null);
  const latestScoreRef = useRef({ score: 85, label: 'Sehr klare Linien erkannt' });
  const capturingRef = useRef(false);
  const lineModeRef = useRef(lineMode);
  const lineContrastRef = useRef(lineContrast);
  const zoomRef = useRef<number>(currentZoom);
  const autoZoomEnabledRef = useRef<boolean>(autoZoomEnabled);
  const zoomBoundsRef = useRef({ min: AUTO_ZOOM_DEFAULT_MIN, max: AUTO_ZOOM_DEFAULT_MAX });
  const autoZoomStateRef = useRef<AutoZoomTrackerState>(createInitialAutoZoomState());
  const torchRef = useRef(torchOn);
  const torchSupportedRef = useRef(torchSupported);
  const seniorModeRef = useRef(seniorMode);
  const userEvOffsetRef = useRef<number | null>(userEvOffset);
  const adaptiveEvOffsetRef = useRef<number | null>(adaptiveEvOffset);
  const appliedEvValueRef = useRef<number | null>(appliedEvValue);
  const evCapRef = useRef<{
    min?: number;
    max?: number;
    step?: number;
    exposureModes?: string[];
  } | null>(null);
  const glareSinceRef = useRef<number | null>(null);
  const lastEvChangeAtRef = useRef<number>(0);
  const autoTriggerRef = useRef(autoTriggerEnabled);
  const stillnessLevelRef = useRef<StillnessLevel>(stillnessLevel);
  const sensitivityRef = useRef(sensitivity);
  const demoConditionRef = useRef(demoCondition);
  const onCapturedRef = useRef(onCaptured);
  const onSeriesCapturedRef = useRef(onSeriesCaptured);

  lineModeRef.current = lineMode;
  lineContrastRef.current = lineContrast;
  zoomRef.current = currentZoom;
  autoZoomEnabledRef.current = autoZoomEnabled;
  torchRef.current = torchOn;
  torchSupportedRef.current = torchSupported;
  seniorModeRef.current = seniorMode;
  userEvOffsetRef.current = userEvOffset;
  adaptiveEvOffsetRef.current = adaptiveEvOffset;
  appliedEvValueRef.current = appliedEvValue;
  autoTriggerRef.current = autoTriggerEnabled;
  stillnessLevelRef.current = stillnessLevel;
  sensitivityRef.current = sensitivity;
  demoConditionRef.current = demoCondition;
  onCapturedRef.current = onCaptured;
  onSeriesCapturedRef.current = onSeriesCaptured;

  const activeStillnessConfig = STILLNESS_CONFIG[stillnessLevel];

  const emitCompletedSeries = useCallback(
    (finalState: SeriesWorkflowState<RawCapturedShot>) => {
      if (seriesEmittedRef.current) return;
      if (finalState.shots.length === 0) return;
      seriesEmittedRef.current = true;
      // Always switch off torch cleanly once series finishes
      setTorchOn(false);

      if (finalState.previousAutoZoomEnabled !== null) {
        autoZoomEnabledRef.current = finalState.previousAutoZoomEnabled;
        setAutoZoomEnabled(finalState.previousAutoZoomEnabled);
      }

      const cov = latestCoverageRef.current;
      const isMulti = finalState.shots.length >= 2 && Boolean(finalState.captureGroupId);
      const enriched: RawCapturedShot[] = finalState.shots.map((entry, idx) => ({
        ...entry.shot,
        captureGroupId: isMulti ? finalState.captureGroupId ?? undefined : undefined,
        seriesRole: isMulti ? entry.seriesRole : undefined,
        seriesIndex: isMulti ? idx : undefined,
        angleDeltaDeg: isMulti ? entry.angleDeltaDeg : undefined,
        torchUsed: isMulti ? entry.torchUsed : entry.shot.torchUsed,
        isHardCaseSeries: isMulti ? true : undefined,
        sensorMode: isMulti ? entry.sensorMode : undefined,
        seriesNotice: idx === 0 && finalState.notice ? finalState.notice : undefined,
        combinedReadableEstimatePercent: cov?.combinedReadableEstimatePercent,
        remainingGlarePercent: cov?.remainingGlarePercent,
      }));

      if (isMulti && onSeriesCapturedRef.current) {
        onSeriesCapturedRef.current(enriched);
      } else {
        onCapturedRef.current(enriched[0]);
      }
    },
    [],
  );

  const resetAdaptiveEv = useCallback(() => {
    adaptiveEvOffsetRef.current = null;
    glareSinceRef.current = null;
    lastEvChangeAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
    setAdaptiveEvOffset(null);
  }, []);

  const handleToggleSeniorMode = useCallback(() => {
    const next = !seniorModeRef.current;
    seniorModeRef.current = next;
    setSeniorMode(next);
    if (next) {
      // Entering Senior mode strictly turns frontal LED flash OFF to prevent glare
      setTorchOn(false);
    }
    userEvOffsetRef.current = null;
    setUserEvOffset(null);
    resetAdaptiveEv();
    onToggleSeniorSkinMode?.(next);
    greenSinceRef.current = null;
    lastGreenAtRef.current = null;
    setHoldProgress(0);
  }, [onToggleSeniorSkinMode, resetAdaptiveEv]);

  const handleCycleEvOffset = useCallback(() => {
    const steps: Array<number | null> = [0, -0.7, -1.0, -1.5];
    const currentEffective = userEvOffset ?? adaptiveEvOffset ?? (seniorMode ? -0.7 : 0);
    const idx = steps.findIndex((s) => s !== null && Math.abs(s - currentEffective) < 0.15);
    const next = steps[(idx + 1) % steps.length] ?? 0;
    userEvOffsetRef.current = next;
    adaptiveEvOffsetRef.current = null;
    glareSinceRef.current = null;
    setUserEvOffset(next);
    setAdaptiveEvOffset(null);
  }, [userEvOffset, adaptiveEvOffset, seniorMode]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    SystemBars.setStyle({ style: SystemBarsStyle.Dark }).catch(() => {});
    return () => {
      SystemBars.setStyle({ style: SystemBarsStyle.Light }).catch(() => {});
    };
  }, []);

  const handleSelectStillnessLevel = useCallback((next: StillnessLevel) => {
    setStillnessLevel(next);
    savePreferredStillnessLevel(next);
    greenSinceRef.current = null;
    lastGreenAtRef.current = null;
    setHoldProgress(0);
  }, []);

  const pulseAutofocus = useCallback(() => {
    if (!streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return;
    const caps = track.getCapabilities() as Record<string, unknown>;
    const modes = Array.isArray(caps.focusMode) ? (caps.focusMode as string[]) : [];
    // Keep focusMode isolated from torch so Android WebView devices that reject torch never cancel AF
    if (modes.includes('single-shot')) {
      track
        .applyConstraints({
          advanced: [{ focusMode: 'single-shot' } as MediaTrackConstraintSet],
        })
        .then(() => {
          if (modes.includes('continuous')) {
            setTimeout(() => {
              track
                .applyConstraints({
                  advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
                })
                .catch(() => {});
            }, 380);
          }
        })
        .catch(() => {});
    }
  }, []);

  /**
   * Freeze-and-Verify capture:
   * 1. Immediately grabs & freezes the live still frame on screen ("Bild wird geprüft…").
   * 2. Evaluates true papillary ridge sharpness on the exact frozen high-res still image.
   * 3. If sharp -> brief green confirmation -> proceeds to Review.
   * 4. If slightly blurred by hand movement -> brief refocus notice, fires autofocus, and smoothly resumes live camera.
   */
  const armSeries = () => {
    pendingManualSeriesRef.current = true;
    seriesArmedAtRef.current = performance.now();
    greenSinceRef.current = null;
    lastGreenAtRef.current = null;
    steadyNonGreenSinceRef.current = null;
    setHoldProgress(0);
    setSeriesArmed(true);
  };

  const disarmSeries = () => {
    pendingManualSeriesRef.current = false;
    setSeriesArmed(false);
  };

  const triggerCapture = useCallback(
    async (manualTrigger = false) => {
      if (capturingRef.current) return;
      capturingRef.current = true;
      setCapturing(true);
      setFreezeStatus('verifying');
      setFreezeMessage('Bild wird geprüft…');

      try {
        let originalDataUrl = '';
        let width = 900;
        let height = 1160;
        let snapshotCanvas: HTMLCanvasElement | null = null;
        let stackedFramesCount = 1;

        const video = videoRef.current;
        if (cameraMode === 'live' && video && video.videoWidth > 0 && video.videoHeight > 0) {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const digitalZoom = hardwareZoomActiveRef.current ? 1 : zoomRef.current;
          const cropW = Math.round(vw / digitalZoom);
          const cropH = Math.round(vh / digitalZoom);
          const sx = Math.round((vw - cropW) / 2);
          const sy = Math.round((vh - cropH) / 2);
          const activeTrack = streamRef.current?.getVideoTracks()?.[0];

          // 1. Prefer genuine high-resolution single still via ImageCapture.takePhoto() (no burst ghosting, no 960px downscale)
          const highResStill = await captureHighResStillViaImageCapture(activeTrack, digitalZoom);
          if (highResStill) {
            snapshotCanvas = highResStill.canvas;
            originalDataUrl = highResStill.canvas.toDataURL('image/jpeg', 0.95);
            width = highResStill.width;
            height = highResStill.height;
            stackedFramesCount = 1;
          } else {
            // 2. Crisp full-stream-resolution single frame (in steady non-series Senior mode, pick the sharpest of 2 rapid frames without blending)
            const curPhase = seriesStateRef.current.phase;
            const inGuidedTiltOrRot =
              curPhase === 'series_tilt_left' ||
              curPhase === 'series_tilt_right' ||
              curPhase === 'series_torch_rot90' ||
              curPhase === 'series_extra';

            const fullCanvas = document.createElement('canvas');
            fullCanvas.width = cropW;
            fullCanvas.height = cropH;
            const fctx = fullCanvas.getContext('2d', { willReadFrequently: true })!;

            if (seniorModeRef.current && !inGuidedTiltOrRot && steadyOkRef.current) {
              const candidates: Uint8ClampedArray[] = [];
              for (let i = 0; i < 2; i++) {
                fctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, cropW, cropH);
                candidates.push(new Uint8ClampedArray(fctx.getImageData(0, 0, cropW, cropH).data));
                if (i === 0) {
                  await new Promise((r) => setTimeout(r, 28));
                }
              }
              const sharpest = pickSharpestSingleFrame(candidates, cropW, cropH);
              const outImg = fctx.createImageData(cropW, cropH);
              outImg.data.set(sharpest.rgba);
              fctx.putImageData(outImg, 0, 0);
            } else {
              fctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, cropW, cropH);
            }

            snapshotCanvas = fullCanvas;
            originalDataUrl = fullCanvas.toDataURL('image/jpeg', 0.95);
            width = cropW;
            height = cropH;
            stackedFramesCount = 1;
          }
        } else if (simCamRef.current) {
          const snap = simCamRef.current.captureFullResolution(
            zoomRef.current,
            torchRef.current,
            demoConditionRef.current,
          );
          originalDataUrl = snap.dataUrl;
          width = snap.width;
          height = snap.height;
          stackedFramesCount = 1;
        }

        if (!originalDataUrl) {
          capturingRef.current = false;
          setCapturing(false);
          setFreezeStatus('live');
          setFrozenFrameDataUrl(null);
          return;
        }

        // Freeze the exact captured still visibly in the viewfinder while checking sharpness
        setFrozenFrameDataUrl(originalDataUrl);

        // Evaluate sharpness on the EXACT frozen still frame:
        // (1) 320x400 center oval papillary ridge analysis, AND
        // (2) 1:1 unscaled native-pixel center crop so downscaling cannot disguise optical/motion blur.
        let evalRgba: Uint8ClampedArray | null = null;
        let evalW = 0;
        let evalH = 0;
        let evalMetrics: ReturnType<typeof analyzeOvalFrame> | null = null;
        let nativeSharpnessScore: number | undefined = undefined;
        if (snapshotCanvas) {
          const evalCanvas = document.createElement('canvas');
          evalCanvas.width = 320;
          evalCanvas.height = 400;
          const ectx = evalCanvas.getContext('2d', { willReadFrequently: true });
          if (ectx) {
            const targetAspect = evalCanvas.width / evalCanvas.height;
            const srcAspect = snapshotCanvas.width / Math.max(1, snapshotCanvas.height);
            let baseW = snapshotCanvas.width;
            let baseH = snapshotCanvas.height;
            if (srcAspect > targetAspect) {
              baseW = snapshotCanvas.height * targetAspect;
            } else {
              baseH = snapshotCanvas.width / targetAspect;
            }
            const roiW = baseW * 0.68;
            const roiH = baseH * 0.68;
            ectx.drawImage(
              snapshotCanvas,
              (snapshotCanvas.width - roiW) / 2,
              (snapshotCanvas.height - roiH) / 2,
              roiW,
              roiH,
              0,
              0,
              evalCanvas.width,
              evalCanvas.height,
            );
            const imgData = ectx.getImageData(0, 0, evalCanvas.width, evalCanvas.height);
            evalRgba = imgData.data;
            evalW = evalCanvas.width;
            evalH = evalCanvas.height;
            evalMetrics = analyzeOvalFrame({
              rgba: imgData.data,
              width: evalCanvas.width,
              height: evalCanvas.height,
              prevLuma: null,
              sensitivity: sensitivityRef.current,
              stillnessLevel: stillnessLevelRef.current,
              seniorSkinMode: seniorModeRef.current,
            });
          }

          const nativeW = Math.min(300, snapshotCanvas.width);
          const nativeH = Math.min(300, snapshotCanvas.height);
          if (nativeW >= 40 && nativeH >= 40) {
            const nativeCanvas = document.createElement('canvas');
            nativeCanvas.width = nativeW;
            nativeCanvas.height = nativeH;
            const nctx = nativeCanvas.getContext('2d', { willReadFrequently: true });
            if (nctx) {
              const nx = Math.max(0, Math.round((snapshotCanvas.width - nativeW) / 2));
              const ny = Math.max(0, Math.round((snapshotCanvas.height - nativeH) / 2));
              nctx.drawImage(
                snapshotCanvas,
                nx,
                ny,
                nativeW,
                nativeH,
                0,
                0,
                nativeW,
                nativeH,
              );
              const nativeImg = nctx.getImageData(0, 0, nativeW, nativeH);
              nativeSharpnessScore = measureNativeFocusSharpness(
                nativeImg.data,
                nativeW,
                nativeH,
              );
            }
          }
        } else if (analysisCanvasRef.current) {
          const actx = analysisCanvasRef.current.getContext('2d', { willReadFrequently: true });
          if (actx) {
            evalW = analysisCanvasRef.current.width;
            evalH = analysisCanvasRef.current.height;
            evalRgba = actx.getImageData(0, 0, evalW, evalH).data;
          }
        }

        // Brief visual freeze beat (~220ms) so the user clearly sees the check
        const previewPromise = createContrastPreviewDataUrl(
          originalDataUrl,
          lineContrastRef.current,
          sensitivityRef.current,
          {
            channelMode: 'auto',
            seniorSkinMode: seniorModeRef.current,
          },
        );
        const [preview] = await Promise.all([
          previewPromise,
          new Promise((r) => setTimeout(r, 220)),
        ]);

        const currentPhase = seriesStateRef.current.phase;
        const inSeriesStep =
          currentPhase === 'series_tilt_left' ||
          currentPhase === 'series_tilt_right' ||
          currentPhase === 'series_torch_rot90' ||
          currentPhase === 'series_extra';

        // Enforce full sharpness verification in EVERY step (auto-triggered series steps must be genuinely sharp!)
        const decision = evaluateFrozenShot({
          sharpnessOk: evalMetrics ? evalMetrics.sharpnessOk : preview.qualityLevel !== 'poor',
          lightOk: evalMetrics ? evalMetrics.lightOk : !preview.highlightClippingDetected,
          sharpnessScore: evalMetrics ? evalMetrics.sharpnessScore : preview.qualityScore,
          ridgeCoverage: evalMetrics ? evalMetrics.ridgeCoverage : undefined,
          previewQualityLevel: preview.qualityLevel,
          nativeSharpnessScore,
          highlightClippingDetected:
            evalMetrics?.highlightClippingDetected ?? preview.highlightClippingDetected,
          seniorSkinMode: seniorModeRef.current,
          manualTrigger,
          sensitivity: sensitivityRef.current,
        });

        if (!decision.accepted) {
          setFreezeStatus('refocusing');
          setFreezeMessage(decision.feedbackText);
          if (decision.shouldRefocus) {
            pulseAutofocus();
          }
          await new Promise((r) => setTimeout(r, 650));
          prevLumaRef.current = null;
          greenSinceRef.current = null;
          lastGreenAtRef.current = null;
          seriesStepEnteredAtRef.current =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
          setHoldProgress(0);
          setFrozenFrameDataUrl(null);
          setFreezeStatus('live');
          setFreezeMessage('');
          capturingRef.current = false;
          setCapturing(false);
          return;
        }

        // Non-destructive Post-Shutter Sanity Check for series steps 2–4:
        // Manual shutter is ALWAYS accepted; auto-shots are only rejected when truly unsharp or empty.
        let nonBlockingCompatWarning: string | null = null;
        if (
          inSeriesStep &&
          currentPhase !== 'series_extra' &&
          baseEvalSnapRef.current &&
          baseSeriesGeoRef.current &&
          evalRgba &&
          evalW > 0 &&
          evalH > 0
        ) {
          const activeRoleForCompat = getActiveSeriesRole(currentPhase) ?? 'tilt_left';
          const compat = verifySeriesShotCompatibility({
            baseRgba: baseEvalSnapRef.current.rgba,
            baseWidth: baseEvalSnapRef.current.width,
            baseHeight: baseEvalSnapRef.current.height,
            candidateRgba: evalRgba,
            candidateWidth: evalW,
            candidateHeight: evalH,
            baseGeometry: baseSeriesGeoRef.current,
            role: activeRoleForCompat,
            sharpnessOk: evalMetrics ? evalMetrics.sharpnessOk : preview.qualityLevel !== 'poor',
            opticalFocusOk: evalMetrics ? evalMetrics.opticalFocusOk : true,
            manualTrigger,
            baseMedianLagPx: baseEvalSnapRef.current.medianLagPx,
            candidateMedianLagPx: evalMetrics?.medianLag ?? 0,
          });

          if (!compat.compatible && !manualTrigger) {
            setFreezeStatus('refocusing');
            setFreezeMessage(compat.feedbackText || SERIES_REJECT_FEEDBACK);
            await new Promise((r) => setTimeout(r, 1400));
            prevLumaRef.current = null;
            greenSinceRef.current = null;
            lastGreenAtRef.current = null;
            seriesStepEnteredAtRef.current =
              typeof performance !== 'undefined' ? performance.now() : Date.now();
            setHoldProgress(0);
            setFrozenFrameDataUrl(null);
            setFreezeStatus('live');
            setFreezeMessage('');
            capturingRef.current = false;
            setCapturing(false);
            return;
          }
          nonBlockingCompatWarning = compat.warningHint;
        }

        const capturedShot: RawCapturedShot = {
          originalDataUrl,
          contrastPreviewDataUrl: preview.previewDataUrl,
          confidenceOverlayDataUrl: preview.confidenceOverlayDataUrl,
          qualityScore: preview.qualityScore,
          qualityLabel: preview.qualityLabel,
          qualityLevel: preview.qualityLevel,
          highlightClippingDetected: preview.highlightClippingDetected,
          diagnostics: preview.diagnostics,
          stackedFramesCount,
          width,
          height,
        };

        // Sharp & accepted! Subtle haptic feedback + crisp confirmation
        setFreezeStatus('accepted');
        setFreezeMessage(
          inSeriesStep
            ? nonBlockingCompatWarning
              ? `Winkel gespeichert · ${nonBlockingCompatWarning}`
              : 'Winkel gespeichert'
            : decision.feedbackText,
        );
        setFlashActive(true);

        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(70);
          } catch {
            // ignore unsupported vibration
          }
        }

        await new Promise((r) => setTimeout(r, 200));
        setFlashActive(false);

        // ---- Case A: Active Hard-Case Series Step (2, 3, or 4) ----
        if (inSeriesStep) {
          const activeRole = getActiveSeriesRole(currentPhase) ?? 'tilt_left';
          const angleDeltaDeg =
            activeRole === 'extra'
              ? 0
              : evaluateTargetAngle(orientationRef.current.getRelativeAngles(), activeRole)
                  .dominantDeltaDeg;

          let covAfterCommit: LiveCoverageGain | null = latestCoverageRef.current;
          if (glareGridRef.current && evalRgba && evalW > 0 && evalH > 0) {
            covAfterCommit = evaluateLiveCoverageGain(
              glareGridRef.current,
              evalRgba,
              evalW,
              evalH,
              true,
            );
            latestCoverageRef.current = covAfterCommit;
          }

          const shouldOfferTorchAfterRight =
            currentPhase === 'series_tilt_right'
              ? shouldRunTorchStep({
                  combinedReadablePercent:
                    covAfterCommit?.combinedReadableEstimatePercent ??
                    preview.diagnostics?.readablePercent ??
                    40,
                  remainingGlarePercent:
                    covAfterCommit?.remainingGlarePercent ??
                    preview.diagnostics?.clippedPercent ??
                    0,
                  ambientBrightnessMean: covAfterCommit?.ambientBrightnessMean ?? 110,
                  torchSupported: torchSupportedRef.current || cameraMode === 'simulated',
                })
              : false;

          const ledFrameClipped =
            currentPhase === 'series_torch_rot90' &&
            ((preview.diagnostics?.clippedPercent ?? 0) >= 18 ||
              (preview.highlightClippingDetected && (preview.diagnostics?.readablePercent ?? 100) < 25));

          const nextState = dispatchSeries({
            type: 'RECORD_STEP_SHOT',
            shot: capturedShot,
            angleDeltaDeg,
            shouldOfferTorchAfterRight,
            ledFrameClipped,
          });

          prevLumaRef.current = null;
          greenSinceRef.current = null;
          lastGreenAtRef.current = null;
          setHoldProgress(0);
          setFrozenFrameDataUrl(null);
          setFreezeStatus('live');
          setFreezeMessage('');
          capturingRef.current = false;
          setCapturing(false);

          if (nextState.phase === 'series_complete') {
            resetAdaptiveEv();
            emitCompletedSeries(nextState);
          }
          return;
        }

        // ---- Case B: Base Shot 1 -> check Hard-Case Policy (normal cases stay 100% fast!) ----
        const hardCaseEval = evaluatePostFreezeHardCase({
          qualityScore: preview.qualityScore,
          ridgeCoverage: evalMetrics?.ridgeCoverage ?? 0.5,
          opticalFocusOk: evalMetrics ? evalMetrics.opticalFocusOk : true,
          lightOk: evalMetrics ? evalMetrics.lightOk : !preview.highlightClippingDetected,
          backlightDetected: evalMetrics?.backlightDetected ?? false,
          readablePercent: preview.diagnostics?.readablePercent,
          largestCorePercent: preview.diagnostics?.largestCorePercent,
          clippedPercent: preview.diagnostics?.clippedPercent,
          creasePercent: preview.diagnostics?.creasePercent,
          alreadyEscalatedForFinger: seriesStateRef.current.alreadyEscalatedForFinger,
          isInkpadProfile: capturedShot.captureSource === 'inkpad',
        });

        const manualSeriesRequested = pendingManualSeriesRef.current;
        disarmSeries();

        if (!hardCaseEval.shouldEscalate && !manualSeriesRequested) {
          resetAdaptiveEv();
          onCapturedRef.current(capturedShot);
          return;
        }

        // Hard case detected (or manually requested): build 16x20 glare grid, reference contour geometry & calibrate baseline
        if (evalRgba && evalW > 0 && evalH > 0) {
          glareGridRef.current = buildInitialGlareGrid(evalRgba, evalW, evalH);
          const refGeo = extractSeriesReferenceGeometry(
            evalRgba,
            evalW,
            evalH,
            evalMetrics?.medianLag ?? 0,
          );
          baseSeriesGeoRef.current = refGeo;
          setBaseSeriesGeo(refGeo);
          baseEvalSnapRef.current = {
            rgba: new Uint8ClampedArray(evalRgba),
            width: evalW,
            height: evalH,
            medianLagPx: evalMetrics?.medianLag ?? 0,
          };
        } else {
          const fallbackGeo: SeriesReferenceGeometry = {
            fingerWidthNorm: 0.56,
            medianLagPx: 0,
            centerX: 0.5,
            centerY: 0.52,
            axisAngleDeg: 0,
            directedAxisDeg: 0,
            directedAxisConfident: false,
            leftRightLumaBias: 0,
            glareCenterX: null,
            contourPoints: buildFallbackEllipseContour(),
            usedFallbackContour: true,
            areaFraction: 0.4,
            meanTextureEnergy: 5,
            valid: false,
          };
          baseSeriesGeoRef.current = fallbackGeo;
          setBaseSeriesGeo(fallbackGeo);
        }
        const outline =
          snapshotCanvas && video
            ? outlineFromSnapshot(snapshotCanvas, video.videoWidth / video.videoHeight)
            : null;
        setBaseOutline(outline ? { ...outline, zoom: zoomRef.current } : null);
        smoothedScaleRef.current = 1;
        setSmoothedScaleRatio(1);
        setLiveSeriesGeo(null);
        setLiveViewChange(null);
        liveViewChangeRef.current = null;
        orientationRef.current.calibrateBaseline();
        dispatchSeries({ type: 'FREEZE_BASE_SHOT', shot: capturedShot });

        if (manualSeriesRequested) {
          dispatchSeries({
            type: 'ACCEPT_SERIES',
            currentZoom: zoomRef.current,
            autoZoomEnabled: autoZoomEnabledRef.current,
            sensorMode: orientationRef.current.sensorMode,
          });
          autoZoomEnabledRef.current = false;
          setAutoZoomEnabled(false);
        } else {
          dispatchSeries({ type: 'OFFER_SERIES_AFTER_BASE' });
        }

        prevLumaRef.current = null;
        greenSinceRef.current = null;
        lastGreenAtRef.current = null;
        setHoldProgress(0);
        setFrozenFrameDataUrl(null);
        setFreezeStatus('live');
        setFreezeMessage('');
        capturingRef.current = false;
        setCapturing(false);
      } catch {
        capturingRef.current = false;
        setCapturing(false);
        setFlashActive(false);
        setFrozenFrameDataUrl(null);
        setFreezeStatus('live');
        setFreezeMessage('');
      }
    },
    [cameraMode, dispatchSeries, emitCompletedSeries, pulseAutofocus, resetAdaptiveEv],
  );

  const applyTrackHardwareSettings = useCallback(
    async (track: MediaStreamTrack, desiredZoom: number) => {
      if (typeof track.getCapabilities !== 'function') {
        hardwareZoomActiveRef.current = false;
        setHardwareZoomActive(false);
        return;
      }

      const caps = track.getCapabilities() as Record<string, unknown>;
      const hasTorchCap = Boolean(caps.torch) || 'torch' in caps;
      setTorchSupported(hasTorchCap);

      const combinedAdvanced: Record<string, unknown> = {};

      // 1. Hardware optical / sensor zoom (much sharper than digital canvas cropping)
      const zoomCap = caps.zoom as { min?: number; max?: number } | undefined;
      if (zoomCap && typeof zoomCap.min === 'number' && typeof zoomCap.max === 'number') {
        const safeMin = Math.max(0.5, zoomCap.min);
        const safeMax = Math.min(3.5, Math.max(safeMin, zoomCap.max));
        zoomBoundsRef.current = { min: safeMin, max: safeMax };
        const clamped = Math.max(zoomCap.min, Math.min(zoomCap.max, desiredZoom));
        combinedAdvanced.zoom = clamped;
      } else {
        hardwareZoomActiveRef.current = false;
        setHardwareZoomActive(false);
      }

      // 2. Always keep hardware continuous autofocus active (including during series tilt steps — never lock AF)
      const focusModes = Array.isArray(caps.focusMode) ? (caps.focusMode as string[]) : [];
      if (focusModes.includes('continuous')) {
        combinedAdvanced.focusMode = 'continuous';
      } else if (focusModes.includes('single-shot')) {
        combinedAdvanced.focusMode = 'single-shot';
      }

      // Bind spot-AF & spot-AE strictly to the fingertip center so black nitrile gloves don't fool auto-exposure
      if ('pointsOfInterest' in caps) {
        combinedAdvanced.pointsOfInterest = [{ x: 0.5, y: 0.5 }];
      }

      // 2b. Anti-glare negative EV exposure compensation (default -0.7 EV in Senior mode, adaptive on glare)
      // W3C Image Capture applies exposureCompensation only in continuous or single-shot mode (not manual)
      const exposureModes = Array.isArray(caps.exposureMode) ? (caps.exposureMode as string[]) : [];
      if (exposureModes.includes('continuous')) {
        combinedAdvanced.exposureMode = 'continuous';
      } else if (exposureModes.includes('single-shot')) {
        combinedAdvanced.exposureMode = 'single-shot';
      }
      const evCap = caps.exposureCompensation as
        | { min?: number; max?: number; step?: number }
        | undefined;
      evCapRef.current = {
        min: evCap?.min,
        max: evCap?.max,
        step: evCap?.step,
        exposureModes,
      };
      const seriesTorchEv = seriesStateRef.current.torchEvTarget;
      const effectiveOverride =
        seriesTorchEv !== null
          ? seriesTorchEv
          : userEvOffsetRef.current ?? adaptiveEvOffsetRef.current;
      const targetEv = computeExposureCompensationTarget({
        seniorSkinMode: seniorModeRef.current || seriesTorchEv !== null,
        userEvOffset: effectiveOverride,
        capMin: evCap?.min,
        capMax: evCap?.max,
        capStep: evCap?.step,
        exposureModes,
      });
      if (targetEv !== null) {
        setEvSupported(true);
        if (appliedEvValueRef.current !== targetEv) {
          lastEvChangeAtRef.current =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
        }
        appliedEvValueRef.current = targetEv;
        setAppliedEvValue(targetEv);
        combinedAdvanced.exposureCompensation = targetEv;
      } else {
        setEvSupported(false);
        appliedEvValueRef.current = null;
        setAppliedEvValue(null);
      }

      // Apply optical/AF/AE constraints strictly WITHOUT torch so an Android torch rejection
      // never cancels zoom, focusMode, pointsOfInterest, or exposureCompensation.
      let combinedApplied = false;
      if (Object.keys(combinedAdvanced).length > 0) {
        try {
          await track.applyConstraints({
            advanced: [combinedAdvanced as MediaTrackConstraintSet],
          });
          if ('zoom' in combinedAdvanced) {
            hardwareZoomActiveRef.current = true;
            setHardwareZoomActive(true);
          }
          combinedApplied = true;
        } catch {
          // Combined constraint rejected by device/WebView -> fall back to applying individually
        }
      }

      if (!combinedApplied) {
        if ('zoom' in combinedAdvanced) {
          try {
            await track.applyConstraints({
              advanced: [{ zoom: combinedAdvanced.zoom } as MediaTrackConstraintSet],
            });
            hardwareZoomActiveRef.current = true;
            setHardwareZoomActive(true);
          } catch {
            hardwareZoomActiveRef.current = false;
            setHardwareZoomActive(false);
          }
        }

        if ('focusMode' in combinedAdvanced) {
          try {
            await track.applyConstraints({
              advanced: [{ focusMode: combinedAdvanced.focusMode } as MediaTrackConstraintSet],
            });
          } catch {
            // ignore optional focus constraint error
          }
        }

        if ('pointsOfInterest' in combinedAdvanced) {
          try {
            await track.applyConstraints({
              advanced: [
                { pointsOfInterest: combinedAdvanced.pointsOfInterest } as MediaTrackConstraintSet,
              ],
            });
          } catch {
            // ignore unsupported pointsOfInterest on WebView / iOS
          }
        }

        if ('exposureMode' in combinedAdvanced) {
          try {
            await track.applyConstraints({
              advanced: [
                { exposureMode: combinedAdvanced.exposureMode } as MediaTrackConstraintSet,
              ],
            });
          } catch {
            // ignore unsupported exposureMode constraint on WebView
          }
        }

        if ('exposureCompensation' in combinedAdvanced) {
          try {
            await track.applyConstraints({
              advanced: [
                {
                  exposureCompensation: combinedAdvanced.exposureCompensation,
                } as MediaTrackConstraintSet,
              ],
            });
          } catch {
            // ignore unsupported EV constraint on WebView / iOS
          }
        }
      }

      // Note: Torch is intentionally kept 100% isolated from AF/AE/zoom constraints and
      // managed exclusively by the dedicated `syncPhysicalTorch` effect below so an Android
      // torch rejection can never abort focus, zoom, or exposureCompensation.
    },
    [],
  );

  const openRearStreamByDeviceId = useCallback(
    async (deviceId?: string): Promise<MediaStream | null> => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        return null;
      }

      const videoConstraints: MediaTrackConstraints = deviceId
        ? {
            deviceId: { exact: deviceId },
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          }
        : {
            facingMode: { ideal: 'environment' },
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          };

      return navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });
    },
    [],
  );

  const attachLiveStream = useCallback(
    async (stream: MediaStream) => {
      if (streamRef.current && streamRef.current !== stream) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
        if (settings.deviceId) {
          setActiveLensId(settings.deviceId);
        }
        let targetZoom = zoomRef.current;
        if (typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as Record<string, unknown>;
          const zoomCap = caps.zoom as { min?: number; max?: number } | undefined;
          if (zoomCap && typeof zoomCap.min === 'number' && typeof zoomCap.max === 'number') {
            const safeMin = Math.max(0.5, zoomCap.min);
            const safeMax = Math.min(3.5, Math.max(safeMin, zoomCap.max));
            zoomBoundsRef.current = { min: safeMin, max: safeMax };
          }
        }
        if (autoZoomEnabledRef.current) {
          targetZoom = getInitialAutoZoom(
            track.label,
            zoomBoundsRef.current.min,
            zoomBoundsRef.current.max,
          );
          zoomRef.current = targetZoom;
          setCurrentZoom(targetZoom);
          autoZoomStateRef.current = createInitialAutoZoomState();
        }
        resetAdaptiveEv();
        await applyTrackHardwareSettings(track, targetZoom);
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
    },
    [applyTrackHardwareSettings, resetAdaptiveEv],
  );

  // Initialize rear camera, detect all rear lenses (incl. Macro / Ultra-Wide), and auto-select Macro if present
  useEffect(() => {
    let active = true;
    simCamRef.current = new SimulatedFingerprintCamera(
      DEMO_PATTERNS[existingCaptureCount % DEMO_PATTERNS.length],
      23 + existingCaptureCount * 19,
    );

    async function startCamera() {
      try {
        let savedLensId: string | null = null;
        try {
          savedLensId = localStorage.getItem(PREFERRED_LENS_STORAGE_KEY);
        } catch {
          // ignore
        }

        const initialStream = await openRearStreamByDeviceId();
        if (!initialStream) {
          if (active) setCameraMode('simulated');
          return;
        }
        if (!active) {
          initialStream.getTracks().forEach((t) => t.stop());
          return;
        }

        await attachLiveStream(initialStream);

        // Enumerate all rear cameras (now that permission is granted, full labels are visible on Android)
        if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
          try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const lenses = pickRearCameraLenses(devices);
            if (!active) return;
            setRearLenses(lenses);

            const currentTrack = initialStream.getVideoTracks()[0];
            const currentId = currentTrack?.getSettings?.().deviceId || '';
            const preferred = selectInitialRearLens(lenses, savedLensId);

            // Auto-switch to saved preferred lens or dedicated Macro lens if different from default lens
            if (preferred && preferred.deviceId && preferred.deviceId !== currentId) {
              try {
                initialStream.getTracks().forEach((t) => t.stop());
                const preferredStream = await openRearStreamByDeviceId(preferred.deviceId);
                if (preferredStream && active) {
                  await attachLiveStream(preferredStream);
                }
              } catch {
                // Fall back to default rear camera if switching to secondary lens fails
                const fallbackStream = await openRearStreamByDeviceId();
                if (fallbackStream && active) {
                  await attachLiveStream(fallbackStream);
                }
              }
            }
          } catch {
            // ignore device enumeration errors
          }
        }

        if (active) {
          setCameraMode('live');
        }
      } catch {
        if (active) {
          setCameraMode('simulated');
        }
      }
    }

    void startCamera();

    return () => {
      active = false;
      // Stop WebView camera tracks FIRST so Android releases camera lock before native torch cleanup
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      const nativeTorch = (
        window as Window & {
          AbdruckAndroidTorch?: { setTorch?: (enabled: boolean) => boolean };
        }
      ).AbdruckAndroidTorch;
      try {
        nativeTorch?.setTorch?.(false);
      } catch {
        // ignore CAMERA_IN_USE / MAX_CAMERAS_IN_USE cleanup errors
      }
    };
  }, [existingCaptureCount, openRearStreamByDeviceId, attachLiveStream]);

  // Switch rear camera lens on 1-tap (Standard <-> Makro / Ultra-Wide / Linse 2..N)
  const handleCycleRearLens = useCallback(async () => {
    if (cameraMode !== 'live' || rearLenses.length < 2) return;
    const currentIdx = rearLenses.findIndex((l) => l.deviceId === activeLensId);
    const nextLens = rearLenses[(currentIdx + 1) % rearLenses.length];
    if (!nextLens) return;

    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      const nextStream = await openRearStreamByDeviceId(nextLens.deviceId);
      if (!nextStream) return;
      await attachLiveStream(nextStream);
      setActiveLensId(nextLens.deviceId);
      try {
        localStorage.setItem(PREFERRED_LENS_STORAGE_KEY, nextLens.deviceId);
      } catch {
        // ignore
      }
      prevLumaRef.current = null;
      greenSinceRef.current = null;
      autoZoomStateRef.current = createInitialAutoZoomState();
      setHoldProgress(0);
    } catch {
      // ignore lens switch failure
    }
  }, [cameraMode, rearLenses, activeLensId, openRearStreamByDeviceId, attachLiveStream]);

  // Cycle Auto-Zoom -> 1x -> 1.5x -> 2x -> 3x -> Auto-Zoom
  const handleCycleZoomMode = useCallback(() => {
    prevLumaRef.current = null;
    if (autoZoomEnabled) {
      const nextZoom = MANUAL_ZOOM_STEPS[0];
      autoZoomEnabledRef.current = false;
      setAutoZoomEnabled(false);
      setManualZoomIndex(0);
      zoomRef.current = nextZoom;
      setCurrentZoom(nextZoom);
      return;
    }

    if (manualZoomIndex < MANUAL_ZOOM_STEPS.length - 1) {
      const nextIdx = manualZoomIndex + 1;
      const nextZoom = MANUAL_ZOOM_STEPS[nextIdx];
      setManualZoomIndex(nextIdx);
      zoomRef.current = nextZoom;
      setCurrentZoom(nextZoom);
      return;
    }

    // Return to automatic zoom with a calm lens-aware starting point
    const activeTrackLabel =
      streamRef.current?.getVideoTracks()?.[0]?.label ||
      rearLenses.find((l) => l.deviceId === activeLensId)?.displayLabel;
    const initialZoom = getInitialAutoZoom(
      activeTrackLabel,
      zoomBoundsRef.current.min,
      zoomBoundsRef.current.max,
    );
    autoZoomEnabledRef.current = true;
    setAutoZoomEnabled(true);
    autoZoomStateRef.current = createInitialAutoZoomState();
    zoomRef.current = initialZoom;
    setCurrentZoom(initialZoom);
  }, [autoZoomEnabled, manualZoomIndex, rearLenses, activeLensId]);

  // Trigger instant autofocus when user taps the oval or the Scharfstellen button
  const handleTapToFocus = useCallback(() => {
    if (cameraMode !== 'live') return;
    pulseAutofocus();
  }, [cameraMode, pulseAutofocus]);

  // Re-apply hardware zoom & anti-glare EV whenever zoom, Senior mode, EV offset, or LED series EV changes
  useEffect(() => {
    if (cameraMode !== 'live' || !streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (!track) return;
    void applyTrackHardwareSettings(track, currentZoom);
  }, [
    cameraMode,
    currentZoom,
    seniorMode,
    userEvOffset,
    adaptiveEvOffset,
    seriesState.torchEvTarget,
    applyTrackHardwareSettings,
  ]);

  // Apply physical torch strictly isolated from AF/AE/zoom constraints.
  // Native Android CameraManager.setTorchMode is NEVER invoked with `true` while an active
  // WebView camera track holds the hardware camera lock (avoids CAMERA_IN_USE / MAX_CAMERAS_IN_USE);
  // it is used only for safe `false` cleanup or when no WebView stream is open.
  useEffect(() => {
    if (cameraMode !== 'live') return;
    let cancelled = false;

    async function syncPhysicalTorch() {
      const nativeTorch = (
        window as Window & {
          AbdruckAndroidTorch?: { setTorch?: (enabled: boolean) => boolean };
        }
      ).AbdruckAndroidTorch;

      const track = streamRef.current?.getVideoTracks()?.[0];
      const hasLiveTrack = Boolean(track && track.readyState === 'live');
      let appliedViaWebRtc = false;

      if (track && hasLiveTrack) {
        // 1. Try standard Chromium/Android WebView isolated advanced torch constraint
        try {
          await track.applyConstraints({
            advanced: [{ torch: torchOn } as MediaTrackConstraintSet],
          });
          const trackSettings =
            typeof track.getSettings === 'function'
              ? (track.getSettings() as Record<string, unknown>)
              : {};
          if (trackSettings.torch === torchOn || (!torchOn && !trackSettings.torch)) {
            appliedViaWebRtc = true;
          }
        } catch {
          // try flat constraint format next
        }

        if (!appliedViaWebRtc && !cancelled) {
          try {
            await track.applyConstraints({ torch: torchOn } as MediaTrackConstraints);
            const trackSettings =
              typeof track.getSettings === 'function'
                ? (track.getSettings() as Record<string, unknown>)
                : {};
            if (trackSettings.torch === torchOn || (!torchOn && !trackSettings.torch)) {
              appliedViaWebRtc = true;
            }
          } catch {
            // ignore rejected flat torch constraint
          }
        }
      }

      if (cancelled) return;

      // 2. Native Android CameraManager torch: safe cleanup (`false`) or no-stream fallback ONLY
      //    (never call setTorch(true) while a live WebView camera track locks the camera!)
      if (!torchOn && nativeTorch?.setTorch && !hasLiveTrack) {
        try {
          nativeTorch.setTorch(false);
        } catch {
          // ignore CAMERA_IN_USE / MAX_CAMERAS_IN_USE cleanup errors
        }
        return;
      }
      if (torchOn && !appliedViaWebRtc && !hasLiveTrack && nativeTorch?.setTorch) {
        try {
          const ok = nativeTorch.setTorch(true);
          if (ok) return;
        } catch {
          // ignore CAMERA_IN_USE / MAX_CAMERAS_IN_USE errors
        }
      }

      // 3. If turning torch ON failed on a secondary lens without flash (e.g. Macro lens),
      //    switch to the primary rear lens (which holds the physical LED flash) and enable torch.
      if (
        torchOn &&
        !appliedViaWebRtc &&
        rearLenses.length > 1 &&
        rearLenses[0]?.deviceId &&
        rearLenses[0].deviceId !== activeLensId
      ) {
        try {
          if (streamRef.current) {
            streamRef.current.getTracks().forEach((t) => t.stop());
            streamRef.current = null;
          }
          const mainStream = await openRearStreamByDeviceId(rearLenses[0].deviceId);
          if (mainStream && !cancelled) {
            await attachLiveStream(mainStream);
            const mainTrack = mainStream.getVideoTracks()[0];
            if (mainTrack) {
              await mainTrack.applyConstraints({
                advanced: [{ torch: true } as MediaTrackConstraintSet],
              });
              appliedViaWebRtc = true;
            }
          }
        } catch {
          // ignore lens-switch torch error
        }
      }

      // Keep UI state honest: if hardware rejected turning torch ON across all paths, revert switch cleanly
      if (torchOn && !appliedViaWebRtc && !cancelled && !torchSupported) {
        setTorchOn(false);
      }
    }

    void syncPhysicalTorch();
    return () => {
      cancelled = true;
    };
  }, [
    cameraMode,
    torchOn,
    torchSupported,
    rearLenses,
    activeLensId,
    openRearStreamByDeviceId,
    attachLiveStream,
  ]);

  // Real-time visual render + invisible oval quality analysis loop
  useEffect(() => {
    if (cameraMode === 'initializing') return;

    const analysisCanvas = document.createElement('canvas');
    analysisCanvas.width = 360;
    analysisCanvas.height = 450;
    analysisCanvasRef.current = analysisCanvas;
    const analysisCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });

    let rafId = 0;
    let lastAnalyzeTime = 0;
    let lastLineRenderTime = 0;

    // Computes aspect-ratio-safe centered crop rectangle inside raw camera video
    // matching what the user actually sees inside the white oval guide.
    const computeVideoCrop = (
      vw: number,
      vh: number,
      targetAspect: number,
      digitalZoom: number,
      roiFraction: number,
    ) => {
      const videoAspect = vw / Math.max(1, vh);
      let baseW = vw;
      let baseH = vh;
      if (videoAspect > targetAspect) {
        baseW = vh * targetAspect;
      } else {
        baseH = vw / targetAspect;
      }
      const scale = Math.max(1, digitalZoom) / roiFraction;
      const cropW = Math.min(vw, baseW / scale);
      const cropH = Math.min(vh, baseH / scale);
      return {
        sx: (vw - cropW) / 2,
        sy: (vh - cropH) / 2,
        sw: cropW,
        sh: cropH,
      };
    };

    const loop = (now: number) => {
      rafId = requestAnimationFrame(loop);
      if (capturingRef.current) return;

      const displayCanvas = displayCanvasRef.current;
      const dCtx = displayCanvas?.getContext('2d', { willReadFrequently: true });
      const video = videoRef.current;

      // 1. Render simulated feed OR throttled low-latency 24fps Linien-Modus directly onto compact 216x288 canvas
      if (displayCanvas && dCtx) {
        const w = displayCanvas.width;
        const h = displayCanvas.height;

        if (cameraMode === 'simulated' && simCamRef.current?.isReady()) {
          if (lineModeRef.current) {
            if (now - lastLineRenderTime >= LINE_MODE_INTERVAL_MS) {
              lastLineRenderTime = now;
              simCamRef.current.drawFrame({
                ctx: dCtx,
                width: w,
                height: h,
                zoom: zoomRef.current,
                torchOn: torchRef.current,
                condition: demoConditionRef.current,
              });
              renderLiveLineOverlay({
                targetCtx: dCtx,
                width: w,
                height: h,
                contrastLevel: lineContrastRef.current,
              });
            }
          } else {
            simCamRef.current.drawFrame({
              ctx: dCtx,
              width: w,
              height: h,
              zoom: zoomRef.current,
              torchOn: torchRef.current,
              condition: demoConditionRef.current,
            });
          }
        } else if (
          cameraMode === 'live' &&
          lineModeRef.current &&
          video &&
          video.videoWidth > 0 &&
          now - lastLineRenderTime >= LINE_MODE_INTERVAL_MS
        ) {
          lastLineRenderTime = now;
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const digitalZoom = hardwareZoomActiveRef.current ? 1 : zoomRef.current;
          const { sx, sy, sw, sh } = computeVideoCrop(vw, vh, w / h, digitalZoom, 1.0);
          dCtx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
          renderLiveLineOverlay({
            targetCtx: dCtx,
            width: w,
            height: h,
            contrastLevel: lineContrastRef.current,
          });
        }
      }

      // 2. Run real-time oval quality evaluation at ~10 Hz (smooth & battery-friendly on Android)
      if (analysisCtx && now - lastAnalyzeTime >= 100) {
        lastAnalyzeTime = now;
        let hasFrame = false;

        if (cameraMode === 'live' && video && video.videoWidth > 0) {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const digitalZoom = hardwareZoomActiveRef.current ? 1 : zoomRef.current;
          // Crop strictly the central oval zone (56% of viewport) at high native camera pixels
          // so crisp ridges remain clearly resolved even at comfortable 12-18cm focus distance
          const { sx, sy, sw, sh } = computeVideoCrop(
            vw,
            vh,
            analysisCanvas.width / analysisCanvas.height,
            digitalZoom,
            0.56,
          );
          analysisCtx.drawImage(
            video,
            sx,
            sy,
            sw,
            sh,
            0,
            0,
            analysisCanvas.width,
            analysisCanvas.height,
          );
          hasFrame = true;
        } else if (cameraMode === 'simulated' && simCamRef.current?.isReady()) {
          simCamRef.current.drawFrame({
            ctx: analysisCtx,
            width: analysisCanvas.width,
            height: analysisCanvas.height,
            zoom: zoomRef.current,
            torchOn: torchRef.current,
            condition: demoConditionRef.current,
          });
          hasFrame = true;
        }

        if (hasFrame) {
          const imgData = analysisCtx.getImageData(
            0,
            0,
            analysisCanvas.width,
            analysisCanvas.height,
          );
          const activeStillness = STILLNESS_CONFIG[stillnessLevelRef.current];
          const result = analyzeOvalFrame({
            rgba: imgData.data,
            width: analysisCanvas.width,
            height: analysisCanvas.height,
            prevLuma: prevLumaRef.current,
            sensitivity: sensitivityRef.current,
            stillnessLevel: stillnessLevelRef.current,
            seniorSkinMode: seniorModeRef.current,
          });

          prevLumaRef.current = result.lumaFrame;
          latestScoreRef.current = {
            score: result.sharpnessScore,
            label: result.qualityRatingText,
          };

          setRingState(result.state);
          setSteadyOk(result.steadyOk);

          // Adaptive anti-glare EV step-down when specular clipping persists in Senior mode
          // Enforces >=1.6s AE settling cooldown after every EV change and hardware-quantized steps
          if (
            cameraMode === 'live' &&
            seniorModeRef.current &&
            userEvOffsetRef.current === null
          ) {
            const aeSettled = now - lastEvChangeAtRef.current >= AE_SETTLING_COOLDOWN_MS;
            if (result.highlightClippingDetected && aeSettled) {
              if (glareSinceRef.current === null) {
                glareSinceRef.current = now;
              } else if (now - glareSinceRef.current >= 850) {
                const cap = evCapRef.current;
                const currentEv =
                  appliedEvValueRef.current ?? adaptiveEvOffsetRef.current ?? -0.7;
                const stepRes = computeNextAdaptiveEv({
                  currentEv,
                  targetFloor: -1.3,
                  capMin: cap?.min,
                  capMax: cap?.max,
                  capStep: cap?.step,
                  exposureModes: cap?.exposureModes,
                });
                if (stepRes.nextEv !== null) {
                  adaptiveEvOffsetRef.current = stepRes.nextEv;
                  lastEvChangeAtRef.current = now;
                  setAdaptiveEvOffset(stepRes.nextEv);
                }
                glareSinceRef.current = null;
              }
            } else {
              glareSinceRef.current = null;
            }
          } else {
            glareSinceRef.current = null;
          }

          const activePhase = seriesStateRef.current.phase;
          const inActiveSeries =
            activePhase === 'series_tilt_left' ||
            activePhase === 'series_tilt_right' ||
            activePhase === 'series_torch_rot90';
          const isArmDelayActive =
            pendingManualSeriesRef.current &&
            now - seriesArmedAtRef.current < SERIES_ARM_DELAY_MS;
          const isModalPaused =
            settingsSheetOpenRef.current ||
            activePhase === 'series_extra' ||
            activePhase === 'series_offer' ||
            activePhase === 'series_torch_confirm';

          // Live glare-gap coverage evaluation during guided series steps (< 0.5 ms)
          if (inActiveSeries && glareGridRef.current) {
            const cov = evaluateLiveCoverageGain(
              glareGridRef.current,
              imgData.data,
              analysisCanvas.width,
              analysisCanvas.height,
              false,
            );
            latestCoverageRef.current = cov;
            if (cov.newlyClosedCells.length >= 2) {
              setGapClosedToast(true);
              if (gapClosedTimerRef.current !== null) {
                window.clearTimeout(gapClosedTimerRef.current);
              }
              gapClosedTimerRef.current = window.setTimeout(() => {
                setGapClosedToast(false);
              }, 1100);
            }
          }

          // Live stall check in single_idle: calmly offer series after >=3500ms on glare/ridge/dark (NOT focus)
          if (activePhase === 'single_idle' && !pendingManualSeriesRef.current) {
            if (result.steadyOk && result.state !== 'green') {
              if (steadyNonGreenSinceRef.current === null) {
                steadyNonGreenSinceRef.current = now;
              }
              const blocker: LiveBlockerReason = !result.opticalFocusOk
                ? 'focus'
                : result.highlightClippingDetected
                  ? 'glare'
                  : !result.lightOk
                    ? 'dark'
                    : !result.sharpnessOk
                      ? 'ridge'
                      : 'other';
              if (
                shouldOfferSeriesDuringLive({
                  steadyElapsedMs: now - steadyNonGreenSinceRef.current,
                  hasGreenLock: false,
                  lastRingState: result.state === 'yellow' ? 'yellow' : 'neutral',
                  lastBlockerReason: blocker,
                  alreadyEscalatedForFinger: seriesStateRef.current.alreadyEscalatedForFinger,
                  seriesActive: false,
                })
              ) {
                dispatchSeries({ type: 'OFFER_SERIES_FROM_LIVE_STALL' });
                steadyNonGreenSinceRef.current = null;
              }
            } else {
              steadyNonGreenSinceRef.current = null;
            }
          } else {
            steadyNonGreenSinceRef.current = null;
          }

          // Determine single calm guidance line & effective ring state (strict 5-condition + geometry match + 900ms cooldown in series)
          let effectiveRingState: LiveRingState = result.state;
          let nextGuidance = resolveSeriesGuidanceLine({
            isSeriesStep: false,
            role: null,
            lightOk: result.lightOk,
            glareDetected: result.highlightClippingDetected,
            tooDark: result.brightnessMean < 52,
            sharpnessOk: result.sharpnessOk,
            opticalFocusOk: result.opticalFocusOk,
            matchResult: null,
            angleInTarget: true,
            steadyOk: result.steadyOk,
            autoTriggerEnabled: autoTriggerRef.current,
          });
          let seriesGateSatisfied = true;

          if (inActiveSeries) {
            const role = getActiveSeriesRole(activePhase) ?? 'tilt_left';
            const mode = seriesStateRef.current.sensorMode;
            const relAngles = orientationRef.current.getRelativeAngles();

            // Live fingertip geometry + realistic parallax match against Shot 1
            const liveGeo = extractSeriesReferenceGeometry(
              imgData.data,
              analysisCanvas.width,
              analysisCanvas.height,
              result.medianLag,
            );
            setLiveSeriesGeo(liveGeo);

            let matchResult: SeriesFrameMatchResult | null = null;
            if (baseSeriesGeoRef.current) {
              matchResult = evaluateSeriesFrameMatch(baseSeriesGeoRef.current, liveGeo, role);
              setLiveSeriesMatch(matchResult);
              // EMA-smooth scaleRatio for calm, jitter-free live distance meter
              const nextScale = smoothedScaleRef.current * 0.75 + matchResult.scaleRatio * 0.25;
              smoothedScaleRef.current = nextScale;
              setSmoothedScaleRatio(nextScale);
            } else {
              setLiveSeriesMatch(null);
            }

            // Combined relative view-change detection (Camera tilt/turn OR Finger tilt/turn!)
            const covNow = latestCoverageRef.current;
            const glareClearedRatio =
              covNow && covNow.initialGlareCells > 0
                ? covNow.newlyClosedCells.length / covNow.initialGlareCells
                : 0;
            const viewChange = evaluateRelativeViewChange({
              role,
              ref: baseSeriesGeoRef.current,
              live: liveGeo,
              gyroRollDeltaDeg: relAngles.rollDeltaDeg,
              gyroYawDeltaDeg: relAngles.yawDeltaDeg,
              gyroAvailable: mode === 'gyro',
              glareClearedRatio,
            });
            liveViewChangeRef.current = viewChange;
            setLiveViewChange(viewChange);

            const elapsedSinceStepStartMs = now - seriesStepEnteredAtRef.current;
            const seriesMatchOk = matchResult ? matchResult.matchOk : true;
            const angleInTarget = viewChange.viewChangeOk;

            seriesGateSatisfied = canSeriesAutoTrigger({
              sharpnessOk: result.sharpnessOk,
              opticalFocusOk: result.opticalFocusOk,
              steadyOk: result.steadyOk,
              lightOk: result.lightOk,
              glareBlocked: result.highlightClippingDetected,
              angleInTarget,
              seriesMatchOk,
              elapsedSinceStepStartMs,
            });

            if (seriesGateSatisfied) {
              effectiveRingState = 'green';
            } else if (
              !result.lightOk ||
              result.highlightClippingDetected ||
              !result.opticalFocusOk ||
              !result.sharpnessOk
            ) {
              effectiveRingState = 'red';
            } else {
              effectiveRingState = 'yellow';
            }

            nextGuidance = resolveSeriesGuidanceLine({
              isSeriesStep: true,
              role,
              lightOk: result.lightOk,
              glareDetected: result.highlightClippingDetected,
              tooDark: result.brightnessMean < 52,
              sharpnessOk: result.sharpnessOk,
              opticalFocusOk: result.opticalFocusOk,
              matchResult,
              angleInTarget,
              coRotatedWarning: viewChange.coRotatedWarning,
              steadyOk: result.steadyOk,
              autoTriggerEnabled: autoTriggerRef.current,
              manualVisualMode: mode !== 'gyro' && !viewChange.fingerTiltedOk,
            });
          } else {
            setLiveSeriesGeo(null);
            setLiveSeriesMatch(null);
            setLiveViewChange(null);
            liveViewChangeRef.current = null;
          }

          setRingState(effectiveRingState);
          setGuidanceText(nextGuidance);

          let nextHoldProgress = 0;
          let captureTriggered = false;

          // Auto-trigger runs in normal mode AND in guided series steps (camera OR finger view change!)
          const allowAutoTriggerHere =
            autoTriggerRef.current &&
            !isModalPaused &&
            !isArmDelayActive &&
            (!inActiveSeries || seriesGateSatisfied);

          if (allowAutoTriggerHere) {
            const hold = updateHoldTimer({
              state: effectiveRingState,
              now,
              greenSince: greenSinceRef.current,
              lastGreenAt: lastGreenAtRef.current,
              holdDurationMs: inActiveSeries
                ? Math.min(activeStillness.holdDurationMs, 650)
                : activeStillness.holdDurationMs,
              tremorGraceMs: activeStillness.tremorGraceMs,
            });
            greenSinceRef.current = hold.greenSince;
            lastGreenAtRef.current = hold.lastGreenAt;
            nextHoldProgress = hold.progress;
            setHoldProgress(hold.progress);

            if (hold.shouldFreezeCapture) {
              captureTriggered = true;
              greenSinceRef.current = null;
              lastGreenAtRef.current = null;
              setHoldProgress(1);
              void triggerCapture(false);
            }
          } else {
            greenSinceRef.current = null;
            lastGreenAtRef.current = null;
            setHoldProgress(0);
          }

          // Lock zoom strictly during guided series steps so scale stays consistent across angles
          const isSeriesLocked =
            seriesStateRef.current.lockedZoom !== null || inActiveSeries || isModalPaused;

          if (!captureTriggered && !isSeriesLocked) {
            const zoomDecision = evaluateAutoZoom({
              enabled: autoZoomEnabledRef.current,
              now,
              currentZoom: zoomRef.current,
              minZoom: zoomBoundsRef.current.min,
              maxZoom: zoomBoundsRef.current.max,
              ringState: result.state,
              holdProgress: nextHoldProgress,
              lightOk: result.lightOk,
              backlightDetected: result.backlightDetected,
              opticalFocusOk: result.opticalFocusOk,
              ridgeCoverage: result.ridgeCoverage,
              medianLag: result.medianLag,
              validRidgeBlocks: result.validRidgeBlocks,
              motionDelta: result.motionDelta,
              state: autoZoomStateRef.current,
            });
            autoZoomStateRef.current = zoomDecision.nextState;
            if (zoomDecision.changed) {
              zoomRef.current = zoomDecision.nextZoom;
              setCurrentZoom(zoomDecision.nextZoom);
              prevLumaRef.current = null;
            }
          }
        }
      }
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [cameraMode, dispatchSeries, triggerCapture]);

  async function handleFallbackFileUpload(files: FileList | null) {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (!file.type.startsWith('image/')) return;

    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl) return;
      const preview = await createContrastPreviewDataUrl(
        dataUrl,
        lineContrast,
        sensitivityRef.current,
        {
          channelMode: 'auto',
          seniorSkinMode: seniorModeRef.current,
        },
      );
      onCaptured({
        originalDataUrl: dataUrl,
        contrastPreviewDataUrl: preview.previewDataUrl,
        confidenceOverlayDataUrl: preview.confidenceOverlayDataUrl,
        qualityScore: preview.qualityScore,
        qualityLabel: preview.qualityLabel,
        qualityLevel: preview.qualityLevel,
        highlightClippingDetected: preview.highlightClippingDetected,
        diagnostics: preview.diagnostics,
        width: preview.width,
        height: preview.height,
      });
    };
    reader.readAsDataURL(file);
  }

  // Guided hard-case series click handlers (requestPermission MUST run directly inside user click handler for iOS 13+)
  const handleAcceptSeriesOffer = async () => {
    const perm = await orientation.requestPermission();
    const initialSensorMode: SeriesSensorMode = perm === 'granted' ? 'gyro' : 'manual_visual';

    if (seriesStateRef.current.shots.length === 0) {
      // Offered during live stall before Shot 1 -> let the user align first, then step into tilt_left
      dispatchSeries({ type: 'DECLINE_SERIES_KEEP_BASE' });
      armSeries();
      return;
    }

    orientation.calibrateBaseline();
    dispatchSeries({
      type: 'ACCEPT_SERIES',
      currentZoom: zoomRef.current,
      autoZoomEnabled: autoZoomEnabledRef.current,
      sensorMode: initialSensorMode,
    });
    autoZoomEnabledRef.current = false;
    setAutoZoomEnabled(false);
    setTorchOn(false);
  };

  const handleDeclineSeriesOffer = () => {
    const next = dispatchSeries({ type: 'DECLINE_SERIES_KEEP_BASE' });
    if (next.phase === 'series_complete' && next.shots.length > 0) {
      resetAdaptiveEv();
      emitCompletedSeries(next);
    }
  };

  const handleManualStartSeries = async () => {
    if (capturingRef.current || isSeriesActivePhase(seriesStateRef.current.phase)) return;
    await orientation.requestPermission();
    armSeries();
  };

  const handleSkipCurrentSeriesStep = () => {
    const cov = latestCoverageRef.current;
    const shouldOfferTorchAfterRight =
      seriesStateRef.current.phase === 'series_tilt_right'
        ? shouldRunTorchStep({
            combinedReadablePercent: cov?.combinedReadableEstimatePercent ?? 40,
            remainingGlarePercent: cov?.remainingGlarePercent ?? 10,
            ambientBrightnessMean: cov?.ambientBrightnessMean ?? 110,
            torchSupported: torchSupportedRef.current || cameraMode === 'simulated',
          })
        : false;
    const next = dispatchSeries({ type: 'SKIP_CURRENT_STEP', shouldOfferTorchAfterRight });
    if (next.phase === 'series_complete') {
      resetAdaptiveEv();
      emitCompletedSeries(next);
    }
  };

  const handleFinishSeriesNow = () => {
    const next = dispatchSeries({ type: 'FINISH_WITH_COLLECTED' });
    if (next.phase === 'series_complete' && next.shots.length > 0) {
      resetAdaptiveEv();
      emitCompletedSeries(next);
    }
  };

  const handleConfirmTorchStep = () => {
    dispatchSeries({ type: 'CONFIRM_TORCH_STEP' });
  };

  const handleSkipTorchStep = () => {
    const next = dispatchSeries({ type: 'SKIP_TORCH_STEP' });
    if (next.phase === 'series_complete') {
      resetAdaptiveEv();
      emitCompletedSeries(next);
    }
  };

  const handleSafeCancel = () => {
    disarmSeries();
    setTorchOn(false);
    if (seriesStateRef.current.shots.length > 0 && isSeriesActivePhase(seriesStateRef.current.phase)) {
      const next = dispatchSeries({ type: 'CANCEL_SERIES' });
      if (next.shots.length > 0) {
        emitCompletedSeries(next);
        return;
      }
    }
    onCancel();
  };

  const inExtraShots = seriesState.phase === 'series_extra';
  const inActiveSeriesStep =
    seriesState.phase === 'series_tilt_left' ||
    seriesState.phase === 'series_tilt_right' ||
    seriesState.phase === 'series_torch_rot90';
  const activeSeriesRole = getActiveSeriesRole(seriesState.phase);
  const currentAngleEval: TargetAngleEvaluation | null =
    inActiveSeriesStep && activeSeriesRole && activeSeriesRole !== 'extra'
      ? evaluateTargetAngle(orientation.relativeAngles, activeSeriesRole)
      : null;
  const stepNum = getSeriesStepNumber(seriesState.phase);
  const seriesHeaderSubtitle =
    seriesState.phase === 'series_tilt_left'
      ? `Winkel ${stepNum}/${seriesState.totalSteps} · Links kippen`
      : seriesState.phase === 'series_tilt_right'
        ? `Winkel ${stepNum}/${seriesState.totalSteps} · Rechts kippen`
        : inExtraShots
          ? `${seriesState.shots.length} Bilder aufgenommen`
        : seriesState.phase === 'series_torch_rot90'
          ? `Winkel ${stepNum}/${seriesState.totalSteps} · Quer 90°`
          : null;

  const ringStrokeColor =
    ringState === 'green' ? '#22C55E' : ringState === 'yellow' ? '#F59E0B' : '#EF4444';

  const guidanceBgClass =
    freezeStatus === 'verifying'
      ? 'border-white/45 bg-[#1F2421]/92 text-white'
      : freezeStatus === 'accepted'
        ? 'border-[#4ADE80]/70 bg-[#155E34]/95 text-white'
        : freezeStatus === 'refocusing'
          ? 'border-[#FBBF24]/75 bg-[#784A0A]/95 text-white'
          : ringState === 'green'
            ? 'border-[#4ADE80]/60 bg-[#14532D]/92 text-[#ECFDF5]'
            : ringState === 'yellow'
              ? 'border-[#FBBF24]/60 bg-[#1B1710]/90 text-white'
              : 'border-white/20 bg-[#181918]/90 text-white';

  // Responsive fingertip oval geometry that fits cleanly on both portrait mobile and landscape desktop
  const ovalRx = Math.round(Math.min(viewport.w * 0.29, viewport.h * 0.18, 136));
  const ovalRy = Math.round(ovalRx * 1.36);
  const ovalCx = Math.round(viewport.w / 2);
  const ovalCy = Math.round(viewport.h * 0.46);
  const progRx = ovalRx + 8;
  const progRy = ovalRy + 8;
  const ovalPerimeter = Math.round(
    2 * Math.PI * Math.sqrt((progRx * progRx + progRy * progRy) / 2),
  );
  const progressOffset = ovalPerimeter * (1 - holdProgress);

  // Guaranteed high-contrast target contour inside the exact visible oval coordinate system
  const activeContourPoints = inActiveSeriesStep
    ? baseSeriesGeo?.contourPoints && baseSeriesGeo.contourPoints.length >= 8
      ? baseSeriesGeo.contourPoints
      : buildFallbackEllipseContour()
    : null;

  const firstShotOutlinePoints =
    (inActiveSeriesStep || inExtraShots) && baseOutline
      ? mapOutlineToViewport(baseOutline, viewport.w, viewport.h)
          .map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
          .join(' ')
      : null;

  // Follows later zoom changes around the preview center and turns with the rot90 step
  let firstShotOutlineTransform: string | undefined;
  if (baseOutline && firstShotOutlinePoints) {
    const zoomRatio = currentZoom / baseOutline.zoom;
    const points = mapOutlineToViewport(baseOutline, viewport.w, viewport.h);
    const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
    const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
    firstShotOutlineTransform = [
      `translate(${viewport.w / 2} ${viewport.h / 2}) scale(${zoomRatio})`,
      `translate(${-viewport.w / 2} ${-viewport.h / 2})`,
      activeSeriesRole === 'torch_rot90' ? `rotate(90 ${cx} ${cy})` : '',
    ].join(' ');
  }

  const dashedContourSvgPoints = activeContourPoints
    ? activeContourPoints
        .map((pt) => {
          const x = ovalCx - ovalRx + pt.x * ovalRx * 2;
          const y = ovalCy - ovalRy + pt.y * ovalRy * 2;
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ')
    : null;

  // Target center crosshair & live finger center dot mapped into exact oval coordinates
  const targetCenterNormX =
    baseSeriesGeo && baseSeriesGeo.valid && !baseSeriesGeo.usedFallbackContour
      ? baseSeriesGeo.centerX
      : 0.5;
  const targetCenterNormY =
    baseSeriesGeo && baseSeriesGeo.valid && !baseSeriesGeo.usedFallbackContour
      ? baseSeriesGeo.centerY
      : 0.52;
  const targetCenterX = ovalCx - ovalRx + targetCenterNormX * ovalRx * 2;
  const targetCenterY = ovalCy - ovalRy + targetCenterNormY * ovalRy * 2;
  const liveCenterX =
    liveSeriesGeo?.valid
      ? ovalCx - ovalRx + liveSeriesGeo.centerX * ovalRx * 2
      : ovalCx;
  const liveCenterY =
    liveSeriesGeo?.valid
      ? ovalCy - ovalRy + liveSeriesGeo.centerY * ovalRy * 2
      : ovalCy;
  const seriesGeometryOk = liveSeriesMatch ? liveSeriesMatch.matchOk : true;
  const liveCenterOk = (liveSeriesMatch?.centerDelta ?? 0) <= 0.22;
  const distanceInOkZone =
    smoothedScaleRatio >= SERIES_SCALE_MIN && smoothedScaleRatio <= SERIES_SCALE_MAX;
  // Map scaleRatio [0.50 .. 1.60] -> [0% .. 100%] on the calm distance balance scale
  const distanceMarkerPct = Math.max(
    4,
    Math.min(96, ((smoothedScaleRatio - 0.5) / (1.6 - 0.5)) * 100),
  );
  const distanceOkLeftPct = ((SERIES_SCALE_MIN - 0.5) / (1.6 - 0.5)) * 100;
  const distanceOkWidthPct = ((SERIES_SCALE_MAX - SERIES_SCALE_MIN) / (1.6 - 0.5)) * 100;

  const displayedGuidanceText =
    freezeStatus !== 'live' && freezeMessage ? freezeMessage : guidanceText;

  return (
    <div
      data-testid="camera-assistant-screen"
      className="fixed inset-0 z-40 flex flex-col overflow-hidden bg-[#0D0E0D] text-white select-none"
    >
      {/* Hidden file input triggered from the Settings bottom sheet */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => {
          setSettingsSheetOpen(false);
          void handleFallbackFileUpload(e.target.files);
        }}
        className="sr-only"
      />

      {/* Background Video (when physical rear camera is active & Linien-Ansicht is off) */}
      <video
        ref={videoRef}
        playsInline
        muted
        className={`absolute inset-0 h-full w-full object-cover transition-transform duration-150 ${
          cameraMode === 'live' && !lineMode ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
        style={{ transform: hardwareZoomActive ? 'none' : `scale(${currentZoom})` }}
      />

      {/* Display Canvas (compact 216x288 for ultra-low-latency live Linien-Ansicht or simulated camera) */}
      <canvas
        ref={displayCanvasRef}
        width={216}
        height={288}
        className={`absolute inset-0 h-full w-full object-cover ${
          cameraMode === 'simulated' || lineMode ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      />

      {/* Frozen still-frame overlay while checking sharpness */}
      {frozenFrameDataUrl && (
        <img
          src={frozenFrameDataUrl}
          alt="Eingefrorene Aufnahme zur Schärfeprüfung"
          className="pointer-events-none absolute inset-0 z-10 h-full w-full object-cover"
        />
      )}

      {/* CENTER ZONE: Darkened surround + calm colored oval + high-contrast target outline + crosshair + combined view-change arc */}
      <div className="pointer-events-none absolute inset-0 z-[12]">
        <svg
          width={viewport.w}
          height={viewport.h}
          viewBox={`0 0 ${viewport.w} ${viewport.h}`}
          className="h-full w-full"
          aria-hidden="true"
        >
          <defs>
            <mask id="finger-oval-cutout">
              <rect width={viewport.w} height={viewport.h} fill="white" />
              <ellipse cx={ovalCx} cy={ovalCy} rx={ovalRx} ry={ovalRy} fill="black" />
            </mask>
            <clipPath id="finger-oval-inner-clip">
              <ellipse cx={ovalCx} cy={ovalCy} rx={ovalRx - 3} ry={ovalRy - 3} />
            </clipPath>
          </defs>

          {/* Dimmed area outside oval */}
          <rect
            width={viewport.w}
            height={viewport.h}
            fill="rgba(8, 9, 8, 0.66)"
            mask="url(#finger-oval-cutout)"
          />

          {/* Solid outline of the first shot, placed exactly where it was captured */}
          {firstShotOutlinePoints && !frozenFrameDataUrl && (
            <g
              data-testid="camera-series-first-shot-outline"
              transform={firstShotOutlineTransform}
              fill="none"
              strokeLinejoin="round"
            >
              <polygon
                points={firstShotOutlinePoints}
                stroke="rgba(0, 0, 0, 0.75)"
                strokeWidth="7"
                vectorEffect="non-scaling-stroke"
              />
              <polygon
                points={firstShotOutlinePoints}
                stroke="#22D3EE"
                strokeWidth="3"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )}

          {/* High-contrast double-stroke target outline + position crosshair during guided series (steps 2–4) */}
          {dashedContourSvgPoints && !frozenFrameDataUrl && (
            <g
              clipPath="url(#finger-oval-inner-clip)"
              data-testid="camera-series-contour-guide"
            >
              <g
                transform={
                  activeSeriesRole === 'torch_rot90'
                    ? `rotate(90 ${ovalCx} ${ovalCy})`
                    : undefined
                }
              >
                {!firstShotOutlinePoints && (
                  <>
                    {/* Dark backing shadow stroke for guaranteed visibility on bright skin & dark gloves */}
                    <polygon
                      points={dashedContourSvgPoints}
                      fill="none"
                      stroke="rgba(0, 0, 0, 0.65)"
                      strokeWidth="5"
                      strokeDasharray="8 6"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                    {/* Crisp high-contrast primary dashed contour (green when scale+position OK, amber when adjusting) */}
                    <polygon
                      points={dashedContourSvgPoints}
                      fill="none"
                      stroke={seriesGeometryOk ? '#22C55E' : '#F59E0B'}
                      strokeWidth="2.6"
                      strokeDasharray="8 6"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  </>
                )}
                {/* Calm target center ring (r = 10 px) */}
                <g data-testid="camera-series-target-crosshair">
                  <circle
                    cx={targetCenterX}
                    cy={targetCenterY}
                    r="10"
                    fill="none"
                    stroke="rgba(0, 0, 0, 0.65)"
                    strokeWidth="3.5"
                  />
                  <circle
                    cx={targetCenterX}
                    cy={targetCenterY}
                    r="10"
                    fill="none"
                    stroke={liveCenterOk ? '#22C55E' : '#F59E0B'}
                    strokeWidth="1.8"
                  />
                  <line
                    x1={targetCenterX - 14}
                    y1={targetCenterY}
                    x2={targetCenterX - 6}
                    y2={targetCenterY}
                    stroke="rgba(255, 255, 255, 0.85)"
                    strokeWidth="1.4"
                  />
                  <line
                    x1={targetCenterX + 6}
                    y1={targetCenterY}
                    x2={targetCenterX + 14}
                    y2={targetCenterY}
                    stroke="rgba(255, 255, 255, 0.85)"
                    strokeWidth="1.4"
                  />
                  <line
                    x1={targetCenterX}
                    y1={targetCenterY - 14}
                    x2={targetCenterX}
                    y2={targetCenterY - 6}
                    stroke="rgba(255, 255, 255, 0.85)"
                    strokeWidth="1.4"
                  />
                  <line
                    x1={targetCenterX}
                    y1={targetCenterY + 6}
                    x2={targetCenterX}
                    y2={targetCenterY + 14}
                    stroke="rgba(255, 255, 255, 0.85)"
                    strokeWidth="1.4"
                  />
                </g>
              </g>

              {/* Live fingertip center dot (r = 5 px, green inside target ring, amber outside) */}
              <circle
                data-testid="camera-series-live-dot"
                cx={liveCenterX}
                cy={liveCenterY}
                r="5"
                fill={liveCenterOk ? '#22C55E' : '#F59E0B'}
                stroke="#FFFFFF"
                strokeWidth="1.6"
              />
            </g>
          )}

          {/* Calm base status ring */}
          <ellipse
            cx={ovalCx}
            cy={ovalCy}
            rx={ovalRx}
            ry={ovalRy}
            fill="none"
            stroke={ringStrokeColor}
            strokeWidth="4"
            strokeOpacity="0.95"
            style={{ transition: 'stroke 120ms ease' }}
          />

          {/* Combined Camera-OR-Finger progress arc hugging the fingertip oval during active series */}
          {inActiveSeriesStep && activeSeriesRole && (() => {
            const arcRx = ovalRx + 16;
            const arcRy = ovalRy + 16;
            const isLeft = activeSeriesRole === 'tilt_left';
            const isRight = activeSeriesRole === 'tilt_right';
            const pt = (deg: number) => {
              const rad = (deg * Math.PI) / 180;
              return {
                x: ovalCx + Math.cos(rad) * arcRx,
                y: ovalCy + Math.sin(rad) * arcRy,
              };
            };
            const trackStart = isLeft ? 144 : isRight ? -36 : -112;
            const trackEnd = isLeft ? 216 : isRight ? 36 : -12;
            const targetStart = isLeft ? 168 : isRight ? -12 : -72;
            const targetEnd = isLeft ? 192 : isRight ? 12 : -48;
            const p0 = pt(trackStart);
            const p1 = pt(trackEnd);
            const t0 = pt(targetStart);
            const t1 = pt(targetEnd);
            const midAngle = (trackStart + trackEnd) / 2;
            const halfSpan = (trackEnd - trackStart) * 0.44;
            const combinedProgress =
              liveViewChange?.viewChangeProgress ?? currentAngleEval?.progress ?? 0;
            const inTarget = Boolean(
              liveViewChange ? liveViewChange.viewChangeOk : currentAngleEval?.inTarget,
            );
            // Dot moves from trackStart toward center target as EITHER phone OR finger tilts/rotates
            const dotAngle = inTarget
              ? midAngle
              : trackStart + combinedProgress * (midAngle - trackStart);
            const clampedDotAngle = Math.max(
              trackStart,
              Math.min(trackEnd, Number.isFinite(dotAngle) ? dotAngle : midAngle - halfSpan),
            );
            const dotPt = pt(clampedDotAngle);

            return (
              <g data-testid="camera-oval-gyro-arc">
                <path
                  d={`M ${p0.x} ${p0.y} A ${arcRx} ${arcRy} 0 0 1 ${p1.x} ${p1.y}`}
                  fill="none"
                  stroke="rgba(0, 0, 0, 0.5)"
                  strokeWidth="10"
                  strokeLinecap="round"
                />
                <path
                  d={`M ${p0.x} ${p0.y} A ${arcRx} ${arcRy} 0 0 1 ${p1.x} ${p1.y}`}
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.28)"
                  strokeWidth="5"
                  strokeLinecap="round"
                />
                <path
                  d={`M ${t0.x} ${t0.y} A ${arcRx} ${arcRy} 0 0 1 ${t1.x} ${t1.y}`}
                  fill="none"
                  stroke={inTarget ? '#22C55E' : '#4ADE80'}
                  strokeWidth={inTarget ? '8' : '6'}
                  strokeLinecap="round"
                />
                <circle
                  cx={dotPt.x}
                  cy={dotPt.y}
                  r={inTarget ? 9 : 7.5}
                  fill={inTarget ? '#22C55E' : '#F59E0B'}
                  stroke="#FFFFFF"
                  strokeWidth="2"
                />
              </g>
            );
          })()}

          {/* Smooth circular auto-capture progress ring when stable green */}
          {ringState === 'green' &&
            autoTriggerEnabled &&
            holdProgress > 0 && (
              <ellipse
                cx={ovalCx}
                cy={ovalCy}
                rx={progRx}
                ry={progRy}
                fill="none"
                stroke="#4ADE80"
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeDasharray={ovalPerimeter}
                strokeDashoffset={progressOffset}
              />
            )}
        </svg>

        {/* Below-oval calm feedback: compact live distance balance scale (steps 2–4 only) + SINGLE guidance line */}
        <div
          style={{
            left: `${ovalCx}px`,
            top: `${Math.min(viewport.h - 208, ovalCy + ovalRy + 14)}px`,
            transform: 'translateX(-50%)',
          }}
          className="pointer-events-none absolute z-[25] flex w-[calc(100%-2rem)] max-w-sm flex-col items-center gap-1.5"
        >
          {inActiveSeriesStep && freezeStatus === 'live' && (
            <div
              data-testid="camera-distance-meter"
              className="w-60 rounded-full border border-white/15 bg-black/72 px-3 py-1.5 shadow-md backdrop-blur-md"
            >
              <div className="mb-1 flex items-center justify-between text-[10px] font-semibold tracking-tight">
                <span className={smoothedScaleRatio < SERIES_SCALE_MIN ? 'text-[#FBBF24]' : 'text-white/60'}>
                  Näher
                </span>
                <span className={distanceInOkZone ? 'text-[#4ADE80]' : 'text-white/75'}>
                  Abstand OK
                </span>
                <span className={smoothedScaleRatio > SERIES_SCALE_MAX ? 'text-[#FBBF24]' : 'text-white/60'}>
                  Weiter weg
                </span>
              </div>
              <div className="relative h-2 w-full overflow-hidden rounded-full bg-white/15">
                <div
                  className="absolute top-0 bottom-0 rounded-full bg-[#22C55E]/45"
                  style={{
                    left: `${distanceOkLeftPct.toFixed(1)}%`,
                    width: `${distanceOkWidthPct.toFixed(1)}%`,
                  }}
                />
                <div
                  className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white shadow transition-all duration-100 ${
                    distanceInOkZone ? 'bg-[#22C55E]' : 'bg-[#F59E0B]'
                  }`}
                  style={{ left: `${distanceMarkerPct.toFixed(1)}%` }}
                />
              </div>
            </div>
          )}

          <div
            role="status"
            aria-live="polite"
            data-testid="camera-guidance"
            className={`inline-flex max-w-full items-center gap-2 rounded-full border px-3.5 py-1.5 text-center text-xs font-semibold shadow-md backdrop-blur-md transition-colors ${guidanceBgClass}`}
          >
            <span className="leading-snug">{displayedGuidanceText}</span>
            {inActiveSeriesStep &&
              freezeStatus === 'live' &&
              (() => {
                const isOk = Boolean(
                  liveViewChange ? liveViewChange.viewChangeOk : currentAngleEval?.inTarget,
                );
                const badgeText =
                  activeSeriesRole === 'torch_rot90' &&
                  liveViewChange?.visualRotDeltaDeg !== null &&
                  liveViewChange?.visualRotDeltaDeg !== undefined
                    ? `${Math.round(liveViewChange.visualRotDeltaDeg)}°`
                    : liveViewChange?.fingerTiltedOk && !liveViewChange.cameraTiltedOk
                      ? 'OK'
                      : seriesState.sensorMode === 'gyro' && currentAngleEval
                        ? `${currentAngleEval.dominantDeltaDeg > 0 ? '+' : ''}${Math.round(currentAngleEval.dominantDeltaDeg)}°`
                        : null;
                if (!badgeText) return null;
                return (
                  <span
                    className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                      isOk ? 'bg-[#22C55E] text-[#052E16]' : 'bg-white/15 text-[#FDE68A]'
                    }`}
                  >
                    {badgeText}
                  </span>
                );
              })()}
          </div>
          {inActiveSeriesStep && gapClosedToast && (
            <span className="rounded-full bg-[#22C55E]/90 px-2.5 py-0.5 text-[10px] font-bold text-[#052E16]">
              Spiegelung ausgeglichen
            </span>
          )}
        </div>
      </div>

      {/* White shutter flash */}
      {flashActive && (
        <div className="pointer-events-none absolute inset-0 z-50 bg-white/90 transition-opacity duration-150" />
      )}

      {/* ZONE 1 — SLIM SINGLE-ROW HEADER */}
      <header className="relative z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/75 via-black/35 to-transparent px-3 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 sm:px-6">
        <button
          type="button"
          onClick={handleSafeCancel}
          aria-label="Kamera verlassen"
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-md hover:bg-black/70"
        >
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="min-w-0 text-center">
          <p className="truncate text-sm font-semibold text-white">{personDisplayName}</p>
          {seriesHeaderSubtitle && (
            <p
              data-testid="camera-series-step-banner"
              className="text-[11px] font-medium text-[#A7F3D0] tabular-nums"
            >
              {seriesHeaderSubtitle}
            </p>
          )}
        </div>

        <button
          type="button"
          data-testid="camera-settings-btn"
          aria-expanded={settingsSheetOpen}
          aria-label="Kamera-Einstellungen"
          onClick={() => setSettingsSheetOpen(true)}
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-md hover:bg-black/70"
        >
          <Settings2 className="h-5 w-5" aria-hidden="true" />
        </button>
      </header>

      {/* CENTER SPACER (Oval lives here — tap to refocus on real phones) */}
      <button
        type="button"
        onClick={handleTapToFocus}
        aria-label="Tippen zum Scharfstellen"
        className="relative z-10 flex-1 bg-transparent focus:outline-none"
      />

      {/* Manual series armed: first shot waits until the finger is in place */}
      {seriesArmed && (
        <div
          data-testid="camera-series-armed-card"
          className="absolute inset-x-3 bottom-[170px] z-30 mx-auto flex max-w-md items-center justify-between gap-3 rounded-2xl border border-[#86EFAC]/35 bg-[#151A17]/95 p-3 text-white shadow-xl"
        >
          <p className="text-sm font-semibold leading-snug">
            Finger ausrichten
            <span className="block text-xs font-normal text-white/75">
              Danach löst die Kamera bei ruhigem Finger aus – oder den Auslöser drücken.
            </span>
          </p>
          <button
            type="button"
            data-testid="camera-series-armed-cancel-btn"
            onClick={disarmSeries}
            className="min-h-[46px] shrink-0 rounded-xl border border-white/15 bg-white/10 px-3.5 text-xs font-semibold hover:bg-white/15"
          >
            Abbrechen
          </button>
        </div>
      )}

      {/* GUIDED HARD-CASE SERIES OFFER CARD (calm, non-alarming) */}
      {seriesState.phase === 'series_offer' && (
        <div className="absolute inset-x-3 bottom-[106px] z-30 mx-auto max-w-md rounded-2xl border border-[#86EFAC]/35 bg-[#151A17]/95 p-4 text-white shadow-xl backdrop-blur-md">
          <p className="text-sm font-semibold leading-snug text-white">
            Schwer lesbare Haut erkannt – wir nehmen 3 kurze Winkel auf, um Spiegelungen
            auszugleichen.
          </p>
          <p className="mt-1 text-xs text-white/75">
            Ohne Zusatzlicht: einfach leicht nach links und rechts kippen.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              data-testid="series-offer-accept-btn"
              onClick={() => void handleAcceptSeriesOffer()}
              className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl bg-[#4A6B5D] px-3.5 text-xs font-semibold text-white hover:bg-[#3B574B]"
            >
              <Layers className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>3 Winkel aufnehmen</span>
            </button>
            <button
              type="button"
              data-testid="series-offer-decline-btn"
              onClick={handleDeclineSeriesOffer}
              className="flex min-h-[46px] items-center justify-center rounded-xl border border-white/20 bg-white/10 px-3.5 text-xs font-semibold text-white/90 hover:bg-white/15"
            >
              {seriesState.shots.length > 0 ? 'Nur Foto 1 nutzen' : 'Weiter mit Einzelbild'}
            </button>
          </div>
        </div>
      )}

      {/* OPTIONAL STEP 4 LED CONFIRMATION CARD */}
      {seriesState.phase === 'series_torch_confirm' && (
        <div className="absolute inset-x-3 bottom-[106px] z-30 mx-auto max-w-md rounded-2xl border border-[#FBBF24]/45 bg-[#1A1813]/95 p-4 text-white shadow-xl backdrop-blur-md">
          <div className="flex items-start gap-2.5">
            <RotateCw className="mt-0.5 h-5 w-5 shrink-0 text-[#FBBF24]" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold leading-snug text-white">
                Noch 1 Aufnahme mit kurzem Licht – Handy einmal quer drehen (90°).
              </p>
              <p className="mt-1 text-xs text-white/75">
                Die Handy-LED beleuchtet flache Linien aus neuem Winkel mit Blendschutz.
              </p>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              data-testid="series-torch-confirm-btn"
              onClick={handleConfirmTorchStep}
              className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl bg-[#B08D57] px-3.5 text-xs font-semibold text-white hover:bg-[#997845]"
            >
              <Flashlight className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Mit Licht aufnehmen</span>
            </button>
            <button
              type="button"
              data-testid="series-torch-skip-btn"
              onClick={handleSkipTorchStep}
              className="flex min-h-[46px] items-center justify-center rounded-xl border border-white/20 bg-white/10 px-3.5 text-xs font-semibold text-white/90 hover:bg-white/15"
            >
              Ohne Licht abschließen
            </button>
          </div>
        </div>
      )}

      {/* QUIET SERIES ACTION LINKS & OPTIONAL CONTRAST SLIDER ABOVE FOOTER */}
      <div className="relative z-20 mx-auto w-full max-w-md space-y-2 px-4 pb-2">
        {inActiveSeriesStep && (
          <div className="flex items-center justify-center gap-5">
            <button
              type="button"
              data-testid="series-skip-step-btn"
              onClick={handleSkipCurrentSeriesStep}
              className="inline-flex min-h-[34px] items-center gap-1 text-xs font-medium text-white/80 hover:text-white"
            >
              <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Überspringen</span>
            </button>
            <button
              type="button"
              data-testid="series-finish-early-btn"
              onClick={handleFinishSeriesNow}
              className="inline-flex min-h-[34px] items-center gap-1 text-xs font-semibold text-[#A7F3D0] hover:text-white"
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Fertig ({seriesState.shots.length} behalten)</span>
            </button>
          </div>
        )}

        {inExtraShots && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              data-testid="series-extra-shot-btn"
              disabled={capturing}
              onClick={() => void triggerCapture(true)}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-white/25 bg-black/65 px-3 text-xs font-semibold text-white disabled:opacity-60"
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
              <span>Weiteres Bild aufnehmen</span>
            </button>
            <button
              type="button"
              data-testid="series-complete-btn"
              disabled={capturing}
              onClick={handleFinishSeriesNow}
              className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-[#4A6B5D] px-3 text-xs font-semibold text-white disabled:opacity-60"
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              <span>Serie abschließen ({seriesState.shots.length})</span>
            </button>
          </div>
        )}

        {lineMode && (
          <div className="flex items-center gap-3 rounded-2xl bg-black/65 px-4 py-2 backdrop-blur-md">
            <label
              htmlFor="camera-line-contrast"
              className="text-xs font-medium text-white/90 whitespace-nowrap"
            >
              Linien-Kontrast
            </label>
            <input
              id="camera-line-contrast"
              type="range"
              min={20}
              max={95}
              value={lineContrast}
              onChange={(e) => setLineContrast(Number(e.target.value))}
              className="atelier-slider flex-1"
            />
            <span className="w-9 text-right text-xs font-semibold text-white tabular-nums">
              {lineContrast} %
            </span>
          </div>
        )}
      </div>

      {/* ZONE 3 — CLEAN 3-CONTROL THUMB-ZONE FOOTER (Licht | Shutter | Linien) */}
      <footer className="relative z-20 border-t border-white/10 bg-[#101211]/92 px-6 pt-3 pb-[max(1.25rem,calc(0.75rem+env(safe-area-inset-bottom)))] backdrop-blur-md">
        <div className="mx-auto grid max-w-sm grid-cols-3 items-center gap-4">
          {/* Left: Licht */}
          <div className="flex justify-start">
            <button
              type="button"
              data-testid="camera-torch-btn"
              aria-pressed={torchOn}
              onClick={handleToggleTorch}
              className={`flex min-h-[54px] min-w-[74px] flex-col items-center justify-center gap-1 rounded-2xl px-3 text-xs font-medium transition-colors ${
                torchOn
                  ? 'bg-[#B08D57] text-white'
                  : 'text-white/85 hover:bg-white/10 hover:text-white'
              }`}
            >
              {torchOn ? (
                <Flashlight className="h-5 w-5" aria-hidden="true" />
              ) : (
                <FlashlightOff className="h-5 w-5" aria-hidden="true" />
              )}
              <span>Licht</span>
            </button>
          </div>

          {/* Center: Large Shutter */}
          <div className="flex justify-center">
            <button
              type="button"
              data-testid="camera-shutter-btn"
              disabled={capturing}
              onClick={() => void triggerCapture(true)}
              aria-label="Manuell auslösen"
              className="flex h-[70px] w-[70px] items-center justify-center rounded-full border-4 border-white bg-white/15 p-1 transition-transform active:scale-95 disabled:opacity-60"
            >
              <span className="flex h-full w-full items-center justify-center rounded-full bg-white text-[#141514]">
                <Camera className="h-6 w-6" aria-hidden="true" />
              </span>
            </button>
          </div>

          {/* Right: Linien */}
          <div className="flex justify-end">
            <button
              type="button"
              data-testid="camera-lines-btn"
              aria-pressed={lineMode}
              onClick={() => setLineMode((v) => !v)}
              className={`flex min-h-[54px] min-w-[74px] flex-col items-center justify-center gap-1 rounded-2xl px-3 text-xs font-medium transition-colors ${
                lineMode
                  ? 'bg-[#4A6B5D] text-white'
                  : 'text-white/85 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Contrast className="h-5 w-5" aria-hidden="true" />
              <span>Linien</span>
            </button>
          </div>
        </div>
      </footer>

      {/* COMPACT CAMERA SETTINGS BOTTOM SHEET */}
      {settingsSheetOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-xs"
          onClick={() => setSettingsSheetOpen(false)}
        >
          <div
            data-testid="camera-settings-sheet"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-t-3xl border-t border-white/15 bg-[#171918] px-5 pt-4 pb-[max(1.5rem,calc(1rem+env(safe-area-inset-bottom)))] text-white shadow-2xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">Kamera-Einstellungen</h2>
              <button
                type="button"
                aria-label="Einstellungen schließen"
                onClick={() => setSettingsSheetOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white/85 hover:bg-white/20"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-3.5 text-sm">
              {/* Stillness Level */}
              <div>
                <p className="mb-1.5 text-xs font-medium text-white/70">Ruhighalten</p>
                <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-white/8 p-1">
                  {(['relaxed', 'medium', 'strict'] as StillnessLevel[]).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      data-testid={`camera-stillness-${lvl}`}
                      onClick={() => handleSelectStillnessLevel(lvl)}
                      className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors ${
                        stillnessLevel === lvl
                          ? 'bg-[#4A6B5D] text-white'
                          : 'text-white/75 hover:text-white'
                      }`}
                    >
                      {STILLNESS_CONFIG[lvl].shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              {/* Senioren-Modus & Auto-Auslöser */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="camera-senior-mode-btn"
                  aria-pressed={seniorMode}
                  onClick={handleToggleSeniorMode}
                  className={`flex min-h-[44px] items-center justify-between rounded-xl border px-3 text-xs font-semibold transition-colors ${
                    seniorMode
                      ? 'border-[#86EFAC]/50 bg-[#4A6B5D] text-white'
                      : 'border-white/15 bg-white/5 text-white/85'
                  }`}
                >
                  <span>Senioren-Modus</span>
                  <span>{seniorMode ? 'An' : 'Aus'}</span>
                </button>

                <button
                  type="button"
                  data-testid="camera-autotrigger-btn"
                  aria-pressed={autoTriggerEnabled}
                  onClick={() => {
                    setAutoTriggerEnabled((v) => !v);
                    greenSinceRef.current = null;
                    setHoldProgress(0);
                  }}
                  className={`flex min-h-[44px] items-center justify-between rounded-xl border px-3 text-xs font-semibold transition-colors ${
                    autoTriggerEnabled
                      ? 'border-[#86EFAC]/50 bg-[#4A6B5D] text-white'
                      : 'border-white/15 bg-white/5 text-white/85'
                  }`}
                >
                  <span>Auto-Auslöser</span>
                  <span>{autoTriggerEnabled ? 'An' : 'Aus'}</span>
                </button>
              </div>

              {/* Zoom & EV row */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="camera-zoom-btn"
                  onClick={handleCycleZoomMode}
                  className="flex min-h-[44px] items-center justify-between rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-semibold text-white/90 hover:bg-white/10"
                >
                  <span>Zoom</span>
                  <span className="tabular-nums text-[#A7F3D0]">
                    {autoZoomEnabled ? `Auto ${formatZoomLabel(currentZoom)}` : formatZoomLabel(currentZoom)}
                  </span>
                </button>

                {cameraMode === 'live' && evSupported && appliedEvValue !== null ? (
                  <button
                    type="button"
                    data-testid="camera-ev-cycle-btn"
                    onClick={handleCycleEvOffset}
                    className="flex min-h-[44px] items-center justify-between rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-semibold text-white/90 hover:bg-white/10"
                  >
                    <span>EV-Korrektur</span>
                    <span className="tabular-nums text-[#FDE68A]">
                      {appliedEvValue > 0 ? `+${appliedEvValue.toFixed(1)}` : appliedEvValue.toFixed(1)} EV
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={cameraMode !== 'live' || rearLenses.length < 2}
                    onClick={() => void handleCycleRearLens()}
                    className="flex min-h-[44px] items-center justify-between rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-semibold text-white/90 hover:bg-white/10 disabled:opacity-45"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <SwitchCamera className="h-3.5 w-3.5" aria-hidden="true" />
                      Linse
                    </span>
                    <span className="tabular-nums">
                      {rearLenses.length > 1
                        ? `${Math.max(1, rearLenses.findIndex((l) => l.deviceId === activeLensId) + 1)}/${rearLenses.length}`
                        : 'Standard'}
                    </span>
                  </button>
                )}
              </div>

              {cameraMode === 'live' && evSupported && appliedEvValue !== null && rearLenses.length > 1 && (
                <button
                  type="button"
                  onClick={() => void handleCycleRearLens()}
                  className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-semibold text-white/90 hover:bg-white/10"
                >
                  <span className="inline-flex items-center gap-2">
                    <SwitchCamera className="h-4 w-4 text-[#86EFAC]" aria-hidden="true" />
                    Linse wechseln
                  </span>
                  <span className="text-white/70">
                    {rearLenses.find((l) => l.deviceId === activeLensId)?.displayLabel || 'Kamera'}
                  </span>
                </button>
              )}

              {/* Actions: Start Series & Load Photo / Inkpad */}
              <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
                {seriesState.phase === 'single_idle' && (
                  <button
                    type="button"
                    data-testid="camera-manual-series-btn"
                    onClick={() => {
                      setSettingsSheetOpen(false);
                      void handleManualStartSeries();
                    }}
                    className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[#86EFAC]/35 bg-[#1B3A2C] px-3 text-xs font-semibold text-[#ECFDF5] hover:bg-[#234B39]"
                  >
                    <Layers className="h-4 w-4" aria-hidden="true" />
                    <span>Mehrwinkel-Serie starten</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="camera-upload-file-btn"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/15"
                >
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                  <span>Foto / Tuschpad laden</span>
                </button>
              </div>

              {/* Demo-Kamera condition switcher (only when no physical rear camera is present) */}
              {cameraMode === 'simulated' && (
                <div className="border-t border-white/10 pt-3">
                  <p className="mb-1.5 text-xs font-medium text-white/70">Demo-Kamera Zustand</p>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['optimal', 'shaky', 'dark', 'glare'] as DemoCameraCondition[]).map((cond) => (
                      <button
                        key={cond}
                        type="button"
                        data-testid={`demo-cam-${cond}`}
                        onClick={() => {
                          setDemoCondition(cond);
                          greenSinceRef.current = null;
                          setHoldProgress(0);
                        }}
                        className={`min-h-[36px] rounded-lg text-[11px] font-semibold transition-colors ${
                          demoCondition === cond
                            ? 'bg-white text-[#141514]'
                            : 'bg-white/10 text-white/80 hover:bg-white/15'
                        }`}
                      >
                        {cond === 'optimal'
                          ? 'Scharf'
                          : cond === 'shaky'
                            ? 'Unruhig'
                            : cond === 'dark'
                              ? 'Dunkel'
                              : 'Glanz'}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
