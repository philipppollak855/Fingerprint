import { useCallback, useEffect, useRef, useState } from 'react';
import type { SeriesSensorMode } from '../field/types';
import {
  computeRelativeOrientation,
  isValidOrientationSample,
  ORIENTATION_NO_DATA_TIMEOUT_MS,
  smoothOrientationSample,
  type RelativeOrientationDelta,
  type SmoothedOrientation,
} from '../field/orientationGuide';

export type OrientationPermissionResult = 'granted' | 'denied' | 'unsupported';

interface DeviceOrientationEventConstructorWithPermission {
  requestPermission?: () => Promise<'granted' | 'denied' | 'default'>;
}

function getCurrentScreenAngle(): number {
  if (typeof window === 'undefined') return 0;
  const screenAngle = window.screen?.orientation?.angle;
  if (typeof screenAngle === 'number' && Number.isFinite(screenAngle)) {
    return screenAngle;
  }
  const legacyAngle = (window as Window & { orientation?: number }).orientation;
  return typeof legacyAngle === 'number' && Number.isFinite(legacyAngle) ? legacyAngle : 0;
}

export interface UseRelativeOrientationResult {
  sensorMode: SeriesSensorMode;
  hasValidSensor: boolean;
  relativeAngles: RelativeOrientationDelta;
  /** Must ONLY be called inside a user click/tap handler on iOS 13+ */
  requestPermission: () => Promise<OrientationPermissionResult>;
  calibrateBaseline: () => void;
  getRelativeAngles: () => RelativeOrientationDelta;
  resetSensorState: () => void;
}

const ZERO_DELTA: RelativeOrientationDelta = {
  rollDeltaDeg: 0,
  pitchDeltaDeg: 0,
  yawDeltaDeg: 0,
};

/**
 * Listens to standard `DeviceOrientationEvent` ONLY while a guided hard-case series is active.
 * - Handles iOS 13+ `DeviceOrientationEvent.requestPermission()` cleanly inside click handlers.
 * - Falls back seamlessly (no error dialogs) to `sensorMode: 'manual_visual'` when denied,
 *   unsupported, or when no valid beta/gamma samples arrive within 1200ms.
 */
export function useRelativeOrientation(active: boolean): UseRelativeOrientationResult {
  const [sensorMode, setSensorMode] = useState<SeriesSensorMode>('gyro');
  const [hasValidSensor, setHasValidSensor] = useState(false);
  const [relativeAngles, setRelativeAngles] = useState<RelativeOrientationDelta>(ZERO_DELTA);

  const smoothedRef = useRef<SmoothedOrientation | null>(null);
  const baselineRef = useRef<SmoothedOrientation | null>(null);
  const relativeRef = useRef<RelativeOrientationDelta>(ZERO_DELTA);
  const permissionDeniedRef = useRef(false);
  const lastUiEmitRef = useRef(0);

  const requestPermission = useCallback(async (): Promise<OrientationPermissionResult> => {
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
      permissionDeniedRef.current = false;
      setSensorMode('manual_visual');
      return 'unsupported';
    }

    const ctor = DeviceOrientationEvent as unknown as DeviceOrientationEventConstructorWithPermission;
    if (typeof ctor.requestPermission !== 'function') {
      // Android / standard HTTPS browsers do not need explicit permission prompt
      permissionDeniedRef.current = false;
      return 'granted';
    }

    try {
      const state = await ctor.requestPermission();
      if (state === 'granted') {
        permissionDeniedRef.current = false;
        setSensorMode('gyro');
        return 'granted';
      }
      permissionDeniedRef.current = true;
      setSensorMode('manual_visual');
      return 'denied';
    } catch {
      permissionDeniedRef.current = true;
      setSensorMode('manual_visual');
      return 'denied';
    }
  }, []);

  const calibrateBaseline = useCallback(() => {
    if (smoothedRef.current) {
      baselineRef.current = { ...smoothedRef.current };
    } else {
      baselineRef.current = null;
    }
    relativeRef.current = ZERO_DELTA;
    setRelativeAngles(ZERO_DELTA);
  }, []);

  const getRelativeAngles = useCallback((): RelativeOrientationDelta => {
    return relativeRef.current;
  }, []);

  const resetSensorState = useCallback(() => {
    smoothedRef.current = null;
    baselineRef.current = null;
    relativeRef.current = ZERO_DELTA;
    setHasValidSensor(false);
    setRelativeAngles(ZERO_DELTA);
    setSensorMode(permissionDeniedRef.current ? 'manual_visual' : 'gyro');
  }, []);

  useEffect(() => {
    if (!active) return;

    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
      setSensorMode('manual_visual');
      setHasValidSensor(false);
      return;
    }

    if (permissionDeniedRef.current) {
      setSensorMode('manual_visual');
      return;
    }

    let gotValidSample = smoothedRef.current !== null;
    const timeoutId = window.setTimeout(() => {
      if (!gotValidSample) {
        setSensorMode('manual_visual');
        setHasValidSensor(false);
      }
    }, ORIENTATION_NO_DATA_TIMEOUT_MS);

    const handleOrientation = (event: DeviceOrientationEvent) => {
      const sample = {
        alpha: typeof event.alpha === 'number' ? event.alpha : null,
        beta: typeof event.beta === 'number' ? event.beta : null,
        gamma: typeof event.gamma === 'number' ? event.gamma : null,
        timestamp: Date.now(),
      };

      if (!isValidOrientationSample(sample)) return;

      const nextSmoothed = smoothOrientationSample(smoothedRef.current, sample);
      if (!nextSmoothed) return;
      smoothedRef.current = nextSmoothed;

      if (!gotValidSample) {
        gotValidSample = true;
        setHasValidSensor(true);
        setSensorMode('gyro');
      }

      if (!baselineRef.current) {
        baselineRef.current = { ...nextSmoothed };
      }

      const delta = computeRelativeOrientation(
        baselineRef.current,
        nextSmoothed,
        getCurrentScreenAngle(),
      );
      relativeRef.current = delta;

      // Throttle React state updates to ~20 Hz so live camera preview stays silky smooth
      const now = sample.timestamp;
      if (now - lastUiEmitRef.current >= 50) {
        lastUiEmitRef.current = now;
        setRelativeAngles(delta);
      }
    };

    window.addEventListener('deviceorientation', handleOrientation, true);
    return () => {
      window.clearTimeout(timeoutId);
      window.removeEventListener('deviceorientation', handleOrientation, true);
    };
  }, [active]);

  return {
    sensorMode,
    hasValidSensor,
    relativeAngles,
    requestPermission,
    calibrateBaseline,
    getRelativeAngles,
    resetSensorState,
  };
}
