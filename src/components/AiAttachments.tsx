import React, { useEffect, useRef, useState } from 'react';
import { Paperclip, Image as ImageIcon, FileUp, FolderOpen, Folder, File, X, ChevronLeft, Loader2, Check } from 'lucide-react';
import { apiRequest } from '../services/apiClient';
import { joinHostPath } from '../context/RelayContext';

export interface AiAttachment {
  /** Absolute path on the PC that the agent can read. */
  path: string;
  name: string;
  kind: 'image' | 'file' | 'folder';
}

/** Adds the attachments to a prompt as a short list of PC paths the agent can open. */
export function promptWithAttachments(message: string, attachments: AiAttachment[]): string {
  if (attachments.length === 0) return message;
  const lines = attachments.map((a) => `- ${a.path}${a.kind === 'folder' ? ' (folder)' : a.kind === 'image' ? ' (image)' : ''}`);
  return `${message.trim()}\n\nAttached (on this PC, please open them):\n${lines.join('\n')}`;
}

interface ListedFile {
  name: string;
  isDir: boolean;
}

/**
 * Paperclip button for AI sessions: attach a photo or file from the phone (uploaded to the PC),
 * or pick any file or folder that is already on the PC.
 */
export function AiAttachButton({
  sessionId,
  startDir,
  disabled,
  onAdd,
}: {
  sessionId: string;
  startDir: string;
  disabled?: boolean;
  onAdd: (a: AiAttachment) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState('');
  const photoInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError('');
    const list = Array.from(files);
    setUploading((n) => n + list.length);
    for (const file of list) {
      try {
        const res = await apiRequest<{ path: string; name: string }>(
          `/api/v1/ai/attachments?sessionId=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(file.name || 'photo.jpg')}`,
          { method: 'POST', rawBody: file, retries: 0, timeoutMs: 120000 },
        );
        onAdd({ path: res.path, name: file.name || res.name, kind: file.type.startsWith('image/') ? 'image' : 'file' });
      } catch (err) {
        setError(`Could not send ${file.name}: ${(err as Error).message}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  return (
    <>
      <div className="relative shrink-0">
        <button
          type="button"
          disabled={disabled}
          onClick={() => setMenuOpen((v) => !v)}
          className={`h-11 w-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
            menuOpen ? 'text-blue-300 bg-blue-500/10' : 'text-zinc-400 bg-white/[0.04] hover:text-zinc-200'
          } disabled:opacity-40`}
          title="Attach photos, files or folders"
          aria-label="Attach"
          data-testid="ai-attach-btn"
        >
          {uploading > 0 ? <Loader2 className="w-4 h-4 animate-spin" /> : <Paperclip className="w-4 h-4" />}
        </button>
        {menuOpen && (
          <div
            className="absolute bottom-12 left-0 w-56 rounded-xl border border-white/10 bg-[#1a1d24] shadow-xl p-1 z-30"
            data-testid="ai-attach-menu"
          >
            {[
              { icon: ImageIcon, label: 'Photo', hint: 'From camera or gallery', run: () => photoInput.current?.click(), id: 'photo' },
              { icon: FileUp, label: 'File from phone', hint: 'Sent to the PC', run: () => fileInput.current?.click(), id: 'phone-file' },
              { icon: FolderOpen, label: 'File or folder on PC', hint: 'Pick from the PC', run: () => setBrowserOpen(true), id: 'pc' },
            ].map(({ icon: Icon, label, hint, run, id }) => (
              <button
                key={id}
                type="button"
                data-testid={`ai-attach-${id}`}
                onClick={() => {
                  setMenuOpen(false);
                  run();
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left hover:bg-white/[0.06] cursor-pointer"
              >
                <Icon className="w-4 h-4 text-zinc-400 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-[13px] text-zinc-100">{label}</span>
                  <span className="block text-[11px] text-zinc-500">{hint}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        <input
          ref={photoInput}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          data-testid="ai-attach-photo-input"
          onChange={(e) => {
            void upload(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          data-testid="ai-attach-file-input"
          onChange={(e) => {
            void upload(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {error && (
        <div className="absolute -top-7 left-3 right-3 text-[11px] text-rose-300 truncate" role="alert">
          {error}
        </div>
      )}
      {browserOpen && (
        <PcPathPicker
          startDir={startDir}
          onClose={() => setBrowserOpen(false)}
          onPick={(a) => {
            onAdd(a);
            setBrowserOpen(false);
          }}
        />
      )}
    </>
  );
}

/** Small file browser over the PC's folders: tap a folder to open it, tick to attach it. */
function PcPathPicker({
  startDir,
  onClose,
  onPick,
}: {
  startDir: string;
  onClose: () => void;
  onPick: (a: AiAttachment) => void;
}) {
  const [dir, setDir] = useState(startDir);
  const [files, setFiles] = useState<ListedFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    apiRequest<{ files: ListedFile[]; directory: string }>(
      `/api/v1/fs/list?projectPath=${encodeURIComponent(dir)}&limit=500`,
      { retries: 0, timeoutMs: 10000 },
    )
      .then((res) => {
        if (!cancelled) setFiles(res.files || []);
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [dir]);

  const parent = (() => {
    const trimmed = dir.replace(/[\\/]+$/, '');
    const idx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
    if (idx < 0) return null;
    const up = trimmed.slice(0, idx);
    if (!up) return '/';
    return /^[A-Za-z]:$/.test(up) ? `${up}\\` : up;
  })();
  const folderName = dir.split(/[\\/]/).filter(Boolean).pop() || dir;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60" data-testid="ai-attach-picker">
      <div className="w-full sm:max-w-md max-h-[75vh] flex flex-col bg-[#16181e] border border-white/10 rounded-t-2xl sm:rounded-2xl">
        <div className="flex items-center gap-2 px-3 py-3 border-b border-white/[0.06]">
          <button
            type="button"
            disabled={!parent}
            onClick={() => parent && setDir(parent)}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white disabled:opacity-30 cursor-pointer"
            aria-label="Up one folder"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] text-zinc-100 truncate">{folderName}</div>
            <div className="text-[10px] font-mono text-zinc-500 truncate">{dir}</div>
          </div>
          <button
            type="button"
            onClick={() => onPick({ path: dir, name: folderName, kind: 'folder' })}
            className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs flex items-center gap-1 cursor-pointer"
            data-testid="ai-attach-this-folder"
          >
            <Check className="w-3.5 h-3.5" /> This folder
          </button>
          <button type="button" onClick={onClose} className="p-1.5 text-zinc-400 hover:text-white cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="overflow-y-auto flex-1 py-1">
          {loading && <div className="px-4 py-6 text-center text-xs text-zinc-500">Loading…</div>}
          {error && <div className="px-4 py-3 text-xs text-rose-300">{error}</div>}
          {!loading && !error && files.length === 0 && (
            <div className="px-4 py-6 text-center text-xs text-zinc-500">This folder is empty.</div>
          )}
          {!loading &&
            files.map((f) => (
              <button
                key={f.name}
                type="button"
                data-testid={`ai-attach-entry-${f.name}`}
                onClick={() => {
                  const full = joinHostPath(dir, f.name);
                  if (f.isDir) setDir(full);
                  else onPick({ path: full, name: f.name, kind: /\.(png|jpe?g|gif|webp|bmp|heic)$/i.test(f.name) ? 'image' : 'file' });
                }}
                className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left hover:bg-white/[0.04] cursor-pointer"
              >
                {f.isDir ? <Folder className="w-4 h-4 text-blue-300 shrink-0" /> : <File className="w-4 h-4 text-zinc-500 shrink-0" />}
                <span className="text-[13px] text-zinc-200 truncate">{f.name}</span>
              </button>
            ))}
        </div>
        <div className="px-4 py-2 border-t border-white/[0.06] text-[11px] text-zinc-500">
          Tap a file to attach it, or open a folder and tap “This folder”.
        </div>
      </div>
    </div>
  );
}
