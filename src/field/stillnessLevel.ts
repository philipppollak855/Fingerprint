export type StillnessLevel = 'relaxed' | 'medium' | 'strict';

export const STILLNESS_STORAGE_KEY = 'abdruckmobil_stillness_level_v1';

export interface StillnessConfig {
  level: StillnessLevel;
  label: string;
  shortLabel: string;
  /** Maximum frame-to-frame luminance motion still considered steady (green) */
  motionGreenMax: number;
  /** Maximum motion still shown as yellow before turning red */
  motionYellowMax: number;
  /** Required green lock duration before auto-freeze triggers */
  holdDurationMs: number;
  /** Brief yellow micro-tremor grace window without losing hold progress */
  tremorGraceMs: number;
}

export const STILLNESS_CONFIG: Record<StillnessLevel, StillnessConfig> = {
  relaxed: {
    level: 'relaxed',
    label: 'Ruhig: Locker',
    shortLabel: 'Locker',
    motionGreenMax: 21.0,
    motionYellowMax: 30.0,
    holdDurationMs: 160,
    tremorGraceMs: 520,
  },
  medium: {
    level: 'medium',
    label: 'Ruhig: Mittel',
    shortLabel: 'Mittel',
    motionGreenMax: 14.5,
    motionYellowMax: 22.5,
    holdDurationMs: 220,
    tremorGraceMs: 380,
  },
  strict: {
    level: 'strict',
    label: 'Ruhig: Streng',
    shortLabel: 'Streng',
    motionGreenMax: 7.5,
    motionYellowMax: 13.5,
    holdDurationMs: 320,
    tremorGraceMs: 220,
  },
};

const STILLNESS_ORDER: StillnessLevel[] = ['relaxed', 'medium', 'strict'];

export function isStillnessLevel(value: unknown): value is StillnessLevel {
  return value === 'relaxed' || value === 'medium' || value === 'strict';
}

export function cycleStillnessLevel(current: StillnessLevel): StillnessLevel {
  const idx = STILLNESS_ORDER.indexOf(current);
  if (idx === -1) return 'medium';
  return STILLNESS_ORDER[(idx + 1) % STILLNESS_ORDER.length];
}

export function loadPreferredStillnessLevel(
  storage?: Pick<Storage, 'getItem'> | null,
): StillnessLevel {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return 'medium';
    const raw = store.getItem(STILLNESS_STORAGE_KEY);
    return isStillnessLevel(raw) ? raw : 'medium';
  } catch {
    return 'medium';
  }
}

export function savePreferredStillnessLevel(
  level: StillnessLevel,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return;
    store.setItem(STILLNESS_STORAGE_KEY, level);
  } catch {
    // ignore storage write failures in private/restricted contexts
  }
}
