import { useEffect, useState } from 'react';
import { DesktopOfficeApp } from './apps/desktop/DesktopOfficeApp';
import { MobileFieldApp } from './apps/mobile/MobileFieldApp';
import { AppSwitcherHome } from './components/AppSwitcherHome';
import { DesktopSystemBrowserAuthPage } from './components/DesktopSystemBrowserAuthPage';
import { DeviceLoginGate } from './components/DeviceLoginGate';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator } from './components/PWAInstallButton';
import { FirebaseAuthProvider } from './context/FirebaseAuthContext';
import { TeamProvider } from './context/TeamContext';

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
    <AppSwitcherHome
      onOpenOffice={() => navigate('buero')}
      onOpenMobile={() => navigate('mobil')}
    />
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
        <TeamProvider>
          <AppRouter />
          <OfflineIndicator />
        </TeamProvider>
      </FirebaseAuthProvider>
    </ErrorBoundary>
  );
}

