import { useEffect, useState } from 'react';
import { ArrowRight, Cloud, Fingerprint, LogOut, Monitor, Smartphone } from 'lucide-react';
import { DesktopOfficeApp } from './apps/desktop/DesktopOfficeApp';
import { MobileFieldApp } from './apps/mobile/MobileFieldApp';
import { DesktopSystemBrowserAuthPage } from './components/DesktopSystemBrowserAuthPage';
import { DeviceLoginGate } from './components/DeviceLoginGate';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { FirebaseAuthProvider, useFirebaseAuth } from './context/FirebaseAuthContext';

type AppRoute = 'home' | 'buero' | 'mobil';

const LOCKED_APP_TARGET = (() => {
  const raw = (import.meta.env.VITE_APP_TARGET as string | undefined)?.trim().toLowerCase();
  if (raw === 'buero' || raw === 'mobil') return raw;
  return null;
})();

function readRouteFromLocation(): AppRoute {
  if (LOCKED_APP_TARGET) return LOCKED_APP_TARGET;
  if (typeof window === 'undefined') return 'home';
  const pathname = window.location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(window.location.search);
  const queryApp = params.get('app')?.toLowerCase();

  if (pathname === '/buero' || pathname.startsWith('/buero/') || queryApp === 'buero') {
    return 'buero';
  }
  if (pathname === '/mobil' || pathname.startsWith('/mobil/') || queryApp === 'mobil') {
    return 'mobil';
  }
  return 'home';
}

function AppRouter() {
  const { user, signOutUser } = useFirebaseAuth();
  const [route, setRoute] = useState<AppRoute>(() => readRouteFromLocation());

  useEffect(() => {
    if (LOCKED_APP_TARGET) return;
    // Anchor /buero and /mobil with a guard history entry so pressing the device/browser
    // Back button inside an app never abruptly kicks the user back to the app chooser.
    if (route === 'buero' || route === 'mobil') {
      const targetPath = route === 'buero' ? '/buero' : '/mobil';
      if (!window.history.state?.appGuard) {
        window.history.replaceState({ appRoute: route, appGuard: 'base' }, '', targetPath);
        window.history.pushState({ appRoute: route, appGuard: 'active' }, '', targetPath);
      }
    }
  }, [route]);

  useEffect(() => {
    if (LOCKED_APP_TARGET) return;
    const onPopState = () => {
      const nextFromUrl = readRouteFromLocation();
      // Never pop back to the app chooser ('home') via browser Back once inside /buero or /mobil.
      // Users can switch apps intentionally via the explicit "Übersicht" button.
      setRoute((current) => {
        if ((current === 'buero' || current === 'mobil') && nextFromUrl === 'home') {
          const stayPath = current === 'buero' ? '/buero' : '/mobil';
          window.history.pushState({ appRoute: current, appGuard: 'active' }, '', stayPath);
          return current;
        }
        return nextFromUrl;
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (route === 'buero') {
      document.title = 'AbdruckAtelier – Büro-App (Desktop)';
    } else if (route === 'mobil') {
      document.title = 'AbdruckMobil – Außenteam-App (Smartphone)';
    } else {
      document.title = 'AbdruckAtelier & AbdruckMobil – Büro & Außenteam';
    }
  }, [route]);

  function navigate(next: AppRoute) {
    if (LOCKED_APP_TARGET) return;
    const targetPath = next === 'buero' ? '/buero' : next === 'mobil' ? '/mobil' : '/';
    if (next === 'buero' || next === 'mobil') {
      // Replace the chooser URL in history so Back does not return to '/'
      window.history.replaceState({ appRoute: next, appGuard: 'base' }, '', targetPath);
      window.history.pushState({ appRoute: next, appGuard: 'active' }, '', targetPath);
    } else if (window.location.pathname !== targetPath) {
      window.history.replaceState({ appRoute: 'home' }, '', targetPath);
    }
    setRoute(next);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }

  const activeTarget: AppRoute = LOCKED_APP_TARGET ?? route;

  let content = (
    <div className="flex min-h-screen flex-col bg-[#F8F6F1] text-[#23221F]">
      <header className="border-b border-[#E5E0D5] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-3 px-5 sm:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#4A6B5D] text-white">
              <Fingerprint className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold tracking-tight text-[#23221F]">
                AbdruckAtelier Suite
              </h1>
              <p className="truncate text-xs text-[#6E6A61]">
                Büro-Desktop-App &amp; Außenteam-Smartphone-App
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            {user?.email && (
              <>
                <span
                  title={`Angemeldet als ${user.email}`}
                  className="hidden items-center gap-1.5 rounded-xl border border-[#C0E0CB] bg-[#E9F4ED] px-3 py-1.5 text-xs font-medium text-[#215C38] sm:inline-flex"
                >
                  <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="max-w-[200px] truncate">{user.email}</span>
                </span>
                <button
                  type="button"
                  onClick={() => void signOutUser()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[#DDD7CA] bg-[#FAF8F4] px-3 text-xs font-medium text-[#4D4A44] transition-colors hover:bg-[#EFEBE2]"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Abmelden</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-5 py-10 sm:px-8 sm:py-14">
        <div className="max-w-2xl space-y-2">
          <h2 className="text-3xl font-semibold tracking-tight text-[#23221F] sm:text-4xl">
            Welche Anwendung möchten Sie öffnen?
          </h2>
          <p className="text-[15px] leading-relaxed text-[#5F5C55]">
            Beide Anwendungen sind getrennt aufgebaut und arbeiten nahtlos zusammen: Aufnahmen aus
            dem Außenteam stehen direkt im Büro zur Freistellung und USB-Übergabe bereit.
          </p>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2">
          {/* Card 1: Desktop Office App */}
          <button
            type="button"
            onClick={() => navigate('buero')}
            className="group flex flex-col justify-between rounded-3xl border border-[#E5E0D5] bg-white p-7 text-left shadow-xs transition-all hover:border-[#4A6B5D] hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D]"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex h-13 w-13 items-center justify-center rounded-2xl bg-[#EDF3F0] text-[#355A4B]">
                  <Monitor className="h-6 w-6" aria-hidden="true" />
                </div>
                <span className="rounded-lg border border-[#E5E0D5] bg-[#FAF8F4] px-2.5 py-1 font-mono text-xs text-[#6E6A61]">
                  /buero
                </span>
              </div>

              <div className="space-y-1.5">
                <h3 className="text-xl font-semibold text-[#23221F]">
                  AbdruckAtelier – Büro-App
                </h3>
                <p className="text-sm leading-relaxed text-[#5F5C55]">
                  Für den Büro-PC: Fälle verwalten, Fingerabdrücke nach Stil-Vorlagen freistellen,
                  1:1 Echtheit prüfen, Kunden-USB-Stick beschreiben und geordnet archivieren.
                </p>
              </div>
            </div>

            <div className="mt-7 flex items-center justify-between border-t border-[#F0ECE3] pt-4 text-sm font-semibold text-[#4A6B5D]">
              <span>Büro-App öffnen</span>
              <ArrowRight
                className="h-4 w-4 transition-transform group-hover:translate-x-1"
                aria-hidden="true"
              />
            </div>
          </button>

          {/* Card 2: Mobile Field Team App */}
          <button
            type="button"
            onClick={() => navigate('mobil')}
            className="group flex flex-col justify-between rounded-3xl border border-[#E5E0D5] bg-white p-7 text-left shadow-xs transition-all hover:border-[#4A6B5D] hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4A6B5D]"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex h-13 w-13 items-center justify-center rounded-2xl bg-[#F6F1E6] text-[#846636]">
                  <Smartphone className="h-6 w-6" aria-hidden="true" />
                </div>
                <span className="rounded-lg border border-[#E5E0D5] bg-[#FAF8F4] px-2.5 py-1 font-mono text-xs text-[#6E6A61]">
                  /mobil
                </span>
              </div>

              <div className="space-y-1.5">
                <h3 className="text-xl font-semibold text-[#23221F]">
                  AbdruckMobil – Außenteam-App
                </h3>
                <p className="text-sm leading-relaxed text-[#5F5C55]">
                  Für das Smartphone unterwegs: Geführte Fingerabdruck-Aufnahme mit Live-Prüfring,
                  automatischer Auslösung, Kontrast-Linienansicht, Offline-Tresor und Büro-Übergabe.
                </p>
              </div>
            </div>

            <div className="mt-7 flex items-center justify-between border-t border-[#F0ECE3] pt-4 text-sm font-semibold text-[#4A6B5D]">
              <span>Außenteam-App öffnen</span>
              <ArrowRight
                className="h-4 w-4 transition-transform group-hover:translate-x-1"
                aria-hidden="true"
              />
            </div>
          </button>
        </div>
      </main>
    </div>
  );

  if (LOCKED_APP_TARGET === 'buero') {
    content = <DesktopOfficeApp />;
  } else if (LOCKED_APP_TARGET === 'mobil') {
    content = <MobileFieldApp />;
  } else if (route === 'buero') {
    content = (
      <DesktopOfficeApp
        onOpenMobileApp={() => navigate('mobil')}
        onOpenHome={() => navigate('home')}
      />
    );
  } else if (route === 'mobil') {
    content = (
      <MobileFieldApp
        onOpenDesktopApp={() => navigate('buero')}
        onOpenHome={() => navigate('home')}
      />
    );
  }

  return <DeviceLoginGate appTarget={activeTarget}>{content}</DeviceLoginGate>;
}

function readDesktopAuthSessionFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('desktopAuth')?.trim() ?? '';
  return /^[a-f0-9]{32,128}$/i.test(raw) ? raw : null;
}

export default function App() {
  const desktopAuthSession = readDesktopAuthSessionFromLocation();
  if (desktopAuthSession) {
    return (
      <ErrorBoundary>
        <DesktopSystemBrowserAuthPage sessionId={desktopAuthSession} />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <FirebaseAuthProvider>
        <AppRouter />
        <OfflineIndicator />
      </FirebaseAuthProvider>
    </ErrorBoundary>
  );
}

