import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { History, X, Trash2, Loader2, MessageSquare } from 'lucide-react';
import { apiRequest } from '../services/apiClient';
import { useRelay } from '../context/RelayContext';

interface ConversationSummary {
  id: string;
  provider: string;
  title: string;
  workingDir: string;
  updatedAt: string;
  turns: number;
  providerSessionId?: string;
}

const NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
};

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Past AI conversations (kept on the PC): open one to read it and keep chatting. */
export function AiChatsSheet({ onClose, provider }: { onClose: () => void; provider?: string }) {
  const { continueConversation, device } = useRelay();
  const [filter, setFilter] = useState<string>(provider || '');
  const [items, setItems] = useState<ConversationSummary[] | null>(null);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState('');

  useEffect(() => {
    let cancelled = false;
    setItems(null);
    apiRequest<{ conversations: ConversationSummary[] }>(
      `/api/v1/ai/conversations${filter ? `?provider=${encodeURIComponent(filter)}` : ''}`,
      { retries: 0, timeoutMs: 8000 },
    )
      .then((res) => !cancelled && setItems(res.conversations || []))
      .catch((err) => !cancelled && setError((err as Error).message));
    return () => {
      cancelled = true;
    };
  }, [filter]);

  const open = async (c: ConversationSummary) => {
    setOpening(c.id);
    setError('');
    try {
      await continueConversation(c);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setOpening('');
    }
  };

  const remove = async (c: ConversationSummary) => {
    await apiRequest(`/api/v1/ai/conversations/${encodeURIComponent(c.id)}`, { method: 'DELETE', retries: 0 }).catch(() => {});
    setItems((list) => (list || []).filter((x) => x.id !== c.id));
  };

  // Rendered on <body>: a parent with a backdrop filter would otherwise clip this full-screen sheet.
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/60 font-sans" data-testid="ai-chats">
      <div className="w-full sm:max-w-md max-h-[80vh] flex flex-col bg-[#16181e] border border-white/10 rounded-t-2xl sm:rounded-2xl">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-white/[0.06]">
          <History className="w-4 h-4 text-blue-300" />
          <div className="flex-1">
            <div className="text-[14px] font-semibold text-zinc-100">AI chats</div>
            <div className="text-[11px] text-zinc-500">Saved on your PC. Tap one to continue it.</div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-zinc-400 hover:text-white cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex gap-1.5 px-3 py-2 overflow-x-auto no-scrollbar border-b border-white/[0.04]">
          {['', 'claude', 'antigravity', 'gemini', 'codex'].map((p) => (
            <button
              key={p || 'all'}
              type="button"
              onClick={() => setFilter(p)}
              className={`h-7 px-3 shrink-0 rounded-full text-[11px] cursor-pointer ${
                filter === p ? 'bg-blue-600 text-white' : 'bg-white/[0.05] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {p ? NAMES[p] : 'All'}
            </button>
          ))}
        </div>
        <div className="overflow-y-auto flex-1">
          {!device.isOnline && <div className="px-4 py-3 text-xs text-amber-300">Chats load when the PC is connected.</div>}
          {error && <div className="px-4 py-3 text-xs text-rose-300">{error}</div>}
          {items === null && !error && (
            <div className="px-4 py-6 text-center text-xs text-zinc-500 flex items-center justify-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…
            </div>
          )}
          {items && items.length === 0 && (
            <div className="px-6 py-8 text-center text-xs text-zinc-500 leading-relaxed">
              No chats yet. Start Claude Code, Antigravity or another AI tool from the session menu; every conversation
              shows up here so you can pick it up later.
            </div>
          )}
          {items?.map((c) => (
            <div key={c.id} className="flex items-center gap-2 px-3 border-b border-white/[0.03]">
              <button
                type="button"
                onClick={() => open(c)}
                disabled={Boolean(opening)}
                data-testid={`ai-chat-${c.id}`}
                className="flex-1 min-w-0 flex items-start gap-2.5 py-3 text-left cursor-pointer disabled:opacity-60"
              >
                {opening === c.id ? (
                  <Loader2 className="w-4 h-4 mt-0.5 animate-spin text-blue-300 shrink-0" />
                ) : (
                  <MessageSquare className="w-4 h-4 mt-0.5 text-zinc-500 shrink-0" />
                )}
                <span className="min-w-0">
                  <span className="block text-[13px] text-zinc-100 truncate">{c.title}</span>
                  <span className="block text-[11px] text-zinc-500 truncate">
                    {NAMES[c.provider] || c.provider} · {c.workingDir.split(/[\\/]/).filter(Boolean).pop() || c.workingDir} ·{' '}
                    {c.turns} message{c.turns === 1 ? '' : 's'} · {ago(c.updatedAt)}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => remove(c)}
                className="p-2 text-zinc-600 hover:text-rose-300 cursor-pointer shrink-0"
                aria-label={`Delete ${c.title}`}
                title="Delete from history"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
