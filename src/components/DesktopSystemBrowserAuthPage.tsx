import { useState } from 'react';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { CheckCircle2, Fingerprint, Loader2, LogIn, ShieldCheck } from 'lucide-react';
import { auth, googleProvider } from '../firebase';

interface DesktopSystemBrowserAuthPageProps {
  sessionId: string;
}

/**
 * Dedicated system-browser Google Sign-In handoff page opened by the Windows Electron
 * Desktop app via `shell.openExternal('http://localhost:<port>/buero?desktopAuth=...')`.
 *
 * Because this runs inside the user's real default browser (Chrome / Edge / Firefox),
 * Google Sign-In trusts it 100% and never triggers the "This browser or app may not be secure" block.
 */
export function DesktopSystemBrowserAuthPage({ sessionId }: DesktopSystemBrowserAuthPageProps) {
  const [phase, setPhase] = useState<'ready' | 'signing_in' | 'success' | 'error'>('ready');
  const [signedInEmail, setSignedInEmail] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleStartGoogleSignIn() {
    setErrorMessage(null);
    setPhase('signing_in');

    try {
      googleProvider.addScope('openid');
      googleProvider.addScope('email');
      googleProvider.addScope('profile');
      googleProvider.setCustomParameters({ prompt: 'select_account' });

      const result = await signInWithPopup(auth, googleProvider);
      const oauthCred = GoogleAuthProvider.credentialFromResult(result);

      if (!oauthCred?.idToken && !oauthCred?.accessToken) {
        throw new Error('Google hat keine gültigen Anmeldedaten zurückgegeben.');
      }

      const res = await fetch('/api/desktop-auth/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          idToken: oauthCred.idToken,
          accessToken: oauthCred.accessToken,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string };
      if (!res.ok || !data.ok) {
        throw new Error(
          data.message ||
            'Die Sitzung konnte nicht an AbdruckAtelier übergeben werden. Bitte erneut in der App starten.',
        );
      }

      setSignedInEmail(result.user.email || '');
      setPhase('success');
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setPhase('ready');
        return;
      }
      if (code === 'auth/popup-blocked') {
        setErrorMessage(
          'Das Google-Anmeldefenster wurde vom Browser blockiert. Bitte Pop-ups für localhost zulassen und erneut klicken.',
        );
      } else {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Anmeldung mit Google konnte nicht abgeschlossen werden. Bitte erneut versuchen.',
        );
      }
      setPhase('error');
    }
  }

  return (
    <div
      data-testid="desktop-system-browser-auth"
      className="flex min-h-screen flex-col items-center justify-center bg-[#F7F5F0] px-4 py-10 text-[#23221F]"
    >
      <main className="w-full max-w-md rounded-3xl border border-[#E5E0D5] bg-white p-7 shadow-sm sm:p-8">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#4A6B5D] text-white">
            <Fingerprint className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <p className="text-base font-semibold tracking-tight text-[#23221F]">AbdruckAtelier</p>
            <p className="text-xs text-[#6E6A61]">Sichere Desktop-Anmeldung über Browser</p>
          </div>
        </div>

        {phase === 'success' ? (
          <div className="mt-7 space-y-4">
            <div className="flex items-start gap-3 rounded-2xl border border-[#C0E0CB] bg-[#E9F4ED] p-4 text-[#1E4F30]">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#215C38]" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-semibold">Erfolgreich angemeldet</p>
                {signedInEmail && (
                  <p className="text-xs font-medium text-[#2A6641]">{signedInEmail}</p>
                )}
                <p className="text-xs leading-relaxed text-[#2D5E3F]">
                  Die Anmeldung wurde sicher an AbdruckAtelier Desktop übergeben. Sie können diesen
                  Browser-Tab jetzt schließen und zur Desktop-App zurückkehren.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => window.close()}
              className="flex min-h-[48px] w-full items-center justify-center rounded-2xl border border-[#D8D1C3] bg-[#FAF8F4] px-4 text-sm font-semibold text-[#23221F] transition-colors hover:bg-[#EFEBE2]"
            >
              Browser-Tab schließen
            </button>
          </div>
        ) : (
          <>
            <div className="mt-7 space-y-2">
              <h1 className="text-2xl font-semibold tracking-tight text-[#23221F]">
                Mit Google anmelden
              </h1>
              <p className="text-sm leading-relaxed text-[#5F5C55]">
                Bestätigen Sie die Anmeldung einmalig hier in Ihrem Standard-Browser. Danach meldet
                sich die AbdruckAtelier Desktop-App automatisch an.
              </p>
            </div>

            <div className="mt-6 space-y-3">
              <button
                type="button"
                data-testid="system-browser-google-btn"
                disabled={phase === 'signing_in'}
                onClick={() => void handleStartGoogleSignIn()}
                className="flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#4A6B5D] px-5 text-base font-semibold text-white shadow-xs transition-colors hover:bg-[#3B574B] active:scale-[0.99] disabled:opacity-60"
              >
                {phase === 'signing_in' ? (
                  <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                ) : (
                  <LogIn className="h-5 w-5" aria-hidden="true" />
                )}
                <span>
                  {phase === 'signing_in' ? 'Google-Anmeldung läuft…' : 'Jetzt mit Google anmelden'}
                </span>
              </button>

              {errorMessage && (
                <div
                  role="alert"
                  className="rounded-2xl border border-[#F0CACA] bg-[#FDF2F2] px-4 py-3 text-xs leading-relaxed font-medium text-[#9B2C2C]"
                >
                  {errorMessage}
                </div>
              )}
            </div>

            <div className="mt-6 flex items-center gap-2.5 rounded-2xl bg-[#FAF8F4] px-4 py-3 text-xs text-[#5F5C55]">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#4A6B5D]" aria-hidden="true" />
              <span>
                Lokale Einmal-Übergabe über localhost – Passwort und Sitzung bleiben in Ihrem
                geschützten Browser.
              </span>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
