import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import {
  ArrowLeft,
  Camera,
  Check,
  Contrast,
  Flashlight,
  FlashlightOff,
  Focus,
  Hand,
  ImagePlus,
  Pause,
  Play,
  SwitchCamera,
  ZoomIn,
} from 'lucide-react';
import type { TriggerSensitivity } from '../../field/types';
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
  cycleStillnessLevel,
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
import type { FingerprintPattern } from '../../utils/fingerprintGenerator';

export interface RawCapturedShot {
  originalDataUrl: string;
  contrastPreviewDataUrl: string;
  qualityScore: number;
  qualityLabel: string;
  qualityLevel?: CaptureQualityLevel;
  width: number;
  height: number;
}

interface CameraAssistantViewProps {
  personDisplayName: string;
  existingCaptureCount: number;
  sensitivity: TriggerSensitivity;
  onCancel: () => void;
  onCaptured: (shot: RawCapturedShot) => void;
}

const LINE_MODE_INTERVAL_MS = 42; // ~24 FPS keeps mobile GPU & CPU smooth with near-zero latency
const DEMO_PATTERNS: FingerprintPattern[] = ['whorl', 'loop-right', 'loop-left', 'arch'];
const PREFERRED_LENS_STORAGE_KEY = 'abdruckmobil_preferred_lens_v1';

export function CameraAssistantView({
  personDisplayName,
  existingCaptureCount,
  sensitivity,
  onCancel,
  onCaptured,
}: CameraAssistantViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement>(null);
  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const simCamRef = useRef<SimulatedFingerprintCamera | null>(null);
  const hardwareZoomActiveRef = useRef(false);

  const [cameraMode, setCameraMode] = useState<'initializing' | 'live' | 'simulated'>('initializing');
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [autoZoomEnabled, setAutoZoomEnabled] = useState(true);
  const [manualZoomIndex, setManualZoomIndex] = useState<number>(2);
  const [currentZoom, setCurrentZoom] = useState<number>(1.8); // Smart starting zoom for shadow-free framing
  const [hardwareZoomActive, setHardwareZoomActive] = useState(false);
  const [rearLenses, setRearLenses] = useState<RearLensOption[]>([]);
  const [activeLensId, setActiveLensId] = useState<string>('');
  const [autofocusSupported, setAutofocusSupported] = useState(false);
  const [focusPulseActive, setFocusPulseActive] = useState(false);
  const [lineMode, setLineMode] = useState(false);
  const [lineContrast, setLineContrast] = useState(65);
  const [autoTriggerEnabled, setAutoTriggerEnabled] = useState(true);
  const [stillnessLevel, setStillnessLevel] = useState<StillnessLevel>(() =>
    loadPreferredStillnessLevel(),
  );
  const [demoCondition, setDemoCondition] = useState<DemoCameraCondition>('optimal');

  const [ringState, setRingState] = useState<LiveRingState>('red');
  const [guidanceText, setGuidanceText] = useState('Finger mittig in das Oval halten');
  const [sharpnessOk, setSharpnessOk] = useState(false);
  const [lightOk, setLightOk] = useState(false);
  const [steadyOk, setSteadyOk] = useState(false);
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
  const autoTriggerRef = useRef(autoTriggerEnabled);
  const stillnessLevelRef = useRef<StillnessLevel>(stillnessLevel);
  const sensitivityRef = useRef(sensitivity);
  const demoConditionRef = useRef(demoCondition);
  const onCapturedRef = useRef(onCaptured);

  lineModeRef.current = lineMode;
  lineContrastRef.current = lineContrast;
  zoomRef.current = currentZoom;
  autoZoomEnabledRef.current = autoZoomEnabled;
  torchRef.current = torchOn;
  autoTriggerRef.current = autoTriggerEnabled;
  stillnessLevelRef.current = stillnessLevel;
  sensitivityRef.current = sensitivity;
  demoConditionRef.current = demoCondition;
  onCapturedRef.current = onCaptured;

  const activeStillnessConfig = STILLNESS_CONFIG[stillnessLevel];

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    SystemBars.setStyle({ style: SystemBarsStyle.Dark }).catch(() => {});
    return () => {
      SystemBars.setStyle({ style: SystemBarsStyle.Light }).catch(() => {});
    };
  }, []);

  const handleCycleStillnessLevel = useCallback(() => {
    setStillnessLevel((prev) => {
      const next = cycleStillnessLevel(prev);
      savePreferredStillnessLevel(next);
      return next;
    });
    greenSinceRef.current = null;
    lastGreenAtRef.current = null;
    setHoldProgress(0);
  }, []);

  const pulseAutofocus = useCallback(() => {
    setFocusPulseActive(true);
    window.setTimeout(() => setFocusPulseActive(false), 650);
    if (!streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return;
    const caps = track.getCapabilities() as Record<string, unknown>;
    const modes = Array.isArray(caps.focusMode) ? (caps.focusMode as string[]) : [];
    const preserveTorch = Boolean(torchRef.current || caps.torch);
    if (modes.includes('single-shot')) {
      const singleShotConstraint: Record<string, unknown> = { focusMode: 'single-shot' };
      if (preserveTorch) {
        singleShotConstraint.torch = torchRef.current;
      }
      track
        .applyConstraints({
          advanced: [singleShotConstraint as MediaTrackConstraintSet],
        })
        .then(() => {
          if (modes.includes('continuous')) {
            setTimeout(() => {
              const continuousConstraint: Record<string, unknown> = { focusMode: 'continuous' };
              if (Boolean(torchRef.current || caps.torch)) {
                continuousConstraint.torch = torchRef.current;
              }
              track
                .applyConstraints({
                  advanced: [continuousConstraint as MediaTrackConstraintSet],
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

        const video = videoRef.current;
        if (cameraMode === 'live' && video && video.videoWidth > 0 && video.videoHeight > 0) {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const digitalZoom = hardwareZoomActiveRef.current ? 1 : zoomRef.current;
          const cropW = Math.round(vw / digitalZoom);
          const cropH = Math.round(vh / digitalZoom);
          const sx = Math.round((vw - cropW) / 2);
          const sy = Math.round((vh - cropH) / 2);

          const fullCanvas = document.createElement('canvas');
          fullCanvas.width = cropW;
          fullCanvas.height = cropH;
          const fctx = fullCanvas.getContext('2d')!;
          fctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, cropW, cropH);
          snapshotCanvas = fullCanvas;
          originalDataUrl = fullCanvas.toDataURL('image/jpeg', 0.94);
          width = cropW;
          height = cropH;
        } else if (simCamRef.current) {
          const snap = simCamRef.current.captureFullResolution(zoomRef.current, torchRef.current);
          originalDataUrl = snap.dataUrl;
          width = snap.width;
          height = snap.height;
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
            evalMetrics = analyzeOvalFrame({
              rgba: imgData.data,
              width: evalCanvas.width,
              height: evalCanvas.height,
              prevLuma: null,
              sensitivity: sensitivityRef.current,
              stillnessLevel: stillnessLevelRef.current,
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
        }

        // Brief visual freeze beat (~220ms) so the user clearly sees the check
        const previewPromise = createContrastPreviewDataUrl(
          originalDataUrl,
          lineContrastRef.current,
          sensitivityRef.current,
        );
        const [preview] = await Promise.all([
          previewPromise,
          new Promise((r) => setTimeout(r, 220)),
        ]);

        const decision = evaluateFrozenShot({
          sharpnessOk: evalMetrics ? evalMetrics.sharpnessOk : preview.qualityLevel !== 'poor',
          lightOk: evalMetrics ? evalMetrics.lightOk : true,
          sharpnessScore: evalMetrics ? evalMetrics.sharpnessScore : preview.qualityScore,
          ridgeCoverage: evalMetrics ? evalMetrics.ridgeCoverage : undefined,
          previewQualityLevel: preview.qualityLevel,
          nativeSharpnessScore,
          manualTrigger,
          sensitivity: sensitivityRef.current,
        });

        if (!decision.accepted) {
          // Blurred by micro-movement during capture -> show calm refocus feedback, trigger autofocus, and resume live camera
          setFreezeStatus('refocusing');
          setFreezeMessage(decision.feedbackText);
          if (decision.shouldRefocus) {
            pulseAutofocus();
          }
          await new Promise((r) => setTimeout(r, 520));
          prevLumaRef.current = null;
          greenSinceRef.current = null;
          lastGreenAtRef.current = null;
          setHoldProgress(0);
          setFrozenFrameDataUrl(null);
          setFreezeStatus('live');
          setFreezeMessage('');
          capturingRef.current = false;
          setCapturing(false);
          return;
        }

        // Sharp & accepted! Subtle haptic feedback + crisp confirmation before entering Review
        setFreezeStatus('accepted');
        setFreezeMessage(decision.feedbackText);
        setFlashActive(true);

        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(70);
          } catch {
            // ignore unsupported vibration
          }
        }

        await new Promise((r) => setTimeout(r, 220));
        setFlashActive(false);

        onCapturedRef.current({
          originalDataUrl,
          contrastPreviewDataUrl: preview.previewDataUrl,
          qualityScore: preview.qualityScore,
          qualityLabel: preview.qualityLabel,
          qualityLevel: preview.qualityLevel,
          width,
          height,
        });
      } catch {
        capturingRef.current = false;
        setCapturing(false);
        setFlashActive(false);
        setFrozenFrameDataUrl(null);
        setFreezeStatus('live');
        setFreezeMessage('');
      }
    },
    [cameraMode, pulseAutofocus],
  );

  const applyTrackHardwareSettings = useCallback(
    async (track: MediaStreamTrack, desiredZoom: number, desiredTorch?: boolean) => {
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

      // 2. Always keep reliable hardware continuous autofocus active
      const focusModes = Array.isArray(caps.focusMode) ? (caps.focusMode as string[]) : [];
      setAutofocusSupported(
        focusModes.includes('single-shot') || focusModes.includes('continuous'),
      );
      if (focusModes.includes('continuous')) {
        combinedAdvanced.focusMode = 'continuous';
      } else if (focusModes.includes('single-shot')) {
        combinedAdvanced.focusMode = 'single-shot';
      }

      // 3. Preserve active torch state so zoom/focus updates NEVER turn off the LED flashlight
      const wantTorch = desiredTorch ?? torchRef.current;
      if (hasTorchCap || wantTorch) {
        combinedAdvanced.torch = wantTorch;
      }

      if (Object.keys(combinedAdvanced).length > 0) {
        try {
          await track.applyConstraints({
            advanced: [combinedAdvanced as MediaTrackConstraintSet],
          });
          if ('zoom' in combinedAdvanced) {
            hardwareZoomActiveRef.current = true;
            setHardwareZoomActive(true);
          }
          return;
        } catch {
          // Combined constraint rejected by device -> fall back to applying individually
        }
      }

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

      if (wantTorch) {
        try {
          await track.applyConstraints({
            advanced: [{ torch: true } as MediaTrackConstraintSet],
          });
        } catch {
          // handled by dedicated torch effect + native Android fallback
        }
      }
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
        await applyTrackHardwareSettings(track, targetZoom);
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
    },
    [applyTrackHardwareSettings],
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
      const nativeTorch = (
        window as Window & {
          AbdruckAndroidTorch?: { setTorch?: (enabled: boolean) => boolean };
        }
      ).AbdruckAndroidTorch;
      try {
        nativeTorch?.setTorch?.(false);
      } catch {
        // ignore
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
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

  // Re-apply hardware zoom whenever user changes zoom step
  useEffect(() => {
    if (cameraMode !== 'live' || !streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (!track) return;
    void applyTrackHardwareSettings(track, currentZoom);
  }, [cameraMode, currentZoom, applyTrackHardwareSettings]);

  // Apply physical torch via WebRTC constraints AND native Android CameraManager fallback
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
      let appliedViaWebRtc = false;

      if (track) {
        // 1. Try standard Chromium/Android WebView advanced torch constraint (without gating on caps)
        try {
          await track.applyConstraints({
            advanced: [{ torch: torchOn } as MediaTrackConstraintSet],
          });
          const trackSettings =
            typeof track.getSettings === 'function'
              ? (track.getSettings() as Record<string, unknown>)
              : {};
          if (trackSettings.torch === torchOn || torchSupported) {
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
            if (trackSettings.torch === torchOn) {
              appliedViaWebRtc = true;
            }
          } catch {
            // fall through to native Android CameraManager torch
          }
        }
      }

      if (cancelled) return;

      // 2. Native Android CameraManager.setTorchMode fallback (essential on secondary Macro/Ultra-Wide lenses)
      if (!appliedViaWebRtc && nativeTorch?.setTorch) {
        try {
          const ok = nativeTorch.setTorch(torchOn);
          if (ok) return;
        } catch {
          // continue to main-lens switch fallback
        }
      } else if (!torchOn && nativeTorch?.setTorch) {
        // Ensure native torch is always turned off too when toggling light off
        try {
          nativeTorch.setTorch(false);
        } catch {
          // ignore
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
              await mainTrack
                .applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] })
                .catch(() => {});
            }
          }
        } catch {
          // ignore fallback error
        }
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
          });

          prevLumaRef.current = result.lumaFrame;
          latestScoreRef.current = {
            score: result.sharpnessScore,
            label: result.qualityRatingText,
          };

          setRingState(result.state);
          setSharpnessOk(result.sharpnessOk);
          setLightOk(result.lightOk);
          setSteadyOk(result.steadyOk);
          setGuidanceText(
            result.state === 'green' && !autoTriggerRef.current
              ? 'Perfekt – jetzt auf den Auslöser tippen'
              : result.guidanceText,
          );

          let nextHoldProgress = 0;
          let captureTriggered = false;

          if (autoTriggerRef.current) {
            const hold = updateHoldTimer({
              state: result.state,
              now,
              greenSince: greenSinceRef.current,
              lastGreenAt: lastGreenAtRef.current,
              holdDurationMs: activeStillness.holdDurationMs,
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

          if (!captureTriggered) {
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
  }, [cameraMode, triggerCapture]);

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
      );
      onCaptured({
        originalDataUrl: dataUrl,
        contrastPreviewDataUrl: preview.previewDataUrl,
        qualityScore: preview.qualityScore,
        qualityLabel: preview.qualityLabel,
        qualityLevel: preview.qualityLevel,
        width: preview.width,
        height: preview.height,
      });
    };
    reader.readAsDataURL(file);
  }

  const ringStrokeColor =
    ringState === 'green' ? '#22C55E' : ringState === 'yellow' ? '#F59E0B' : '#EF4444';

  const guidanceBgClass =
    ringState === 'green'
      ? 'bg-[#155E34]/90 border-[#4ADE80]/50 text-white'
      : ringState === 'yellow'
        ? 'bg-[#784A0A]/90 border-[#FBBF24]/50 text-white'
        : 'bg-[#1D1E1D]/85 border-white/15 text-white';

  // Responsive fingertip oval geometry that fits cleanly on both portrait mobile and landscape desktop
  const ovalRx = Math.round(Math.min(viewport.w * 0.28, viewport.h * 0.175, 134));
  const ovalRy = Math.round(ovalRx * 1.36);
  const ovalCx = Math.round(viewport.w / 2);
  const ovalCy = Math.round(viewport.h * 0.47);
  const progRx = ovalRx + 8;
  const progRy = ovalRy + 8;
  const ovalPerimeter = Math.round(
    2 * Math.PI * Math.sqrt((progRx * progRx + progRy * progRy) / 2),
  );
  const progressOffset = ovalPerimeter * (1 - holdProgress);

  return (
    <div
      data-testid="camera-assistant-screen"
      className="fixed inset-0 z-40 flex flex-col overflow-hidden bg-[#0D0E0D] text-white select-none"
    >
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

      {/* Darkened surround outside the centered finger oval + live colored ring */}
      <div className="pointer-events-none absolute inset-0">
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
          </defs>
          {/* Dimmed area outside oval */}
          <rect
            width={viewport.w}
            height={viewport.h}
            fill="rgba(8, 9, 8, 0.64)"
            mask="url(#finger-oval-cutout)"
          />
          {/* Base status ring */}
          <ellipse
            cx={ovalCx}
            cy={ovalCy}
            rx={ovalRx}
            ry={ovalRy}
            fill="none"
            stroke={ringStrokeColor}
            strokeWidth="4.5"
            strokeOpacity="0.95"
            style={{ transition: 'stroke 100ms ease' }}
          />
          {/* Smooth circular auto-capture progress ring when stable green */}
          {ringState === 'green' && autoTriggerEnabled && holdProgress > 0 && (
            <ellipse
              cx={ovalCx}
              cy={ovalCy}
              rx={progRx}
              ry={progRy}
              fill="none"
              stroke="#4ADE80"
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={ovalPerimeter}
              strokeDashoffset={progressOffset}
            />
          )}
        </svg>
      </div>

      {/* White shutter flash */}
      {flashActive && (
        <div className="pointer-events-none absolute inset-0 z-50 bg-white/90 transition-opacity duration-150" />
      )}

      {/* TOP BAR with protective dark gradient scrim so text stays legible over white Linien-Ansicht */}
      <header className="relative z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 via-black/45 to-transparent px-3 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 sm:px-6">
        <button
          type="button"
          onClick={onCancel}
          aria-label="Kamera verlassen"
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-md hover:bg-black/75"
        >
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="min-w-0 text-center">
          <p className="truncate text-sm font-semibold text-white">{personDisplayName}</p>
          <p className="text-[11px] text-white/75 tabular-nums">
            {existingCaptureCount === 0
              ? 'Ersten Abdruck aufnehmen'
              : existingCaptureCount === 1
                ? 'Bereits 1 Abdruck im Fall'
                : `Bereits ${existingCaptureCount} Abdrücke im Fall`}
          </p>
        </div>

        {/* Upload photo fallback button */}
        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => handleFallbackFileUpload(e.target.files)}
            className="sr-only"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Foto aus Galerie wählen"
            className="flex min-h-[44px] items-center gap-1.5 rounded-full bg-black/50 px-3 text-xs font-medium text-white backdrop-blur-md hover:bg-black/70 whitespace-nowrap"
          >
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            <span>Foto laden</span>
          </button>
        </div>
      </header>

      {/* COMPACT 1-LINE GUIDANCE + SLIM SINGLE-ROW ICON CONTROLS */}
      <div className="relative z-20 flex flex-col items-center gap-1.5 px-3 pt-0.5">
        <div
          role="status"
          aria-live="polite"
          data-testid="camera-guidance"
          className={`rounded-full border px-3 py-1 text-center text-xs font-semibold shadow-sm backdrop-blur-md transition-colors ${
            freezeStatus === 'verifying'
              ? 'border-white/50 bg-[#1F2421]/92 text-white'
              : freezeStatus === 'accepted'
                ? 'border-[#4ADE80]/70 bg-[#155E34]/95 text-white'
                : freezeStatus === 'refocusing'
                  ? 'border-[#FBBF24]/70 bg-[#784A0A]/95 text-white'
                  : guidanceBgClass
          }`}
        >
          {freezeStatus !== 'live' && freezeMessage ? freezeMessage : guidanceText}
        </div>

        {/* Ultra-compact single-row icon bar for Lens, 3-Level Stillness & Autofocus */}
        <div
          data-testid="camera-compact-toolbar"
          className="inline-flex flex-nowrap items-center gap-1 rounded-full border border-white/15 bg-black/45 p-0.5 backdrop-blur-md"
        >
          {cameraMode === 'live' && rearLenses.length > 1 && (
            <button
              type="button"
              onClick={() => void handleCycleRearLens()}
              title={
                rearLenses.find((l) => l.deviceId === activeLensId)?.displayLabel ||
                'Linse wechseln'
              }
              aria-label={`Linse wechseln (${
                rearLenses.find((l) => l.deviceId === activeLensId)?.displayLabel || 'Kamera'
              })`}
              className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-semibold text-white/90 transition-colors hover:bg-white/15 active:scale-95 whitespace-nowrap"
            >
              <SwitchCamera className="h-3.5 w-3.5 shrink-0 text-[#86EFAC]" aria-hidden="true" />
              <span className="tabular-nums">
                {Math.max(1, rearLenses.findIndex((l) => l.deviceId === activeLensId) + 1)}/
                {rearLenses.length}
              </span>
            </button>
          )}

          {/* 1-tap 3-level stillness intensity cycle (persisted in localStorage) */}
          <button
            type="button"
            data-testid="camera-stillness-cycle-btn"
            onClick={handleCycleStillnessLevel}
            title={`Ruhighalten: ${activeStillnessConfig.shortLabel} (Tippen zum Umschalten)`}
            aria-label={`Ruhighalten-Stufe umschalten, aktuell ${activeStillnessConfig.label}`}
            className={`inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-semibold transition-colors active:scale-95 whitespace-nowrap ${
              stillnessLevel === 'relaxed'
                ? 'bg-[#155E34]/80 text-[#DCFCE7] hover:bg-[#155E34]'
                : stillnessLevel === 'strict'
                  ? 'bg-[#784A0A]/85 text-[#FEF3C7] hover:bg-[#784A0A]'
                  : 'text-white/90 hover:bg-white/15'
            }`}
          >
            <Hand className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{activeStillnessConfig.shortLabel}</span>
          </button>

          {cameraMode === 'live' && autofocusSupported && (
            <button
              type="button"
              onClick={handleTapToFocus}
              title="Scharfstellen"
              aria-label="Scharfstellen"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors active:scale-95 ${
                focusPulseActive
                  ? 'bg-[#166534]/90 text-[#86EFAC]'
                  : 'text-white/90 hover:bg-white/15'
              }`}
            >
              <Focus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Simulated camera fallback helper (only shown when no physical rear camera is detected) */}
        {cameraMode === 'simulated' && (
          <div className="flex flex-wrap items-center justify-center gap-1.5 rounded-full bg-black/55 px-3 py-1 text-[11px] text-white/85 backdrop-blur-md">
            <span>Demo-Kamera:</span>
            {(['optimal', 'shaky', 'dark'] as DemoCameraCondition[]).map((cond) => (
              <button
                key={cond}
                type="button"
                onClick={() => {
                  setDemoCondition(cond);
                  greenSinceRef.current = null;
                  setHoldProgress(0);
                }}
                className={`rounded-full px-2 py-0.5 font-medium transition-colors ${
                  demoCondition === cond
                    ? 'bg-white text-[#141514]'
                    : 'text-white/80 hover:text-white'
                }`}
              >
                {cond === 'optimal' ? 'Scharf' : cond === 'shaky' ? 'Unruhig' : 'Zu dunkel'}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* CENTER SPACER (Oval lives here — tap to refocus on real phones) */}
      <button
        type="button"
        onClick={handleTapToFocus}
        aria-label="Tippen zum Scharfstellen"
        className="relative z-10 flex-1 bg-transparent focus:outline-none"
      />

      {/* 3 SUBTLE STATUS DOTS BELOW THE OVAL + OPTIONAL CONTRAST SLIDER */}
      <div className="relative z-20 mx-auto w-full max-w-md space-y-3 px-4 pb-3">
        <div
          aria-label="Live-Prüfstatus"
          className="flex items-center justify-center gap-4"
        >
          {[
            { label: 'Schärfe', ok: sharpnessOk },
            { label: 'Licht', ok: lightOk },
            { label: 'Ruhig', ok: steadyOk },
          ].map((metric) => (
            <div
              key={metric.label}
              className="flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1.5 text-xs font-medium backdrop-blur-md"
            >
              <span
                className={`flex h-4 w-4 items-center justify-center rounded-full ${
                  metric.ok ? 'bg-[#22C55E] text-[#052E16]' : 'bg-white/25 text-transparent'
                }`}
              >
                <Check className="h-2.5 w-2.5 stroke-[3]" aria-hidden="true" />
              </span>
              <span className={metric.ok ? 'text-white' : 'text-white/70'}>
                {metric.label}
              </span>
            </div>
          ))}
        </div>

        {/* Simple contrast slider when Linien-Ansicht is turned on */}
        {lineMode && (
          <div className="flex items-center gap-3 rounded-2xl bg-black/65 px-4 py-2.5 backdrop-blur-md">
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

      {/* BOTTOM THUMB-ZONE CONTROLS */}
      <footer className="relative z-20 border-t border-white/10 bg-[#101211]/92 px-3 pt-3 pb-[max(1.25rem,calc(0.75rem+env(safe-area-inset-bottom)))] backdrop-blur-md">
        <div className="mx-auto grid max-w-md grid-cols-5 items-center gap-1">
          {/* 1. Linien-Ansicht toggle */}
          <button
            type="button"
            aria-pressed={lineMode}
            onClick={() => setLineMode((v) => !v)}
            className={`flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-2xl px-1 text-[11px] font-medium transition-colors ${
              lineMode
                ? 'bg-[#4A6B5D] text-white'
                : 'text-white/80 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Contrast className="h-5 w-5" aria-hidden="true" />
            <span className="whitespace-nowrap">Linien</span>
          </button>

          {/* 2. Licht / Torch toggle */}
          <button
            type="button"
            aria-pressed={torchOn}
            onClick={() => setTorchOn((v) => !v)}
            className={`flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-2xl px-1 text-[11px] font-medium transition-colors ${
              torchOn
                ? 'bg-[#B08D57] text-white'
                : 'text-white/80 hover:bg-white/10 hover:text-white'
            }`}
          >
            {torchOn ? (
              <Flashlight className="h-5 w-5" aria-hidden="true" />
            ) : (
              <FlashlightOff className="h-5 w-5" aria-hidden="true" />
            )}
            <span className="whitespace-nowrap">Licht</span>
          </button>

          {/* 3. Central Manual Shutter */}
          <div className="flex justify-center">
            <button
              type="button"
              disabled={capturing}
              onClick={() => void triggerCapture(true)}
              aria-label="Manuell auslösen"
              className="flex h-[68px] w-[68px] items-center justify-center rounded-full border-4 border-white bg-white/15 p-1 transition-transform active:scale-95 disabled:opacity-60"
            >
              <span className="flex h-full w-full items-center justify-center rounded-full bg-white text-[#141514]">
                <Camera className="h-6 w-6" aria-hidden="true" />
              </span>
            </button>
          </div>

          {/* 4. Auto-Zoom + Manual Zoom Cycle */}
          <button
            type="button"
            data-testid="camera-zoom-btn"
            aria-pressed={autoZoomEnabled}
            onClick={handleCycleZoomMode}
            aria-label={
              autoZoomEnabled
                ? `Auto-Zoom aktiv, aktuell ${formatZoomLabel(currentZoom)}. Tippen für manuellen Zoom`
                : `Manueller Zoom ${formatZoomLabel(currentZoom)}. Tippen zum Wechseln`
            }
            className={`flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-2xl px-1 text-[11px] font-medium transition-colors ${
              autoZoomEnabled
                ? 'bg-white/12 text-[#86EFAC]'
                : 'text-white/85 hover:bg-white/10 hover:text-white'
            }`}
          >
            <ZoomIn className="h-5 w-5" aria-hidden="true" />
            <span className="tabular-nums whitespace-nowrap">
              {autoZoomEnabled ? `Auto ${formatZoomLabel(currentZoom)}` : formatZoomLabel(currentZoom)}
            </span>
          </button>

          {/* 5. Auto-Trigger pause/resume */}
          <button
            type="button"
            aria-pressed={autoTriggerEnabled}
            onClick={() => {
              setAutoTriggerEnabled((v) => !v);
              greenSinceRef.current = null;
              setHoldProgress(0);
            }}
            className={`flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-2xl px-1 text-[11px] font-medium transition-colors ${
              autoTriggerEnabled
                ? 'bg-white/12 text-[#86EFAC]'
                : 'text-white/75 hover:bg-white/10'
            }`}
          >
            {autoTriggerEnabled ? (
              <Play className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Pause className="h-5 w-5" aria-hidden="true" />
            )}
            <span className="whitespace-nowrap">
              {autoTriggerEnabled ? 'Auto an' : 'Auto aus'}
            </span>
          </button>
        </div>
      </footer>
    </div>
  );
}
