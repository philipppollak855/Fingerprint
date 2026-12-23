export interface ParsedFieldName {
  title: string;
  firstName: string;
  lastName: string;
}

const KNOWN_TITLES = new Set([
  'dr',
  'dr.',
  'prof',
  'prof.',
  'ing',
  'ing.',
  'dipl.-ing.',
  'dipl.-ing',
  'dipl.ing.',
  'mag',
  'mag.',
  'mmag',
  'mmag.',
  'dddr',
  'dddr.',
  'ddr',
  'ddr.',
  'di',
  'di.',
  'herr',
  'frau',
]);

const SURNAME_PARTICLES = new Set([
  'von',
  'van',
  'zu',
  'zur',
  'zum',
  'de',
  'der',
  'del',
  'di',
  'la',
]);

function stripLeadingTitles(tokens: string[]): { titles: string[]; rest: string[] } {
  const titles: string[] = [];
  let idx = 0;
  while (idx < tokens.length) {
    const low = tokens[idx].toLowerCase();
    if (KNOWN_TITLES.has(low)) {
      titles.push(tokens[idx]);
      idx++;
    } else {
      break;
    }
  }
  return { titles, rest: tokens.slice(idx) };
}

/**
 * Intelligently splits free-text German names into title, firstName, and lastName.
 * Handles:
 * - "Max Mustermann" -> lastName: "Mustermann", firstName: "Max"
 * - "Mustermann, Max" -> lastName: "Mustermann", firstName: "Max"
 * - "Dr. Max Mustermann" -> title: "Dr.", firstName: "Max", lastName: "Mustermann"
 * - "Prof. Dr. Anna-Lena von Berg" -> title: "Prof. Dr.", firstName: "Anna-Lena", lastName: "von Berg"
 * - "Mustermann, Ing. Franz" -> title: "Ing.", firstName: "Franz", lastName: "Mustermann"
 */
export function parseFieldPersonName(rawInput: string): ParsedFieldName {
  const cleaned = rawInput.trim().replace(/\s+/g, ' ');
  if (!cleaned) {
    return { title: '', firstName: '', lastName: '' };
  }

  // Comma format: "Nachname, Vorname" (or "Dr. Nachname, Vorname" / "Nachname, Dr. Vorname")
  if (cleaned.includes(',')) {
    const [leftRaw, ...rightParts] = cleaned.split(',');
    const leftTokens = leftRaw.trim().split(' ').filter(Boolean);
    const rightTokens = rightParts.join(' ').trim().split(' ').filter(Boolean);

    const leftSplit = stripLeadingTitles(leftTokens);
    const rightSplit = stripLeadingTitles(rightTokens);
    const allTitles = [...leftSplit.titles, ...rightSplit.titles];

    return {
      title: allTitles.join(' '),
      lastName: leftSplit.rest.join(' ').trim(),
      firstName: rightSplit.rest.join(' ').trim(),
    };
  }

  const tokens = cleaned.split(' ').filter(Boolean);
  const { titles, rest } = stripLeadingTitles(tokens);

  if (rest.length === 0) {
    return { title: titles.join(' '), firstName: '', lastName: '' };
  }

  if (rest.length === 1) {
    return {
      title: titles.join(' '),
      firstName: '',
      lastName: rest[0],
    };
  }

  // Handle surname particles like "von Berg"
  if (rest.length >= 3 && SURNAME_PARTICLES.has(rest[rest.length - 2].toLowerCase())) {
    return {
      title: titles.join(' '),
      firstName: rest.slice(0, rest.length - 2).join(' '),
      lastName: rest.slice(rest.length - 2).join(' '),
    };
  }

  return {
    title: titles.join(' '),
    firstName: rest.slice(0, rest.length - 1).join(' '),
    lastName: rest[rest.length - 1],
  };
}

export function swapFieldNameParts(parsed: ParsedFieldName): ParsedFieldName {
  return {
    title: parsed.title,
    firstName: parsed.lastName,
    lastName: parsed.firstName,
  };
}

export function formatSortedPersonName(person: {
  lastName: string;
  firstName: string;
  title?: string;
}): string {
  const last = person.lastName.trim();
  const first = person.firstName.trim();
  if (last && first) return `${last}, ${first}`;
  return last || first || 'Noch kein Name';
}

export function formatGermanDateTime(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${dd}.${mm}.${yyyy} · ${hh}:${min}`;
}

export function formatFingerTag(fingerType?: string, fingerSide?: string): string {
  const parts = [fingerType, fingerSide ? fingerSide.toLowerCase() : ''].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : 'Fingerabdruck';
}
