export type MobileAppScreen =
  | 'vault'
  | 'name_entry'
  | 'camera'
  | 'review'
  | 'detail'
  | 'sent_confirmation';

export interface MobileBackContext {
  screen: MobileAppScreen;
  settingsOpen: boolean;
  hasActiveCase: boolean;
  lastRootBackTapAtMs: number;
  nowMs: number;
  doubleTapWindowMs?: number;
}

export type MobileBackResolution =
  | { action: 'close_settings' }
  | { action: 'navigate'; nextScreen: MobileAppScreen; clearPendingShot?: boolean; clearActiveCase?: boolean }
  | { action: 'prompt_exit'; nextLastRootBackTapAtMs: number }
  | { action: 'confirm_exit' };

export const DEFAULT_EXIT_DOUBLE_TAP_MS = 2500;

/**
 * Pure state-machine resolver for the native Android hardware/gesture Back button
 * inside AbdruckMobil. Never closes the app from an inner screen or modal, and
 * requires a deliberate second Back press within 2.5s on the root vault screen.
 */
export function resolveMobileBackAction(ctx: MobileBackContext): MobileBackResolution {
  if (ctx.settingsOpen) {
    return { action: 'close_settings' };
  }

  switch (ctx.screen) {
    case 'review':
      return { action: 'navigate', nextScreen: 'camera', clearPendingShot: true };
    case 'camera':
      return {
        action: 'navigate',
        nextScreen: ctx.hasActiveCase ? 'detail' : 'name_entry',
      };
    case 'name_entry':
    case 'detail':
    case 'sent_confirmation':
      return { action: 'navigate', nextScreen: 'vault', clearActiveCase: true };
    case 'vault': {
      const windowMs = ctx.doubleTapWindowMs ?? DEFAULT_EXIT_DOUBLE_TAP_MS;
      if (ctx.lastRootBackTapAtMs > 0 && ctx.nowMs - ctx.lastRootBackTapAtMs <= windowMs) {
        return { action: 'confirm_exit' };
      }
      return { action: 'prompt_exit', nextLastRootBackTapAtMs: ctx.nowMs };
    }
  }
}
