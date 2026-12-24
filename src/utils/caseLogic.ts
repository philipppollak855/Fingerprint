import type { CaseFilterTab, CaseItem, SortOrder } from '../types';

export interface ParsedName {
  firstName: string;
  lastName: string;
}

/**
 * Splits a free-text German name input into firstName and lastName.
 * Supports:
 * - "Mustermann, Max" -> lastName: "Mustermann", firstName: "Max"
 * - "Max Mustermann" -> firstName: "Max", lastName: "Mustermann"
 * - "Anna-Lena von Berg" -> firstName: "Anna-Lena", lastName: "von Berg"
 * - Single token "Mustermann" -> lastName: "Mustermann", firstName: ""
 */
export function parseFullName(rawInput: string): ParsedName {
  const cleaned = rawInput.trim().replace(/\s+/g, ' ');
  if (!cleaned) {
    return { firstName: '', lastName: '' };
  }

  // Explicit comma format: "Nachname, Vorname"
  if (cleaned.includes(',')) {
    const [lastPart, ...rest] = cleaned.split(',');
    const firstPart = rest.join(' ').trim();
    return {
      lastName: lastPart.trim(),
      firstName: firstPart,
    };
  }

  const tokens = cleaned.split(' ').filter(Boolean);
  if (tokens.length === 1) {
    return {
      firstName: '',
      lastName: tokens[0],
    };
  }

  // Handle common German/European noble/preposition surname prefixes
  const surnameParticles = new Set(['von', 'van', 'zu', 'zur', 'zum', 'de', 'der', 'del', 'di', 'la']);
  if (tokens.length >= 3) {
    const secondLast = tokens[tokens.length - 2].toLowerCase();
    if (surnameParticles.has(secondLast)) {
      return {
        firstName: tokens.slice(0, tokens.length - 2).join(' '),
        lastName: tokens.slice(tokens.length - 2).join(' '),
      };
    }
  }

  return {
    firstName: tokens.slice(0, tokens.length - 1).join(' '),
    lastName: tokens[tokens.length - 1],
  };
}

export function swapNameParts(name: ParsedName): ParsedName {
  return {
    firstName: name.lastName,
    lastName: name.firstName,
  };
}

/**
 * Converts a German string into a clean, cross-platform filesystem folder/file segment.
 */
export function sanitizePathSegment(value: string): string {
  const mapped = value
    .trim()
    .replace(/Ä/g, 'Ae')
    .replace(/Ö/g, 'Oe')
    .replace(/Ü/g, 'Ue')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss');

  const cleaned = mapped
    .replace(/[^A-Za-z0-9\-_ ]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');

  return cleaned || 'Unbenannt';
}

export function buildUsbFolderName(
  caseItem: Pick<CaseItem, 'firstName' | 'lastName'> & { caseNumber?: string },
  prefix = 'Fingerabdruck',
): string {
  const safePrefix = sanitizePathSegment(prefix);
  const safeLast = sanitizePathSegment(caseItem.lastName);
  const safeFirst = sanitizePathSegment(caseItem.firstName);
  const safeCaseNum = caseItem.caseNumber?.trim()
    ? sanitizePathSegment(caseItem.caseNumber)
    : '';
  const parts = [safePrefix, safeLast, safeFirst, safeCaseNum].filter(Boolean);
  return parts.join('_');
}

/**
 * Evaluates an archive folder syntax string with placeholders:
 * {JAHR}, {NACHNAME}, {VORNAME}, {DATUM}, {FALLNR}
 * Returns clean folder segments without leading/trailing slashes.
 *
 * Duplicate-name protection: whenever `caseNumber` is present and the configured syntax
 * does not already include `{FALLNR}`, the sanitized `caseNumber` is automatically appended
 * to the final folder segment so two different cases with identical names (even on the same
 * day) can NEVER merge into or overwrite the same archive folder.
 */
export function buildArchivePathSegments(
  syntax: string,
  caseItem: Pick<CaseItem, 'firstName' | 'lastName' | 'capturedAt'> & { caseNumber?: string },
  referenceDateIso?: string,
): string[] {
  const isoDate = (referenceDateIso || caseItem.capturedAt || new Date().toISOString().slice(0, 10)).slice(
    0,
    10,
  );
  const year = isoDate.slice(0, 4) || String(new Date().getFullYear());
  const safeLast = sanitizePathSegment(caseItem.lastName);
  const safeFirst = sanitizePathSegment(caseItem.firstName);
  const safeCaseNum = caseItem.caseNumber?.trim()
    ? sanitizePathSegment(caseItem.caseNumber)
    : '';

  const effectiveSyntax = (syntax || '{JAHR}/{NACHNAME}_{VORNAME}_{DATUM}_{FALLNR}').trim();
  const hasExplicitCaseNumPlaceholder = /\{FALLNR\}/.test(effectiveSyntax);

  const replaced = effectiveSyntax
    .replace(/\{JAHR\}/g, year)
    .replace(/\{NACHNAME\}/g, safeLast)
    .replace(/\{VORNAME\}/g, safeFirst)
    .replace(/\{DATUM\}/g, isoDate)
    .replace(/\{FALLNR\}/g, safeCaseNum || 'Fall');

  const segments = replaced
    .split(/[/\\]+/)
    .map((seg) => sanitizePathSegment(seg))
    .filter((seg) => seg && seg !== 'Unbenannt');

  if (segments.length === 0) {
    const fallbackLeaf = safeCaseNum
      ? `${safeLast}_${safeFirst}_${isoDate}_${safeCaseNum}`
      : `${safeLast}_${safeFirst}_${isoDate}`;
    return [year, fallbackLeaf];
  }

  // Guarantee unique per-case leaf folder even if admin syntax omitted {FALLNR}
  if (safeCaseNum && !hasExplicitCaseNumPlaceholder) {
    const lastIdx = segments.length - 1;
    const lowerLeaf = segments[lastIdx].toLowerCase();
    const lowerCaseNum = safeCaseNum.toLowerCase();
    if (!lowerLeaf.includes(lowerCaseNum)) {
      segments[lastIdx] = `${segments[lastIdx]}_${safeCaseNum}`;
    }
  }

  return segments;
}

export function formatArchivePreviewPath(
  syntax: string,
  caseItem: Pick<CaseItem, 'firstName' | 'lastName' | 'capturedAt'> & { caseNumber?: string },
  referenceDateIso?: string,
): string {
  const segments = buildArchivePathSegments(syntax, caseItem, referenceDateIso);
  return `[Archiv-Laufwerk] / ${segments.join(' / ')} /`;
}

/**
 * Ensures unique filenames within a single folder (case-insensitive for Windows/macOS compatibility)
 * by appending `_2`, `_3`, ... before the file extension if two photos share the same label.
 */
export function ensureUniqueFilename(filename: string, usedLowerNames: Set<string>): string {
  const lower = filename.toLowerCase();
  if (!usedLowerNames.has(lower)) {
    usedLowerNames.add(lower);
    return filename;
  }
  const dotIdx = filename.lastIndexOf('.');
  const stem = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
  const ext = dotIdx > 0 ? filename.slice(dotIdx) : '';

  let counter = 2;
  while (counter < 10_000) {
    const candidate = `${stem}_${counter}${ext}`;
    const candidateLower = candidate.toLowerCase();
    if (!usedLowerNames.has(candidateLower)) {
      usedLowerNames.add(candidateLower);
      return candidate;
    }
    counter++;
  }
  const fallback = `${stem}_${Date.now()}${ext}`;
  usedLowerNames.add(fallback.toLowerCase());
  return fallback;
}

/**
 * Given a desired folder name and a synchronous check of whether a candidate is occupied
 * by a different case/foreign folder, returns the first free folder name (`base`, `base_2`, `base_3`, ...).
 */
export function resolveUniqueFolderName(
  baseName: string,
  isOccupiedByOtherCase: (candidate: string) => boolean,
): string {
  if (!isOccupiedByOtherCase(baseName)) {
    return baseName;
  }
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const candidate = `${baseName}_${suffix}`;
    if (!isOccupiedByOtherCase(candidate)) {
      return candidate;
    }
  }
  return `${baseName}_${Date.now()}`;
}

export function formatDisplayName(caseItem: Pick<CaseItem, 'firstName' | 'lastName'>): string {
  const last = caseItem.lastName.trim();
  const first = caseItem.firstName.trim();
  if (last && first) return `${last}, ${first}`;
  return last || first || 'Unbenannter Fall';
}

export function formatCardFullName(caseItem: Pick<CaseItem, 'firstName' | 'lastName'>): string {
  return [caseItem.firstName.trim(), caseItem.lastName.trim()].filter(Boolean).join(' ');
}

export function formatGermanDate(isoDate: string): string {
  if (!isoDate) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!match) return isoDate;
  return `${match[3]}.${match[2]}.${match[1]}`;
}

/**
 * Filters cases by search query (lastName, firstName, or caseNumber) and tab,
 * then sorts alphabetically by "Nachname, Vorname" or by capture date descending.
 */
export function filterAndSortCases(
  cases: CaseItem[],
  searchQuery: string,
  filterTab: CaseFilterTab,
  sortOrder: SortOrder,
): CaseItem[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filtered = cases.filter((item) => {
    const isArchived = Boolean(item.archived);
    if (filterTab === 'archiv') {
      if (!isArchived) return false;
    } else {
      if (isArchived) return false;
      if (filterTab === 'neu' && item.status !== 'neu') return false;
      if (
        filterTab === 'in_bearbeitung' &&
        item.status !== 'in_bearbeitung' &&
        item.status !== 'bereit'
      ) {
        return false;
      }
      if (filterTab === 'erledigt' && item.status !== 'erledigt') return false;
    }

    if (!normalizedQuery) return true;

    const haystack = [
      item.lastName,
      item.firstName,
      `${item.firstName} ${item.lastName}`,
      `${item.lastName}, ${item.firstName}`,
      item.caseNumber,
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(normalizedQuery);
  });

  return [...filtered].sort((a, b) => {
    if (sortOrder === 'date') {
      const dateCmp = b.capturedAt.localeCompare(a.capturedAt);
      if (dateCmp !== 0) return dateCmp;
    }
    const lastCmp = a.lastName.localeCompare(b.lastName, 'de', { sensitivity: 'base' });
    if (lastCmp !== 0) return lastCmp;
    return a.firstName.localeCompare(b.firstName, 'de', { sensitivity: 'base' });
  });
}

export function generateNextCaseNumber(existingCases: CaseItem[], year = 2026): string {
  const prefix = `FA-${year}-`;
  let maxNum = 0;
  for (const item of existingCases) {
    if (item.caseNumber.startsWith(prefix)) {
      const num = parseInt(item.caseNumber.slice(prefix.length), 10);
      if (!Number.isNaN(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }
  return `${prefix}${String(maxNum + 1).padStart(3, '0')}`;
}
