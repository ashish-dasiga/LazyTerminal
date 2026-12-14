import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  GitBranch,
  ArrowDown,
  ArrowUp,
  RefreshCw,
  Loader2,
  Check,
  Minus,
  ChevronRight,
  Sparkles,
  CloudOff,
  CloudUpload,
  CircleCheck,
  AlertTriangle,
  Undo2,
  Plus,
  FolderGit2,
  GitMerge,
  Github,
} from 'lucide-react';
import type { GitStatusResponse } from '../../services/contracts';
import { DiffView } from './DiffView';
import {
  gitApi,
  groupChanges,
  suggestMessage,
  baseName,
  dirName,
  dayLabel,
  type FileRow,
  type LogEntry,
  type CommitDetail,
  type BranchList,
  type DiffResult,
} from './gitApi';

type View = 'changes' | 'history' | 'branches';
type Busy = null | 'commit' | 'commit-push' | 'push' | 'pull' | 'sync' | 'fetch' | 'switch' | 'create' | 'init' | 'undo';
interface Toast {
  kind: 'ok' | 'error' | 'info';
  text: string;
  action?: { label: string; run: () => void };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const KIND_STYLE: Record<FileRow['kind'], { label: string; cls: string }> = {
  new: { label: 'New', cls: 'text-emerald-300 bg-emerald-400/10' },
  edited: { label: 'Edited', cls: 'text-amber-200 bg-amber-300/10' },
  deleted: { label: 'Deleted', cls: 'text-rose-300 bg-rose-400/10' },
  renamed: { label: 'Renamed', cls: 'text-sky-300 bg-sky-400/10' },
};

const COMMIT_STATUS: Record<string, { label: string; cls: string }> = {
  A: KIND_STYLE.new,
  M: KIND_STYLE.edited,
  D: KIND_STYLE.deleted,
  R: KIND_STYLE.renamed,
  C: KIND_STYLE.new,
  T: KIND_STYLE.edited,
};

/**
 * Source control for the folder the terminal is in: what changed, history, branches, and
 * commit / push / pull. Opened from the branch button at the top right of the terminal.
 */
export function SourceControlPanel({
  cwd,
  onClose,
  onOpenGitTab,
  onChanged,
}: {
  cwd: string;
  onClose: () => void;
  /** Opens the Git tab (GitHub sign-in lives there). */
  onOpenGitTab?: () => void;
  /** Called after anything that changes the repository, so other screens can refresh. */
  onChanged?: () => void;
}) {
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<View>('changes');
  const [busy, setBusy] = useState<Busy>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | null>(null);

  const root = status?.rootPath || cwd;

  const showToast = useCallback((t: Toast) => {
    setToast(t);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    if (t.kind !== 'error') toastTimer.current = window.setTimeout(() => setToast(null), 4500);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const s = await gitApi.status(cwd);
      setStatus(s);
      setLoadError(null);
      return s;
    } catch (e) {
      setLoadError(errText(e));
      return null;
    }
  }, [cwd]);

  // Load now, check the remote quietly once (so "behind" is true), and keep up with the terminal.
  useEffect(() => {
    let alive = true;
    refresh().then((s) => {
      if (alive && s?.isGitRepo && s.hasRemote) {
        gitApi
          .fetch(s.rootPath || cwd)
          .then(() => {
            if (alive) refresh();
          })
          .catch(() => {});
      }
    });
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 6000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [cwd, refresh]);

  const after = useCallback(async () => {
    await refresh();
    onChanged?.();
  }, [refresh, onChanged]);

  const authHelp = useCallback(
    (message: string): Toast => ({
      kind: 'error',
      text: message,
      ...(/sign-in|Connect GitHub|not linked to GitHub/i.test(message) && onOpenGitTab ? { action: { label: 'Open Git tab', run: onOpenGitTab } } : {}),
    }),
    [onOpenGitTab],
  );

  const push = useCallback(async () => {
    setBusy('push');
    try {
      const r = await gitApi.push(root);
      showToast({ kind: 'ok', text: r.published ? `Published ${status?.branch} to GitHub.` : 'Pushed.' });
    } catch (e) {
      showToast(authHelp(errText(e)));
    } finally {
      setBusy(null);
      await after();
    }
  }, [root, status?.branch, showToast, authHelp, after]);

  const pull = useCallback(async () => {
    setBusy('pull');
    try {
      const r = await gitApi.pull(root);
      showToast({ kind: 'ok', text: /Already up to date/i.test(r.output) ? 'Already up to date.' : 'Pulled the latest commits.' });
    } catch (e) {
      showToast(authHelp(errText(e)));
    } finally {
      setBusy(null);
      await after();
    }
  }, [root, showToast, authHelp, after]);

  /** Sync = pull what's new (if the branch is on the remote), then push what's yours. */
  const sync = useCallback(async () => {
    setBusy('sync');
    try {
      const r = await syncBranch(root, Boolean(status?.upstream));
      showToast({ kind: 'ok', text: r });
    } catch (e) {
      showToast(authHelp(errText(e)));
    } finally {
      setBusy(null);
      await after();
    }
  }, [root, status?.upstream, showToast, authHelp, after]);

  const startGit = useCallback(async () => {
    setBusy('init');
    try {
      await gitApi.init(cwd);
      showToast({ kind: 'ok', text: 'Git is now tracking this folder. Make your first commit below.' });
    } catch (e) {
      showToast({ kind: 'error', text: errText(e) });
    } finally {
      setBusy(null);
      await after();
    }
  }, [cwd, showToast, after]);

  const rows = useMemo(() => groupChanges(status?.changedFiles || []), [status?.changedFiles]);

  return (
    <div className="absolute inset-0 z-[60] flex flex-col bg-[#0f1115] font-sans select-none animate-in slide-in-from-right-4 fade-in duration-150" data-testid="scm-panel">
      {/* Header: where you are */}
      <header className="shrink-0 flex items-center gap-2 px-3 h-14 border-b border-white/[0.06]">
        <button
          type="button"
          onClick={onClose}
          className="h-9 w-9 -ml-1 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
          aria-label="Close source control"
          data-testid="scm-close"
        >
          <X className="w-4 h-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-semibold text-zinc-100 truncate leading-tight" data-testid="scm-repo-name">
            {status?.isGitRepo === false ? baseName(cwd) : baseName(root)}
          </div>
          <div className="text-[10.5px] text-zinc-500 truncate font-mono leading-tight">{root}</div>
        </div>
        {status?.isGitRepo && (
          <button
            type="button"
            onClick={() => setView('branches')}
            className="flex items-center gap-1.5 h-8 pl-2.5 pr-3 rounded-full bg-violet-400/10 text-violet-200 hover:bg-violet-400/15 text-xs font-medium max-w-[150px] cursor-pointer"
            title="Branches"
            data-testid="scm-branch-chip"
          >
            <GitBranch className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{status.branch}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => refresh()}
          className="h-9 w-9 rounded-full flex items-center justify-center text-zinc-500 hover:text-white hover:bg-white/[0.06] cursor-pointer"
          aria-label="Refresh"
          title="Refresh"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </header>

      {loadError && !status ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-8 gap-3">
          <AlertTriangle className="w-6 h-6 text-amber-300" />
          <p className="text-sm text-zinc-300">Couldn't read this folder's Git state.</p>
          <p className="text-xs text-zinc-500">{loadError}</p>
          <button type="button" onClick={() => refresh()} className="mt-1 h-9 px-4 rounded-full bg-white/10 text-sm text-zinc-100 cursor-pointer">
            Try again
          </button>
        </div>
      ) : !status ? (
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="w-5 h-5 text-zinc-500 animate-spin" />
        </div>
      ) : status.isGitRepo === false ? (
        <NotARepo cwd={cwd} busy={busy === 'init'} onStart={startGit} onOpenGitTab={onOpenGitTab} />
      ) : (
        <>
          <SyncStrip status={status} busy={busy} onPush={push} onPull={pull} onSync={sync} />

          {/* View switcher */}
          <div className="shrink-0 px-3 pt-2.5 pb-2">
            <div className="grid grid-cols-3 p-1 rounded-xl bg-white/[0.04]" role="tablist">
              {(
                [
                  ['changes', 'Changes', rows.length],
                  ['history', 'History', null],
                  ['branches', 'Branches', null],
                ] as Array<[View, string, number | null]>
              ).map(([id, label, count]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={view === id}
                  onClick={() => setView(id)}
                  data-testid={`scm-tab-${id}`}
                  className={`h-8 rounded-lg text-[12.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    view === id ? 'bg-[#23262f] text-white shadow-sm' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                  {count ? (
                    <span className={`min-w-[18px] h-[18px] px-1 rounded-full text-[10.5px] leading-[18px] ${view === id ? 'bg-amber-300 text-black' : 'bg-white/10 text-zinc-300'}`}>
                      {count}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
            {view === 'changes' && (
              <ChangesView
                root={root}
                status={status}
                rows={rows}
                busy={busy}
                setBusy={setBusy}
                showToast={showToast}
                authHelp={authHelp}
                after={after}
                onShowHistory={() => setView('history')}
              />
            )}
            {view === 'history' && <HistoryView root={root} status={status} showToast={showToast} after={after} />}
            {view === 'branches' && (
              <BranchesView root={root} status={status} busy={busy} setBusy={setBusy} showToast={showToast} after={after} />
            )}
          </div>
        </>
      )}

      {toast && (
        <div className="absolute left-3 right-3 bottom-3 z-10 animate-in slide-in-from-bottom-2 fade-in duration-150">
          <div
            data-testid="scm-toast"
            data-kind={toast.kind}
            className={`rounded-2xl px-3.5 py-3 text-[12.5px] leading-snug shadow-2xl border flex items-start gap-2.5 ${
              toast.kind === 'error'
                ? 'bg-[#2a1719] border-rose-400/25 text-rose-100'
                : toast.kind === 'ok'
                  ? 'bg-[#13241d] border-emerald-400/25 text-emerald-100'
                  : 'bg-[#1b1e26] border-white/10 text-zinc-100'
            }`}
          >
            {toast.kind === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-px text-rose-300" />
            ) : (
              <CircleCheck className="w-4 h-4 shrink-0 mt-px text-emerald-300" />
            )}
            <div className="flex-1 min-w-0 break-words">
              {toast.text}
              {toast.action && (
                <button
                  type="button"
                  onClick={() => {
                    toast.action!.run();
                    setToast(null);
                  }}
                  className="block mt-1.5 text-[12px] font-semibold underline underline-offset-2 cursor-pointer"
                >
                  {toast.action.label}
                </button>
              )}
            </div>
            <button type="button" onClick={() => setToast(null)} className="text-current/60 hover:opacity-100 opacity-60 cursor-pointer" aria-label="Dismiss">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Pull (when the branch has a remote copy), then push if anything is left to send. Returns a summary. */
async function syncBranch(root: string, hasUpstream: boolean): Promise<string> {
  let pulled = false;
  if (hasUpstream) {
    const before = await gitApi.status(root);
    const p = await gitApi.pull(root);
    pulled = before.behind > 0 || !/Already up to date/i.test(p.output);
  }
  const s = await gitApi.status(root);
  if (s.upstream && s.ahead === 0) return pulled ? 'Synced: pulled the latest commits.' : 'Already in sync. Nothing new on either side.';
  const r = await gitApi.push(root);
  if (r.published) return `Synced: published ${s.branch}.`;
  return pulled ? `Synced: pulled the latest and pushed ${s.ahead} commit${s.ahead === 1 ? '' : 's'}.` : `Synced: pushed ${s.ahead} commit${s.ahead === 1 ? '' : 's'}.`;
}

// ---------------------------------------------------------------------------
// Sync strip: one sentence about this branch and the remote, with Pull and Push.
// ---------------------------------------------------------------------------

function SyncStrip({
  status,
  busy,
  onPush,
  onPull,
  onSync,
}: {
  status: GitStatusResponse;
  busy: Busy;
  onPush: () => void;
  onPull: () => void;
  onSync: () => void;
}) {
  const { ahead, behind, upstream, hasRemote } = status;
  const noUpstream = hasRemote && !upstream;
  let icon = <CircleCheck className="w-4 h-4 text-emerald-300" />;
  let text: React.ReactNode = (
    <>
      Up to date with <span className="font-mono text-zinc-300">{upstream}</span>
    </>
  );
  if (!hasRemote) {
    icon = <CloudOff className="w-4 h-4 text-zinc-500" />;
    text = 'Only on this PC. Not linked to GitHub yet.';
  } else if (noUpstream) {
    icon = <CloudUpload className="w-4 h-4 text-sky-300" />;
    text = 'This branch is not on GitHub yet. Push to publish it.';
  } else if (ahead && behind) {
    icon = <GitMerge className="w-4 h-4 text-amber-300" />;
    text = `${behind} to pull and ${ahead} to push. Sync does both.`;
  } else if (ahead) {
    icon = <ArrowUp className="w-4 h-4 text-sky-300" />;
    text = `${ahead} commit${ahead === 1 ? '' : 's'} ready to push`;
  } else if (behind) {
    icon = <ArrowDown className="w-4 h-4 text-amber-300" />;
    text = `${behind} new commit${behind === 1 ? '' : 's'} to pull`;
  }
  const pullHot = behind > 0;
  const pushHot = !pullHot && (ahead > 0 || Boolean(noUpstream));
  const btn = (hot: boolean) =>
    `h-8 px-3 rounded-full text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-default transition-colors ${
      hot ? 'bg-zinc-100 text-black hover:bg-white' : 'bg-white/[0.06] text-zinc-200 hover:bg-white/[0.1]'
    }`;

  return (
    <div className="shrink-0 mx-3 mt-3 rounded-2xl bg-[#171a21] border border-white/[0.06] p-2.5 pl-3 flex items-center gap-2.5" data-testid="scm-sync">
      <span className="shrink-0">{icon}</span>
      <p className="flex-1 min-w-0 text-[12px] text-zinc-400 leading-snug" data-testid="scm-sync-text">
        {text}
      </p>
      {hasRemote ? (
        <div className="flex items-center gap-1.5 shrink-0">
          {upstream && (
            <button
              type="button"
              onClick={onSync}
              disabled={busy !== null}
              className={ahead && behind ? btn(true) : btn(false)}
              title="Sync: pull new commits, then push yours"
              aria-label="Sync changes"
              data-testid="scm-sync-btn"
            >
              {busy === 'sync' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              {ahead && behind ? 'Sync' : null}
            </button>
          )}
          {!(ahead && behind) && (
            <>
              <button type="button" onClick={onPull} disabled={busy !== null || Boolean(noUpstream)} className={btn(pullHot)} data-testid="scm-pull">
                {busy === 'pull' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowDown className="w-3.5 h-3.5" />}
                Pull{behind ? ` ${behind}` : ''}
              </button>
              <button type="button" onClick={onPush} disabled={busy !== null} className={btn(pushHot)} data-testid="scm-push">
                {busy === 'push' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUp className="w-3.5 h-3.5" />}
                {noUpstream ? 'Publish' : `Push${ahead ? ` ${ahead}` : ''}`}
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Changes: pick files, write a message, commit (and push).
// ---------------------------------------------------------------------------

function ChangesView({
  root,
  status,
  rows,
  busy,
  setBusy,
  showToast,
  authHelp,
  after,
  onShowHistory,
}: {
  root: string;
  status: GitStatusResponse;
  rows: FileRow[];
  busy: Busy;
  setBusy: (b: Busy) => void;
  showToast: (t: Toast) => void;
  authHelp: (m: string) => Toast;
  after: () => Promise<void>;
  onShowHistory: () => void;
}) {
  const [message, setMessage] = useState(() => sessionStorage.getItem(`lt.scm.msg.${root}`) || '');
  const [open, setOpen] = useState<string | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());

  useEffect(() => {
    sessionStorage.setItem(`lt.scm.msg.${root}`, message);
  }, [message, root]);

  const pickedRows = rows.filter((r) => r.picked !== 'none');
  const target = pickedRows.length ? pickedRows : rows;
  const suggestion = suggestMessage(target);
  const allPicked = rows.length > 0 && rows.every((r) => r.picked === 'all');

  // Git allows one change to the index at a time (index.lock), so quick taps run one after another.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const toggle = (r: FileRow) => {
    setPending((p) => new Set(p).add(r.path));
    const job = async () => {
      try {
        const files = r.oldPath && r.kind === 'renamed' ? [r.oldPath, r.path] : [r.path];
        if (r.picked === 'all') await gitApi.unstage(root, files);
        else await gitApi.stage(root, files);
      } catch (e) {
        showToast({ kind: 'error', text: errText(e) });
      } finally {
        await after();
        setPending((p) => {
          const n = new Set(p);
          n.delete(r.path);
          return n;
        });
      }
    };
    queue.current = queue.current.then(job, job);
    return queue.current;
  };

  const toggleAll = async () => {
    setPending(new Set(rows.map((r) => r.path)));
    await queue.current;
    try {
      if (allPicked) await gitApi.unstage(root, []);
      else await gitApi.stage(root, []);
    } catch (e) {
      showToast({ kind: 'error', text: errText(e) });
    } finally {
      await after();
      setPending(new Set());
    }
  };

  const commit = async (andPush: boolean) => {
    const text = message.trim() || suggestion;
    if (!text) return;
    setBusy(andPush ? 'commit-push' : 'commit');
    await queue.current; // let any file picks finish first
    try {
      // Nothing picked: commit everything that changed.
      // Check the PC's state (not this screen's) so a pick made a moment ago counts.
      const fresh = await gitApi.status(root);
      if (!(fresh.changedFiles || []).some((f) => f.staged)) await gitApi.stage(root, []);
      const r = await gitApi.commit(root, text);
      setMessage('');
      if (andPush) {
        try {
          // Pull first when the branch is on the remote, so a teammate's new commit never blocks the push.
          const summary = await syncBranch(root, Boolean(status.upstream));
          showToast({ kind: 'ok', text: `Committed ${r.commitHash}. ${summary}` });
        } catch (e) {
          showToast(authHelp(`Committed ${r.commitHash}, but the push failed: ${errText(e)}`));
        }
      } else {
        showToast({
          kind: 'ok',
          text: r.identityNote ? `Committed ${r.commitHash}. ${r.identityNote}` : `Committed ${r.commitHash}.`,
          action: { label: 'See it in History', run: onShowHistory },
        });
      }
    } catch (e) {
      showToast({ kind: 'error', text: errText(e) });
    } finally {
      setBusy(null);
      await after();
    }
  };

  if (rows.length === 0) {
    return (
      <div className="px-6 pt-16 pb-10 flex flex-col items-center text-center" data-testid="scm-clean">
        <div className="w-12 h-12 rounded-2xl bg-emerald-400/10 flex items-center justify-center">
          <Check className="w-6 h-6 text-emerald-300" />
        </div>
        <p className="mt-4 text-[14px] font-medium text-zinc-200">Nothing to commit</p>
        <p className="mt-1 text-[12px] text-zinc-500 max-w-[260px]">
          Every change in this folder is saved in history. Edit a file and it shows up here.
        </p>
        <button type="button" onClick={onShowHistory} className="mt-4 text-[12px] text-violet-300 hover:text-violet-200 cursor-pointer">
          Look at history
        </button>
      </div>
    );
  }

  const committing = busy === 'commit' || busy === 'commit-push';
  return (
    <div className="px-3 pb-24">
      {/* Composer */}
      <div className="rounded-2xl bg-[#171a21] border border-white/[0.06] overflow-hidden focus-within:border-violet-400/40 transition-colors">
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={2}
          placeholder="What did you change?"
          className="w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-[13.5px] text-zinc-100 placeholder:text-zinc-500 outline-none select-text"
          data-testid="scm-message"
          aria-label="Commit message"
        />
        {!message.trim() && suggestion && (
          <button
            type="button"
            onClick={() => setMessage(suggestion)}
            className="mx-3 mb-1 inline-flex max-w-[calc(100%-24px)] items-center gap-1.5 h-7 px-2.5 rounded-full bg-violet-400/10 text-violet-200 text-[11.5px] cursor-pointer hover:bg-violet-400/15"
            data-testid="scm-suggestion"
            title="Use this message (it is also used if you leave the box empty)"
          >
            <Sparkles className="w-3 h-3 shrink-0" />
            <span className="truncate">{suggestion}</span>
          </button>
        )}
        <div className="flex items-center gap-2 px-3 py-2.5 border-t border-white/[0.05] mt-1">
          <span className="flex-1 min-w-0 text-[11px] text-zinc-500 leading-tight" data-testid="scm-commit-scope">
            {pickedRows.length === 0
              ? `Commits all ${rows.length} file${rows.length === 1 ? '' : 's'}`
              : `Commits ${pickedRows.length} of ${rows.length} file${rows.length === 1 ? '' : 's'}`}
          </span>
          <button
            type="button"
            onClick={() => commit(false)}
            disabled={busy !== null}
            className="h-9 px-3.5 rounded-full bg-white/[0.07] hover:bg-white/[0.11] text-[12.5px] font-semibold text-zinc-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            data-testid="scm-commit"
          >
            {busy === 'commit' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            Commit
          </button>
          {status.hasRemote && (
            <button
              type="button"
              onClick={() => commit(true)}
              disabled={busy !== null}
              className="h-9 px-3.5 rounded-full bg-violet-300 hover:bg-violet-200 text-[12.5px] font-semibold text-black flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              data-testid="scm-commit-push"
            >
              {busy === 'commit-push' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUp className="w-3.5 h-3.5" />}
              Commit &amp; push
            </button>
          )}
        </div>
      </div>

      {/* Files */}
      <div className="mt-4 mb-1.5 flex items-center justify-between px-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
          Changed files
        </span>
        <button type="button" onClick={toggleAll} disabled={committing} className="text-[11.5px] text-zinc-400 hover:text-zinc-200 cursor-pointer" data-testid="scm-pick-all">
          {allPicked ? 'Unpick all' : 'Pick all'}
        </button>
      </div>
      <p className="px-1 mb-2 text-[11px] text-zinc-600 leading-snug">Tick files to commit only those. Tap a name to see what changed.</p>
      <ul className="rounded-2xl bg-[#14161c] border border-white/[0.05] divide-y divide-white/[0.04] overflow-hidden">
        {rows.map((r) => (
          <li key={r.path} data-testid="scm-file" data-path={r.path}>
            <div className="flex items-center gap-2.5 pl-2 pr-3 min-h-[46px]">
              <button
                type="button"
                onClick={() => toggle(r)}
                disabled={pending.has(r.path) || committing}
                className="h-9 w-9 shrink-0 flex items-center justify-center cursor-pointer"
                aria-label={r.picked === 'all' ? `Unpick ${r.path}` : `Pick ${r.path}`}
                data-testid="scm-file-pick"
                aria-pressed={r.picked === 'all'}
              >
                <span
                  className={`h-[18px] w-[18px] rounded-md border flex items-center justify-center transition-colors ${
                    r.picked === 'none' ? 'border-zinc-600' : 'bg-violet-300 border-violet-300 text-black'
                  }`}
                >
                  {pending.has(r.path) ? (
                    <Loader2 className="w-3 h-3 animate-spin text-zinc-400" />
                  ) : r.picked === 'all' ? (
                    <Check className="w-3 h-3" strokeWidth={3} />
                  ) : r.picked === 'some' ? (
                    <Minus className="w-3 h-3" strokeWidth={3} />
                  ) : null}
                </span>
              </button>
              <button type="button" onClick={() => setOpen(open === r.path ? null : r.path)} className="flex-1 min-w-0 text-left py-2 cursor-pointer" data-testid="scm-file-open">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[13px] text-zinc-100 truncate">{baseName(r.path)}</span>
                  <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-px rounded ${KIND_STYLE[r.kind].cls}`}>{KIND_STYLE[r.kind].label}</span>
                  {r.picked === 'some' && <span className="shrink-0 text-[10px] text-zinc-500">part picked</span>}
                </div>
                <div className="text-[10.5px] text-zinc-500 truncate font-mono">
                  {r.kind === 'renamed' && r.oldPath ? `from ${r.oldPath}` : dirName(r.path) || 'top folder'}
                </div>
              </button>
              <ChevronRight className={`w-3.5 h-3.5 text-zinc-600 shrink-0 transition-transform ${open === r.path ? 'rotate-90' : ''}`} />
            </div>
            {open === r.path && <WorkingDiff root={root} row={r} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function WorkingDiff({ root, row }: { root: string; row: FileRow }) {
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (row.untracked) {
          const d = await gitApi.fileDiff(root, row.path, { untracked: true });
          if (alive) setDiff(d);
          return;
        }
        // Show everything that differs from the last commit: picked and unpicked edits together.
        const [staged, unstaged] = await Promise.all([
          row.picked !== 'none' ? gitApi.fileDiff(root, row.path, { staged: true }) : Promise.resolve({ diff: '' } as DiffResult),
          row.picked !== 'all' ? gitApi.fileDiff(root, row.path, {}) : Promise.resolve({ diff: '' } as DiffResult),
        ]);
        if (alive) setDiff({ diff: `${staged.diff}\n${unstaged.diff}`, binary: staged.binary || unstaged.binary });
      } catch (e) {
        if (alive) setError(errText(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [root, row.path, row.picked, row.untracked]);
  return (
    <div className="bg-black/30 border-t border-white/[0.04]">
      {error ? (
        <p className="px-3 py-2.5 text-[11px] text-rose-300">{error}</p>
      ) : !diff ? (
        <div className="px-3 py-3">
          <Loader2 className="w-3.5 h-3.5 text-zinc-500 animate-spin" />
        </div>
      ) : row.kind === 'deleted' && !diff.diff.trim() ? (
        <p className="px-3 py-2.5 text-[11px] text-zinc-500">This file is deleted.</p>
      ) : (
        <DiffView diff={diff.diff} binary={diff.binary} truncated={diff.truncated} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// History: a timeline by day. Tap a commit to see its files and changes.
// ---------------------------------------------------------------------------

function refChip(ref: string, current: string) {
  const isHead = ref.startsWith('HEAD -> ');
  const name = isHead ? ref.slice('HEAD -> '.length) : ref;
  if (name.startsWith('tag: ')) return { text: name.slice(5), cls: 'bg-amber-300/10 text-amber-200' };
  if (name === 'HEAD') return { text: 'HEAD', cls: 'bg-white/10 text-zinc-300' };
  if (name.includes('/')) return { text: name, cls: 'bg-white/[0.06] text-zinc-400' };
  return { text: name, cls: name === current ? 'bg-violet-400/15 text-violet-200' : 'bg-violet-400/[0.07] text-violet-300/80' };
}

function HistoryView({
  root,
  status,
  showToast,
  after,
}: {
  root: string;
  status: GitStatusResponse;
  showToast: (t: Toast) => void;
  after: () => Promise<void>;
}) {
  const [commits, setCommits] = useState<LogEntry[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [undoing, setUndoing] = useState(false);

  const head = status.lastCommit?.hash;
  const load = useCallback(async () => {
    try {
      const r = await gitApi.log(root, 0, 40);
      setCommits(r.commits);
      setHasMore(r.hasMore);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [root]);

  // Reload when a commit, pull or branch switch moves HEAD.
  useEffect(() => {
    load();
  }, [load, head, status.branch, status.ahead, status.behind]);

  const more = async () => {
    if (!commits) return;
    setLoadingMore(true);
    try {
      const r = await gitApi.log(root, commits.length, 40);
      setCommits([...commits, ...r.commits]);
      setHasMore(r.hasMore);
    } catch (e) {
      showToast({ kind: 'error', text: errText(e) });
    } finally {
      setLoadingMore(false);
    }
  };

  const undo = async (c: LogEntry) => {
    setUndoing(true);
    try {
      await gitApi.undoCommit(root, c.hash);
      showToast({ kind: 'ok', text: `Undid "${c.subject}". Its changes are back in Changes, ready to commit again.` });
      setConfirmUndo(false);
      setOpen(null);
    } catch (e) {
      showToast({ kind: 'error', text: errText(e) });
    } finally {
      setUndoing(false);
      await after();
    }
  };

  if (error) return <p className="px-4 py-6 text-[12px] text-rose-300">{error}</p>;
  if (!commits)
    return (
      <div className="py-12 flex justify-center">
        <Loader2 className="w-5 h-5 text-zinc-500 animate-spin" />
      </div>
    );
  if (commits.length === 0)
    return (
      <div className="px-6 pt-16 text-center">
        <p className="text-[14px] font-medium text-zinc-200">No commits yet</p>
        <p className="mt-1 text-[12px] text-zinc-500">Your first commit will start the timeline.</p>
      </div>
    );

  let lastDay = '';
  return (
    <div className="px-3 pb-24" data-testid="scm-history">
      {commits.map((c, i) => {
        const day = dayLabel(c.date);
        const showDay = day !== lastDay;
        lastDay = day;
        const isOpen = open === c.hash;
        const isMerge = c.parents.length > 1;
        const isLatest = i === 0;
        const nextSameDay = i + 1 < commits.length && dayLabel(commits[i + 1].date) === day;
        return (
          <React.Fragment key={c.hash}>
            {showDay && <div className="pt-3 pb-1.5 pl-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">{day}</div>}
            <div className="flex gap-3" data-testid="scm-commit-row" data-hash={c.hash}>
              {/* Rail */}
              <div className="relative w-4 shrink-0 flex justify-center">
                <span className={`absolute top-0 bottom-0 w-px ${nextSameDay || isOpen ? 'bg-white/[0.08]' : 'bg-transparent'}`} />
                <span
                  className={`relative mt-[15px] h-[11px] w-[11px] rounded-full border-2 ${
                    c.unpushed ? 'border-sky-300 bg-[#0f1115]' : isMerge ? 'border-zinc-500 bg-zinc-500/40' : 'border-violet-300 bg-violet-300'
                  }`}
                />
              </div>
              <div className="flex-1 min-w-0 pb-1">
                <button type="button" onClick={() => setOpen(isOpen ? null : c.hash)} className="w-full text-left py-2 cursor-pointer" data-testid="scm-commit-open">
                  <div className="text-[13px] text-zinc-100 leading-snug line-clamp-2">{c.subject || '(no message)'}</div>
                  <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[11px] text-zinc-500">
                    <span className="truncate max-w-[120px]">{c.author}</span>
                    <span>·</span>
                    <span>{c.relative}</span>
                    <span className="font-mono text-zinc-600">{c.shortHash}</span>
                    {c.unpushed && <span className="px-1.5 py-px rounded bg-sky-400/10 text-sky-300 text-[10px] font-medium">not pushed</span>}
                    {c.refs.map((r) => {
                      const chip = refChip(r, status.branch);
                      return (
                        <span key={r} className={`px-1.5 py-px rounded text-[10px] font-medium font-mono truncate max-w-[140px] ${chip.cls}`}>
                          {chip.text}
                        </span>
                      );
                    })}
                  </div>
                </button>
                {isOpen && (
                  <CommitDetailCard root={root} hash={c.hash}>
                    {isLatest && c.unpushed !== false && c.parents.length <= 1 && (
                      confirmUndo ? (
                        <div className="mt-3 rounded-xl bg-white/[0.04] p-2.5 text-[11.5px] text-zinc-300">
                          Take this commit back? Your files stay as they are and the changes return to Changes.
                          <div className="mt-2 flex gap-2">
                            <button type="button" onClick={() => undo(c)} disabled={undoing} className="h-8 px-3 rounded-full bg-zinc-100 text-black text-[12px] font-semibold cursor-pointer flex items-center gap-1.5" data-testid="scm-undo-confirm">
                              {undoing && <Loader2 className="w-3 h-3 animate-spin" />} Undo commit
                            </button>
                            <button type="button" onClick={() => setConfirmUndo(false)} className="h-8 px-3 rounded-full text-zinc-400 text-[12px] cursor-pointer">
                              Keep it
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" onClick={() => setConfirmUndo(true)} className="mt-3 inline-flex items-center gap-1.5 text-[12px] text-zinc-400 hover:text-zinc-100 cursor-pointer" data-testid="scm-undo">
                          <Undo2 className="w-3.5 h-3.5" /> Undo this commit
                        </button>
                      )
                    )}
                  </CommitDetailCard>
                )}
              </div>
            </div>
          </React.Fragment>
        );
      })}
      {hasMore && (
        <button type="button" onClick={more} disabled={loadingMore} className="mt-3 ml-7 h-8 px-3.5 rounded-full bg-white/[0.06] text-[12px] text-zinc-300 cursor-pointer flex items-center gap-1.5">
          {loadingMore && <Loader2 className="w-3 h-3 animate-spin" />} Show older commits
        </button>
      )}
    </div>
  );
}

function CommitDetailCard({ root, hash, children }: { root: string; hash: string; children?: React.ReactNode }) {
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<Record<string, DiffResult | string>>({});

  useEffect(() => {
    gitApi.commitDetail(root, hash).then(setDetail, (e) => setError(errText(e)));
  }, [root, hash]);

  const openDiff = async (file: CommitDetail['files'][number]) => {
    if (openFile === file.path) {
      setOpenFile(null);
      return;
    }
    setOpenFile(file.path);
    if (diffs[file.path]) return;
    try {
      const d = await gitApi.commitDiff(root, hash, file.path, file.oldPath);
      setDiffs((m) => ({ ...m, [file.path]: d }));
    } catch (e) {
      setDiffs((m) => ({ ...m, [file.path]: errText(e) }));
    }
  };

  if (error) return <p className="text-[11px] text-rose-300 pb-2">{error}</p>;
  if (!detail) return <Loader2 className="w-3.5 h-3.5 text-zinc-500 animate-spin mb-2" />;
  const body = detail.message.split('\n').slice(1).join('\n').trim();
  const totalAdd = detail.files.reduce((n, f) => n + (f.added || 0), 0);
  const totalDel = detail.files.reduce((n, f) => n + (f.removed || 0), 0);
  return (
    <div className="mb-2 rounded-2xl bg-[#14161c] border border-white/[0.05] p-3" data-testid="scm-commit-detail">
      {body && <p className="text-[12px] text-zinc-300 whitespace-pre-wrap leading-relaxed mb-2.5 select-text">{body}</p>}
      <div className="flex items-center gap-2 text-[11px] text-zinc-500 mb-2">
        <span>
          {detail.files.length} file{detail.files.length === 1 ? '' : 's'}
        </span>
        <span className="text-emerald-400">+{totalAdd}</span>
        <span className="text-rose-400">−{totalDel}</span>
        <span className="ml-auto font-mono text-zinc-600 select-text">{detail.shortHash}</span>
      </div>
      <ul className="-mx-3 divide-y divide-white/[0.04] border-t border-white/[0.04]">
        {detail.files.map((f) => {
          const st = COMMIT_STATUS[f.status] || KIND_STYLE.edited;
          const d = diffs[f.path];
          return (
            <li key={f.path}>
              <button type="button" onClick={() => openDiff(f)} className="w-full flex items-center gap-2 px-3 py-2 text-left cursor-pointer" data-testid="scm-commit-file">
                <span className={`shrink-0 text-[9.5px] font-semibold w-[52px] text-center py-px rounded ${st.cls}`}>{st.label}</span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[12.5px] text-zinc-200 truncate">{baseName(f.path)}</span>
                  {dirName(f.path) && <span className="block text-[10.5px] text-zinc-600 truncate font-mono">{dirName(f.path)}</span>}
                </span>
                {f.added === null ? (
                  <span className="text-[10.5px] text-zinc-600">binary</span>
                ) : (
                  <span className="shrink-0 text-[10.5px] font-mono">
                    <span className="text-emerald-400">+{f.added}</span> <span className="text-rose-400">−{f.removed}</span>
                  </span>
                )}
              </button>
              {openFile === f.path && (
                <div className="bg-black/30 border-t border-white/[0.04]">
                  {!d ? (
                    <div className="px-3 py-3">
                      <Loader2 className="w-3.5 h-3.5 text-zinc-500 animate-spin" />
                    </div>
                  ) : typeof d === 'string' ? (
                    <p className="px-3 py-2.5 text-[11px] text-rose-300">{d}</p>
                  ) : (
                    <DiffView diff={d.diff} binary={d.binary} />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Branches: where you are, switch, start a new one, get one from the remote.
// ---------------------------------------------------------------------------

function BranchesView({
  root,
  status,
  busy,
  setBusy,
  showToast,
  after,
}: {
  root: string;
  status: GitStatusResponse;
  busy: Busy;
  setBusy: (b: Busy) => void;
  showToast: (t: Toast) => void;
  after: () => Promise<void>;
}) {
  const [list, setList] = useState<BranchList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [switching, setSwitching] = useState<string | null>(null);

  const load = useCallback(() => {
    gitApi.branches(root).then(
      (l) => {
        setList(l);
        setError(null);
      },
      (e) => setError(errText(e)),
    );
  }, [root]);

  useEffect(() => {
    load();
  }, [load, status.branch, status.ahead, status.behind]);

  const switchTo = async (branch: string, label = branch) => {
    setBusy('switch');
    setSwitching(branch);
    try {
      await gitApi.checkout(root, branch);
      showToast({ kind: 'ok', text: `Switched to ${label}.` });
    } catch (e) {
      showToast({ kind: 'error', text: errText(e) });
    } finally {
      setBusy(null);
      setSwitching(null);
      await after();
      load();
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim().replace(/\s+/g, '-');
    if (!clean) return;
    setBusy('create');
    try {
      await gitApi.checkout(root, clean, true);
      setName('');
      showToast({ kind: 'ok', text: `Started ${clean} from ${status.branch}. You're on it now.` });
    } catch (err) {
      showToast({ kind: 'error', text: errText(err) });
    } finally {
      setBusy(null);
      await after();
      load();
    }
  };

  const dirty = (status.changedFiles?.length || 0) > 0;

  return (
    <div className="px-3 pb-24" data-testid="scm-branches">
      <form onSubmit={create} className="rounded-2xl bg-[#171a21] border border-white/[0.06] p-1.5 pl-3.5 flex items-center gap-2 focus-within:border-violet-400/40">
        <Plus className="w-4 h-4 text-zinc-500 shrink-0" />
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={`New branch from ${status.branch}`}
          className="flex-1 min-w-0 bg-transparent text-[13px] text-zinc-100 placeholder:text-zinc-500 outline-none select-text"
          data-testid="scm-new-branch"
          aria-label="New branch name"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <button
          type="submit"
          disabled={!name.trim() || busy !== null}
          className="h-8 px-3.5 rounded-full bg-violet-300 text-black text-[12px] font-semibold cursor-pointer disabled:opacity-30 flex items-center gap-1.5"
          data-testid="scm-create-branch"
        >
          {busy === 'create' && <Loader2 className="w-3 h-3 animate-spin" />} Create
        </button>
      </form>
      {dirty && (
        <p className="mt-2 px-1 text-[11px] text-zinc-500 leading-snug">
          You have uncommitted changes. They come with you when you switch, unless the other branch changed the same files.
        </p>
      )}

      {error && <p className="mt-4 text-[12px] text-rose-300">{error}</p>}
      {!list && !error && (
        <div className="py-10 flex justify-center">
          <Loader2 className="w-5 h-5 text-zinc-500 animate-spin" />
        </div>
      )}
      {list && (
        <>
          <div className="mt-4 mb-1.5 pl-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">On this PC</div>
          <ul className="rounded-2xl bg-[#14161c] border border-white/[0.05] divide-y divide-white/[0.04] overflow-hidden">
            {list.local.length === 0 && <li className="px-3.5 py-3 text-[12px] text-zinc-500">No branches yet. Make the first commit to start {status.branch}.</li>}
            {list.local.map((b) => (
              <li key={b.name} className="flex items-center gap-3 px-3.5 py-2.5" data-testid="scm-branch" data-branch={b.name}>
                <GitBranch className={`w-4 h-4 shrink-0 ${b.current ? 'text-violet-300' : 'text-zinc-600'}`} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`text-[13px] truncate ${b.current ? 'text-white font-semibold' : 'text-zinc-200'}`}>{b.name}</span>
                    {b.ahead > 0 && <span className="shrink-0 text-[10px] font-mono text-sky-300">↑{b.ahead}</span>}
                    {b.behind > 0 && <span className="shrink-0 text-[10px] font-mono text-amber-300">↓{b.behind}</span>}
                    {status.hasRemote && !b.upstream && <span className="shrink-0 text-[10px] text-zinc-500">only here</span>}
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    {b.subject} · {b.relative}
                  </div>
                </div>
                {b.current ? (
                  <span className="shrink-0 text-[11px] text-violet-300 font-medium flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" /> You're here
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => switchTo(b.name)}
                    disabled={busy !== null}
                    className="shrink-0 h-8 px-3 rounded-full bg-white/[0.06] hover:bg-white/[0.1] text-[12px] text-zinc-100 cursor-pointer disabled:opacity-40 flex items-center gap-1.5"
                    data-testid="scm-switch"
                  >
                    {switching === b.name && <Loader2 className="w-3 h-3 animate-spin" />} Switch
                  </button>
                )}
              </li>
            ))}
          </ul>

          {list.remote.length > 0 && (
            <>
              <div className="mt-4 mb-1.5 pl-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                <Github className="w-3 h-3" /> Only on the remote
              </div>
              <ul className="rounded-2xl bg-[#14161c] border border-white/[0.05] divide-y divide-white/[0.04] overflow-hidden">
                {list.remote.map((b) => (
                  <li key={b.name} className="flex items-center gap-3 px-3.5 py-2.5" data-testid="scm-remote-branch">
                    <GitBranch className="w-4 h-4 shrink-0 text-zinc-700" />
                    <div className="flex-1 min-w-0">
                      <div className="text-[13px] text-zinc-300 truncate">{b.branch}</div>
                      <div className="text-[11px] text-zinc-500 truncate">
                        {b.subject} · {b.relative}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => switchTo(b.branch, `${b.branch} (from ${b.remote})`)}
                      disabled={busy !== null}
                      className="shrink-0 h-8 px-3 rounded-full bg-white/[0.06] hover:bg-white/[0.1] text-[12px] text-zinc-100 cursor-pointer disabled:opacity-40 flex items-center gap-1.5"
                    >
                      {switching === b.branch && <Loader2 className="w-3 h-3 animate-spin" />} Get it
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

function NotARepo({ cwd, busy, onStart, onOpenGitTab }: { cwd: string; busy: boolean; onStart: () => void; onOpenGitTab?: () => void }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center text-center px-8" data-testid="scm-not-repo">
      <div className="w-14 h-14 rounded-2xl bg-violet-400/10 flex items-center justify-center">
        <FolderGit2 className="w-7 h-7 text-violet-300" />
      </div>
      <p className="mt-4 text-[15px] font-semibold text-zinc-100">Git isn't tracking this folder</p>
      <p className="mt-1.5 text-[12px] text-zinc-500 leading-relaxed max-w-[280px]">
        Start tracking to save versions of your work, see history and make branches. Nothing leaves your PC until you push.
      </p>
      <p className="mt-2 text-[10.5px] text-zinc-600 font-mono break-all max-w-[300px]">{cwd}</p>
      <button
        type="button"
        onClick={onStart}
        disabled={busy}
        className="mt-5 h-10 px-5 rounded-full bg-violet-300 hover:bg-violet-200 text-black text-[13px] font-semibold cursor-pointer flex items-center gap-2 disabled:opacity-50"
        data-testid="scm-init"
      >
        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Start tracking with Git
      </button>
      {onOpenGitTab && (
        <button type="button" onClick={onOpenGitTab} className="mt-3 text-[12px] text-zinc-400 hover:text-zinc-200 cursor-pointer">
          Get a project from GitHub instead
        </button>
      )}
      <p className="mt-6 text-[11px] text-zinc-600 max-w-[280px]">Tip: if this is a folder inside a project, <span className="font-mono">cd</span> into the project in the terminal first.</p>
    </div>
  );
}
