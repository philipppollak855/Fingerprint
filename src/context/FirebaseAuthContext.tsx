import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, ensureDeviceAuthPersistence, googleProvider } from '../firebase';
import { readLastSignedInEmail, saveLastSignedInEmail } from '../utils/authGateLogic';

interface FirebaseAuthContextValue {
  user: User | null;
  authReady: boolean;
  isSigningIn: boolean;
  authError: string | null;
  lastSignedInEmail: string | null;
  signInWithGoogle: () => Promise<User | null>;
  signOutUser: () => Promise<void>;
  clearAuthError: () => void;
}

const FirebaseAuthContext = createContext<FirebaseAuthContextValue>({
  user: null,
  authReady: true,
  isSigningIn: false,
  authError: null,
  lastSignedInEmail: null,
  signInWithGoogle: async () => null,
  signOutUser: async () => {},
  clearAuthError: () => {},
});

export function FirebaseAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => auth.currentUser);
  const [authReady, setAuthReady] = useState<boolean>(() => Boolean(auth.currentUser));
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [lastSignedInEmail, setLastSignedInEmail] = useState<string | null>(() =>
    readLastSignedInEmail(),
  );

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
      window.clearTimeout(safetyTimer);
      unsubscribe();
    };
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      await ensureDeviceAuthPersistence();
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
      } else {
        setAuthError('Anmeldung mit Google konnte nicht abgeschlossen werden. Bitte erneut versuchen.');
      }
      return null;
    } finally {
      setIsSigningIn(false);
    }
  }, []);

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
        authError,
        lastSignedInEmail,
        signInWithGoogle,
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
