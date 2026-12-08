import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Github, Loader2, LogOut, Plus } from 'lucide-react';
import { apiRequest } from '../services/apiClient';

interface GithubUser {
  login: string;
  name: string | null;
  htmlUrl: string;
}

interface GithubStatus {
  connected: boolean;
  user: GithubUser | null;
  error?: string;
}

interface CreatedRepo {
  fullName: string;
  htmlUrl: string;
  cloneUrl: string;
  private: boolean;
  pushed?: { branch: string; output: string } | null;
}

const TOKEN_URL =
  'https://github.com/settings/tokens/new?scopes=repo&description=Lazy%20Terminal';

interface GithubPanelProps {
  /** Folder on the PC that "push this folder" uses. */
  projectPath?: string;
  projectName?: string;
  onPushed?: () => void;
}

/**
 * Connect a GitHub account with a personal access token (GitHub's REST API is free) and create
 * repositories from the phone, optionally pushing the open folder to the new repository.
 */
export function GithubPanel({ projectPath, projectName, onPushed }: GithubPanelProps) {
  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [repoName, setRepoName] = useState('');
  const [description, setDescription] = useState('');
  const [isPrivate, setIsPrivate] = useState(true);
  const [pushFolder, setPushFolder] = useState(Boolean(projectPath));
  const [created, setCreated] = useState<CreatedRepo | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await apiRequest<GithubStatus>('/api/v1/github/status', { retries: 0 }));
    } catch (err) {
      setStatus({ connected: false, user: null, error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (projectName && !repoName) {
      setRepoName(projectName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, ''));
    }
    // only prefill once per folder
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectName]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    run(async () => {
      const res = await apiRequest<GithubStatus>('/api/v1/github/token', {
        method: 'POST',
        body: { token },
        retries: 0,
      });
      setToken('');
      setStatus(res);
    });

  const disconnect = () =>
    run(async () => {
      setStatus(await apiRequest<GithubStatus>('/api/v1/github/token', { method: 'DELETE', retries: 0 }));
      setCreated(null);
    });

  const createRepo = () =>
    run(async () => {
      const repo = await apiRequest<CreatedRepo>('/api/v1/github/repos', {
        method: 'POST',
        body: {
          name: repoName,
          description,
          private: isPrivate,
          pushFromPath: pushFolder && projectPath ? projectPath : undefined,
        },
        retries: 0,
        timeoutMs: 150_000,
      });
      setCreated(repo);
      if (repo.pushed) onPushed?.();
    });

  const input =
    'w-full px-2.5 py-1.5 bg-[#0f1115] border border-[#2b303b] rounded-md text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-blue-500';

  return (
    <div className="p-3 bg-[#16181e] border border-[#252831] rounded-lg space-y-3" data-testid="github-panel">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Github className="w-4 h-4 text-zinc-300" />
          <span className="text-xs font-semibold text-zinc-100">GitHub</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            FREE
          </span>
        </div>
        {status?.connected && status.user && (
          <div className="flex items-center gap-2">
            <a
              href={status.user.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="text-[11px] font-mono text-blue-300 hover:underline"
              data-testid="github-login"
            >
              @{status.user.login}
            </a>
            <button
              type="button"
              onClick={disconnect}
              disabled={busy}
              title="Disconnect GitHub on this PC"
              className="p-1 rounded hover:bg-[#232731] text-zinc-400 cursor-pointer"
              data-testid="github-disconnect"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {status === null && (
        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking GitHub connection…
        </div>
      )}

      {status && !status.connected && (
        <div className="space-y-2">
          <p className="text-[11px] text-zinc-400">
            Create a token on GitHub with the <span className="font-mono">repo</span> scope, then paste it here. It is
            saved only on your PC and lets the Git tab and new terminals push to GitHub.
          </p>
          <a
            href={TOKEN_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[11px] text-blue-300 hover:underline"
          >
            Create a GitHub token <ExternalLink className="w-3 h-3" />
          </a>
          {status.error && <p className="text-[11px] text-amber-300">{status.error}</p>}
          <div className="flex gap-2">
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="ghp_… or github_pat_…"
              autoComplete="off"
              className={input}
              data-testid="github-token-input"
            />
            <button
              type="button"
              onClick={connect}
              disabled={busy || token.trim().length < 20}
              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-md text-xs text-white cursor-pointer whitespace-nowrap"
              data-testid="github-connect"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Connect'}
            </button>
          </div>
        </div>
      )}

      {status?.connected && (
        <div className="space-y-2" data-testid="github-create-repo">
          <p className="text-[11px] font-medium text-zinc-300">Create a repository</p>
          <input
            value={repoName}
            onChange={(e) => setRepoName(e.target.value)}
            placeholder="repository-name"
            className={input}
            data-testid="github-repo-name"
          />
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Description (optional)"
            className={input}
          />
          <label className="flex items-center gap-2 text-[11px] text-zinc-300">
            <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} />
            Private
          </label>
          {projectPath && (
            <label className="flex items-start gap-2 text-[11px] text-zinc-300">
              <input
                type="checkbox"
                checked={pushFolder}
                onChange={(e) => setPushFolder(e.target.checked)}
                data-testid="github-push-folder"
              />
              <span>
                Push this folder to it <span className="font-mono text-zinc-500 break-all">({projectPath})</span>
              </span>
            </label>
          )}
          <button
            type="button"
            onClick={createRepo}
            disabled={busy || !repoName.trim()}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded-md text-xs text-white cursor-pointer"
            data-testid="github-create"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            Create repository
          </button>
        </div>
      )}

      {created && (
        <div className="p-2 rounded-md bg-emerald-500/10 border border-emerald-500/30 space-y-1" data-testid="github-created">
          <a
            href={created.htmlUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-300 hover:underline"
          >
            {created.fullName} <ExternalLink className="w-3 h-3" />
          </a>
          <p className="text-[11px] text-zinc-400">
            {created.pushed
              ? `Pushed branch ${created.pushed.branch}. origin now points to GitHub.`
              : `Clone it from the terminal: git clone ${created.cloneUrl}`}
          </p>
        </div>
      )}

      {error && (
        <p className="text-[11px] text-red-300" data-testid="github-error">
          {error}
        </p>
      )}
    </div>
  );
}
