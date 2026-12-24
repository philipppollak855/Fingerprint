import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// Capture beforeinstallprompt globally as early as possible so route changes
// or delayed component mounts never miss the browser's install prompt event.
let capturedDeferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<() => void>();

function notifyPromptListeners() {
  for (const listener of promptListeners) {
    listener();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    capturedDeferredPrompt = e as BeforeInstallPromptEvent;
    notifyPromptListeners();
  });

  window.addEventListener('appinstalled', () => {
    capturedDeferredPrompt = null;
    notifyPromptListeners();
  });
}

function checkIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as Window & {
    Capacitor?: { isNativePlatform?: () => boolean };
    abdruckDesktopUpdater?: unknown;
    AbdruckAndroidUpdater?: unknown;
  };
  const isNativeInstalledApp =
    Boolean(win.abdruckDesktopUpdater) ||
    Boolean(win.AbdruckAndroidUpdater) ||
    Boolean(win.Capacitor?.isNativePlatform?.()) ||
    /Electron\//i.test(window.navigator.userAgent || '');
  if (isNativeInstalledApp) return true;

  const standaloneMq =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone = Boolean(
    (window.navigator as Navigator & { standalone?: boolean }).standalone,
  );
  return standaloneMq || iosStandalone;
}

function checkIsIOS(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  const platform = window.navigator.platform || '';
  const isAppleTouch = /iPad|iPhone|iPod/i.test(ua);
  const isIPadOS = platform === 'MacIntel' && window.navigator.maxTouchPoints > 1;
  return isAppleTouch || isIPadOS;
}

function checkIsMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || window.innerWidth < 1024;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => capturedDeferredPrompt,
  );
  const [isInstalled, setIsInstalled] = useState<boolean>(() => checkIsStandalone());
  const [isIOS] = useState<boolean>(() => checkIsIOS());
  const [isMobileDevice] = useState<boolean>(() => checkIsMobileDevice());

  useEffect(() => {
    const syncPrompt = () => {
      setDeferredPrompt(capturedDeferredPrompt);
      if (checkIsStandalone()) {
        setIsInstalled(true);
      }
    };

    promptListeners.add(syncPrompt);
    syncPrompt();

    const onInstalled = () => {
      capturedDeferredPrompt = null;
      setDeferredPrompt(null);
      setIsInstalled(true);
    };

    window.addEventListener('appinstalled', onInstalled);

    let mq: MediaQueryList | null = null;
    const onDisplayModeChange = (ev: MediaQueryListEvent) => {
      if (ev.matches) setIsInstalled(true);
    };
    if (typeof window.matchMedia === 'function') {
      mq = window.matchMedia('(display-mode: standalone)');
      mq.addEventListener('change', onDisplayModeChange);
    }

    return () => {
      promptListeners.delete(syncPrompt);
      window.removeEventListener('appinstalled', onInstalled);
      mq?.removeEventListener('change', onDisplayModeChange);
    };
  }, []);

  const install = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    const promptEvent = capturedDeferredPrompt ?? deferredPrompt;
    if (!promptEvent) return 'unavailable';
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === 'accepted') {
      capturedDeferredPrompt = null;
      setDeferredPrompt(null);
      setIsInstalled(true);
    }
    return outcome;
  }, [deferredPrompt]);

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    isMobileDevice,
    install,
  };
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}
