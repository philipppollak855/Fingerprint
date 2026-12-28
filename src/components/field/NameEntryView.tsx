import { useState } from 'react';
import { ArrowLeft, ArrowLeftRight, ArrowRight, CheckCircle2 } from 'lucide-react';
import {
  formatSortedPersonName,
  parseFieldPersonName,
  swapFieldNameParts,
  type ParsedFieldName,
} from '../../field/nameParser';

interface NameEntryViewProps {
  onBack: () => void;
  onContinueToCamera: (person: ParsedFieldName) => void;
}

export function NameEntryView({ onBack, onContinueToCamera }: NameEntryViewProps) {
  const [rawName, setRawName] = useState('');
  const [parsed, setParsed] = useState<ParsedFieldName>({
    title: '',
    firstName: '',
    lastName: '',
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  function handleInputChange(value: string) {
    setRawName(value);
    setParsed(parseFieldPersonName(value));
    setErrorMsg(null);
  }

  function handleSwap() {
    setParsed((prev) => swapFieldNameParts(prev));
  }

  function submitPerson() {
    if (!parsed.lastName.trim() && !parsed.firstName.trim()) {
      setErrorMsg('Bitte geben Sie den Namen der Person ein, bevor Sie die Kamera öffnen.');
      return;
    }

    const finalPerson: ParsedFieldName = {
      title: parsed.title.trim(),
      lastName: parsed.lastName.trim() || parsed.firstName.trim(),
      firstName: parsed.lastName.trim() ? parsed.firstName.trim() : '',
    };

    onContinueToCamera(finalPerson);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    submitPerson();
  }

  const hasName = Boolean(parsed.lastName.trim() || parsed.firstName.trim());

  return (
    <div
      data-testid="name-entry-view"
      className="flex h-[100dvh] flex-col overflow-hidden bg-[#F7F5F0] text-[#23221F] lg:h-auto lg:min-h-screen lg:overflow-visible"
    >
      {/* Compact top bar */}
      <header className="shrink-0 border-b border-[#E5E0D5] bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur-md lg:sticky lg:top-0 lg:z-30">
        <div className="mx-auto flex h-13 max-w-2xl items-center justify-between gap-2 px-3 sm:px-6 lg:h-14">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              aria-label="Zurück zur Fallgalerie"
              className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl text-[#3E3C37] hover:bg-[#F2EFE8]"
            >
              <ArrowLeft className="h-5 w-5" aria-hidden="true" />
            </button>
            <h1 className="truncate text-[15px] font-semibold text-[#23221F] lg:text-base">
              Neuen Fall starten
            </h1>
          </div>
          <span className="shrink-0 rounded-lg bg-[#EDF3F0] px-2.5 py-1 text-[11px] font-semibold text-[#2D4D3F]">
            Schritt 1 / 3
          </span>
        </div>
      </header>

      {/* Mobile step-jump bar */}
      <nav
        aria-label="Aufnahme-Schritte"
        className="shrink-0 grid grid-cols-3 gap-1 border-b border-[#E5E0D5] bg-[#FAF8F4] px-2.5 py-1.5 lg:hidden"
      >
        <span className="flex min-h-[34px] items-center justify-center gap-1 rounded-xl bg-[#4A6B5D] px-2 text-xs font-semibold text-white">
          <span>1. Name</span>
        </span>
        <button
          type="button"
          disabled={!hasName}
          onClick={submitPerson}
          className="flex min-h-[34px] items-center justify-center gap-1 rounded-xl border border-[#DDD7CA] bg-white px-2 text-xs font-medium text-[#3E3C37] disabled:opacity-45"
        >
          <span>2. Kamera</span>
        </button>
        <span className="flex min-h-[34px] items-center justify-center gap-1 rounded-xl border border-[#E8E3D8] bg-[#F5F2EB] px-2 text-xs font-medium text-[#9A958B]">
          <span>3. Prüfen</span>
        </span>
      </nav>

      <main className="mx-auto flex w-full max-w-2xl flex-1 min-h-0 flex-col px-4 py-3.5 sm:px-6 lg:py-10">
        <form onSubmit={handleSubmit} className="flex flex-1 min-h-0 flex-col justify-between gap-3">
          <div className="space-y-3.5 lg:space-y-6">
            <div className="space-y-1">
              <h2 className="text-xl font-semibold tracking-tight text-[#23221F] lg:text-2xl">
                Name der Person
              </h2>
              <p className="text-xs leading-relaxed text-[#5F5C55] lg:text-[15px]">
                Einfach normal eintippen – Vor- und Nachname werden automatisch sortiert.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="person-name-input" className="block text-xs font-medium text-[#3E3C37] lg:text-sm">
                Vollständiger Name
              </label>
              <input
                id="person-name-input"
                type="text"
                value={rawName}
                onChange={(e) => handleInputChange(e.target.value)}
                placeholder="z. B. Max Mustermann oder Dr. Maria Bauer"
                autoComplete="off"
                className="min-h-[52px] w-full rounded-2xl border border-[#D8D1C3] bg-white px-4 py-2.5 text-base text-[#23221F] placeholder:text-[#989388] shadow-xs transition-colors focus:border-[#4A6B5D] focus:outline-none lg:min-h-[58px] lg:text-lg"
              />
              <p className="text-[11px] text-[#78746B] lg:text-xs">
                Erkennt auch „Mustermann, Max“ sowie Titel wie „Dr.“ oder „Ing.“.
              </p>
            </div>

            {/* Quiet confirmation card with swap button */}
            <div
              data-testid="name-sort-card"
              className="rounded-2xl border border-[#E5E0D5] bg-white p-3.5 space-y-3 lg:p-5 lg:space-y-4"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2
                  className={`mt-0.5 h-5 w-5 shrink-0 ${
                    hasName ? 'text-[#4A6B5D]' : 'text-[#CBC5B9]'
                  }`}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-medium text-[#78746B] lg:text-xs">Sortiert als</p>
                  <p
                    data-testid="sorted-name-preview"
                    className="mt-0.5 truncate text-lg font-semibold text-[#23221F] lg:text-xl"
                  >
                    {hasName ? formatSortedPersonName(parsed) : '—'}
                  </p>
                  {parsed.title && (
                    <p className="mt-0.5 text-xs text-[#6E6A61]">
                      Titel erkannt: <strong className="font-medium text-[#23221F]">{parsed.title}</strong>
                    </p>
                  )}
                </div>
              </div>

              {hasName && (
                <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-[#FAF8F4] px-3 py-2 text-xs">
                  <div>
                    <span className="text-[#78746B]">Nachname</span>
                    <p className="mt-0.5 truncate font-semibold text-[#23221F]">
                      {parsed.lastName || '—'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[#78746B]">Vorname</span>
                    <p className="mt-0.5 truncate font-semibold text-[#23221F]">
                      {parsed.firstName || '—'}
                    </p>
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={!hasName}
                onClick={handleSwap}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#D8D1C3] bg-[#FAF8F4] px-4 py-2 text-xs font-medium text-[#2F2D29] transition-colors hover:bg-[#EFEBE2] disabled:cursor-not-allowed disabled:opacity-50 lg:min-h-[48px] lg:text-sm"
              >
                <ArrowLeftRight className="h-4 w-4 text-[#4A6B5D]" aria-hidden="true" />
                <span>Vor-/Nachname tauschen</span>
              </button>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl border border-[#E6C4BE] bg-[#FDF4F2] px-3.5 py-2.5 text-xs font-medium text-[#9B2C2C] lg:text-sm"
              >
                {errorMsg}
              </div>
            )}
          </div>

          {/* Primary thumb-zone button */}
          <div className="shrink-0 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
            <button
              type="submit"
              className="flex min-h-[54px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#4A6B5D] px-6 py-3.5 text-[15px] font-semibold text-white shadow-sm transition-all hover:bg-[#3B574B] active:scale-[0.99] lg:min-h-[60px] lg:text-base"
            >
              <span>Weiter zur Kamera</span>
              <ArrowRight className="h-5 w-5 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
