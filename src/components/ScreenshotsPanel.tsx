import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, Loader2, Trash2, X, Monitor } from 'lucide-react';
import { useRelay } from '../context/RelayContext';
import { apiRequest } from '../services/apiClient';

export interface ScreenshotInfo {
  id: string;
  takenAt: string;
  bytes: number;
  source: 'button' | 'ai';
}

/** Asks the PC for a screenshot of its screen. Used by the Screen tab and by /screenshot in AI chats. */
export function requestScreenshot(source: 'button' | 'ai'): Promise<ScreenshotInfo> {
  return apiRequest<ScreenshotInfo>('/api/v1/screen/screenshots', { method: 'POST', body: { source }, retries: 0, timeoutMs: 30000 });
}

/** Images are fetched with the session token, so they are kept in memory as data URLs. */
const imageCache = new Map<string, string>();

function Thumb({ shot, onOpen }: { shot: ScreenshotInfo; onOpen: (url: string) => void }) {
  const [url, setUrl] = useState<string | null>(imageCache.get(shot.id) || null);
  useEffect(() => {
    if (url) return;
    let cancelled = false;
    apiRequest<{ dataUrl: string }>(`/api/v1/screen/screenshots/${encodeURIComponent(shot.id)}`, { retries: 0, timeoutMs: 30000 })
      .then((res) => {
        imageCache.set(shot.id, res.dataUrl);
        if (!cancelled) setUrl(res.dataUrl);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [shot.id, url]);
  return (
    <button
      type="button"
      onClick={() => url && onOpen(url)}
      className="block w-full aspect-video rounded-lg overflow-hidden bg-black/40 border border-white/[0.06] cursor-pointer"
      aria-label="Open screenshot"
    >
      {url ? (
        <img src={url} alt="PC screen" className="w-full h-full object-contain" data-testid="screenshot-image" />
      ) : (
        <span className="w-full h-full flex items-center justify-center text-zinc-500">
          <Loader2 className="w-4 h-4 animate-spin" />
        </span>
      )}
    </button>
  );
}

/** Run > Screen: take a screenshot of the PC and see the recent ones. */
export function ScreenshotsPanel() {
  const { device } = useRelay();
  const [shots, setShots] = useState<ScreenshotInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await apiRequest<{ screenshots: ScreenshotInfo[] }>('/api/v1/screen/screenshots', { retries: 0 });
      setShots(Array.isArray(res.screenshots) ? res.screenshots : []);
    } catch {
      /* offline: keep what we have */
    }
  }, []);

  useEffect(() => {
    if (device.isOnline) void refresh();
  }, [device.isOnline, refresh]);

  const take = async () => {
    setBusy(true);
    setError(null);
    try {
      await requestScreenshot('button');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setShots((list) => list.filter((s) => s.id !== id));
    imageCache.delete(id);
    await apiRequest(`/api/v1/screen/screenshots/${encodeURIComponent(id)}`, { method: 'DELETE', retries: 0 }).catch(() => undefined);
  };

  return (
    <div className="w-full space-y-3" data-testid="screen-panel">
      <div className="flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-white">PC screen</h3>
          <p className="text-[11px] text-zinc-400 leading-snug">
            See what is on your PC right now. In an AI chat, type /screenshot to take one while it works.
          </p>
        </div>
        <button
          type="button"
          onClick={take}
          disabled={busy || !device.isOnline}
          data-testid="take-screenshot"
          className="h-10 px-3.5 shrink-0 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-white/[0.06] disabled:text-zinc-500 text-white text-xs font-medium flex items-center gap-2 cursor-pointer"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Camera className="w-4 h-4" />}
          Screenshot
        </button>
      </div>

      {error && <p className="text-xs text-rose-300 bg-rose-500/10 rounded-lg px-3 py-2">{error}</p>}

      {shots.length === 0 ? (
        <div className="border border-white/[0.06] rounded-xl p-6 text-center text-zinc-500 space-y-2">
          <Monitor className="w-6 h-6 mx-auto" />
          <p className="text-xs">No screenshots yet.</p>
        </div>
      ) : (
        <div className="space-y-3" data-testid="screenshot-list">
          {shots.map((shot) => (
            <div key={shot.id} className="space-y-1.5" data-testid="screenshot-item">
              <Thumb shot={shot} onOpen={setViewer} />
              <div className="flex items-center justify-between text-[11px] text-zinc-500 px-0.5">
                <span>
                  {new Date(shot.takenAt).toLocaleString()}
                  {shot.source === 'ai' ? ' · from AI chat' : ''}
                </span>
                <button
                  type="button"
                  onClick={() => void remove(shot.id)}
                  className="p-1 hover:text-rose-300 cursor-pointer"
                  aria-label="Delete screenshot"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {viewer &&
        createPortal(
          <div className="fixed inset-0 z-[80] bg-black/95 flex flex-col" data-testid="screenshot-viewer">
            <div className="flex justify-end p-3">
              <button type="button" onClick={() => setViewer(null)} className="p-2 text-zinc-300 cursor-pointer" aria-label="Close">
                <X className="w-5 h-5" />
              </button>
            </div>
            {/* Pinch to zoom works on the image itself. */}
            <div className="flex-1 overflow-auto flex items-center justify-center p-2" style={{ touchAction: 'pinch-zoom' }}>
              <img src={viewer} alt="PC screen" className="max-w-none w-full h-auto" />
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
