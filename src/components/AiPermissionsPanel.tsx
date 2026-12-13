import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, ShieldCheck, X } from 'lucide-react';
import { apiRequest } from '../services/apiClient';

interface AiPermissionSettings {
  claudeMode: 'ask' | 'allow_all';
  claudeAllowedTools: string[];
  defaultAllowedTools: string[];
}

/**
 * What Claude Code may do when you prompt it from the phone. Commands (PowerShell, Bash, so
 * python/npm/git too) and file edits never ask. Anything else asks on the phone, unless it was
 * "always allowed" or everything is allowed here.
 */
export function AiPermissionsPanel() {
  const [settings, setSettings] = useState<AiPermissionSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSettings(await apiRequest<AiPermissionSettings>('/api/v1/ai/permissions', { retries: 0 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const update = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      setSettings(await apiRequest<AiPermissionSettings>('/api/v1/ai/permissions', { method: 'POST', body, retries: 0 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!settings) {
    return (
      <div className="px-3 py-3 text-xs text-zinc-500 flex items-center gap-2">
        {error ? error : (<><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…</>)}
      </div>
    );
  }

  const allowAll = settings.claudeMode === 'allow_all';
  return (
    <div className="px-3 pb-3 space-y-3 text-xs" data-testid="ai-permissions-panel">
      <p className="text-zinc-400 leading-relaxed">
        Claude Code can run commands (PowerShell, Python, npm, git…) and edit files without asking. Other tools, like
        mail or other connectors, ask on the phone first.
      </p>
      <label className="flex items-start gap-3 p-2.5 rounded-lg bg-white/[0.03] cursor-pointer">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={allowAll}
          disabled={busy}
          onChange={(e) => update({ claudeMode: e.target.checked ? 'allow_all' : 'ask' })}
          data-testid="ai-permissions-allow-all"
        />
        <span>
          <span className="text-zinc-100 font-medium">Never ask (allow every tool)</span>
          <span className="block text-zinc-500 mt-0.5">
            Claude can use any tool, including ones that send mail or delete things. Only turn this on if you trust every
            prompt you send.
          </span>
        </span>
      </label>
      {settings.claudeAllowedTools.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-zinc-400">Always allowed</p>
          <div className="flex flex-wrap gap-1.5">
            {settings.claudeAllowedTools.map((tool) => (
              <span key={tool} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full bg-white/[0.06] text-zinc-300 font-mono text-[10.5px]">
                {tool}
                <button
                  type="button"
                  onClick={() => update({ removeTools: [tool] })}
                  className="p-0.5 rounded-full hover:bg-white/10 cursor-pointer"
                  aria-label={`Stop allowing ${tool}`}
                  title="Ask again next time"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      <p className="flex items-center gap-1.5 text-[11px] text-zinc-500">
        <ShieldCheck className="w-3.5 h-3.5" /> Saved on your PC, separate from Claude Code's own settings.
      </p>
      {error && <p className="text-rose-300">{error}</p>}
    </div>
  );
}
