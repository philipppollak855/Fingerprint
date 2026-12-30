import type { FingerprintPhoto, SeriesRole } from '../types';
import type { FieldCapture } from '../field/types';

export interface SeriesDisplayGroup<TItem> {
  kind: 'series';
  groupId: string;
  items: TItem[];
  hasTorch: boolean;
  label: string;
}

export interface SingleDisplayItem<TItem> {
  kind: 'single';
  item: TItem;
}

export type GroupedCaptureEntry<TItem> = SeriesDisplayGroup<TItem> | SingleDisplayItem<TItem>;

export function getSeriesRoleLabel(role?: SeriesRole, seriesIndex?: number): string {
  switch (role) {
    case 'extra':
      return typeof seriesIndex === 'number' ? `Winkel ${seriesIndex + 1}` : 'Zusatzbild';
    case 'base':
      return 'Basis';
    case 'tilt_left':
      return 'Links';
    case 'tilt_right':
      return 'Rechts';
    case 'torch_rot90':
      return 'Licht 90°';
    default:
      return 'Aufnahme';
  }
}

export function getSeriesRoleBadgeTitle(
  role?: SeriesRole,
  angleDeltaDeg?: number,
  seriesIndex?: number,
): string {
  const base = getSeriesRoleLabel(role, seriesIndex);
  if (typeof angleDeltaDeg === 'number' && Number.isFinite(angleDeltaDeg) && Math.abs(angleDeltaDeg) >= 1) {
    const sign = angleDeltaDeg > 0 ? '+' : '';
    return `${base} (${sign}${Math.round(angleDeltaDeg)}°)`;
  }
  return base;
}

/** The cloud only stores indices 0..5, so members without one come after the numbered shots */
function seriesOrder(seriesIndex?: number): number {
  return seriesIndex ?? Number.MAX_SAFE_INTEGER;
}

/**
 * Groups items sharing the same `captureGroupId` (with >= 2 items) into cohesive
 * `SeriesDisplayGroup` entries while preserving original encounter order and keeping
 * singletons / inkpad photos as regular `SingleDisplayItem`s.
 */
export function groupBySeries<
  TItem extends {
    captureGroupId?: string;
    seriesIndex?: number;
    torchUsed?: boolean;
  },
>(items: TItem[], getLabel: (item: TItem) => string): GroupedCaptureEntry<TItem>[] {
  const groupBuckets = new Map<string, TItem[]>();
  for (const item of items) {
    if (item.captureGroupId) {
      const bucket = groupBuckets.get(item.captureGroupId);
      if (bucket) {
        bucket.push(item);
      } else {
        groupBuckets.set(item.captureGroupId, [item]);
      }
    }
  }

  const emittedGroups = new Set<string>();
  const entries: GroupedCaptureEntry<TItem>[] = [];

  for (const item of items) {
    const gid = item.captureGroupId;
    if (gid) {
      const bucket = groupBuckets.get(gid);
      if (bucket && bucket.length >= 2) {
        if (emittedGroups.has(gid)) continue;
        emittedGroups.add(gid);
        const sorted = [...bucket].sort(
          (a, b) => seriesOrder(a.seriesIndex) - seriesOrder(b.seriesIndex),
        );
        entries.push({
          kind: 'series',
          groupId: gid,
          items: sorted,
          hasTorch: sorted.some((m) => Boolean(m.torchUsed)),
          label: getLabel(sorted[0]),
        });
        continue;
      }
    }
    entries.push({ kind: 'single', item });
  }

  return entries;
}

export function groupOfficePhotosBySeries(
  photos: FingerprintPhoto[],
): GroupedCaptureEntry<FingerprintPhoto>[] {
  return groupBySeries(photos, (p) => p.label);
}

export function groupFieldCapturesBySeries(
  captures: FieldCapture[],
): GroupedCaptureEntry<FieldCapture>[] {
  return groupBySeries(captures, (c) => c.fingerLabel);
}

/**
 * Resolves the sibling photos belonging to the same hard-case series group
 * as the given `photo`, sorted by `seriesIndex`. Returns `[photo]` if not in a multi-photo series.
 */
export function getSeriesMembersForPhoto(
  photos: FingerprintPhoto[],
  photo: FingerprintPhoto,
): FingerprintPhoto[] {
  if (!photo.captureGroupId) return [photo];
  const members = photos.filter((p) => p.captureGroupId === photo.captureGroupId);
  if (members.length < 2) return [photo];
  return [...members].sort((a, b) => seriesOrder(a.seriesIndex) - seriesOrder(b.seriesIndex));
}

/**
 * Collapses multi-angle photos sharing a `captureGroupId` into a single representative
 * unit (first member sorted by `seriesIndex`) so StepProcess / MobileOfficeWizard
 * present one logical fingerprint slot per captured series.
 */
export function deduplicateOfficeProcessingUnits(
  photos: FingerprintPhoto[],
): FingerprintPhoto[] {
  return groupOfficePhotosBySeries(photos).map((entry) =>
    entry.kind === 'series' ? entry.items[0] : entry.item,
  );
}
