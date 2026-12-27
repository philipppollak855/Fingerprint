import { useState, type ReactNode } from 'react';
import { Cloud, Fingerprint, Loader2, LogIn, ShieldCheck, WifiOff } from 'lucide-react';
import { useFirebaseAuth } from '../context/FirebaseAuthContext';
import { resolveAuthGateState, shouldAutoBypassGateFromSearch } from '../utils/authGateLogic';

interface DeviceLoginGateProps {
  appTarget: 'home' | 'buero' | 'mobil';
  children: ReactNode;
}

export function DeviceLoginGate({ appTarget, children }: DeviceLoginGateProps) {
  const {
    user,
    authReady,
    isSigningIn,
    awaitingExternalBrowser,
    authError,
    lastSignedInEmail,
    signInWithGoogle,
    cancelSignIn,
  } = useFirebaseAuth();

  const [offlineBypass, setOfflineBypass] = useState<boolean>(false);
  const [autostart] = useState<boolean>(
    () => typeof window !== 'undefined' && shouldAutoBypassGateFromSearch(window.location.search),
  );

  const gateState = resolveAuthGateState({
    authReady,
    hasUser: Boolean(user),
    offlineBypass,
    autostart,
  });

  if (gateState === 'app_ready') {
    return <>{children}</>;
  }

  const brandName =
    appTarget === 'mobil'
      ? 'AbdruckMobil'
      : appTarget === 'buero'
        ? 'AbdruckAtelier'
        : 'AbdruckAtelier Suite';

  const brandSubtitle =
    appTarget === 'mobil'
      ? 'Außenteam-App'
      : appTarget === 'buero'
        ? 'Büro-App'
        : 'Büro & Außenteam';

  if (gateState === 'checking') {
    return (
      <div
        data-testid="auth-gate-checking"
        className="flex min-h-screen flex-col items-center justify-center bg-[#F7F5F0] px-5 text-[#23221F]"
      >
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#4A6B5D] text-white shadow-sm">
            <Fingerprint className="h-7 w-7" aria-hidden="true" />
          </div>
          <div className="flex items-center gap-2 text-sm font-medium text-[#5F5C55]">
            <Loader2 className="h-4 w-4 animate-spin text-[#4A6B5D]" aria-hidden="true" />
            <span>
              {lastSignedInEmail
                ? 'Gespeicherte Anmeldung wird wiederhergestellt…'
                : 'Anmeldung wird geprüft…'}
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="auth-gate-screen"
      className="flex min-h-screen flex-col items-center justify-center bg-[#F7F5F0] px-4 py-10 text-[#23221F]"
    >
      <main className="w-full max-w-md rounded-3xl border border-[#E5E0D5] bg-white p-7 shadow-sm sm:p-8">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#4A6B5D] text-white">
            <Fingerprint className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <p className="text-base font-semibold tracking-tight text-[#23221F]">{brandName}</p>
            <p className="text-xs text-[#6E6A61]">{brandSubtitle}</p>
          </div>
        </div>

        <div className="mt-7 space-y-2.5">
          <h1 className="text-2xl font-semibold tracking-tight text-[#23221F]">
            {lastSignedInEmail
              ? 'Bitte kurz erneut anmelden'
              : 'Einmalig auf diesem Gerät anmelden'}
          </h1>
          <p className="text-sm leading-relaxed text-[#5F5C55]">
            {lastSignedInEmail ? (
              <>
                Ihre Sitzung für{' '}
                <span className="font-medium text-[#23221F]">{lastSignedInEmail}</span> ist nach
                längerer Zeit abgelaufen. Nach der Bestätigung bleibt dieses Gerät wieder dauerhaft
                angemeldet.
              </>
            ) : (
              'Melden Sie sich einmal mit Ihrem Google-Konto an. Die Anmeldung wird dauerhaft auf diesem Gerät gespeichert – danach öffnet die App immer direkt.'
            )}
          </p>
        </div>

        <div className="mt-6 space-y-3">
          <button
            type="button"
            data-testid="app-gate-login-btn"
            disabled={isSigningIn}
            onClick={() => void signInWithGoogle()}
            className="flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#4A6B5D] px-5 text-base font-semibold text-white shadow-xs transition-colors hover:bg-[#3B574B] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D] disabled:opacity-60"
          >
            {isSigningIn ? (
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            ) : (
              <LogIn className="h-5 w-5" aria-hidden="true" />
            )}
            <span>
              {awaitingExternalBrowser
                ? 'Warte auf Anmeldung im Browser…'
                : isSigningIn
                  ? 'Anmeldung läuft…'
                  : 'Mit Google anmelden'}
            </span>
          </button>

          {awaitingExternalBrowser && (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#C6E0CE] bg-[#ECF6EF] px-4 py-3 text-xs leading-relaxed text-[#215134]">
              <span>
                Ihr Standard-Browser wurde zur sicheren Google-Anmeldung geöffnet. Bitte dort
                bestätigen.
              </span>
              <button
                type="button"
                onClick={cancelSignIn}
                className="shrink-0 rounded-lg border border-[#A9CFB6] bg-white px-2.5 py-1 font-semibold text-[#1B422A] hover:bg-[#F5FAF7]"
              >
                Abbrechen
              </button>
            </div>
          )}

          {authError && (
            <div
              role="alert"
              className="rounded-2xl border border-[#F0CACA] bg-[#FDF2F2] px-4 py-3 text-xs leading-relaxed font-medium text-[#9B2C2C]"
            >
              {authError}
            </div>
          )}
        </div>

        <div className="mt-6 space-y-2 rounded-2xl bg-[#FAF8F4] px-4 py-3.5 text-xs text-[#5F5C55]">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
            <span>Bleibt dauerhaft auf diesem Gerät gespeichert</span>
          </div>
          <div className="flex items-center gap-2.5">
            <Cloud className="h-4 w-4 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
            <span>Automatische Übertragung zwischen Außenteam &amp; Büro</span>
          </div>
        </div>

        <div className="mt-6 border-t border-[#EFECE4] pt-4 text-center">
          <button
            type="button"
            data-testid="app-gate-offline-btn"
            onClick={() => setOfflineBypass(true)}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-medium text-[#6E6A61] transition-colors hover:bg-[#F4F1EA] hover:text-[#23221F]"
          >
            {appTarget === 'mobil' && <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>
              {appTarget === 'mobil'
                ? 'Gerade kein Empfang? Offline lokal aufnehmen'
                : 'Ohne Cloud-Anmeldung fortfahren'}
            </span>
          </button>
        </div>
      </main>
    </div>
  );
}
