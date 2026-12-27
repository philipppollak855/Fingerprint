import type { CaseItem, CaseStatus } from '../types';

export type TeamCaseFilter = 'alle' | 'offen' | 'erledigt';

export interface TeamCaseStats {
  total: number;
  open: number;
  ready: number;
  completed: number;
  totalPhotos: number;
}

/**
 * Computes summary counts for all cases shared within a team workspace.
 */
export function computeTeamCaseStats(cases: CaseItem[]): TeamCaseStats {
  let open = 0;
  let ready = 0;
  let completed = 0;
  let totalPhotos = 0;

  for (const item of cases) {
    totalPhotos += item.photos?.length ?? 0;
    if (item.status === 'erledigt' || item.archived) {
      completed += 1;
    } else if (item.status === 'bereit') {
      ready += 1;
      open += 1;
    } else {
      open += 1;
    }
  }

  return {
    total: cases.length,
    open,
    ready,
    completed,
    totalPhotos,
  };
}

/**
 * Filters and sorts team cases by status bucket and search query (newest capture date first).
 */
export function filterTeamCases(
  cases: CaseItem[],
  query: string,
  statusFilter: TeamCaseFilter,
): CaseItem[] {
  const q = query.trim().toLowerCase();

  return cases
    .filter((item) => {
      const isDone = item.status === 'erledigt' || Boolean(item.archived);
      if (statusFilter === 'offen' && isDone) return false;
      if (statusFilter === 'erledigt' && !isDone) return false;

      if (!q) return true;

      const haystack = [
        item.firstName,
        item.lastName,
        `${item.firstName} ${item.lastName}`,
        `${item.lastName} ${item.firstName}`,
        item.caseNumber,
        item.ownerName ?? '',
        item.ownerCode ?? '',
        item.notes ?? '',
      ]
        .join(' ')
        .toLowerCase();

      return haystack.includes(q);
    })
    .sort((a, b) => {
      const dateCmp = (b.capturedAt || '').localeCompare(a.capturedAt || '');
      if (dateCmp !== 0) return dateCmp;
      return `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, 'de');
    });
}

/**
 * Returns plain, natural German status copy for a case row.
 */
export function formatTeamCaseStatus(status: CaseStatus, archived?: boolean): {
  label: string;
  tone: 'neutral' | 'active' | 'ready' | 'done';
} {
  if (archived || status === 'erledigt') {
    return { label: 'Erledigt', tone: 'done' };
  }
  if (status === 'bereit') {
    return { label: 'Bereit zur Übergabe', tone: 'ready' };
  }
  if (status === 'in_bearbeitung') {
    return { label: 'In Bearbeitung', tone: 'active' };
  }
  return { label: 'Neu eingegangen', tone: 'neutral' };
}

/**
 * Builds a friendly, ready-to-share German invite message containing the Team Name and Team-ID.
 */
export function buildTeamShareInviteText(teamName: string, teamCode: string): string {
  const cleanName = teamName.trim() || 'unser Team';
  const cleanCode = teamCode.trim().toUpperCase();
  return `Treten Sie unserem AbdruckAtelier-Team „${cleanName}“ bei. Öffnen Sie dazu den Bereich „Team“ und geben Sie diese Team-ID ein: ${cleanCode}`;
}
