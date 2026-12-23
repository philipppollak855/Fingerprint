export type AuthGateState = 'checking' | 'login_required' | 'app_ready';

export interface AuthGateInput {
  authReady: boolean;
  hasUser: boolean;
  offlineBypass: boolean;
  autostart: boolean;
}

/**
 * Pure state machine deciding whether to show the startup session check,
 * the one-time device login screen, or the main application workspace.
 */
export function resolveAuthGateState(input: AuthGateInput): AuthGateState {
  if (input.hasUser) return 'app_ready';
  if (input.autostart || input.offlineBypass) return 'app_ready';
  if (!input.authReady) return 'checking';
  return 'login_required';
}

export function shouldAutoBypassGateFromSearch(search: string): boolean {
  try {
    const params = new URLSearchParams(search);
    return params.get('autostart') === '1';
  } catch {
    return false;
  }
}

const LAST_EMAIL_KEY = 'abdruck_last_google_email_v1';

export function readLastSignedInEmail(storage?: Pick<Storage, 'getItem'> | null): string | null {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    const val = store?.getItem(LAST_EMAIL_KEY)?.trim();
    return val ? val : null;
  } catch {
    return null;
  }
}

export function saveLastSignedInEmail(
  email: string | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return;
    const clean = email?.trim();
    if (clean) {
      store.setItem(LAST_EMAIL_KEY, clean);
    } else {
      store.removeItem(LAST_EMAIL_KEY);
    }
  } catch {
    // ignore storage errors in private browsing
  }
}
