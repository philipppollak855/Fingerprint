import type { FingerprintPhoto, FusionMemberStatus } from '../types';

/**
 * Next fusion flags when the user taps a series angle chip:
 * fused → manually off → automatic, and auto-rejected → forced into the fusion.
 * A frame that stays rejected although forced moves on to manually off.
 */
export function nextSeriesInclusion(
  photo: Pick<FingerprintPhoto, 'excludedFromFusion' | 'forcedIntoFusion'>,
  status: FusionMemberStatus | undefined,
): Pick<FingerprintPhoto, 'excludedFromFusion' | 'forcedIntoFusion'> {
  if (photo.excludedFromFusion) return { excludedFromFusion: false, forcedIntoFusion: false };
  if (status === 'excluded_alignment' && !photo.forcedIntoFusion) {
    return { excludedFromFusion: false, forcedIntoFusion: true };
  }
  return { excludedFromFusion: true, forcedIntoFusion: false };
}
