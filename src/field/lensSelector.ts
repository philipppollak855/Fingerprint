export interface MediaDeviceLike {
  kind: string;
  deviceId: string;
  label: string;
}

export interface RearLensOption {
  deviceId: string;
  rawLabel: string;
  displayLabel: string;
  isMacroHint: boolean;
}

const FRONT_REGEX = /\b(front|user|selfie|vorne|facetime)\b/i;
const MACRO_REGEX = /\b(macro|makro|close[- ]?up)\b/i;
const ULTRAWIDE_REGEX = /\b(ultra[- ]?wide|weitwinkel|0\.5|0\.6)\b/i;
const TELE_REGEX = /\b(tele|telephoto|zoom)\b/i;

/**
 * Extracts all rear-facing camera lenses from navigator.mediaDevices.enumerateDevices()
 * and produces human-friendly German labels for multi-lens Android phones (Samsung, Pixel, Xiaomi).
 */
export function pickRearCameraLenses(devices: MediaDeviceLike[]): RearLensOption[] {
  const videoInputs = devices.filter(
    (d) => d.kind === 'videoinput' && Boolean(d.deviceId),
  );

  // Filter out front-facing selfie cameras whenever labels are available
  const rearCandidates = videoInputs.filter((d) => !FRONT_REGEX.test(d.label || ''));
  const list = rearCandidates.length > 0 ? rearCandidates : videoInputs;

  return list.map((d, idx) => {
    const raw = (d.label || '').trim();
    const isMacroHint = MACRO_REGEX.test(raw);
    let displayLabel: string;

    if (isMacroHint) {
      displayLabel = 'Makro-Linse';
    } else if (ULTRAWIDE_REGEX.test(raw)) {
      displayLabel = 'Weitwinkel / Nah';
    } else if (TELE_REGEX.test(raw)) {
      displayLabel = 'Tele / Zoom';
    } else if (idx === 0) {
      displayLabel = 'Hauptlinse';
    } else if (idx === 1) {
      displayLabel = 'Linse 2 (Makro / Nah)';
    } else {
      displayLabel = `Linse ${idx + 1}`;
    }

    return {
      deviceId: d.deviceId,
      rawLabel: raw,
      displayLabel,
      isMacroHint,
    };
  });
}

/**
 * Picks the best initial rear lens:
 * 1. User's previously selected lens on this phone (persisted in localStorage)
 * 2. Primary high-resolution autofocus main lens (Hauptlinse) — avoids auto-selecting
 *    low-resolution 2MP fixed-focus macro sensors that produce blurrier images than
 *    the main camera at 2× zoom.
 */
export function selectInitialRearLens(
  lenses: RearLensOption[],
  savedDeviceId?: string | null,
  savedRawLabel?: string | null,
): RearLensOption | null {
  if (lenses.length === 0) return null;
  if (savedDeviceId) {
    const saved = lenses.find((l) => l.deviceId === savedDeviceId);
    if (saved) return saved;
  }
  // Android WebView can hand out new device ids after a restart; the label stays stable
  if (savedRawLabel) {
    const saved = lenses.find((l) => l.rawLabel === savedRawLabel);
    if (saved) return saved;
  }
  const mainLens = lenses.find((l) => !l.isMacroHint);
  return mainLens ?? lenses[0];
}
