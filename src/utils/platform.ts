/**
 * True when the UI is running inside the installed Windows desktop app
 * (Electron). The preload script exposes `window.lazyTerminalDesktop`.
 *
 * The desktop app is the PC host only: it must never show the phone UI.
 */
export function isDesktopShell(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = (window as unknown as { lazyTerminalDesktop?: { isDesktop?: boolean } }).lazyTerminalDesktop;
  return Boolean(bridge && bridge.isDesktop);
}
