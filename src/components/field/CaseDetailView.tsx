import { useState } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  CloudUpload,
  Contrast,
  Download,
  Eye,
  Loader2,
  LogIn,
  Trash2,
} from 'lucide-react';
import type { FieldCase } from '../../field/types';
import { formatGermanDateTime, formatSortedPersonName } from '../../field/nameParser';
import { exportCaseAsDesktopZip } from '../../services/syncService';
import { SyncStatusBadge } from './VaultHome';

interface CaseDetailViewProps {
  fieldCase: FieldCase;
  syncProgress?: number;
  syncNotice?: string | null;
  cloudUserEmail?: string | null;
  cloudSigningIn?: boolean;
  cloudAuthError?: string | null;
  onCloudSignInAndSend?: () => void;
  onBack: () => void;
  onAddMoreFingers: () => void;
  onDeleteCapture: (captureId: string) => void;
  onDeleteCase?: () => void;
  onSendToOffice: () => void;
}

export function CaseDetailView({
  fieldCase,
  syncProgress,
  syncNotice,
  cloudUserEmail,
  cloudSigningIn = false,
  cloudAuthError,
  onCloudSignInAndSend,
  onBack,
  onAddMoreFingers,
  onDeleteCapture,
  onDeleteCase,
  onSendToOffice,
}: CaseDetailViewProps) {
  const [showContrastMap, setShowContrastMap] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteCase, setConfirmDeleteCase] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const [zipNotice, setZipNotice] = useState<string | null>(null);

  async function handleExportZip() {
    setZipBusy(true);
    setZipNotice(null);
    try {
      const res = await exportCaseAsDesktopZip(fieldCase);
      setZipNotice(`Übergabe-Paket „${res.filename}“ wurde heruntergeladen.`);
    } finally {
      setZipBusy(false);
    }
  }

  const isSyncing = fieldCase.syncStatus === 'syncing';

  return (
    <div className="min-h-screen bg-[#F7F5F0] text-[#23221F]">
      {/* Compact 56px top bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-[#E5E0D5] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-5xl items-center gap-2 px-3 sm:px-6">
          <button
            type="button"
            onClick={onBack}
            aria-label="Zurück zur Fallgalerie"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#3E3C37] hover:bg-[#F2EFE8]"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-semibold text-[#23221F]">
              {formatSortedPersonName(fieldCase)}
            </h1>
          </div>
          <span className="shrink-0 font-mono text-xs text-[#78746B] tabular-nums">
            {fieldCase.caseId}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-5 pb-12 sm:px-6">
        {/* Case Summary & Actions Card */}
        <section className="rounded-2xl border border-[#E5E0D5] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold text-[#23221F]">
                {formatSortedPersonName(fieldCase)}
                {fieldCase.title ? (
                  <span className="ml-2 text-sm font-normal text-[#78746B]">
                    ({fieldCase.title})
                  </span>
                ) : null}
              </h2>
              <p className="mt-0.5 text-sm text-[#6E6A61] tabular-nums">
                Erstellt am {formatGermanDateTime(fieldCase.createdAt)} ·{' '}
                {fieldCase.captures.length}{' '}
                {fieldCase.captures.length === 1 ? 'Abdruck' : 'Abdrücke'}
              </p>
            </div>
            <SyncStatusBadge status={fieldCase.syncStatus} />
          </div>

          {isSyncing && typeof syncProgress === 'number' && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-medium text-[#1D5488]">
                <span>Abdrücke werden verschlüsselt ans Büro übertragen…</span>
                <span className="tabular-nums">{syncProgress} %</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[#E3EDF7]">
                <div
                  className="h-full rounded-full bg-[#2563A6] transition-all duration-200"
                  style={{ width: `${syncProgress}%` }}
                />
              </div>
            </div>
          )}

          {cloudAuthError && (
            <div
              role="alert"
              className="rounded-xl border border-[#E5C1BC] bg-[#FDF2F2] px-4 py-3 text-sm text-[#8A2220]"
            >
              {cloudAuthError}
            </div>
          )}

          {syncNotice && (
            <div
              role="status"
              className="rounded-xl border border-[#DCE5DF] bg-[#F2F7F4] px-4 py-3 text-sm text-[#244E36]"
            >
              {syncNotice}
            </div>
          )}

          {/* Primary touch buttons (>= 56px) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {!cloudUserEmail && onCloudSignInAndSend ? (
              <button
                type="button"
                data-testid="detail-login-and-send-btn"
                disabled={cloudSigningIn || isSyncing || fieldCase.captures.length === 0}
                onClick={onCloudSignInAndSend}
                className="flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#4A6B5D] px-5 py-3.5 text-[15px] font-semibold text-white shadow-xs transition-colors hover:bg-[#3B574B] disabled:cursor-not-allowed disabled:bg-[#C6C2B8]"
              >
                {cloudSigningIn || isSyncing ? (
                  <>
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                    <span>{cloudSigningIn ? 'Anmeldung läuft…' : 'Wird gesendet…'}</span>
                  </>
                ) : (
                  <>
                    <LogIn className="h-5 w-5 shrink-0" aria-hidden="true" />
                    <span>Mit Google anmelden &amp; senden</span>
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                disabled={isSyncing || fieldCase.captures.length === 0}
                onClick={onSendToOffice}
                className="flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#4A6B5D] px-5 py-3.5 text-[15px] font-semibold text-white shadow-xs transition-colors hover:bg-[#3B574B] disabled:cursor-not-allowed disabled:bg-[#C6C2B8]"
              >
                {isSyncing ? (
                  <>
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                    <span>Wird gesendet…</span>
                  </>
                ) : fieldCase.syncStatus === 'synced' ? (
                  <>
                    <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                    <span>Erneut ans Büro senden</span>
                  </>
                ) : (
                  <>
                    <CloudUpload className="h-5 w-5 shrink-0" aria-hidden="true" />
                    <span>Ans Büro übergeben</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={onAddMoreFingers}
              className="flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-5 py-3.5 text-[15px] font-semibold text-[#2A483B] transition-colors hover:bg-[#E1ECE6]"
            >
              <Camera className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span>Weiteren Finger aufnehmen</span>
            </button>
          </div>

          {/* Desktop-compatible ZIP export */}
          <div className="border-t border-[#F0ECE3] pt-3">
            <button
              type="button"
              disabled={zipBusy || fieldCase.captures.length === 0}
              onClick={handleExportZip}
              className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl border border-[#DCD6C9] bg-[#FAF8F4] px-4 py-3 text-sm font-medium text-[#2F2D29] transition-colors hover:bg-[#EFEBE2] disabled:opacity-50"
            >
              {zipBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Übergabe-Paket wird gepackt…</span>
                </>
              ) : (
                <>
                  <Download className="h-4 w-4 text-[#5F5C55]" aria-hidden="true" />
                  <span>Übergabe-Paket (ZIP) für Büro-PC exportieren</span>
                </>
              )}
            </button>
            {zipNotice && (
              <p className="mt-2 text-xs font-medium text-[#215C38]">{zipNotice}</p>
            )}

            {onDeleteCase && (
              <div className="mt-3 flex items-center justify-end">
                {confirmDeleteCase ? (
                  <div className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5C1BC] bg-[#FDF2F2] px-3.5 py-2.5">
                    <span className="text-xs font-medium text-[#8A2220]">
                      Fall endgültig löschen?
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCase(false)}
                        className="rounded-lg border border-[#DCD6C9] bg-white px-3 py-1.5 text-xs font-medium text-[#46443F]"
                      >
                        Abbrechen
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteCase(false);
                          onDeleteCase();
                        }}
                        className="rounded-lg bg-[#B42318] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#911C13]"
                      >
                        Ja, löschen
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteCase(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#8B4B4B] hover:bg-[#FDF2F2] hover:text-[#B42318]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Fall löschen</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Captures gallery */}
        <section aria-labelledby="captures-heading" className="space-y-3">
          <h3 id="captures-heading" className="text-sm font-semibold text-[#5F5C55]">
            Aufgenommene Fingerabdrücke ({fieldCase.captures.length})
          </h3>

          {fieldCase.captures.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#D8D2C5] bg-white p-10 text-center text-sm text-[#78746B]">
              Noch keine Abdrücke in diesem Fall. Tippen Sie auf „Weiteren Finger aufnehmen“.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {fieldCase.captures.map((cap, idx) => {
                const showContrast = Boolean(showContrastMap[cap.captureId]);
                const isConfirming = confirmDeleteId === cap.captureId;

                return (
                  <article
                    key={cap.captureId}
                    className="flex flex-col overflow-hidden rounded-2xl border border-[#E5E0D5] bg-white"
                  >
                    <div className="relative aspect-[4/4.6] bg-[#181715]">
                      <img
                        src={
                          showContrast && cap.contrastPreviewDataUrl
                            ? cap.contrastPreviewDataUrl
                            : cap.originalDataUrl
                        }
                        alt={`${cap.fingerLabel} (${showContrast ? 'Linien-Vorschau' : 'Original'})`}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-contain"
                      />
                      <span className="absolute top-3 left-3 rounded-lg bg-black/70 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs">
                        {showContrast ? 'Linien-Vorschau' : 'Original (volle Auflösung)'}
                      </span>
                    </div>

                    <div className="space-y-3 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h4 className="text-base font-semibold text-[#23221F]">
                            {idx + 1}. {cap.fingerLabel}
                          </h4>
                          <p className="mt-0.5 text-xs text-[#2E5C42] font-medium">
                            {cap.qualityLabel}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            setShowContrastMap((prev) => ({
                              ...prev,
                              [cap.captureId]: !prev[cap.captureId],
                            }))
                          }
                          className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-[#FAF8F4] px-3 text-xs font-semibold text-[#2F2D29] hover:bg-[#EFEBE2]"
                        >
                          {showContrast ? (
                            <>
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Original zeigen</span>
                            </>
                          ) : (
                            <>
                              <Contrast className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Linien-Vorschau</span>
                            </>
                          )}
                        </button>

                        {isConfirming ? (
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteCapture(cap.captureId);
                              setConfirmDeleteId(null);
                            }}
                            className="min-h-[44px] rounded-xl bg-[#B42318] px-3 text-xs font-semibold text-white hover:bg-[#911C13]"
                          >
                            Wirklich löschen
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(cap.captureId)}
                            aria-label={`${cap.fingerLabel} löschen`}
                            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[#EAE4D9] text-[#78746B] hover:border-[#E5C1BC] hover:bg-[#FDF2F2] hover:text-[#B42318]"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
