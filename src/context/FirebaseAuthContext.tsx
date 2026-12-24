import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { auth, ensureDeviceAuthPersistence, googleProvider } from '../firebase';
import { readLastSignedInEmail, saveLastSignedInEmail } from '../utils/authGateLogic';

interface ElectronDesktopBridge {
  openExternalAuth?: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  focusWindow?: () => Promise<{ ok: boolean }>;
}

interface FirebaseAuthContextValue {
  user: User | null;
  authReady: boolean;
  isSigningIn: boolean;
  awaitingExternalBrowser: boolean;
  authError: string | null;
  lastSignedInEmail: string | null;
  signInWithGoogle: () => Promise<User | null>;
  cancelSignIn: () => void;
  signOutUser: () => Promise<void>;
  clearAuthError: () => void;
}

const FirebaseAuthContext = createContext<FirebaseAuthContextValue>({
  user: null,
  authReady: true,
  isSigningIn: false,
  awaitingExternalBrowser: false,
  authError: null,
  lastSignedInEmail: null,
  signInWithGoogle: async () => null,
  cancelSignIn: () => {},
  signOutUser: async () => {},
  clearAuthError: () => {},
});

const EXTERNAL_AUTH_POLL_INTERVAL_MS = 750;
const EXTERNAL_AUTH_TIMEOUT_MS = 3 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function FirebaseAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => auth.currentUser);
  const [authReady, setAuthReady] = useState<boolean>(() => Boolean(auth.currentUser));
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [awaitingExternalBrowser, setAwaitingExternalBrowser] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [lastSignedInEmail, setLastSignedInEmail] = useState<string | null>(() =>
    readLastSignedInEmail(),
  );

  const externalAuthCancelledRef = useRef(false);
  const activeExternalSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;

    const safetyTimer = window.setTimeout(() => {
      if (active) setAuthReady(true);
    }, 3500);

    // Wait for Firebase to finish restoring any saved IndexedDB/localStorage session
    // before marking authReady, so returning users never see a login screen flash.
    if (typeof auth.authStateReady === 'function') {
      void auth
        .authStateReady()
        .then(() => {
          if (!active) return;
          window.clearTimeout(safetyTimer);
          const restored = auth.currentUser;
          setUser(restored);
          if (restored?.email) {
            saveLastSignedInEmail(restored.email);
            setLastSignedInEmail(restored.email);
          }
          setAuthReady(true);
        })
        .catch(() => {
          if (!active) return;
          window.clearTimeout(safetyTimer);
          setAuthReady(true);
        });
    }

    const unsubscribe = onAuthStateChanged(
      auth,
      (nextUser) => {
        if (!active) return;
        window.clearTimeout(safetyTimer);
        setUser(nextUser);
        if (nextUser?.email) {
          saveLastSignedInEmail(nextUser.email);
          setLastSignedInEmail(nextUser.email);
        }
        setAuthReady(true);
      },
      () => {
        if (!active) return;
        window.clearTimeout(safetyTimer);
        setUser(null);
        setAuthReady(true);
      },
    );

    return () => {
      active = false;
      externalAuthCancelledRef.current = true;
      window.clearTimeout(safetyTimer);
      unsubscribe();
    };
  }, []);

  const cancelSignIn = useCallback(() => {
    externalAuthCancelledRef.current = true;
    const sid = activeExternalSessionIdRef.current;
    activeExternalSessionIdRef.current = null;
    setAwaitingExternalBrowser(false);
    setIsSigningIn(false);
    if (sid) {
      void fetch('/api/desktop-auth/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid }),
      }).catch(() => {});
    }
  }, []);

  const signInViaSystemBrowser = useCallback(
    async (desktopBridge: ElectronDesktopBridge): Promise<User | null> => {
      externalAuthCancelledRef.current = false;
      const startRes = await fetch('/api/desktop-auth/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const startData = (await startRes.json()) as {
        ok?: boolean;
        sessionId?: string;
        pollSecret?: string;
      };
      if (!startRes.ok || !startData.ok || !startData.sessionId || !startData.pollSecret) {
        throw new Error('Lokale Browser-Anmeldung konnte nicht gestartet werden.');
      }

      const { sessionId, pollSecret } = startData;
      activeExternalSessionIdRef.current = sessionId;

      const openRes = await desktopBridge.openExternalAuth!(sessionId);
      if (!openRes?.ok) {
        throw new Error(openRes?.error || 'Standard-Browser konnte nicht geöffnet werden.');
      }

      setAwaitingExternalBrowser(true);
      const deadline = Date.now() + EXTERNAL_AUTH_TIMEOUT_MS;

      while (!externalAuthCancelledRef.current && Date.now() < deadline) {
        await sleep(EXTERNAL_AUTH_POLL_INTERVAL_MS);
        if (externalAuthCancelledRef.current) return null;

        const pollRes = await fetch('/api/desktop-auth/poll', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, pollSecret }),
        });
        if (!pollRes.ok) continue;

        const pollData = (await pollRes.json()) as {
          status?: 'pending' | 'completed' | 'failed' | 'expired';
          idToken?: string;
          accessToken?: string;
          error?: string;
        };

        if (pollData.status === 'pending') {
          continue;
        }
        if (pollData.status === 'completed') {
          const credential = GoogleAuthProvider.credential(
            pollData.idToken || null,
            pollData.accessToken || null,
          );
          const cred = await signInWithCredential(auth, credential);
          setUser(cred.user);
          if (cred.user.email) {
            saveLastSignedInEmail(cred.user.email);
            setLastSignedInEmail(cred.user.email);
          }
          setAuthReady(true);
          void desktopBridge.focusWindow?.().catch(() => {});
          return cred.user;
        }
        if (pollData.status === 'failed') {
          throw new Error(pollData.error || 'Anmeldung im Browser wurde abgebrochen.');
        }
        throw new Error('Die Anmelde-Sitzung ist abgelaufen. Bitte erneut auf „Mit Google anmelden“ klicken.');
      }

      if (!externalAuthCancelledRef.current) {
        throw new Error('Zeitüberschreitung beim Warten auf die Browser-Anmeldung. Bitte erneut versuchen.');
      }
      return null;
    },
    [],
  );

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      await ensureDeviceAuthPersistence();

      // Inside Electron Windows Desktop, always use the user's real system browser (Chrome/Edge/Firefox)
      // because Google blocks embedded Electron windows ("Dieser Browser ist unter Umständen nicht sicher").
      const desktopBridge =
        typeof window !== 'undefined'
          ? ((window as unknown as { abdruckDesktop?: ElectronDesktopBridge }).abdruckDesktop ?? null)
          : null;

      if (desktopBridge && typeof desktopBridge.openExternalAuth === 'function') {
        return await signInViaSystemBrowser(desktopBridge);
      }

      const hintEmail = readLastSignedInEmail();
      googleProvider.setCustomParameters(
        hintEmail
          ? { login_hint: hintEmail, prompt: 'select_account' }
          : { prompt: 'select_account' },
      );
      const cred = await signInWithPopup(auth, googleProvider);
      setUser(cred.user);
      if (cred.user.email) {
        saveLastSignedInEmail(cred.user.email);
        setLastSignedInEmail(cred.user.email);
      }
      setAuthReady(true);
      return cred.user;
    } catch (err) {
      if (externalAuthCancelledRef.current) {
        setAuthError(null);
        return null;
      }
      const code = (err as { code?: string })?.code ?? '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError(null);
      } else if (code === 'auth/popup-blocked') {
        setAuthError(
          'Das Anmelde-Fenster wurde vom Browser blockiert. Bitte Pop-ups für diese Seite erlauben und erneut tippen.',
        );
      } else if (code === 'auth/unauthorized-domain') {
        const currentHost =
          typeof window !== 'undefined' && window.location?.hostname
            ? window.location.hostname
            : 'localhost';
        setAuthError(
          `Die Domain „${currentHost}“ ist in Firebase Authentication noch nicht freigeschaltet. Bitte in der Firebase-Konsole unter Authentication → Einstellungen → Autorisierte Domains „${currentHost}“ hinzufügen.`,
        );
      } else if (err instanceof Error && err.message && !code) {
        setAuthError(err.message);
      } else {
        setAuthError('Anmeldung mit Google konnte nicht abgeschlossen werden. Bitte erneut versuchen.');
      }
      return null;
    } finally {
      activeExternalSessionIdRef.current = null;
      setAwaitingExternalBrowser(false);
      setIsSigningIn(false);
    }
  }, [signInViaSystemBrowser]);

  const signOutUser = useCallback(async () => {
    setAuthError(null);
    saveLastSignedInEmail(null);
    setLastSignedInEmail(null);
    try {
      await signOut(auth);
    } catch {
      // ignore sign-out error
    }
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  return (
    <FirebaseAuthContext.Provider
      value={{
        user,
        authReady,
        isSigningIn,
        awaitingExternalBrowser,
        authError,
        lastSignedInEmail,
        signInWithGoogle,
        cancelSignIn,
        signOutUser,
        clearAuthError,
      }}
    >
      {children}
    </FirebaseAuthContext.Provider>
  );
}

export function useFirebaseAuth(): FirebaseAuthContextValue {
  return useContext(FirebaseAuthContext);
}
