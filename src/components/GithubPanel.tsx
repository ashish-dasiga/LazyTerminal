import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, Download, ExternalLink, FolderOpen, Github, KeyRound, Loader2, LogIn, LogOut, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { ApiError, apiRequest } from '../services/apiClient';
import { useRelay } from '../context/RelayContext';
import { SetupSteps } from './SetupSteps';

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
  clonedTo?: string | null;
}

interface RepoSummary {
  fullName: string;
  name: string;
  private: boolean;
  description: string | null;
  htmlUrl: string;
  canAdmin?: boolean;
}

const TOKEN_URL =
  'https://github.com/settings/tokens/new?scopes=repo&description=Lazy%20Terminal';
/** GitHub's token page with "repo" and "delete_repo" already ticked. */
const DELETE_TOKEN_URL =
  'https://github.com/settings/tokens/new?scopes=repo,delete_repo&description=Lazy%20Terminal%20(delete%20repos)';


interface DeviceLoginState {
  id?: string;
  state: 'none' | 'installing' | 'starting' | 'waiting_for_code' | 'code' | 'done' | 'failed';
  code?: string;
  url?: string;
  message?: string;
  user?: GithubUser;
  canDeleteRepos?: boolean;
}

/**
 * Sign in to GitHub with a one-time code (GitHub CLI device login, run on the PC). The person
 * enters the code at github.com/login/device on the phone, so nothing has to be done at the PC.
 */
function GithubCodeLogin({
  deleteRepos,
  label,
  onDone,
}: {
  deleteRepos: boolean;
  label: string;
  onDone: (state: DeviceLoginState) => void;
}) {
  const [login, setLogin] = useState<DeviceLoginState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!login || ['done', 'failed', 'none'].includes(login.state)) return;
    const timer = setTimeout(async () => {
      try {
        const next = await apiRequest<DeviceLoginState>('/api/v1/github/device-login', { retries: 0 });
        setLogin(next);
        if (next.state === 'done') onDone(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }, 2000);
    return () => clearTimeout(timer);
  }, [login, onDone]);

  const start = async () => {
    setError(null);
    try {
      setLogin(
        await apiRequest<DeviceLoginState>('/api/v1/github/device-login', {
          method: 'POST',
          body: { deleteRepos },
          retries: 0,
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const busy = login && !['done', 'failed', 'none'].includes(login.state);
  return (
    <div className="space-y-2" data-testid="github-code-login">
      {!busy && login?.state !== 'done' && (
        <button
          type="button"
          onClick={start}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-[#232731] hover:bg-[#2b303b] rounded-lg text-xs text-zinc-100 cursor-pointer"
          data-testid="github-code-login-start"
        >
          <KeyRound className="w-3.5 h-3.5" /> {label}
        </button>
      )}
      {busy && login?.state !== 'code' && (
        <p className="flex items-center gap-2 text-[11px] text-zinc-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> {login?.message || 'Starting…'}
        </p>
      )}
      {login?.state === 'code' && login.code && (
        <div className="p-3 rounded-lg bg-blue-500/[0.07] border border-blue-500/25 space-y-2 text-center" data-testid="github-device-code">
          <p className="text-[11px] text-zinc-300">Open GitHub and enter this code:</p>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(login.code || '').then(() => setCopied(true), () => {});
            }}
            className="text-2xl font-mono font-semibold tracking-[0.2em] text-white cursor-pointer"
            title="Copy code"
          >
            {login.code}
          </button>
          <p className="text-[10px] text-zinc-500">{copied ? 'Copied' : 'Tap the code to copy it'}</p>
          <a
            href={login.url || 'https://github.com/login/device'}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-xs text-white"
          >
            Open github.com/login/device <ExternalLink className="w-3 h-3" />
          </a>
          <p className="text-[10px] text-zinc-500 flex items-center justify-center gap-1.5">
            <Loader2 className="w-3 h-3 animate-spin" /> Waiting for GitHub…
          </p>
        </div>
      )}
      {login?.state === 'failed' && (
        <p className="text-[11px] text-red-300" data-testid="github-code-login-error">
          {login.message || 'GitHub sign-in did not finish.'}
        </p>
      )}
      {error && <p className="text-[11px] text-red-300">{error}</p>}
    </div>
  );
}

/** Set after the person disconnects, so the panel doesn't quietly sign back in. */
const NO_AUTO_SIGNIN = 'lazyTerminal.github.noAutoSignin';

interface GithubPanelProps {
  /** Folder on the PC that "push this folder" uses. */
  projectPath?: string;
  projectName?: string;
  onPushed?: () => void;
}

/**
 * Connect GitHub with the sign-in already on the PC (or a pasted token), then create, clone and
 * open repositories from the phone. GitHub's REST API and git are free.
 */
export function GithubPanel({ projectPath, projectName, onPushed }: GithubPanelProps) {
  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [repoName, setRepoName] = useState('');
  const [description, setDescription] = useState('');
  const [isPrivate, setIsPrivate] = useState(true);
  const [pushFolder, setPushFolder] = useState(false);
  const [created, setCreated] = useState<CreatedRepo | null>(null);
  const [cloneNew, setCloneNew] = useState(true);
  const [repos, setRepos] = useState<RepoSummary[] | null>(null);
  const [repoFilter, setRepoFilter] = useState('');
  const [cloneRef, setCloneRef] = useState('');
  const [cloning, setCloning] = useState<string | null>(null);
  const [cloned, setCloned] = useState<{ path: string; fullName: string } | null>(null);
  const [signinNote, setSigninNote] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [needsDeleteScope, setNeedsDeleteScope] = useState(false);
  const [deleteToken, setDeleteToken] = useState('');
  const [deletedRepo, setDeletedRepo] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const { selectWorkspacePath } = useRelay();

  const refresh = useCallback(async () => {
    try {
      setStatus(await apiRequest<GithubStatus>('/api/v1/github/status', { retries: 0 }));
    } catch (err) {
      setStatus({ connected: false, user: null, error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  useEffect(() => {
    (async () => {
      await refresh();
    })();
  }, [refresh]);

  // If the PC is already signed in to GitHub (GitHub CLI or Git Credential Manager), connect quietly.
  useEffect(() => {
    if (!status || status.connected || status.error) return;
    if (localStorage.getItem(NO_AUTO_SIGNIN) === '1') return;
    let cancelled = false;
    apiRequest<GithubStatus & { source?: string }>('/api/v1/github/signin', {
      method: 'POST',
      body: { interactive: false },
      retries: 0,
      timeoutMs: 30_000,
    })
      .then((res) => {
        if (cancelled) return;
        setStatus(res);
        if (res.source) setSigninNote(`Signed in with the GitHub login already on your PC (${res.source}).`);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // only try once after the first status load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status === null]);

  const loadRepos = useCallback(async () => {
    try {
      const res = await apiRequest<{ repos: RepoSummary[] }>('/api/v1/github/repos', { retries: 0, timeoutMs: 30_000 });
      setRepos(res.repos);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (status?.connected) loadRepos();
    else setRepos(null);
  }, [status?.connected, loadRepos]);

  const filteredRepos = useMemo(() => {
    const q = repoFilter.trim().toLowerCase();
    return (repos || []).filter((r) => !q || r.fullName.toLowerCase().includes(q)).slice(0, 30);
  }, [repos, repoFilter]);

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
      localStorage.removeItem(NO_AUTO_SIGNIN);
    });

  const signInOnPc = () =>
    run(async () => {
      setSigninNote('Finish signing in to GitHub in the window that opened on your PC…');
      try {
        const res = await apiRequest<GithubStatus & { source?: string }>('/api/v1/github/signin', {
          method: 'POST',
          body: { interactive: true },
          retries: 0,
          timeoutMs: 6 * 60_000,
        });
        setStatus(res);
        localStorage.removeItem(NO_AUTO_SIGNIN);
        setSigninNote(res.source ? `Signed in through ${res.source} on your PC.` : null);
      } catch (err) {
        setSigninNote(null);
        throw err;
      }
    });

  const cloneRepo = async (repo: string) => {
    setCloning(repo);
    setError(null);
    setCloned(null);
    try {
      const res = await apiRequest<{ path: string; fullName: string }>('/api/v1/github/clone', {
        method: 'POST',
        body: { repo },
        retries: 0,
        timeoutMs: 16 * 60_000,
      });
      setCloned(res);
      setCloneRef('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCloning(null);
    }
  };

  const startDelete = (fullName: string) => {
    setDeleteTarget(fullName);
    setDeleteConfirm('');
    setDeleteError(null);
    setNeedsDeleteScope(false);
    setDeletedRepo(null);
  };

  const cancelDelete = () => {
    setDeleteTarget(null);
    setDeleteConfirm('');
    setDeleteError(null);
    setNeedsDeleteScope(false);
  };

  const deleteRepo = async () => {
    if (!deleteTarget || deleteConfirm.trim() !== deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await apiRequest<{ deleted: string }>('/api/v1/github/repos/delete', {
        method: 'POST',
        body: { repo: deleteTarget, confirm: deleteConfirm.trim() },
        retries: 0,
        timeoutMs: 30_000,
      });
      setDeletedRepo(res.deleted);
      setRepos((prev) => (prev ? prev.filter((r) => r.fullName !== res.deleted) : prev));
      setDeleteTarget(null);
      setDeleteConfirm('');
      loadRepos();
    } catch (err) {
      setNeedsDeleteScope(err instanceof ApiError && err.code === 'MISSING_DELETE_SCOPE');
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  // After `gh auth refresh -s delete_repo` on the PC, pick up the refreshed GitHub CLI sign-in.
  const reloadPcSignin = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await apiRequest<GithubStatus & { source?: string }>('/api/v1/github/signin', {
        method: 'POST',
        body: { interactive: false },
        retries: 0,
        timeoutMs: 30_000,
      });
      setStatus(res);
      setNeedsDeleteScope(false);
      localStorage.removeItem(NO_AUTO_SIGNIN);
      if (res.source) setSigninNote(`Signed in again with ${res.source} on your PC. Tap Delete again.`);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const applyDeleteToken = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await apiRequest<GithubStatus>('/api/v1/github/token', {
        method: 'POST',
        body: { token: deleteToken },
        retries: 0,
      });
      setStatus(res);
      setDeleteToken('');
      setNeedsDeleteScope(false);
      localStorage.removeItem(NO_AUTO_SIGNIN);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const onCodeLoginDone = useCallback(
    (res: DeviceLoginState) => {
      if (res.user) setStatus({ connected: true, user: res.user });
      localStorage.removeItem(NO_AUTO_SIGNIN);
      setNeedsDeleteScope(false);
      setDeleteError(null);
      setSigninNote(
        res.canDeleteRepos
          ? `Signed in as @${res.user?.login}. Deleting repositories is allowed now${deleteTarget ? ': tap Delete again' : ''}.`
          : `Signed in as @${res.user?.login}.`,
      );
      void refresh();
    },
    [deleteTarget, refresh],
  );

  const openFolder = (folder: string) =>
    run(async () => {
      await selectWorkspacePath(folder);
    });

  const disconnect = () =>
    run(async () => {
      setStatus(await apiRequest<GithubStatus>('/api/v1/github/token', { method: 'DELETE', retries: 0 }));
      localStorage.setItem(NO_AUTO_SIGNIN, '1');
      setCreated(null);
      setCloned(null);
      setSigninNote(null);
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
          clone: !(pushFolder && projectPath) && cloneNew,
        },
        retries: 0,
        timeoutMs: 150_000,
      });
      setCreated(repo);
      if (repo.pushed) onPushed?.();
      loadRepos();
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
            Use the GitHub account you already sign in with on your PC. Nothing to pay and no key to copy: the sign-in
            stays on your PC and lets the Git tab and new terminals push, create and clone.
          </p>
          <button
            type="button"
            onClick={signInOnPc}
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-md text-xs text-white cursor-pointer"
            data-testid="github-signin-pc"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
            Sign in with GitHub on this PC
          </button>
          <GithubCodeLogin deleteRepos label="Sign in with a GitHub code instead" onDone={onCodeLoginDone} />
          <SetupSteps
            testId="setup-github"
            title="How GitHub sign-in works (once)"
            steps={[
              <>Tap <span className="text-zinc-200">Sign in with a GitHub code instead</span>. A code like ABCD-1234 appears.</>,
              <>Open <span className="text-zinc-200">github.com/login/device</span> on this phone or any device, enter the code and tap Authorize.</>,
              <>Done. Clone, create, push and delete repos from the Git tab. You won&apos;t be asked again.</>,
            ]}
            note="Already signed in to GitHub on the PC (GitHub Desktop, gh or Git)? Use the blue button instead: no code needed. Deleting a repo needs one extra permission; the app asks for it with another code only the first time."
          />
          {status.error && <p className="text-[11px] text-amber-300">{status.error}</p>}
          <details className="text-[11px] text-zinc-400">
            <summary className="cursor-pointer select-none">Or paste a token instead</summary>
            <div className="mt-2 space-y-2">
              <a
                href={TOKEN_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-blue-300 hover:underline"
              >
                Create a free GitHub token (repo scope) <ExternalLink className="w-3 h-3" />
              </a>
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
          </details>
        </div>
      )}

      {signinNote && (
        <p className="text-[11px] text-zinc-400" data-testid="github-signin-note">
          {signinNote}
        </p>
      )}

      {status?.connected && (
        <div className="space-y-2" data-testid="github-clone">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-medium text-zinc-300">Clone a repository to this PC</p>
            <button
              type="button"
              onClick={() => loadRepos()}
              title="Reload your repositories"
              className="p-1 rounded hover:bg-[#232731] text-zinc-400 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
            </button>
          </div>
          <div className="flex gap-2">
            <input
              value={cloneRef}
              onChange={(e) => setCloneRef(e.target.value)}
              placeholder="owner/name or GitHub URL"
              className={input}
              data-testid="github-clone-ref"
            />
            <button
              type="button"
              onClick={() => cloneRepo(cloneRef)}
              disabled={Boolean(cloning) || !cloneRef.trim()}
              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-md text-xs text-white cursor-pointer whitespace-nowrap"
              data-testid="github-clone-ref-go"
            >
              {cloning === cloneRef ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Clone'}
            </button>
          </div>
          {repos && repos.length > 0 && (
            <>
              <input
                value={repoFilter}
                onChange={(e) => setRepoFilter(e.target.value)}
                placeholder={`Search your ${repos.length} repositories`}
                className={input}
                data-testid="github-repo-filter"
              />
              <ul className="max-h-56 overflow-y-auto divide-y divide-[#252831] border border-[#252831] rounded-md" data-testid="github-repo-list">
                {filteredRepos.map((r) => (
                  <li key={r.fullName} className="flex items-center gap-2 px-2 py-1.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-mono text-zinc-200 truncate">
                        {r.fullName}
                        {r.private && <span className="ml-1 text-[9px] text-zinc-500">private</span>}
                      </p>
                      {r.description && <p className="text-[10px] text-zinc-500 truncate">{r.description}</p>}
                    </div>
                    <button
                      type="button"
                      onClick={() => cloneRepo(r.fullName)}
                      disabled={Boolean(cloning)}
                      className="inline-flex items-center gap-1 px-2 py-1 bg-[#232731] hover:bg-[#2b303b] disabled:opacity-40 rounded text-[11px] text-zinc-200 cursor-pointer"
                      data-testid={`github-clone-${r.name}`}
                    >
                      {cloning === r.fullName ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                      Clone
                    </button>
                    {r.canAdmin && (
                      <button
                        type="button"
                        onClick={() => startDelete(r.fullName)}
                        disabled={deleting}
                        title={`Delete ${r.fullName} on GitHub`}
                        aria-label={`Delete ${r.fullName}`}
                        className="p-1.5 rounded text-zinc-500 hover:text-red-300 hover:bg-red-500/10 disabled:opacity-40 cursor-pointer"
                        data-testid={`github-delete-${r.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {repos && repos.length === 0 && <p className="text-[11px] text-zinc-500">No repositories on this account yet.</p>}
          {deleteTarget && (
            <div
              className="p-2.5 rounded-md bg-red-500/5 border border-red-500/40 space-y-2"
              role="dialog"
              aria-label={`Delete ${deleteTarget}`}
              data-testid="github-delete-dialog"
            >
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-red-300">
                <AlertTriangle className="w-3.5 h-3.5" /> Delete {deleteTarget}?
              </div>
              <p className="text-[11px] text-zinc-300 leading-relaxed">
                This permanently deletes the repository on GitHub, with its issues, pull requests and settings. It
                can't be undone. A copy already cloned on your PC is kept.
              </p>
              <label className="block text-[11px] text-zinc-400">
                To confirm, type <span className="font-mono text-zinc-100 select-all">{deleteTarget}</span> below
                <input
                  value={deleteConfirm}
                  onChange={(e) => setDeleteConfirm(e.target.value)}
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className={`${input} mt-1 font-mono focus:border-red-500`}
                  data-testid="github-delete-confirm-input"
                />
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={cancelDelete}
                  className="flex-1 px-3 py-1.5 bg-[#232731] hover:bg-[#2b303b] rounded-md text-xs text-zinc-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={deleteRepo}
                  disabled={deleting || deleteConfirm.trim() !== deleteTarget}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed rounded-md text-xs text-white font-medium cursor-pointer"
                  data-testid="github-delete-confirm"
                >
                  {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  Delete this repository
                </button>
              </div>
              {deleteError && (
                <p className="text-[11px] text-red-300" data-testid="github-delete-error">
                  {deleteError}
                </p>
              )}
              {needsDeleteScope && (
                <div className="space-y-1.5" data-testid="github-delete-scope-help">
                  <GithubCodeLogin deleteRepos label="Allow deleting (enter a code on GitHub)" onDone={onCodeLoginDone} />
                  <button
                    type="button"
                    onClick={reloadPcSignin}
                    disabled={deleting}
                    className="w-full px-3 py-1.5 text-zinc-400 hover:text-zinc-200 disabled:opacity-40 rounded-md text-[11px] cursor-pointer"
                    data-testid="github-delete-reload-signin"
                  >
                    I already ran "gh auth refresh -s delete_repo" on the PC: use that sign-in
                  </button>
                  <p className="text-[10px] text-zinc-500">Or paste a token:</p>
                  <a
                    href={DELETE_TOKEN_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-blue-300 hover:underline"
                  >
                    Create a token that can delete repositories <ExternalLink className="w-3 h-3" />
                  </a>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={deleteToken}
                      onChange={(e) => setDeleteToken(e.target.value)}
                      placeholder="Paste the new token"
                      autoComplete="off"
                      className={input}
                      data-testid="github-delete-token-input"
                    />
                    <button
                      type="button"
                      onClick={applyDeleteToken}
                      disabled={deleting || deleteToken.trim().length < 20}
                      className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-md text-xs text-white cursor-pointer whitespace-nowrap"
                      data-testid="github-delete-token-use"
                    >
                      Use it
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {deletedRepo && (
            <p className="text-[11px] text-emerald-300" data-testid="github-deleted">
              Deleted {deletedRepo} on GitHub.
            </p>
          )}
          {cloned && (
            <div className="p-2 rounded-md bg-emerald-500/10 border border-emerald-500/30 space-y-1" data-testid="github-cloned">
              <p className="text-[11px] text-emerald-300">
                Cloned {cloned.fullName} to <span className="font-mono break-all">{cloned.path}</span>
              </p>
              <button
                type="button"
                onClick={() => openFolder(cloned.path)}
                className="inline-flex items-center gap-1 text-[11px] text-blue-300 hover:underline cursor-pointer"
                data-testid="github-open-cloned"
              >
                <FolderOpen className="w-3 h-3" /> Open this folder
              </button>
            </div>
          )}
        </div>
      )}

      {status?.connected && !showCreate && (
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-600/90 hover:bg-emerald-500 rounded-lg text-xs text-white font-medium cursor-pointer"
          data-testid="github-new-repo"
        >
          <Plus className="w-3.5 h-3.5" /> New repository
        </button>
      )}

      {status?.connected && showCreate && (
        <div className="space-y-2 p-2.5 rounded-lg bg-black/20 border border-white/[0.06]" data-testid="github-create-repo">
          <button
            type="button"
            onClick={() => setShowCreate(false)}
            className="w-full flex items-center justify-between text-[11px] font-medium text-zinc-300 cursor-pointer"
          >
            New repository <ChevronDown className="w-3.5 h-3.5 text-zinc-500" />
          </button>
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
          {!(pushFolder && projectPath) && (
            <label className="flex items-center gap-2 text-[11px] text-zinc-300">
              <input
                type="checkbox"
                checked={cloneNew}
                onChange={(e) => setCloneNew(e.target.checked)}
                data-testid="github-clone-new"
              />
              Clone it to this PC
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
              : created.clonedTo
                ? `Cloned to ${created.clonedTo}`
                : `Clone it from the terminal: git clone ${created.cloneUrl}`}
          </p>
          {created.clonedTo && (
            <button
              type="button"
              onClick={() => openFolder(created.clonedTo as string)}
              className="inline-flex items-center gap-1 text-[11px] text-blue-300 hover:underline cursor-pointer"
              data-testid="github-open-created"
            >
              <FolderOpen className="w-3 h-3" /> Open this folder
            </button>
          )}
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
