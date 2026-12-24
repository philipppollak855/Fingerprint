import { useState } from 'react';
import { Download, Monitor, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  /** Compact icon-only button for tight mobile headers */
  compact?: boolean;
  /** Optional extra classes */
  className?: string;
}

export function PWAInstallButton({ compact = false, className = '' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, isMobileDevice, install } = usePWAInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  // Never show an install prompt when already running as an installed standalone PWA
  if (isInstalled) return null;

  async function handleClick() {
    if (isInstallable) {
      const outcome = await install();
      if (outcome === 'unavailable') {
        setGuideOpen(true);
      }
      return;
    }
    setGuideOpen(true);
  }

  return (
    <>
      {compact ? (
        <button
          type="button"
          data-testid="pwa-install-btn"
          onClick={() => void handleClick()}
          title="App installieren (Desktop & Smartphone)"
          aria-label="App installieren"
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#355A4B] transition-colors hover:bg-[#EDF3F0] ${className}`}
        >
          <Download className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          data-testid="pwa-install-btn"
          onClick={() => void handleClick()}
          title="Als eigenständige App auf diesem Gerät installieren"
          className={`inline-flex items-center gap-1.5 rounded-xl border border-[#4A6B5D]/35 bg-[#EDF3F0] px-2.5 py-1.5 text-xs font-semibold text-[#233E33] transition-colors hover:bg-[#E0EBE5] whitespace-nowrap ${className}`}
        >
          <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>App installieren</span>
        </button>
      )}

      {guideOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
          data-testid="pwa-install-guide-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
          onClick={() => setGuideOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[#E5E0D5] bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#4A6B5D] text-white">
                  {isMobileDevice ? (
                    <Smartphone className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <Monitor className="h-5 w-5" aria-hidden="true" />
                  )}
                </div>
                <div>
                  <h3
                    id="pwa-install-guide-title"
                    className="text-base font-semibold text-[#23221F]"
                  >
                    App installieren
                  </h3>
                  <p className="text-xs text-[#6E6A61]">
                    Direkt vom Startbildschirm oder Desktop starten
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                aria-label="Anleitung schließen"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6E6A61] hover:bg-[#F2EFE8]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs leading-relaxed text-[#3E3C37]">
              {isIOS ? (
                <div className="rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] p-3.5 space-y-2">
                  <p className="font-semibold text-[#23221F]">iPhone / iPad (Safari):</p>
                  <ol className="list-decimal space-y-1.5 pl-4">
                    <li>
                      Tippen Sie unten in Safari auf das Teilen-Symbol{' '}
                      <Share className="inline h-3.5 w-3.5 align-text-bottom text-[#4A6B5D]" />.
                    </li>
                    <li>
                      Wählen Sie im Menü{' '}
                      <span className="font-semibold text-[#23221F]">„Zum Home-Bildschirm“</span>.
                    </li>
                    <li>
                      Tippen Sie oben rechts auf{' '}
                      <span className="font-semibold text-[#23221F]">„Hinzufügen“</span>.
                    </li>
                  </ol>
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] p-3.5 space-y-1.5">
                    <p className="flex items-center gap-1.5 font-semibold text-[#23221F]">
                      <Monitor className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                      <span>Desktop (Windows / macOS – Chrome &amp; Edge)</span>
                    </p>
                    <p>
                      Klicken Sie rechts in der Adresszeile auf das{' '}
                      <span className="font-semibold text-[#23221F]">Installieren-Symbol</span>{' '}
                      (Monitor mit Pfeil) oder öffnen Sie das Browser-Menü{' '}
                      <span className="font-semibold text-[#23221F]">⋮ → App installieren</span>.
                    </p>
                  </div>

                  <div className="rounded-xl border border-[#E5E0D5] bg-[#FAF8F4] p-3.5 space-y-1.5">
                    <p className="flex items-center gap-1.5 font-semibold text-[#23221F]">
                      <Smartphone className="h-3.5 w-3.5 text-[#4A6B5D]" aria-hidden="true" />
                      <span>Smartphone (Android Chrome / iPhone Safari)</span>
                    </p>
                    <p>
                      Android: Tippen Sie oben rechts auf{' '}
                      <span className="font-semibold text-[#23221F]">⋮ → App installieren</span>.
                      iPhone: Tippen Sie in Safari auf{' '}
                      <span className="font-semibold text-[#23221F]">
                        Teilen → Zum Home-Bildschirm
                      </span>
                      .
                    </p>
                  </div>
                </>
              )}

              <p className="text-[11px] text-[#6E6A61]">
                Nach der Installation öffnet sich AbdruckAtelier &amp; AbdruckMobil im eigenen
                App-Fenster ohne Browser-Leiste und bleibt auch bei schwachem Empfang sofort
                startbereit.
              </p>
            </div>

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                className="inline-flex h-9 items-center justify-center rounded-xl bg-[#4A6B5D] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#3B574B]"
              >
                Verstanden
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      data-testid="pwa-offline-banner"
      className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-[#E5C99B] bg-[#FBF3E4] px-3.5 py-2 text-xs font-medium text-[#7A4F0F] shadow-md"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Offline-Modus aktiv – lokale Daten bleiben gespeichert</span>
    </div>
  );
}
