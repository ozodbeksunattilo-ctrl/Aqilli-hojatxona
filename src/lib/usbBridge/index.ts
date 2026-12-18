import { useSyncExternalStore } from 'react';
import { UsbTurnstileBridge } from './bridge';

export type { BridgeError, BridgeStatus, ChannelConfig } from './bridge';

let wakeLock: { release(): Promise<void> } | null = null;

/** Keeps the screen (and with it the PC) awake while the adapter is connected and the tab is visible. */
async function holdWakeLock(on: boolean) {
  const wl = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
  try {
    if (on && wl && !wakeLock && document.visibilityState === 'visible') wakeLock = await wl.request('screen');
    if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    wakeLock = null;
  }
}

const storage = (() => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
})();

export const usbBridge = new UsbTurnstileBridge({
  serial: typeof navigator !== 'undefined' && window.isSecureContext ? navigator.serial : undefined,
  storage,
  fetch: (...args) => fetch(...args),
  endpoint: () => `${window.location.origin}/api/turnstile-events`,
  now: () => new Date(),
  onConnectedChange: (connected) => void holdWakeLock(connected),
});

let started = false;

/** Web version only (not the Electron app). Safe to call more than once. */
export function startUsbBridge() {
  if (started || typeof window === 'undefined' || window.desktop) return;
  started = true;
  usbBridge.start();
  navigator.serial?.addEventListener('connect', () => setTimeout(() => void usbBridge.autoConnect(), 1_500));
  window.addEventListener('online', () => void usbBridge.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && usbBridge.getStatus().phase === 'connected') {
      wakeLock = null; // released by the browser while hidden
      void holdWakeLock(true);
    }
  });
  // Warn before the cash-desk tab is closed while it is counting.
  window.addEventListener('beforeunload', (e) => {
    const s = usbBridge.getStatus();
    if (s.enabled && (s.phase === 'connected' || s.pending > 0)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

export function useUsbBridge() {
  return useSyncExternalStore(usbBridge.subscribe, usbBridge.getStatus);
}
