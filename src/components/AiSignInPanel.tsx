import React, { useEffect, useState } from 'react';
import { ExternalLink, KeyRound, Loader2, LogIn } from 'lucide-react';
import { apiRequest } from '../services/apiClient';

interface LoginState {
  running: boolean;
  url: string | null;
  acceptsCode: boolean;
  exitCode: number | null;
  message: string;
}

interface AuthInfo {
  browserLogin: boolean;
  acceptsCode: boolean;
  apiKeyEnv: string | null;
  login: LoginState | null;
}

interface AiSignInPanelProps {
  toolId: string;
  toolName: string;
  onChanged: () => Promise<void> | void;
}

/**
 * Sign in to an AI CLI on the PC from the phone: start the CLI's own browser login on the PC
 * (and paste back a code if the page shows one), or save an API key on the PC.
 */
export function AiSignInPanel({ toolId, toolName, onChanged }: AiSignInPanelProps) {
  const [info, setInfo] = useState<AuthInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<AuthInfo>(`/api/v1/cli/auth/${toolId}`)
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [toolId]);

  // While a login is running on the PC, poll until the CLI exits, then refresh the tool list.
  const running = Boolean(info?.login?.running);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      try {
        const next = await apiRequest<AuthInfo>(`/api/v1/cli/auth/${toolId}`);
        setInfo(next);
        if (next.login && !next.login.running) {
          await onChanged();
        }
      } catch {
        // keep polling
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [running, toolId, onChanged]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const startLogin = () =>
    run(async () => {
      const next = await apiRequest<AuthInfo>(`/api/v1/cli/auth/${toolId}/login`, {
        method: 'POST',
        timeoutMs: 20_000,
        retries: 0,
      });
      setInfo(next);
    });

  const sendCode = () =>
    run(async () => {
      const next = await apiRequest<AuthInfo>(`/api/v1/cli/auth/${toolId}/code`, {
        method: 'POST',
        body: { code },
        retries: 0,
      });
      setInfo(next);
      setCode('');
    });

  const saveKey = () =>
    run(async () => {
      const res = await apiRequest<{ envFile?: string; model?: string | null }>(`/api/v1/cli/auth/${toolId}/api-key`, {
        method: 'POST',
        body: { apiKey },
        retries: 0,
        timeoutMs: 30_000,
      });
      setApiKey('');
      setNotice(
        `${toolId === 'gemini' ? 'Key checked with Google and saved' : 'API key saved'} on your PC${
          res?.envFile ? ` in ${res.envFile}` : ''
        }${res?.model ? `. Using the free ${res.model} model.` : '.'}`,
      );
      await onChanged();
    });

  if (!info) return null;
  const login = info.login;

  return (
    <div className="p-2.5 bg-[#121419] border border-amber-900/40 rounded-md space-y-2.5" data-testid={`ai-signin-${toolId}`}>
      <div className="text-[11px] font-semibold text-amber-200">Sign in to {toolName}</div>

      {info.browserLogin && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={startLogin}
            disabled={busy || running}
            className="w-full py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {busy && !login ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
            {running ? 'Waiting for sign-in...' : 'Sign in with browser'}
          </button>

          {login && <p className="text-[11px] text-zinc-300 leading-relaxed">{login.message}</p>}

          {running && (
            <button
              type="button"
              onClick={() =>
                run(async () => {
                  setInfo(await apiRequest<AuthInfo>(`/api/v1/cli/auth/${toolId}/cancel`, { method: 'POST', retries: 0 }));
                })
              }
              className="text-[11px] text-zinc-400 hover:text-zinc-200 underline cursor-pointer"
            >
              Cancel sign-in
            </button>
          )}

          {login?.url && running && (
            <a
              href={login.url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 text-[11px] text-blue-400 hover:text-blue-300 break-all"
            >
              <ExternalLink className="w-3 h-3 shrink-0" />
              Open the sign-in page on this phone
            </a>
          )}

          {running && login?.acceptsCode && (
            <div className="flex gap-1.5">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Paste code from sign-in page"
                aria-label={`${toolName} sign-in code`}
                className="flex-1 min-w-0 px-2 py-1.5 text-xs bg-[#181a22] border border-[#2c3140] rounded text-zinc-100 font-mono outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={sendCode}
                disabled={busy || !code.trim()}
                className="px-2.5 py-1.5 bg-[#22252e] hover:bg-[#2b2f3b] disabled:opacity-50 text-zinc-100 rounded text-xs cursor-pointer"
              >
                Send
              </button>
            </div>
          )}
        </div>
      )}

      {info.apiKeyEnv && (
        <div className="space-y-1.5">
          <div className="text-[10px] text-zinc-400 flex items-center gap-1">
            <KeyRound className="w-3 h-3" />
            {info.browserLogin ? 'Or use an API key' : 'Use an API key'} ({info.apiKeyEnv})
          </div>
          <div className="flex gap-1.5">
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Paste API key"
              aria-label={`${toolName} API key`}
              autoComplete="off"
              className="flex-1 min-w-0 px-2 py-1.5 text-xs bg-[#181a22] border border-[#2c3140] rounded text-zinc-100 font-mono outline-none focus:border-blue-500"
            />
            <button
              type="button"
              onClick={saveKey}
              disabled={busy || !apiKey.trim()}
              className="px-2.5 py-1.5 bg-[#22252e] hover:bg-[#2b2f3b] disabled:opacity-50 text-zinc-100 rounded text-xs cursor-pointer"
            >
              Save
            </button>
          </div>
          {toolId === 'gemini' ? (
            <p className="text-[10px] text-zinc-500">
              Free: get a key at{' '}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" className="underline text-blue-400">
                aistudio.google.com/apikey
              </a>{' '}
              (sign in with Google, Create API key). Don't add a billing account to that project and it stays free.
              Saved only in the .env file in your user folder on the PC.
            </p>
          ) : (
            <p className="text-[10px] text-amber-300/80">
              API keys for {toolName} are billed by the provider. Saved only in the .env file in your user folder on the PC.
            </p>
          )}
        </div>
      )}

      {!info.browserLogin && !info.apiKeyEnv && (
        <p className="text-[11px] text-zinc-400">Sign in to {toolName} on your PC once; the phone then uses that sign-in.</p>
      )}

      {notice && <p className="text-[11px] text-emerald-300">{notice}</p>}
      {error && <p className="text-[11px] text-rose-300">{error}</p>}
    </div>
  );
}

export default AiSignInPanel;
