import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  Contrast,
  Flashlight,
  FlashlightOff,
  Focus,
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

const ZOOM_STEPS = [1, 1.5, 2, 3] as const;
const HOLD_DURATION_MS = 620;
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
  const [zoomIndex, setZoomIndex] = useState<number>(2); // Default 2x for shadow-free macro framing
  const [hardwareZoomActive, setHardwareZoomActive] = useState(false);
  const [rearLenses, setRearLenses] = useState<RearLensOption[]>([]);
  const [activeLensId, setActiveLensId] = useState<string>('');
  const [macroFocusSupported, setMacroFocusSupported] = useState(false);
  const [macroFocusLocked, setMacroFocusLocked] = useState(false);
  const [focusDistanceRange, setFocusDistanceRange] = useState<{ min: number; max: number } | null>(null);
  const [lineMode, setLineMode] = useState(false);
  const [lineContrast, setLineContrast] = useState(65);
  const [autoTriggerEnabled, setAutoTriggerEnabled] = useState(true);
  const [demoCondition, setDemoCondition] = useState<DemoCameraCondition>('optimal');

  const [ringState, setRingState] = useState<LiveRingState>('red');
  const [guidanceText, setGuidanceText] = useState('Finger mittig in das Oval halten');
  const [sharpnessOk, setSharpnessOk] = useState(false);
  const [lightOk, setLightOk] = useState(false);
  const [steadyOk, setSteadyOk] = useState(false);
  const [holdProgress, setHoldProgress] = useState(0); // 0..1
  const [flashActive, setFlashActive] = useState(false);
  const [capturing, setCapturing] = useState(false);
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
  const latestScoreRef = useRef({ score: 85, label: 'Sehr klare Linien erkannt' });
  const capturingRef = useRef(false);
  const lineModeRef = useRef(lineMode);
  const lineContrastRef = useRef(lineContrast);
  const zoomRef = useRef<number>(ZOOM_STEPS[zoomIndex]);
  const torchRef = useRef(torchOn);
  const autoTriggerRef = useRef(autoTriggerEnabled);
  const sensitivityRef = useRef(sensitivity);
  const demoConditionRef = useRef(demoCondition);
  const onCapturedRef = useRef(onCaptured);

  lineModeRef.current = lineMode;
  lineContrastRef.current = lineContrast;
  zoomRef.current = ZOOM_STEPS[zoomIndex];
  torchRef.current = torchOn;
  autoTriggerRef.current = autoTriggerEnabled;
  sensitivityRef.current = sensitivity;
  demoConditionRef.current = demoCondition;
  onCapturedRef.current = onCaptured;

  const currentZoom = ZOOM_STEPS[zoomIndex];

  const triggerCapture = useCallback(async () => {
    if (capturingRef.current) return;
    capturingRef.current = true;
    setCapturing(true);
    setFlashActive(true);

    // Subtle haptic feedback on Android devices
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(80);
      } catch {
        // ignore unsupported vibration
      }
    }

    try {
      let originalDataUrl = '';
      let width = 900;
      let height = 1160;

      const video = videoRef.current;
      if (cameraMode === 'live' && video && video.videoWidth > 0 && video.videoHeight > 0) {
        // Always capture unmodified full-resolution original frame from the live camera stream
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
        setFlashActive(false);
        return;
      }

      const preview = await createContrastPreviewDataUrl(
        originalDataUrl,
        lineContrastRef.current,
        sensitivityRef.current,
      );

      // Brief pause so user sees the clean shutter flash
      await new Promise((r) => setTimeout(r, 180));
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
    }
  }, [cameraMode]);

  const applyTrackHardwareSettings = useCallback(
    async (track: MediaStreamTrack, desiredZoom: number, desiredMacroLock: boolean) => {
      if (typeof track.getCapabilities !== 'function') {
        hardwareZoomActiveRef.current = false;
        setHardwareZoomActive(false);
        return;
      }

      const caps = track.getCapabilities() as Record<string, unknown>;
      setTorchSupported('torch' in caps);

      // 1. Hardware optical / sensor zoom (much sharper than digital canvas cropping)
      const zoomCap = caps.zoom as { min?: number; max?: number } | undefined;
      if (zoomCap && typeof zoomCap.min === 'number' && typeof zoomCap.max === 'number') {
        const clamped = Math.max(zoomCap.min, Math.min(zoomCap.max, desiredZoom));
        try {
          await track.applyConstraints({
            advanced: [{ zoom: clamped } as MediaTrackConstraintSet],
          });
          hardwareZoomActiveRef.current = true;
          setHardwareZoomActive(true);
        } catch {
          hardwareZoomActiveRef.current = false;
          setHardwareZoomActive(false);
        }
      } else {
        hardwareZoomActiveRef.current = false;
        setHardwareZoomActive(false);
      }

      // 2. Focus mode & close-distance Macro focus when supported by Android Chrome
      const focusModes = Array.isArray(caps.focusMode) ? (caps.focusMode as string[]) : [];
      const distCap = caps.focusDistance as { min?: number; max?: number } | undefined;
      const supportsManualNear =
        focusModes.includes('manual') &&
        Boolean(distCap && typeof distCap.min === 'number' && typeof distCap.max === 'number');
      setMacroFocusSupported(supportsManualNear);
      if (supportsManualNear && distCap && typeof distCap.min === 'number' && typeof distCap.max === 'number') {
        setFocusDistanceRange({ min: distCap.min, max: distCap.max });
      } else {
        setFocusDistanceRange(null);
      }

      try {
        if (desiredMacroLock && supportsManualNear && distCap && typeof distCap.min === 'number') {
          // Lock close to minimum focus distance for crisp macro ridge detail
          const nearDist = distCap.min + ((distCap.max ?? distCap.min) - distCap.min) * 0.04;
          await track.applyConstraints({
            advanced: [
              {
                focusMode: 'manual',
                focusDistance: nearDist,
              } as MediaTrackConstraintSet,
            ],
          });
        } else if (focusModes.includes('continuous')) {
          await track.applyConstraints({
            advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
          });
        }
      } catch {
        // ignore optional focus constraint error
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
        await applyTrackHardwareSettings(track, zoomRef.current, macroFocusLocked);
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
    },
    [applyTrackHardwareSettings, macroFocusLocked],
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
      setHoldProgress(0);
    } catch {
      // ignore lens switch failure
    }
  }, [cameraMode, rearLenses, activeLensId, openRearStreamByDeviceId, attachLiveStream]);

  // Trigger instant autofocus when user taps the oval
  const handleTapToFocus = useCallback(() => {
    if (cameraMode !== 'live' || !streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return;
    const caps = track.getCapabilities() as Record<string, unknown>;
    const modes = Array.isArray(caps.focusMode) ? (caps.focusMode as string[]) : [];
    if (modes.includes('single-shot')) {
      track
        .applyConstraints({
          advanced: [{ focusMode: 'single-shot' } as MediaTrackConstraintSet],
        })
        .then(() => {
          if (modes.includes('continuous') && !macroFocusLocked) {
            setTimeout(() => {
              track
                .applyConstraints({
                  advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
                })
                .catch(() => {});
            }, 450);
          }
        })
        .catch(() => {});
    }
  }, [cameraMode, macroFocusLocked]);

  // Re-apply hardware zoom & macro focus lock whenever user toggles zoom or Nahfokus
  useEffect(() => {
    if (cameraMode !== 'live' || !streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (!track) return;
    void applyTrackHardwareSettings(track, currentZoom, macroFocusLocked);
  }, [cameraMode, currentZoom, macroFocusLocked, applyTrackHardwareSettings, focusDistanceRange]);

  // Apply physical torch constraint when supported on Android
  useEffect(() => {
    if (cameraMode !== 'live' || !torchSupported || !streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (!track) return;
    track
      .applyConstraints({
        advanced: [{ torch: torchOn } as MediaTrackConstraintSet],
      })
      .catch(() => {
        // fallback silently
      });
  }, [cameraMode, torchOn, torchSupported]);

  // Real-time visual render + invisible oval quality analysis loop
  useEffect(() => {
    if (cameraMode === 'initializing') return;

    const analysisCanvas = document.createElement('canvas');
    analysisCanvas.width = 280;
    analysisCanvas.height = 350;
    analysisCanvasRef.current = analysisCanvas;
    const analysisCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });

    const lineBufCanvas = document.createElement('canvas');
    lineBufCanvas.width = 360;
    lineBufCanvas.height = 480;
    const lineBufCtx = lineBufCanvas.getContext('2d');

    let rafId = 0;
    let lastAnalyzeTime = 0;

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

      // 1. Render live camera or simulated feed onto display canvas (and apply Linien-Ansicht if toggled)
      if (displayCanvas && dCtx) {
        const w = displayCanvas.width;
        const h = displayCanvas.height;

        if (cameraMode === 'simulated' && simCamRef.current?.isReady()) {
          if (lineModeRef.current && lineBufCtx) {
            simCamRef.current.drawFrame({
              ctx: lineBufCtx,
              width: lineBufCanvas.width,
              height: lineBufCanvas.height,
              zoom: zoomRef.current,
              torchOn: torchRef.current,
              condition: demoConditionRef.current,
            });
            renderLiveLineOverlay({
              sourceCanvas: lineBufCanvas,
              targetCtx: dCtx,
              width: w,
              height: h,
              contrastLevel: lineContrastRef.current,
            });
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
        } else if (cameraMode === 'live' && video && video.videoWidth > 0) {
          if (lineModeRef.current && lineBufCtx) {
            const vw = video.videoWidth;
            const vh = video.videoHeight;
            const digitalZoom = hardwareZoomActiveRef.current ? 1 : zoomRef.current;
            const { sx, sy, sw, sh } = computeVideoCrop(
              vw,
              vh,
              lineBufCanvas.width / lineBufCanvas.height,
              digitalZoom,
              1.0,
            );
            lineBufCtx.drawImage(
              video,
              sx,
              sy,
              sw,
              sh,
              0,
              0,
              lineBufCanvas.width,
              lineBufCanvas.height,
            );
            renderLiveLineOverlay({
              sourceCanvas: lineBufCanvas,
              targetCtx: dCtx,
              width: w,
              height: h,
              contrastLevel: lineContrastRef.current,
            });
          }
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
          // Crop strictly the central oval zone (62% of viewport) at native camera pixels
          // so real human papillary ridges retain 4..10 px wavelength instead of shrinking below Nyquist.
          const { sx, sy, sw, sh } = computeVideoCrop(
            vw,
            vh,
            analysisCanvas.width / analysisCanvas.height,
            digitalZoom,
            0.62,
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
          const result = analyzeOvalFrame({
            rgba: imgData.data,
            width: analysisCanvas.width,
            height: analysisCanvas.height,
            prevLuma: prevLumaRef.current,
            sensitivity: sensitivityRef.current,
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

          if (result.state === 'green' && autoTriggerRef.current) {
            if (greenSinceRef.current === null) {
              greenSinceRef.current = now;
            }
            const elapsed = now - greenSinceRef.current;
            const progress = Math.max(0, Math.min(1, elapsed / HOLD_DURATION_MS));
            setHoldProgress(progress);

            if (elapsed >= HOLD_DURATION_MS) {
              greenSinceRef.current = null;
              setHoldProgress(1);
              triggerCapture();
            }
          } else {
            greenSinceRef.current = null;
            setHoldProgress(0);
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

      {/* Display Canvas (used for simulated camera feed OR live Linien-Ansicht overlay) */}
      <canvas
        ref={displayCanvasRef}
        width={420}
        height={560}
        className={`absolute inset-0 h-full w-full object-cover ${
          cameraMode === 'simulated' || lineMode ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      />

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
      <header className="relative z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 via-black/45 to-transparent px-3 pt-3 pb-3 sm:px-6">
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

      {/* TOP 1-LINE GUIDANCE BANNER */}
      <div className="relative z-20 flex flex-col items-center gap-2 px-4 pt-1">
        <div
          role="status"
          aria-live="polite"
          data-testid="camera-guidance"
          className={`rounded-full border px-4 py-2 text-center text-sm font-semibold shadow-md backdrop-blur-md transition-colors ${guidanceBgClass}`}
        >
          {guidanceText}
        </div>

        {/* Live Rear Lens (Makro / Ultra-Wide) & Nahfokus Controls on Real Smartphones */}
        {cameraMode === 'live' && (rearLenses.length > 1 || macroFocusSupported) && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {rearLenses.length > 1 && (
              <button
                type="button"
                onClick={() => void handleCycleRearLens()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-white/20 bg-black/60 px-3.5 text-xs font-semibold text-white backdrop-blur-md transition-colors hover:bg-black/80 active:scale-95"
              >
                <SwitchCamera className="h-3.5 w-3.5 text-[#86EFAC]" aria-hidden="true" />
                <span>
                  {rearLenses.find((l) => l.deviceId === activeLensId)?.displayLabel ||
                    'Linse wechseln'}
                </span>
                <span className="text-[10px] text-white/65">
                  ({Math.max(1, rearLenses.findIndex((l) => l.deviceId === activeLensId) + 1)}/
                  {rearLenses.length})
                </span>
              </button>
            )}

            {macroFocusSupported && (
              <button
                type="button"
                aria-pressed={macroFocusLocked}
                onClick={() => setMacroFocusLocked((v) => !v)}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold backdrop-blur-md transition-colors ${
                  macroFocusLocked
                    ? 'border-[#4ADE80]/60 bg-[#166534]/85 text-white'
                    : 'border-white/20 bg-black/60 text-white/90 hover:bg-black/80'
                }`}
              >
                <Focus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{macroFocusLocked ? 'Makro-Fokus an' : 'Makro-Fokus'}</span>
              </button>
            )}
          </div>
        )}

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
      <footer className="relative z-20 border-t border-white/10 bg-[#101211]/92 px-3 pt-3 pb-5 backdrop-blur-md">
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
              onClick={triggerCapture}
              aria-label="Manuell auslösen"
              className="flex h-[68px] w-[68px] items-center justify-center rounded-full border-4 border-white bg-white/15 p-1 transition-transform active:scale-95 disabled:opacity-60"
            >
              <span className="flex h-full w-full items-center justify-center rounded-full bg-white text-[#141514]">
                <Camera className="h-6 w-6" aria-hidden="true" />
              </span>
            </button>
          </div>

          {/* 4. Zoom 1x / 1.5x / 2x */}
          <button
            type="button"
            onClick={() => setZoomIndex((idx) => (idx + 1) % ZOOM_STEPS.length)}
            aria-label={`Zoom wechseln, aktuell ${currentZoom} fach`}
            className="flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-2xl px-1 text-[11px] font-medium text-white/85 hover:bg-white/10 hover:text-white"
          >
            <ZoomIn className="h-5 w-5" aria-hidden="true" />
            <span className="tabular-nums whitespace-nowrap">
              {String(currentZoom).replace('.', ',')}×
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
