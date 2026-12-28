import React, { useEffect } from 'react';
import { BookOpen, CheckCircle2, X } from 'lucide-react';
import {
  formatChangelogDate,
  formatUserVersion,
  type ChangelogEntry,
} from '../utils/appUpdater';

interface VersionLogListProps {
  entries: ChangelogEntry[];
  currentVersion?: string;
  compact?: boolean;
}

export const VersionLogList: React.FC<VersionLogListProps> = ({
  entries,
  currentVersion,
  compact = false,
}) => {
  const normalizedCurrent = (currentVersion || '').trim().replace(/^v/i, '');

  if (entries.length === 0) {
    return (
      <p className="text-xs leading-relaxed text-[#6E6A61]">
        Für diese Ausgabe liegen noch keine Einträge im Versionsverlauf vor.
      </p>
    );
  }

  return (
    <div
      data-testid="version-log-list"
      className={compact ? 'space-y-3' : 'space-y-4'}
    >
      {entries.map((entry, idx) => {
        const entryVersion = entry.version.trim().replace(/^v/i, '');
        const isCurrent =
          Boolean(normalizedCurrent) && entryVersion === normalizedCurrent;

        return (
          <article
            key={entry.version}
            data-testid={`version-log-entry-${entryVersion}`}
            className={`rounded-2xl border p-4 ${
              idx === 0
                ? 'border-[#C8D8CF] bg-[#F3F7F5]'
                : 'border-[#E6E1D7] bg-white'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-[#1F1E1B]">
                  {formatUserVersion(entry.version)}
                </span>
                {isCurrent && (
                  <span className="inline-flex items-center gap-1 rounded-lg bg-[#E0EDE6] px-2 py-0.5 text-[11px] font-medium text-[#214B39]">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    Aktuell installiert
                  </span>
                )}
              </div>
              {entry.date && (
                <time
                  dateTime={entry.date}
                  className="text-xs text-[#6B675E] tabular-nums"
                >
                  {formatChangelogDate(entry.date)}
                </time>
              )}
            </div>

            {entry.title && (
              <h3 className="mt-1.5 text-sm font-medium text-[#23221F]">
                {entry.title}
              </h3>
            )}

            {entry.summary && (
              <p className="mt-1 text-xs leading-relaxed text-[#4F4C45]">
                {entry.summary}
              </p>
            )}

            {entry.highlights.length > 0 && (
              <ul className="mt-2.5 space-y-1.5 border-t border-[#E2E8E4] pt-2.5">
                {entry.highlights.map((item) => (
                  <li
                    key={item}
                    className="flex items-start gap-2 text-xs leading-relaxed text-[#36342F]"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#4A6B5D]"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}
          </article>
        );
      })}
    </div>
  );
};

interface VersionLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  entries: ChangelogEntry[];
  currentVersion?: string;
}

export const VersionLogModal: React.FC<VersionLogModalProps> = ({
  isOpen,
  onClose,
  entries,
  currentVersion,
}) => {
  const activeVersion = currentVersion || entries[0]?.version || '1.1.0';
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="version-log-modal-title"
      data-testid="version-log-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[85dvh] w-full max-w-xl flex-col overflow-hidden rounded-[24px] border border-[#E2DDD2] bg-[#FAF8F4] shadow-xl">
        <div className="flex items-center justify-between gap-3 border-b border-[#E5E0D5] bg-white px-5 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EDF3F0] text-[#2F4F42]">
              <BookOpen className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="version-log-modal-title"
                className="text-base font-semibold text-[#1F1E1B]"
              >
                Versionsverlauf &amp; Neuerungen
              </h2>
              <p className="text-xs text-[#6B675E]">
                Alle Änderungen in einfachen Worten zum Nachlesen
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Versionsverlauf schließen"
            data-testid="close-version-log-btn"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#DDD7CA] bg-white text-[#4A4740] transition-colors hover:bg-[#F3F0E8]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <VersionLogList entries={entries} currentVersion={activeVersion} />
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[#E5E0D5] bg-white px-5 py-3">
          <span className="text-xs text-[#6B675E]">
            Aktive Ausgabe: {formatUserVersion(activeVersion)}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[38px] items-center justify-center rounded-xl bg-[#2F4F42] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#233D32]"
          >
            Schließen
          </button>
        </div>
      </div>
    </div>
  );
};
