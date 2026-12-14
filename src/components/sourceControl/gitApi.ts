import { apiRequest } from '../../services/apiClient';
import type { GitStatusResponse } from '../../services/contracts';

/** The source control panel talks to the PC's /api/v1/git routes through these small helpers. */

export interface LogEntry {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  relative: string;
  refs: string[];
  subject: string;
  unpushed?: boolean;
}

export interface CommitDetail {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  relative: string;
  message: string;
  files: Array<{ path: string; oldPath?: string; status: string; added: number | null; removed: number | null }>;
}

export interface BranchList {
  current: string;
  local: Array<{ name: string; upstream?: string; ahead: number; behind: number; gone?: boolean; relative: string; subject: string; current: boolean }>;
  remote: Array<{ name: string; remote: string; branch: string; relative: string; subject: string }>;
}

export interface DiffResult {
  diff: string;
  binary?: boolean;
  truncated?: boolean;
}

const q = (params: Record<string, string | number | boolean | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') sp.set(k, String(v));
  return sp.toString();
};

// Network calls (push / pull / fetch) can take a while on a slow connection.
const SLOW = { retries: 0, timeoutMs: 130_000 };
const ONCE = { retries: 0, timeoutMs: 30_000 };

export const gitApi = {
  status: (projectPath: string) => apiRequest<GitStatusResponse>(`/api/v1/git/status?${q({ projectPath, discover: true })}`, ONCE),
  log: (projectPath: string, skip = 0, limit = 40) =>
    apiRequest<{ commits: LogEntry[]; hasMore: boolean; hasRemote: boolean }>(`/api/v1/git/log?${q({ projectPath, skip, limit })}`, ONCE),
  commitDetail: (projectPath: string, hash: string) => apiRequest<CommitDetail>(`/api/v1/git/commit?${q({ projectPath, hash })}`, ONCE),
  commitDiff: (projectPath: string, hash: string, file: string, oldFile?: string) =>
    apiRequest<DiffResult>(`/api/v1/git/commit-diff?${q({ projectPath, hash, file, oldFile })}`, ONCE),
  fileDiff: (projectPath: string, file: string, opts: { staged?: boolean; untracked?: boolean }) =>
    apiRequest<DiffResult>(`/api/v1/git/file-diff?${q({ projectPath, file, staged: opts.staged || undefined, untracked: opts.untracked || undefined })}`, ONCE),
  branches: (projectPath: string) => apiRequest<BranchList>(`/api/v1/git/branch-list?${q({ projectPath })}`, ONCE),
  stage: (projectPath: string, files: string[]) => apiRequest('/api/v1/git/stage', { method: 'POST', body: { projectPath, files }, ...ONCE }),
  unstage: (projectPath: string, files: string[]) => apiRequest('/api/v1/git/unstage', { method: 'POST', body: { projectPath, files }, ...ONCE }),
  commit: (projectPath: string, message: string) =>
    apiRequest<{ commitHash: string; branch: string; identityNote?: string }>('/api/v1/git/commit', {
      method: 'POST',
      body: { projectPath, message },
      ...ONCE,
    }),
  push: (projectPath: string) => apiRequest<{ output: string; published?: boolean }>('/api/v1/git/push', { method: 'POST', body: { projectPath }, ...SLOW }),
  pull: (projectPath: string) => apiRequest<{ output: string }>('/api/v1/git/pull', { method: 'POST', body: { projectPath }, ...SLOW }),
  fetch: (projectPath: string) => apiRequest<{ fetched: boolean }>('/api/v1/git/fetch', { method: 'POST', body: { projectPath }, ...SLOW }),
  checkout: (projectPath: string, branchName: string, createNew = false) =>
    apiRequest('/api/v1/git/checkout', { method: 'POST', body: { projectPath, branchName, createNew }, ...ONCE }),
  init: (projectPath: string) => apiRequest('/api/v1/git/init', { method: 'POST', body: { projectPath }, ...ONCE }),
  undoCommit: (projectPath: string, hash: string) =>
    apiRequest('/api/v1/git/undo-commit', { method: 'POST', body: { projectPath, hash }, ...ONCE }),
};

export type ChangedFile = GitStatusResponse['changedFiles'][number];

/** One row per file: a file can be partly staged (some of its edits picked, some not). */
export interface FileRow {
  path: string;
  oldPath?: string;
  kind: 'new' | 'edited' | 'deleted' | 'renamed';
  picked: 'all' | 'some' | 'none';
  untracked: boolean;
}

export function groupChanges(files: ChangedFile[]): FileRow[] {
  const byPath = new Map<string, { staged?: ChangedFile; unstaged?: ChangedFile }>();
  for (const f of files) {
    const entry = byPath.get(f.path) || {};
    if (f.staged) entry.staged = f;
    else entry.unstaged = f;
    byPath.set(f.path, entry);
  }
  const rows: FileRow[] = [];
  for (const [p, { staged, unstaged }] of byPath) {
    const main = staged || unstaged!;
    const untracked = !staged && unstaged?.status === 'U';
    const s = untracked ? 'U' : main.status;
    const kind: FileRow['kind'] = s === 'U' || s === 'A' ? 'new' : s === 'D' ? 'deleted' : s === 'R' ? 'renamed' : 'edited';
    rows.push({
      path: p,
      ...(main.oldPath ? { oldPath: main.oldPath } : {}),
      kind,
      picked: staged && unstaged ? 'some' : staged ? 'all' : 'none',
      untracked,
    });
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path));
}

export const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
export const dirName = (p: string) => {
  const parts = p.split('/');
  parts.pop();
  return parts.join('/');
};

/** A first-draft commit message from what changed, e.g. "Update README.md and add logo.svg". */
export function suggestMessage(input: FileRow[]): string {
  if (input.length === 0) return '';
  // Lead with what was added or edited; deletions read better last.
  const order = { new: 0, edited: 1, renamed: 2, deleted: 3 } as const;
  const rows = [...input].sort((a, b) => order[a.kind] - order[b.kind]);
  const verb = (k: FileRow['kind']) => (k === 'new' ? 'Add' : k === 'deleted' ? 'Remove' : k === 'renamed' ? 'Rename' : 'Update');
  if (rows.length === 1) {
    const r = rows[0];
    if (r.kind === 'renamed' && r.oldPath) return `Rename ${baseName(r.oldPath)} to ${baseName(r.path)}`;
    return `${verb(r.kind)} ${baseName(r.path)}`;
  }
  const kinds = new Set(rows.map((r) => r.kind));
  if (rows.length === 2) {
    const [a, b] = rows;
    if (a.kind === b.kind) return `${verb(a.kind)} ${baseName(a.path)} and ${baseName(b.path)}`;
    return `${verb(a.kind)} ${baseName(a.path)}, ${verb(b.kind).toLowerCase()} ${baseName(b.path)}`;
  }
  const dirs = new Set(rows.map((r) => dirName(r.path)));
  const v = kinds.size === 1 ? verb(rows[0].kind) : 'Update';
  if (dirs.size === 1 && [...dirs][0]) return `${v} ${rows.length} files in ${[...dirs][0]}`;
  return `${v} ${baseName(rows[0].path)} and ${rows.length - 1} more files`;
}

/** "Today", "Yesterday", or a short date, for grouping history. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Earlier';
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
