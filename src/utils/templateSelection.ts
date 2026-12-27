import type { FingerprintPhoto, StyleTemplateId } from '../types';
import { STYLE_TEMPLATES } from '../types';

export const ALL_STYLE_TEMPLATE_IDS: StyleTemplateId[] = STYLE_TEMPLATES.map((t) => t.id);

/**
 * Returns the active list of selected templates for a photo (always at least 1).
 * Backwards-compatible with older photos that only stored a single `templateId`.
 */
export function getPhotoSelectedTemplates(
  photo?: Pick<FingerprintPhoto, 'templateId' | 'selectedTemplates'> | null,
): StyleTemplateId[] {
  if (!photo) return ['classic-white'];
  if (Array.isArray(photo.selectedTemplates) && photo.selectedTemplates.length > 0) {
    const valid = photo.selectedTemplates.filter((id): id is StyleTemplateId =>
      ALL_STYLE_TEMPLATE_IDS.includes(id),
    );
    if (valid.length > 0) {
      return Array.from(new Set(valid));
    }
  }
  return [photo.templateId ?? 'classic-white'];
}

/**
 * Toggles a template in a multi-select list while guaranteeing at least one template
 * always remains selected.
 */
export function toggleTemplateSelection(
  current: StyleTemplateId[],
  target: StyleTemplateId,
): StyleTemplateId[] {
  const normalized = current.length > 0 ? Array.from(new Set(current)) : ['classic-white' as StyleTemplateId];
  if (normalized.includes(target)) {
    if (normalized.length <= 1) return normalized;
    return normalized.filter((id) => id !== target);
  }
  return [...normalized, target];
}

/**
 * Picks the best preview template after toggling (switches preview to newly enabled
 * template, or falls back to the first remaining selected template if the current
 * previewed one was unchecked).
 */
export function resolvePreviewTemplate(
  selected: StyleTemplateId[],
  currentPreview: StyleTemplateId,
  toggled: StyleTemplateId,
): StyleTemplateId {
  if (selected.includes(toggled)) return toggled;
  if (selected.includes(currentPreview)) return currentPreview;
  return selected[0] ?? 'classic-white';
}

export function getTemplateShortLabel(id: StyleTemplateId): string {
  if (id === 'classic-white') return 'Klassisch';
  if (id === 'engraving-transparent') return 'Gravur PNG';
  if (id === 'ink-handprint') return 'Tintenabdruck';
  return 'Karte';
}
