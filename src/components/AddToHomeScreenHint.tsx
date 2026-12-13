import React, { useState } from 'react';
import { Share, X } from 'lucide-react';

const DISMISS_KEY = 'lt-a2hs-dismissed';

/** An iPhone or iPad browser (iPadOS reports a Mac, but has a touch screen). */
export function isAppleMobile(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
}

/** Already opened from the Home Screen icon (full screen, no Safari bars). */
export function isStandaloneWebApp(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
}

/**
 * On iPhone the phone app is a web app served by the PC (no App Store app). This tells
 * Safari users how to put it on the Home Screen so it opens full screen like an app.
 */
export function AddToHomeScreenHint() {
  const [hidden, setHidden] = useState(() => {
    if (!isAppleMobile() || isStandaloneWebApp()) return true;
    try {
      return localStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      return false;
    }
  });
  if (hidden) return null;

  return (
    <div
      data-testid="add-to-home-screen"
      className="shrink-0 flex items-start gap-2.5 px-3.5 py-2.5 bg-blue-950/60 border-b border-blue-800/40 text-[12px] leading-snug text-blue-100"
    >
      <Share className="w-4 h-4 mt-0.5 shrink-0 text-blue-300" />
      <p className="flex-1">
        Get Lazy Terminal on your Home Screen: tap <b>Share</b>, then <b>Add to Home Screen</b>. Open it from there
        and enter the pairing code from your PC once.
      </p>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => {
          setHidden(true);
          try {
            localStorage.setItem(DISMISS_KEY, '1');
          } catch {
            // private mode: just hide it for now
          }
        }}
        className="p-1 -m-1 text-blue-300 hover:text-white cursor-pointer"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
