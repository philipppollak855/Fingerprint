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

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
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

  const hasName = Boolean(parsed.lastName.trim() || parsed.firstName.trim());

  return (
    <div className="flex min-h-screen flex-col bg-[#F7F5F0] text-[#23221F]">
      {/* Compact 56px top bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-[#E5E0D5] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-2xl items-center gap-2 px-3 sm:px-6">
          <button
            type="button"
            onClick={onBack}
            aria-label="Zurück zur Fallgalerie"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#3E3C37] hover:bg-[#F2EFE8]"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          <h1 className="truncate text-base font-semibold text-[#23221F]">
            Neuen Fall starten
          </h1>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-between px-4 py-6 sm:px-6 sm:py-10">
        <form onSubmit={handleSubmit} className="flex flex-1 flex-col justify-between gap-8">
          <div className="space-y-6">
            <div className="space-y-1.5">
              <h2 className="text-2xl font-semibold tracking-tight text-[#23221F]">
                Name der Person
              </h2>
              <p className="text-[15px] leading-relaxed text-[#5F5C55]">
                Einfach normal eintippen – Vor- und Nachname werden automatisch für das Büro
                sortiert.
              </p>
            </div>

            {/* Large single-hand friendly text input */}
            <div className="space-y-2">
              <label htmlFor="person-name-input" className="block text-sm font-medium text-[#3E3C37]">
                Name der Person
              </label>
              <input
                id="person-name-input"
                type="text"
                value={rawName}
                onChange={(e) => handleInputChange(e.target.value)}
                placeholder="z. B. Max Mustermann oder Dr. Maria Bauer"
                autoFocus
                autoComplete="off"
                className="min-h-[58px] w-full rounded-2xl border border-[#D8D1C3] bg-white px-4 py-3 text-lg text-[#23221F] placeholder:text-[#989388] shadow-xs transition-colors focus:border-[#4A6B5D] focus:outline-none"
              />
              <p className="text-xs text-[#78746B]">
                Erkennt auch „Mustermann, Max“ sowie Titel wie „Dr.“ oder „Ing.“.
              </p>
            </div>

            {/* Quiet confirmation card with swap button */}
            <div
              data-testid="name-sort-card"
              className="rounded-2xl border border-[#E5E0D5] bg-white p-5 space-y-4"
            >
              <div className="flex items-start gap-3">
                <CheckCircle2
                  className={`mt-0.5 h-5 w-5 shrink-0 ${
                    hasName ? 'text-[#4A6B5D]' : 'text-[#CBC5B9]'
                  }`}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-[#78746B]">Sortiert als</p>
                  <p
                    data-testid="sorted-name-preview"
                    className="mt-0.5 truncate text-xl font-semibold text-[#23221F]"
                  >
                    {hasName ? formatSortedPersonName(parsed) : '—'}
                  </p>
                  {parsed.title && (
                    <p className="mt-1 text-xs text-[#6E6A61]">
                      Titel erkannt: <strong className="font-medium text-[#23221F]">{parsed.title}</strong>
                    </p>
                  )}
                </div>
              </div>

              {hasName && (
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#FAF8F4] px-3.5 py-2.5 text-xs">
                  <div>
                    <span className="text-[#78746B]">Nachname</span>
                    <p className="mt-0.5 font-semibold text-[#23221F]">
                      {parsed.lastName || '—'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[#78746B]">Vorname</span>
                    <p className="mt-0.5 font-semibold text-[#23221F]">
                      {parsed.firstName || '—'}
                    </p>
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={!hasName}
                onClick={handleSwap}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-[#D8D1C3] bg-[#FAF8F4] px-4 py-2.5 text-sm font-medium text-[#2F2D29] transition-colors hover:bg-[#EFEBE2] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ArrowLeftRight className="h-4 w-4 text-[#4A6B5D]" aria-hidden="true" />
                <span>Vor-/Nachname tauschen</span>
              </button>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl border border-[#E6C4BE] bg-[#FDF4F2] px-4 py-3 text-sm font-medium text-[#9B2C2C]"
              >
                {errorMsg}
              </div>
            )}
          </div>

          {/* Primary thumb-zone button (>= 56px) */}
          <div className="pt-4">
            <button
              type="submit"
              className="flex min-h-[60px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#4A6B5D] px-6 py-4 text-base font-semibold text-white shadow-sm transition-all hover:bg-[#3B574B] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D]"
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
