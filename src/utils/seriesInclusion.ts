import type { FingerprintPhoto, FusionMemberStatus } from '../types';

/**
 * Next fusion flags when the user taps a series angle chip:
 * fused → manually off → automatic, and auto-rejected → forced into the fusion.
 */
export function nextSeriesInclusion(
  photo: Pick<FingerprintPhoto, 'excludedFromFusion'>,
  status: FusionMemberStatus | undefined,
): Pick<FingerprintPhoto, 'excludedFromFusion' | 'forcedIntoFusion'> {
  if (photo.excludedFromFusion) return { excludedFromFusion: false, forcedIntoFusion: false };
  if (status === 'excluded_alignment') return { excludedFromFusion: false, forcedIntoFusion: true };
  return { excludedFromFusion: true, forcedIntoFusion: false };
}
