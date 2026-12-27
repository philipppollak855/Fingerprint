import {
  Archive,
  ArrowDownAZ,
  Calendar,
  CheckCircle2,
  Clock,
  Fingerprint,
  Plus,
  Search,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import type { CaseFilterTab, CaseItem, CaseStatus, SortOrder } from '../types';
import { STATUS_LABELS } from '../types';
import { formatDisplayName, formatGermanDate } from '../utils/caseLogic';

interface CaseSidebarProps {
  cases: CaseItem[];
  totalCount: number;
  archivedCount?: number;
  selectedCaseId: string;
  searchQuery: string;
  filterTab: CaseFilterTab;
  sortOrder: SortOrder;
  onSelectCase: (id: string) => void;
  onSearchChange: (value: string) => void;
  onFilterChange: (tab: CaseFilterTab) => void;
  onSortChange: (order: SortOrder) => void;
  onOpenNewCase: () => void;
  onOpenSettings: () => void;
  currentUserId?: string;
}

const FILTER_TABS: { id: CaseFilterTab; label: string }[] = [
  { id: 'alle', label: 'Aktiv' },
  { id: 'neu', label: 'Neu' },
  { id: 'erledigt', label: 'Erledigt' },
  { id: 'archiv', label: 'Archiv' },
];

export function StatusBadge({ status }: { status: CaseStatus }) {
  const styles: Record<CaseStatus, string> = {
    neu: 'bg-[#F3EFE6] text-[#7A5D2E] border-[#E4D9C4]',
    in_bearbeitung: 'bg-[#EEF2F5] text-[#35536B] border-[#D7E2EA]',
    bereit: 'bg-[#EDF3F0] text-[#365749] border-[#CFE0D8]',
    erledigt: 'bg-[#E9F3EC] text-[#285A3A] border-[#C6E0CE]',
  };

  const Icon =
    status === 'erledigt'
      ? CheckCircle2
      : status === 'bereit'
        ? Sparkles
        : Clock;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${styles[status]}`}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      {STATUS_LABELS[status]}
    </span>
  );
}

export function CaseSidebar({
  cases,
  totalCount,
  archivedCount = 0,
  selectedCaseId,
  searchQuery,
  filterTab,
  sortOrder,
  onSelectCase,
  onSearchChange,
  onFilterChange,
  onSortChange,
  onOpenNewCase,
  onOpenSettings,
  currentUserId,
}: CaseSidebarProps) {
  return (
    <aside
      aria-label="Fallübersicht"
      className="flex h-screen w-full flex-col border-b border-[#E5E0D5] bg-white lg:w-[308px] lg:shrink-0 lg:border-r lg:border-b-0"
    >
      {/* Brand header */}
      <div className="flex items-center gap-3 border-b border-[#EFEBE2] px-5 py-4">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#4A6B5D] text-white">
          <Fingerprint className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-[17px] font-semibold tracking-tight text-[#23221F]">
            AbdruckAtelier
          </h1>
          <p className="truncate text-xs text-[#78746B]">Fingerabdruck-Verwaltung</p>
        </div>
      </div>

      {/* New Case button + Search + Filter */}
      <div className="space-y-3 border-b border-[#EFEBE2] px-4 py-4">
        <button
          type="button"
          onClick={onOpenNewCase}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#4A6B5D]/30 bg-[#EDF3F0] px-4 py-2.5 text-sm font-medium text-[#2E4A3E] transition-colors hover:bg-[#E1ECE6] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D] whitespace-nowrap"
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Neuer Fall / Foto importieren</span>
        </button>

        {/* Search input */}
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#888379]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Name oder Fallnummer…"
            aria-label="Fälle durchsuchen nach Nachname, Vorname oder Fallnummer"
            className="w-full rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] py-2 pr-8 pl-9 text-sm text-[#23221F] placeholder:text-[#888379] transition-colors focus:border-[#4A6B5D] focus:bg-white focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Suche leeren"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-0.5 text-[#888379] hover:bg-[#EFEBE2] hover:text-[#23221F]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Filter segmented tabs */}
        <div
          role="tablist"
          aria-label="Fälle nach Status filtern"
          className="grid grid-cols-4 gap-1 rounded-xl bg-[#F3EFE7] p-1"
        >
          {FILTER_TABS.map((tab) => {
            const active = filterTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onFilterChange(tab.id)}
                className={`rounded-lg px-1.5 py-1.5 text-xs font-medium transition-all whitespace-nowrap ${
                  active
                    ? 'bg-white text-[#23221F] shadow-xs'
                    : 'text-[#6A665E] hover:text-[#23221F]'
                }`}
              >
                {tab.label}
                {tab.id === 'archiv' && archivedCount > 0 ? ` (${archivedCount})` : ''}
              </button>
            );
          })}
        </div>

        {/* Sort toggle & count */}
        <div className="flex items-center justify-between pt-0.5 text-xs text-[#78746B]">
          <span className="tabular-nums">
            {filterTab === 'archiv'
              ? `${cases.length} ${cases.length === 1 ? 'archiviert' : 'archiviert'}`
              : `${cases.length} von ${totalCount} Fällen`}
          </span>
          <button
            type="button"
            onClick={() => onSortChange(sortOrder === 'name' ? 'date' : 'name')}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 font-medium text-[#5F5C55] transition-colors hover:bg-[#F3EFE7] hover:text-[#23221F] whitespace-nowrap"
            title="Sortierreihenfolge wechseln"
          >
            {sortOrder === 'name' ? (
              <>
                <ArrowDownAZ className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Name A–Z</span>
              </>
            ) : (
              <>
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Nach Datum</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Case list */}
      <nav
        aria-label="Liste der Fälle"
        className="flex-1 overflow-y-auto px-3 py-3 space-y-1.5"
      >
        {cases.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#DFD9CC] bg-[#FAF8F4] px-4 py-8 text-center">
            <p className="text-sm font-medium text-[#46443F]">
              {filterTab === 'archiv' ? 'Noch keine archivierten Fälle' : 'Keine passenden Fälle'}
            </p>
            <p className="mt-1 text-xs text-[#78746B]">
              {filterTab === 'archiv'
                ? 'Fertiggestellte Fälle können oben über „Archivieren“ hierher verschoben werden.'
                : 'Prüfen Sie Ihre Suche oder wechseln Sie den Filter.'}
            </p>
            {(searchQuery || filterTab !== 'alle') && (
              <button
                type="button"
                onClick={() => {
                  onSearchChange('');
                  onFilterChange('alle');
                }}
                className="mt-3 rounded-lg border border-[#D8D1C3] bg-white px-3 py-1.5 text-xs font-medium text-[#23221F] hover:bg-[#F3EFE7]"
              >
                Aktive Fälle anzeigen
              </button>
            )}
          </div>
        ) : (
          cases.map((item) => {
            const isSelected = item.id === selectedCaseId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectCase(item.id)}
                aria-current={isSelected ? 'true' : undefined}
                className={`w-full rounded-xl border px-3.5 py-3 text-left transition-all focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#4A6B5D] ${
                  isSelected
                    ? 'border-[#4A6B5D]/45 bg-[#F5F8F6] shadow-xs'
                    : 'border-transparent bg-transparent hover:border-[#EAE5DA] hover:bg-[#FAF8F4]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate text-[15px] font-semibold text-[#23221F]">
                    {formatDisplayName(item)}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="truncate text-xs text-[#78746B] tabular-nums">
                    {item.caseNumber} · {formatGermanDate(item.capturedAt)}
                  </span>
                  {item.ownerId && currentUserId && item.ownerId !== currentUserId && (
                    <span
                      title={`Erstellt von ${item.ownerName || item.ownerCode || 'Teammitglied'}`}
                      className="shrink-0 truncate max-w-[100px] rounded bg-[#EEF3F0] px-1.5 py-0.5 text-[10px] font-medium text-[#2E5242]"
                    >
                      {item.ownerName || item.ownerCode || 'Team'}
                    </span>
                  )}
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  {item.archived ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#DFD8CA] bg-[#F4F0E8] px-2 py-0.5 text-[11px] font-medium text-[#5E574A] whitespace-nowrap">
                      <Archive className="h-3 w-3 shrink-0" aria-hidden="true" />
                      Archiviert
                    </span>
                  ) : (
                    <StatusBadge status={item.status} />
                  )}
                  <span className="text-[11px] text-[#888379] tabular-nums">
                    {item.photos.length}{' '}
                    {item.photos.length === 1 ? 'Aufnahme' : 'Aufnahmen'}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </nav>

      {/* Bottom Admin Settings button */}
      <div className="border-t border-[#EFEBE2] p-3">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium text-[#5F5C55] transition-colors hover:bg-[#F3EFE7] hover:text-[#23221F] focus-visible:outline-2 focus-visible:outline-[#4A6B5D]"
        >
          <Settings className="h-4 w-4 shrink-0 text-[#78746B]" aria-hidden="true" />
          <span>Einstellungen (Admin)</span>
        </button>
      </div>
    </aside>
  );
}
