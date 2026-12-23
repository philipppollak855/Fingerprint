import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  Contrast,
  Flashlight,
  FlashlightOff,
  ImagePlus,
  Pause,
  Play,
  ZoomIn,
} from 'lucide-react';
import type { TriggerSensitivity } from '../../field/types';
import { analyzeOvalFrame, type LiveRingState } from '../../field/qualityAnalyzer';
import {
  createContrastPreviewDataUrl,
  renderLiveLineOverlay,
  SimulatedFingerprintCamera,
  type DemoCameraCondition,
} from '../../field/cameraProcessor';
import type { FingerprintPattern } from '../../utils/fingerprintGenerator';

export interface RawCapturedShot {
  originalDataUrl: string;
  contrastPreviewDataUrl: string;
  qualityScore: number;
  qualityLabel: string;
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

const ZOOM_STEPS = [1, 1.5, 2] as const;
const HOLD_DURATION_MS = 620;
const DEMO_PATTERNS: FingerprintPattern[] = ['whorl', 'loop-right', 'loop-left', 'arch'];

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

  const [cameraMode, setCameraMode] = useState<'initializing' | 'live' | 'simulated'>('initializing');
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [zoomIndex, setZoomIndex] = useState<number>(1); // Default 1,5x for shadow-free macro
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
        const z = zoomRef.current;
        const cropW = Math.round(vw / z);
        const cropH = Math.round(vh / z);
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

      const preview = await createContrastPreviewDataUrl(originalDataUrl, lineContrastRef.current);

      // Brief pause so user sees the clean shutter flash
      await new Promise((r) => setTimeout(r, 180));
      setFlashActive(false);

      onCapturedRef.current({
        originalDataUrl,
        contrastPreviewDataUrl: preview.previewDataUrl,
        qualityScore: latestScoreRef.current.score,
        qualityLabel: latestScoreRef.current.label,
        width,
        height,
      });
    } catch {
      capturingRef.current = false;
      setCapturing(false);
      setFlashActive(false);
    }
  }, [cameraMode]);

  // Initialize rear camera with graceful automatic fallback to simulated live camera
  useEffect(() => {
    let active = true;
    simCamRef.current = new SimulatedFingerprintCamera(
      DEMO_PATTERNS[existingCaptureCount % DEMO_PATTERNS.length],
      23 + existingCaptureCount * 19,
    );

    async function startCamera() {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        if (active) setCameraMode('simulated');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          },
          audio: false,
        });

        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];

        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as Record<string, unknown>;
          if ('torch' in caps) {
            setTorchSupported(true);
          }
          if ('focusMode' in caps && Array.isArray(caps.focusMode)) {
            if (caps.focusMode.includes('continuous')) {
              try {
                await track.applyConstraints({
                  advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
                });
              } catch {
                // ignore optional autofocus constraint error
              }
            }
          }
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraMode('live');
      } catch {
        if (active) {
          setCameraMode('simulated');
        }
      }
    }

    startCamera();

    return () => {
      active = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [existingCaptureCount]);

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
    analysisCanvas.width = 160;
    analysisCanvas.height = 200;
    analysisCanvasRef.current = analysisCanvas;
    const analysisCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });

    const lineBufCanvas = document.createElement('canvas');
    lineBufCanvas.width = 360;
    lineBufCanvas.height = 480;
    const lineBufCtx = lineBufCanvas.getContext('2d');

    let rafId = 0;
    let lastAnalyzeTime = 0;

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
            const z = zoomRef.current;
            const cropW = vw / z;
            const cropH = vh / z;
            lineBufCtx.drawImage(
              video,
              (vw - cropW) / 2,
              (vh - cropH) / 2,
              cropW,
              cropH,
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
          const z = zoomRef.current;
          const cropW = vw / z;
          const cropH = vh / z;
          analysisCtx.drawImage(
            video,
            (vw - cropW) / 2,
            (vh - cropH) / 2,
            cropW,
            cropH,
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
      const preview = await createContrastPreviewDataUrl(dataUrl, lineContrast);
      onCaptured({
        originalDataUrl: dataUrl,
        contrastPreviewDataUrl: preview.previewDataUrl,
        qualityScore: 88,
        qualityLabel: 'Sehr klare Linien erkannt',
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
        style={{ transform: `scale(${currentZoom})` }}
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

      {/* CENTER SPACER (Oval lives here) */}
      <div className="flex-1" />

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
