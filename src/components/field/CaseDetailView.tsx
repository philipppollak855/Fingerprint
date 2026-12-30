import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CloudUpload,
  Contrast,
  Download,
  Eye,
  Layers,
  Loader2,
  LogIn,
  Trash2,
} from 'lucide-react';
import type { FieldCase } from '../../field/types';
import { formatGermanDateTime, formatSortedPersonName } from '../../field/nameParser';
import { exportCaseAsDesktopZip } from '../../services/syncService';
import {
  getSeriesRoleLabel,
  groupFieldCapturesBySeries,
} from '../../utils/seriesGrouping';
import { SyncStatusBadge } from './VaultHome';

interface CaseDetailViewProps {
  fieldCase: FieldCase;
  syncProgress?: number;
  syncDetail?: string | null;
  syncNotice?: string | null;
  cloudUserEmail?: string | null;
  cloudSigningIn?: boolean;
  cloudAuthError?: string | null;
  onCloudSignInAndSend?: () => void;
  onBack: () => void;
  onAddMoreFingers: () => void;
  onDeleteCapture: (captureId: string) => void;
  onDeleteCaptureGroup?: (captureGroupId: string) => void;
  onDeleteCase?: () => void;
  onSendToOffice: () => void;
  onCancelSync?: () => void;
}

export function CaseDetailView({
  fieldCase,
  syncProgress,
  syncDetail,
  syncNotice,
  cloudUserEmail,
  cloudSigningIn = false,
  cloudAuthError,
  onCloudSignInAndSend,
  onBack,
  onAddMoreFingers,
  onDeleteCapture,
  onDeleteCaptureGroup,
  onDeleteCase,
  onSendToOffice,
  onCancelSync,
}: CaseDetailViewProps) {
  const [showContrastMap, setShowContrastMap] = useState<Record<string, boolean>>({});
  const [selectedGroupAngle, setSelectedGroupAngle] = useState<Record<string, number>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string | null>(null);
  const [confirmDeleteCase, setConfirmDeleteCase] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const [zipNotice, setZipNotice] = useState<string | null>(null);

  // Mobile zero-scroll step state: 0 = Aufnahmen (single-stage carousel), 1 = Übertragen & Export
  const [mobileTab, setMobileTab] = useState<0 | 1>(0);
  const [mobileCaptureIdx, setMobileCaptureIdx] = useState(0);

  const groupedEntries = groupFieldCapturesBySeries(fieldCase.captures);

  useEffect(() => {
    if (mobileCaptureIdx >= fieldCase.captures.length) {
      setMobileCaptureIdx(Math.max(0, fieldCase.captures.length - 1));
    }
  }, [fieldCase.captures.length, mobileCaptureIdx]);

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
  const activeMobileCapture = fieldCase.captures[mobileCaptureIdx] ?? null;

  return (
    <div
      data-testid="case-detail-view"
      className="flex h-[100dvh] flex-col overflow-hidden bg-[#F7F5F0] text-[#23221F] lg:block lg:h-auto lg:min-h-screen lg:overflow-visible"
    >
      {/* Compact top bar */}
      <header className="shrink-0 border-b border-[#E5E0D5] bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur-md lg:sticky lg:top-0 lg:z-30">
        <div className="mx-auto flex h-13 max-w-5xl items-center gap-2 px-3 sm:px-6 lg:h-14">
          <button
            type="button"
            onClick={onBack}
            aria-label="Zurück zur Fallgalerie"
            className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl text-[#3E3C37] hover:bg-[#F2EFE8]"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[15px] font-semibold text-[#23221F] lg:text-base">
              {formatSortedPersonName(fieldCase)}
            </h1>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-[#78746B] tabular-nums lg:text-xs">
            {fieldCase.caseId}
          </span>
        </div>
      </header>

      {/* Mobile direct step-jump bar (< lg) */}
      <nav
        aria-label="Fall-Bereiche"
        className="shrink-0 grid grid-cols-2 gap-1.5 border-b border-[#E5E0D5] bg-[#FAF8F4] px-3 py-1.5 lg:hidden"
      >
        <button
          type="button"
          data-testid="mobile-detail-tab-captures"
          onClick={() => setMobileTab(0)}
          className={`flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors ${
            mobileTab === 0
              ? 'bg-[#4A6B5D] text-white'
              : 'border border-[#DDD7CA] bg-white text-[#3E3C37]'
          }`}
        >
          <span>1. Aufnahmen ({fieldCase.captures.length})</span>
        </button>
        <button
          type="button"
          data-testid="mobile-detail-tab-transfer"
          onClick={() => setMobileTab(1)}
          className={`flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors ${
            mobileTab === 1
              ? 'bg-[#4A6B5D] text-white'
              : 'border border-[#DDD7CA] bg-white text-[#3E3C37]'
          }`}
        >
          <span>2. Senden &amp; Export</span>
        </button>
      </nav>

      {/* ==================== MOBILE ZERO-SCROLL BODY (< lg) ==================== */}
      <main className="flex flex-1 min-h-0 flex-col gap-2.5 px-3.5 py-2.5 lg:hidden">
        {mobileTab === 0 ? (
          <>
            {/* Compact status strip + live upload feedback always visible on Tab 0 */}
            <div className="shrink-0 space-y-1.5 rounded-xl border border-[#E5E0D5] bg-white px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <SyncStatusBadge status={fieldCase.syncStatus} />
                <span className="truncate text-[11px] text-[#6E6A61] tabular-nums">
                  {formatGermanDateTime(fieldCase.createdAt)}
                </span>
              </div>

              {isSyncing && typeof syncProgress === 'number' && (
                <div className="space-y-1 pt-0.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#1D5488]">
                    <span className="truncate">{syncDetail || 'Wird ans Büro übertragen…'}</span>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="tabular-nums">{syncProgress} %</span>
                      {onCancelSync && (
                        <button
                          type="button"
                          onClick={onCancelSync}
                          className="rounded-md bg-[#F2EFE8] px-1.5 py-0.5 text-[10px] font-semibold text-[#4D4A44]"
                        >
                          Abbrechen
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E3EDF7]">
                    <div
                      className="h-full rounded-full bg-[#2563A6] transition-all duration-200"
                      style={{ width: `${syncProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {cloudAuthError && (
                <p
                  role="alert"
                  className="rounded-lg bg-[#FDF2F2] px-2.5 py-1.5 text-[11px] font-medium text-[#8A2220]"
                >
                  {cloudAuthError}
                </p>
              )}

              {!isSyncing && syncNotice && (
                <p
                  role={fieldCase.syncStatus === 'synced' ? 'status' : 'alert'}
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] leading-snug font-medium ${
                    fieldCase.syncStatus === 'synced'
                      ? 'bg-[#F2F7F4] text-[#244E36]'
                      : 'border border-[#F0D5B2] bg-[#FDF6EC] text-[#8A4F10]'
                  }`}
                >
                  {syncNotice}
                </p>
              )}
            </div>

            {/* Single-stage capture viewer */}
            {activeMobileCapture ? (
              <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-2xl border border-[#E5E0D5] bg-white shadow-xs">
                <div className="relative flex-1 min-h-0 bg-[#181715]">
                  <img
                    src={
                      showContrastMap[activeMobileCapture.captureId] &&
                      activeMobileCapture.contrastPreviewDataUrl
                        ? activeMobileCapture.contrastPreviewDataUrl
                        : activeMobileCapture.originalDataUrl
                    }
                    alt={activeMobileCapture.fingerLabel}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-contain"
                  />
                  <span className="absolute top-2.5 left-2.5 rounded-lg bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-xs">
                    {showContrastMap[activeMobileCapture.captureId]
                      ? 'Linien-Vorschau'
                      : 'Original'}
                  </span>
                  {fieldCase.captures.length > 1 && (
                    <span className="absolute top-2.5 right-2.5 rounded-lg bg-black/70 px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums backdrop-blur-xs">
                      {mobileCaptureIdx + 1} / {fieldCase.captures.length}
                    </span>
                  )}
                </div>

                {/* Compact capture metadata & controls */}
                <div className="shrink-0 space-y-2 border-t border-[#EFEBE2] px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-[#23221F]">
                        {mobileCaptureIdx + 1}. {activeMobileCapture.fingerLabel}
                        {activeMobileCapture.seriesRole && (
                          <span className="ml-1.5 inline-flex items-center rounded-md bg-[#EDF3F0] px-1.5 py-0.5 text-[10px] font-semibold text-[#234334]">
                            {getSeriesRoleLabel(activeMobileCapture.seriesRole, activeMobileCapture.seriesIndex)}
                          </span>
                        )}
                      </p>
                      <p className="truncate text-[11px] font-medium text-[#2E5C42]">
                        {activeMobileCapture.qualityLabel}
                      </p>
                    </div>

                    {fieldCase.captures.length > 1 && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={mobileCaptureIdx === 0}
                          onClick={() => setMobileCaptureIdx((i) => Math.max(0, i - 1))}
                          aria-label="Vorheriger Abdruck"
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#DCD6C9] bg-[#FAF8F4] text-[#3E3C37] disabled:opacity-35"
                        >
                          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={mobileCaptureIdx >= fieldCase.captures.length - 1}
                          onClick={() =>
                            setMobileCaptureIdx((i) =>
                              Math.min(fieldCase.captures.length - 1, i + 1),
                            )
                          }
                          aria-label="Nächster Abdruck"
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#DCD6C9] bg-[#FAF8F4] text-[#3E3C37] disabled:opacity-35"
                        >
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setShowContrastMap((prev) => ({
                          ...prev,
                          [activeMobileCapture.captureId]: !prev[activeMobileCapture.captureId],
                        }))
                      }
                      className="flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-[#FAF8F4] px-3 text-xs font-semibold text-[#2F2D29]"
                    >
                      {showContrastMap[activeMobileCapture.captureId] ? (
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

                    {confirmDeleteId === activeMobileCapture.captureId ? (
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteCapture(activeMobileCapture.captureId);
                          setConfirmDeleteId(null);
                        }}
                        className="min-h-[38px] rounded-xl bg-[#B42318] px-3 text-xs font-semibold text-white"
                      >
                        Löschen
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(activeMobileCapture.captureId)}
                        aria-label={`${activeMobileCapture.fingerLabel} löschen`}
                        className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl border border-[#EAE4D9] text-[#78746B] hover:text-[#B42318]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-[#D8D2C5] bg-white p-6 text-center text-xs text-[#78746B]">
                Noch keine Abdrücke in diesem Fall. Tippen Sie unten auf „+ Finger“.
              </div>
            )}
          </>
        ) : (
          /* Mobile Tab 2: Senden & Export (compact, zero-scroll) */
          <div className="flex flex-1 min-h-0 flex-col justify-between gap-2.5 overflow-hidden">
            <div className="space-y-2.5">
              <div className="rounded-2xl border border-[#E5E0D5] bg-white p-3.5 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-base font-semibold text-[#23221F]">
                      {formatSortedPersonName(fieldCase)}
                    </h2>
                    <p className="text-xs text-[#6E6A61] tabular-nums">
                      {formatGermanDateTime(fieldCase.createdAt)} · {fieldCase.captures.length}{' '}
                      {fieldCase.captures.length === 1 ? 'Abdruck' : 'Abdrücke'}
                    </p>
                  </div>
                  <SyncStatusBadge status={fieldCase.syncStatus} />
                </div>

                {isSyncing && typeof syncProgress === 'number' && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#1D5488]">
                      <span className="truncate">{syncDetail || 'Wird ans Büro übertragen…'}</span>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="tabular-nums">{syncProgress} %</span>
                        {onCancelSync && (
                          <button
                            type="button"
                            onClick={onCancelSync}
                            className="rounded-md bg-[#F2EFE8] px-1.5 py-0.5 text-[10px] font-semibold text-[#4D4A44]"
                          >
                            Abbrechen
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E3EDF7]">
                      <div
                        className="h-full rounded-full bg-[#2563A6]"
                        style={{ width: `${syncProgress}%` }}
                      />
                    </div>
                  </div>
                )}

                {cloudAuthError && (
                  <p role="alert" className="rounded-xl bg-[#FDF2F2] px-3 py-2 text-xs text-[#8A2220]">
                    {cloudAuthError}
                  </p>
                )}

                {syncNotice && (
                  <p
                    role={fieldCase.syncStatus === 'synced' ? 'status' : 'alert'}
                    className={`rounded-xl px-3 py-2 text-xs leading-relaxed font-medium ${
                      fieldCase.syncStatus === 'synced'
                        ? 'bg-[#F2F7F4] text-[#244E36]'
                        : 'border border-[#F0D5B2] bg-[#FDF6EC] text-[#8A4F10]'
                    }`}
                  >
                    {syncNotice}
                  </p>
                )}
              </div>

              <button
                type="button"
                disabled={zipBusy || fieldCase.captures.length === 0}
                onClick={handleExportZip}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-[#DCD6C9] bg-white px-4 text-xs font-semibold text-[#2F2D29] disabled:opacity-50"
              >
                {zipBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Übergabe-Paket wird gepackt…</span>
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4 text-[#5F5C55]" aria-hidden="true" />
                    <span>Übergabe-Paket (ZIP) exportieren</span>
                  </>
                )}
              </button>

              {zipNotice && (
                <p className="rounded-xl bg-[#EDF5F0] px-3 py-2 text-xs font-medium text-[#215C38]">
                  {zipNotice}
                </p>
              )}
            </div>

            {onDeleteCase && (
              <div className="shrink-0">
                {confirmDeleteCase ? (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5C1BC] bg-[#FDF2F2] px-3 py-2">
                    <span className="text-xs font-medium text-[#8A2220]">
                      Fall endgültig löschen?
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCase(false)}
                        className="rounded-lg border border-[#DCD6C9] bg-white px-2.5 py-1.5 text-xs font-medium text-[#46443F]"
                      >
                        Abbrechen
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteCase(false);
                          onDeleteCase();
                        }}
                        className="rounded-lg bg-[#B42318] px-2.5 py-1.5 text-xs font-semibold text-white"
                      >
                        Löschen
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteCase(true)}
                    className="flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-xl border border-[#EFE2E0] bg-white text-xs font-medium text-[#8B4B4B]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Fall löschen</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Pinned mobile bottom action bar (< lg) */}
      <footer className="shrink-0 grid grid-cols-[1fr_auto] gap-2 border-t border-[#E5E0D5] bg-white px-3.5 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] lg:hidden">
        {!cloudUserEmail && onCloudSignInAndSend ? (
          <button
            type="button"
            data-testid="detail-login-and-send-btn"
            disabled={cloudSigningIn || isSyncing || fieldCase.captures.length === 0}
            onClick={onCloudSignInAndSend}
            className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl bg-[#4A6B5D] px-4 text-sm font-semibold text-white disabled:bg-[#C6C2B8]"
          >
            {cloudSigningIn || isSyncing ? (
              <Loader2 className="h-4.5 w-4.5 animate-spin" aria-hidden="true" />
            ) : (
              <LogIn className="h-4.5 w-4.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              {cloudSigningIn ? 'Anmelden…' : isSyncing ? 'Sendet…' : 'Anmelden & senden'}
            </span>
          </button>
        ) : (
          <button
            type="button"
            disabled={isSyncing || fieldCase.captures.length === 0}
            onClick={onSendToOffice}
            className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl bg-[#4A6B5D] px-4 text-sm font-semibold text-white disabled:bg-[#C6C2B8]"
          >
            {isSyncing ? (
              <Loader2 className="h-4.5 w-4.5 animate-spin" aria-hidden="true" />
            ) : fieldCase.syncStatus === 'synced' ? (
              <CheckCircle2 className="h-4.5 w-4.5 shrink-0" aria-hidden="true" />
            ) : (
              <CloudUpload className="h-4.5 w-4.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              {isSyncing
                ? 'Wird gesendet…'
                : fieldCase.syncStatus === 'synced'
                  ? 'Erneut senden'
                  : 'Ans Büro übergeben'}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={onAddMoreFingers}
          className="flex min-h-[50px] items-center justify-center gap-1.5 rounded-2xl border border-[#4A6B5D]/40 bg-[#EDF3F0] px-3.5 text-xs font-semibold text-[#2A483B] whitespace-nowrap"
        >
          <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>+ Finger</span>
        </button>
      </footer>

      {/* ==================== DESKTOP LAYOUT (>= lg) ==================== */}
      <main className="mx-auto hidden max-w-5xl space-y-6 px-6 py-5 pb-12 lg:block">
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
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#1D5488]">
                <span>{syncDetail || 'Abdrücke werden verschlüsselt ans Büro übertragen…'}</span>
                <div className="flex items-center gap-2.5">
                  <span className="tabular-nums">{syncProgress} %</span>
                  {onCancelSync && (
                    <button
                      type="button"
                      onClick={onCancelSync}
                      className="rounded-lg border border-[#DCD6C9] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#4D4A44] hover:bg-[#F2EFE8]"
                    >
                      Abbrechen
                    </button>
                  )}
                </div>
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
              role={fieldCase.syncStatus === 'synced' ? 'status' : 'alert'}
              className={`rounded-xl border px-4 py-3 text-sm ${
                fieldCase.syncStatus === 'synced'
                  ? 'border-[#DCE5DF] bg-[#F2F7F4] text-[#244E36]'
                  : 'border-[#F0D5B2] bg-[#FDF6EC] text-[#8A4F10]'
              }`}
            >
              {syncNotice}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            {!cloudUserEmail && onCloudSignInAndSend ? (
              <button
                type="button"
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

        <section aria-labelledby="captures-heading" className="space-y-3">
          <h3 id="captures-heading" className="text-sm font-semibold text-[#5F5C55]">
            Aufgenommene Fingerabdrücke ({fieldCase.captures.length})
          </h3>

          {fieldCase.captures.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#D8D2C5] bg-white p-10 text-center text-sm text-[#78746B]">
              Noch keine Abdrücke in diesem Fall. Tippen Sie auf „Weiteren Finger aufnehmen“.
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-4">
              {groupedEntries.map((entry, idx) => {
                if (entry.kind === 'series') {
                  const activeAngleIdx = Math.min(
                    selectedGroupAngle[entry.groupId] ?? 0,
                    entry.items.length - 1,
                  );
                  const cap = entry.items[activeAngleIdx] ?? entry.items[0];
                  const showContrast = Boolean(showContrastMap[cap.captureId]);
                  const isConfirmingShot = confirmDeleteId === cap.captureId;
                  const isConfirmingGroup = confirmDeleteGroupId === entry.groupId;

                  return (
                    <article
                      key={entry.groupId}
                      data-testid={`field-series-card-${entry.groupId}`}
                      className="flex flex-col overflow-hidden rounded-2xl border border-[#C8D7CE] bg-white"
                    >
                      <div className="relative aspect-[4/4.6] bg-[#181715]">
                        <img
                          src={
                            showContrast && cap.contrastPreviewDataUrl
                              ? cap.contrastPreviewDataUrl
                              : cap.originalDataUrl
                          }
                          alt={`${entry.label} – ${getSeriesRoleLabel(cap.seriesRole, cap.seriesIndex)}`}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-contain"
                        />
                        <span className="absolute top-3 left-3 inline-flex items-center gap-1 rounded-lg bg-[#1F3D2F]/90 px-2.5 py-1 text-xs font-semibold text-[#ECFDF5] backdrop-blur-xs">
                          <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            Serie ({entry.items.length} Winkel{entry.hasTorch ? ' · Licht' : ''})
                          </span>
                        </span>
                      </div>

                      <div className="space-y-3 p-4">
                        <div>
                          <h4 className="text-base font-semibold text-[#23221F]">
                            {idx + 1}. {entry.label} · Serie ({entry.items.length} Winkel)
                          </h4>
                          <p className="mt-0.5 text-xs text-[#2E5C42] font-medium">
                            {getSeriesRoleLabel(cap.seriesRole, cap.seriesIndex)} · {cap.qualityLabel}
                          </p>
                        </div>

                        {/* Angle selector strip */}
                        <div className="flex flex-wrap items-center gap-1">
                          {entry.items.map((member, mIdx) => (
                            <button
                              key={member.captureId}
                              type="button"
                              onClick={() =>
                                setSelectedGroupAngle((prev) => ({
                                  ...prev,
                                  [entry.groupId]: mIdx,
                                }))
                              }
                              className={`rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                                mIdx === activeAngleIdx
                                  ? 'bg-[#4A6B5D] text-white'
                                  : 'border border-[#E5E0D5] bg-[#FAF8F4] text-[#46443F] hover:bg-[#EFEBE2]'
                              }`}
                            >
                              {getSeriesRoleLabel(member.seriesRole, member.seriesIndex)}
                            </button>
                          ))}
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
                            className="flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-[#FAF8F4] px-2.5 text-xs font-semibold text-[#2F2D29] hover:bg-[#EFEBE2]"
                          >
                            {showContrast ? (
                              <>
                                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Original</span>
                              </>
                            ) : (
                              <>
                                <Contrast className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Linien</span>
                              </>
                            )}
                          </button>

                          {isConfirmingShot ? (
                            <button
                              type="button"
                              onClick={() => {
                                onDeleteCapture(cap.captureId);
                                setConfirmDeleteId(null);
                              }}
                              className="min-h-[42px] rounded-xl bg-[#B42318] px-2.5 text-xs font-semibold text-white"
                            >
                              Winkel löschen
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(cap.captureId)}
                              title="Nur diesen einzelnen Winkel löschen"
                              aria-label={`${getSeriesRoleLabel(cap.seriesRole, cap.seriesIndex)} löschen`}
                              className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl border border-[#EAE4D9] text-[#78746B] hover:border-[#E5C1BC] hover:bg-[#FDF2F2] hover:text-[#B42318]"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                        </div>

                        {onDeleteCaptureGroup && (
                          <div className="flex justify-end">
                            {isConfirmingGroup ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteGroupId(null)}
                                  className="rounded-lg border border-[#DCD6C9] bg-white px-2 py-1 text-[11px] font-medium text-[#46443F]"
                                >
                                  Abbrechen
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    onDeleteCaptureGroup(entry.groupId);
                                    setConfirmDeleteGroupId(null);
                                  }}
                                  className="rounded-lg bg-[#B42318] px-2 py-1 text-[11px] font-semibold text-white"
                                >
                                  Ganze Serie löschen
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteGroupId(entry.groupId)}
                                className="text-[11px] font-medium text-[#8B4B4B] hover:text-[#B42318]"
                              >
                                Ganze Serie entfernen
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                }

                const cap = entry.item;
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
