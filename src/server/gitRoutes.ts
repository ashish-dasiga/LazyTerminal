import { Router, Request, Response } from 'express';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { validateSafePath, resolveWorkspaceProjectPath } from './fsSecurity';
import { getGithubCommitIdentity } from '../host/githubConnector';
import {
  GitCommitRequest,
  GitCommitResponse,
  GitPushPullResponse,
  GitStatusResponse,
} from '../services/contracts';

export const gitRouter = Router();

function runGitOnce(args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 10 * 1024 * 1024, windowsHide: true, env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stdout, stderr }));
        } else {
          resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
        }
      },
    );
  });
}

/**
 * Runs git. Two quick requests (e.g. two file picks) can collide on .git/index.lock, which is
 * held only for a moment, so that one case is retried a few times.
 */
async function runGit(args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await runGitOnce(args, cwd, env);
    } catch (err) {
      const e = err as Error & { stderr?: string };
      if (attempt >= 4 || !/index\.lock/.test(`${e.stderr || ''}${e.message}`)) throw err;
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
}

/** Like runGit but keeps the output untouched (needed for -z output, where trimming could cut a name). */
function runGitRaw(args: string[], cwd: string, opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        maxBuffer: 20 * 1024 * 1024,
        windowsHide: true,
        timeout: opts.timeoutMs || 0,
        env: { ...process.env, ...opts.env },
      },
      (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stdout, stderr }));
        else resolve({ stdout, stderr });
      },
    );
  });
}

type ChangedFile = GitStatusResponse['changedFiles'][number];

/** Parses `git status --porcelain=v1 -b -z`. Exported for tests. */
export function parsePorcelainZ(out: string): {
  branch: string;
  ahead: number;
  behind: number;
  upstream?: string;
  changedFiles: ChangedFile[];
} {
  const parts = out.split('\0');
  let branch = 'HEAD';
  let ahead = 0;
  let behind = 0;
  let upstream: string | undefined;
  const changedFiles: ChangedFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    if (entry.startsWith('## ')) {
      const header = entry.slice(3);
      const noCommits = header.match(/^(?:No commits yet|Initial commit) on (.+)$/i);
      if (noCommits) {
        branch = noCommits[1].trim();
        continue;
      }
      if (/^HEAD \(no branch\)/.test(header)) {
        branch = 'HEAD';
        continue;
      }
      const m = header.match(/^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/);
      if (m) {
        branch = m[1];
        upstream = m[2];
        const a = m[3]?.match(/ahead (\d+)/);
        const b = m[3]?.match(/behind (\d+)/);
        if (a) ahead = parseInt(a[1], 10);
        if (b) behind = parseInt(b[1], 10);
      }
      continue;
    }
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    let oldPath: string | undefined;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      // A rename is followed by the old name as its own NUL-separated entry.
      oldPath = parts[i + 1];
      i++;
    }
    if (x === '?' && y === '?') {
      changedFiles.push({ path: filePath, status: 'U', staged: false });
      continue;
    }
    if (x === '!') continue;
    if (x !== ' ') {
      const status: ChangedFile['status'] = x === 'A' || x === 'C' ? 'A' : x === 'D' ? 'D' : x === 'R' ? 'R' : 'M';
      changedFiles.push({ path: filePath, status, staged: true, ...(x === 'R' && oldPath ? { oldPath } : {}) });
    }
    if (y !== ' ') {
      const status: ChangedFile['status'] = y === 'D' ? 'D' : y === 'R' ? 'R' : 'M';
      changedFiles.push({ path: filePath, status, staged: false, ...(y === 'R' && oldPath ? { oldPath } : {}) });
    }
  }
  return { branch, ahead, behind, upstream, changedFiles };
}

async function resolveGitRoot(repoPath: string): Promise<string | null> {
  try {
    const { stdout } = await runGit(['rev-parse', '--show-toplevel'], repoPath, { GIT_CEILING_DIRECTORIES: path.dirname(repoPath) });
    return stdout ? path.resolve(stdout) : null;
  } catch {
    return null;
  }
}

/**
 * Like resolveGitRoot, but also finds the repository when the folder is inside it (the terminal is
 * often in a subfolder). The repository root must itself be an allowed folder.
 */
async function findRepoRoot(repoPath: string, res: Response): Promise<string | null> {
  try {
    const { stdout } = await runGit(['rev-parse', '--show-toplevel'], repoPath);
    if (!stdout) return null;
    const root = path.resolve(stdout);
    return validateSafePath(root, root, getAllowedRoots(res)).isValid ? root : null;
  } catch {
    return null;
  }
}

function getAllowedRoots(res: Response): string[] | undefined {
  return res.locals?.hostConfig?.allowedRoots;
}

function getDefaultRoot(res: Response): string {
  return res.locals?.hostConfig?.defaultWorkspaceRoot || process.cwd();
}

/**
 * GET /api/v1/git/status
 * Query: projectPath
 */
gitRouter.get('/status', async (req: Request, res: Response): Promise<void> => {
  try {
    const projectPath = resolveWorkspaceProjectPath(
      (req.query.projectPath || req.query.project || req.query.dir) as string,
      getDefaultRoot(res),
    );
    const validation = validateSafePath(projectPath, projectPath, getAllowedRoots(res));

    if (!validation.isValid) {
      res.status(403).json({
        error: validation.errorCode || 'PATH_NOT_ALLOWED',
        message: validation.errorMessage,
      });
      return;
    }

    const repoPath = validation.resolvedPath;
    if (!fs.existsSync(repoPath)) {
      res.status(404).json({
        error: 'DIRECTORY_NOT_FOUND',
        message: `Workspace directory does not exist on Windows PC: ${projectPath}`,
      });
      return;
    }

    // discover=true (source control panel): a folder inside a repository counts as that repository.
    const gitRoot = req.query.discover === 'true' ? await findRepoRoot(repoPath, res) : await resolveGitRoot(repoPath);

    if (!gitRoot) {
      const nonGitResponse: GitStatusResponse = {
        isGitRepo: false,
        projectPath: repoPath,
        branch: 'local',
        isDirty: false,
        dirtyFilesCount: 0,
        ahead: 0,
        behind: 0,
        lastCommit: {
          hash: '-',
          message: 'Local folder (not a Git repository)',
          author: '',
          time: '',
        },
        changedFiles: [],
      };
      res.json(nonGitResponse);
      return;
    }

    // -z keeps file names exactly as they are (no quoting of spaces / non-ASCII) and splits renames.
    const { stdout: statusOutput } = await runGitRaw(['status', '--porcelain=v1', '-b', '-z', '-uall'], repoPath);
    const parsed = parsePorcelainZ(statusOutput);
    const { branch, ahead, behind, upstream } = parsed;
    const changedFiles = parsed.changedFiles;
    const hasRemote = await runGit(['remote'], repoPath)
      .then((r) => r.stdout.trim().length > 0)
      .catch(() => false);

    let lastCommit = {
      hash: '',
      message: 'No commits yet',
      author: '',
      time: '',
    };

    try {
      const { stdout: logOutput } = await runGit(
        ['log', '-1', '--format=%H%x00%s%x00%an%x00%cr'],
        repoPath,
      );
      if (logOutput) {
        const [hash, message, author, time] = logOutput.split('\0');
        lastCommit = {
          hash: hash ? hash.substring(0, 7) : '',
          message: message || '',
          author: author || '',
          time: time || '',
        };
      }
    } catch {
      // Repository may have no commits yet
    }

    const response: GitStatusResponse = {
      isGitRepo: true,
      projectPath: repoPath,
      rootPath: gitRoot,
      branch,
      isDirty: changedFiles.length > 0,
      dirtyFilesCount: changedFiles.length,
      ahead,
      behind,
      ...(upstream ? { upstream } : {}),
      hasRemote,
      lastCommit,
      changedFiles,
    };

    res.json(response);
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({
      error: 'GIT_STATUS_FAILED',
      message: error.stderr || error.message || 'Failed to inspect Git status.',
    });
  }
});

/**
 * GET /api/v1/git/diff
 * Query: projectPath, filePath, staged
 */
gitRouter.get('/diff', async (req: Request, res: Response): Promise<void> => {
  try {
    const projectPath = resolveWorkspaceProjectPath(
      req.query.projectPath as string,
      getDefaultRoot(res),
    );
    const filePath = req.query.filePath as string | undefined;
    const isStaged = req.query.staged === 'true';

    const validation = validateSafePath(projectPath, projectPath, getAllowedRoots(res));
    if (!validation.isValid) {
      res.status(403).json({ error: 'PATH_NOT_ALLOWED', message: validation.errorMessage });
      return;
    }

    const repoPath = validation.resolvedPath;
    const gitRoot = await resolveGitRoot(repoPath);
    if (!gitRoot) {
      res.json({ diff: '' });
      return;
    }

    const args = ['diff'];
    if (isStaged) {
      args.push('--cached');
    }
    if (filePath) {
      args.push('--', filePath);
    }

    const { stdout } = await runGit(args, repoPath);
    res.json({ diff: stdout });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({
      error: 'GIT_DIFF_FAILED',
      message: error.stderr || error.message || 'Failed to generate git diff.',
    });
  }
});

/**
 * POST /api/v1/git/stage
 * Body: { projectPath, files }
 */
gitRouter.post('/stage', async (req: Request, res: Response): Promise<void> => {
  try {
    const { projectPath, files } = req.body || {};
    const targetProject = resolveWorkspaceProjectPath(projectPath, getDefaultRoot(res));
    const validation = validateSafePath(targetProject, targetProject, getAllowedRoots(res));

    if (!validation.isValid) {
      res.status(403).json({ error: 'PATH_NOT_ALLOWED', message: validation.errorMessage });
      return;
    }

    const repoPath = validation.resolvedPath;
    const args = ['add'];

    if (!files || files.length === 0 || files.includes('-A') || files.includes('.')) {
      args.push('-A');
    } else {
      args.push('--', ...files);
    }

    await runGit(args, repoPath);
    res.json({ success: true, stagedFiles: files || ['all'] });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({
      error: 'GIT_STAGE_FAILED',
      message: error.stderr || error.message || 'Failed to stage files.',
    });
  }
});

/**
 * POST /api/v1/git/unstage
 * Body: { projectPath, files }
 */
gitRouter.post('/unstage', async (req: Request, res: Response): Promise<void> => {
  try {
    const { projectPath, files } = req.body || {};
    const targetProject = resolveWorkspaceProjectPath(projectPath, getDefaultRoot(res));
    const validation = validateSafePath(targetProject, targetProject, getAllowedRoots(res));

    if (!validation.isValid) {
      res.status(403).json({ error: 'PATH_NOT_ALLOWED', message: validation.errorMessage });
      return;
    }

    const repoPath = validation.resolvedPath;
    const targetFiles = Array.isArray(files) && files.length > 0 ? files : ['.'];

    try {
      await runGit(['restore', '--staged', '--', ...targetFiles], repoPath);
    } catch {
      await runGit(['reset', 'HEAD', '--', ...targetFiles], repoPath);
    }

    res.json({ success: true, unstagedFiles: targetFiles });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({
      error: 'GIT_UNSTAGE_FAILED',
      message: error.stderr || error.message || 'Failed to unstage files.',
    });
  }
});

/**
 * POST /api/v1/git/commit
 * Body: { projectPath, message, amend }
 */
gitRouter.post('/commit', async (req: Request, res: Response): Promise<void> => {
  try {
    const { projectPath, message, amend } = (req.body || {}) as GitCommitRequest;

    if (!message || !message.trim()) {
      res.status(400).json({
        error: 'INVALID_COMMIT_MESSAGE',
        message: 'Commit message is required.',
      });
      return;
    }

    const targetProject = resolveWorkspaceProjectPath(projectPath, getDefaultRoot(res));
    const validation = validateSafePath(targetProject, targetProject, getAllowedRoots(res));
    if (!validation.isValid) {
      res.status(403).json({ error: 'PATH_NOT_ALLOWED', message: validation.errorMessage });
      return;
    }

    const repoPath = validation.resolvedPath;
    const args = ['commit', '-m', message.trim()];
    if (amend) {
      args.push('--amend');
    }

    let identityNote: string | undefined;
    // macOS git does not refuse to commit without user.email: it invents "user@host.local" from the
    // Mac's name. So check for a configured author first and use the connected GitHub account.
    const hasConfiguredEmail = await runGit(['config', '--get', 'user.email'], repoPath)
      .then((r) => Boolean(r.stdout.trim()))
      .catch(() => false);
    if (!hasConfiguredEmail && !process.env.GIT_AUTHOR_EMAIL && !process.env.GIT_COMMITTER_EMAIL && !process.env.EMAIL) {
      const identity = await getGithubCommitIdentity();
      if (identity) {
        const hasConfiguredName = await runGit(['config', '--get', 'user.name'], repoPath)
          .then((r) => Boolean(r.stdout.trim()))
          .catch(() => false);
        if (!hasConfiguredName) await runGit(['config', 'user.name', identity.name], repoPath);
        await runGit(['config', 'user.email', identity.email], repoPath);
        identityNote = `Git had no author set, so this repository now commits as ${identity.name} <${identity.email}> (your GitHub account).`;
      }
    }
    try {
      await runGit(args, repoPath);
    } catch (commitErr) {
      const e = commitErr as Error & { stderr?: string };
      // A PC that only ever signed in to GitHub (no `git config user.name`) can't commit yet.
      // Use the connected GitHub account as this repository's author, then commit again.
      if (!/Author identity unknown|Please tell me who you are|unable to auto-detect email/i.test(`${e.stderr || ''}${e.message}`)) {
        throw commitErr;
      }
      const identity = await getGithubCommitIdentity();
      if (!identity) {
        throw Object.assign(new Error('Git needs your name and email before it can commit. Connect GitHub below, or run in the terminal: git config --global user.name "Your Name" and git config --global user.email you@example.com'), {
          stderr: 'Author identity unknown',
          friendly: true,
        });
      }
      await runGit(['config', 'user.name', identity.name], repoPath);
      await runGit(['config', 'user.email', identity.email], repoPath);
      await runGit(args, repoPath);
      identityNote = `Git had no author set, so this repository now commits as ${identity.name} <${identity.email}> (your GitHub account).`;
    }

    const { stdout: commitHash } = await runGit(['rev-parse', '--short', 'HEAD'], repoPath);
    const { stdout: branch } = await runGit(['branch', '--show-current'], repoPath);

    const result: GitCommitResponse = {
      commitHash,
      branch: branch || 'HEAD',
      summary: message.trim(),
      ...(identityNote ? { identityNote } : {}),
    };

    res.json(result);
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string; stdout?: string; friendly?: boolean };
    if (error.friendly) {
      res.status(400).json({ error: 'GIT_IDENTITY_MISSING', message: error.message });
      return;
    }
    const detail = `${error.stderr || ''}\n${error.stdout || ''}`.trim();
    if (/nothing to commit|no changes added to commit/i.test(detail)) {
      res.status(409).json({
        error: 'NOTHING_TO_COMMIT',
        message: 'Nothing to commit: stage or change a file first.',
      });
      return;
    }
    res.status(500).json({
      error: 'GIT_COMMIT_FAILED',
      message: detail || error.message || 'Failed to create git commit.',
    });
  }
});

/**
 * POST /api/v1/git/checkout
 * Body: { projectPath, branchName, createNew }
 */
gitRouter.post('/checkout', async (req: Request, res: Response): Promise<void> => {
  try {
    const { projectPath } = req.body || {};
    const branchName = req.body?.branchName || req.body?.branch;
    const createNew = Boolean(req.body?.createNew);

    if (!branchName || typeof branchName !== 'string') {
      res.status(400).json({ error: 'INVALID_BRANCH', message: 'branchName is required.' });
      return;
    }

    const targetProject = resolveWorkspaceProjectPath(projectPath, getDefaultRoot(res));
    const validation = validateSafePath(targetProject, targetProject, getAllowedRoots(res));
    if (!validation.isValid) {
      res.status(403).json({ error: 'PATH_NOT_ALLOWED', message: validation.errorMessage });
      return;
    }

    const repoPath = validation.resolvedPath;

    try {
      await runGit(['check-ref-format', '--branch', branchName.trim()], repoPath);
    } catch {
      res.status(400).json({
        error: 'INVALID_BRANCH_NAME',
        message: `"${branchName}" is not a valid Git branch name.`,
      });
      return;
    }

    const args = createNew
      ? ['checkout', '-b', branchName.trim()]
      : ['checkout', branchName.trim()];
    const { stdout, stderr } = await runGit(args, repoPath);

    res.json({
      success: true,
      branch: branchName.trim(),
      output: stdout || stderr,
    });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({
      error: 'GIT_CHECKOUT_FAILED',
      message: friendlyGitError(error.stderr || error.message || 'Failed to switch git branch.', 'checkout'),
    });
  }
});

/** Push and pull may talk to GitHub: never wait on a terminal password prompt nobody can see. */
const NETWORK_ENV: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0' };
const NETWORK_TIMEOUT_MS = 120_000;

/** Resolves and checks the folder from a request; sends the error and returns null when it is not allowed. */
function repoPathFrom(raw: unknown, res: Response): string | null {
  const target = resolveWorkspaceProjectPath(typeof raw === 'string' ? raw : undefined, getDefaultRoot(res));
  const validation = validateSafePath(target, target, getAllowedRoots(res));
  if (!validation.isValid) {
    res.status(403).json({ error: validation.errorCode || 'PATH_NOT_ALLOWED', message: validation.errorMessage });
    return null;
  }
  if (!fs.existsSync(validation.resolvedPath)) {
    res.status(404).json({ error: 'DIRECTORY_NOT_FOUND', message: `Folder does not exist on the PC: ${target}` });
    return null;
  }
  return validation.resolvedPath;
}

async function currentUpstream(repoPath: string): Promise<string | null> {
  return runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], repoPath)
    .then((r) => r.stdout.trim() || null)
    .catch(() => null);
}

async function preferredRemote(repoPath: string): Promise<string | null> {
  const { stdout } = await runGit(['remote'], repoPath).catch(() => ({ stdout: '' }));
  const remotes = stdout.split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
  if (remotes.length === 0) return null;
  return remotes.includes('origin') ? 'origin' : remotes[0];
}

/** Turns git's network / merge errors into one plain sentence a phone user can act on. */
export function friendlyGitError(raw: string, action: 'push' | 'pull' | 'fetch' | 'checkout'): string {
  const text = raw || '';
  if (/Authentication failed|could not read Username|terminal prompts disabled|Permission to .* denied|403/i.test(text)) {
    return 'GitHub did not accept the sign-in. Connect GitHub in the Git tab (or sign in once in a PC terminal), then try again.';
  }
  if (/Could not resolve host|unable to access|Connection timed out|Network is unreachable|timed out/i.test(text)) {
    return 'Could not reach the remote. Check the PC\'s internet connection and try again.';
  }
  if (action === 'push' && /\[rejected\]|non-fast-forward|fetch first|Updates were rejected/i.test(text)) {
    return 'The remote has commits you don\'t have yet. Pull first, then push again.';
  }
  if (/would be overwritten by (merge|checkout)/i.test(text)) {
    const files = Array.from(text.matchAll(/^\s+(\S.*)$/gm)).map((m) => m[1]).filter((f) => !/^Please|^Aborting/.test(f)).slice(0, 5);
    return `Your uncommitted changes${files.length ? ` (${files.join(', ')})` : ''} would be overwritten. Commit them first, then try again.`;
  }
  if (/CONFLICT|Automatic merge failed/i.test(text)) {
    const files = Array.from(text.matchAll(/CONFLICT \([^)]*\): (?:Merge conflict in )?(.+)$/gm)).map((m) => m[1].trim()).slice(0, 5);
    return `Pulled, but some files changed on both sides${files.length ? `: ${files.join(', ')}` : ''}. Open them, keep the lines you want, then commit.`;
  }
  if (/divergent branches/i.test(text)) {
    return 'Your branch and the remote both have new commits. Pull again to merge them.';
  }
  return text.trim() || `git ${action} failed.`;
}

/**
 * POST /api/v1/git/push
 * Body: { projectPath, branch? }
 * A branch that isn't on the remote yet is published (push -u), so the first push just works.
 */
gitRouter.post('/push', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.body?.projectPath, res);
  if (!repoPath) return;
  try {
    const { branch } = req.body || {};
    const remote = await preferredRemote(repoPath);
    if (!remote) {
      res.status(400).json({
        error: 'NO_REMOTE',
        message: 'This folder is not linked to GitHub (or any remote) yet. Create a repository for it in the Git tab, or run: git remote add origin <url>',
      });
      return;
    }
    let args: string[];
    let published = false;
    if (branch) {
      args = ['push', remote, String(branch)];
    } else if (await currentUpstream(repoPath)) {
      args = ['push'];
    } else {
      const { stdout: current } = await runGit(['branch', '--show-current'], repoPath);
      if (!current) {
        res.status(400).json({ error: 'DETACHED_HEAD', message: 'You are not on a branch. Switch to a branch first, then push.' });
        return;
      }
      args = ['push', '-u', remote, current];
      published = true;
    }

    const { stdout, stderr } = await runGitRaw(args, repoPath, { env: NETWORK_ENV, timeoutMs: NETWORK_TIMEOUT_MS });
    const { stdout: newHead } = await runGit(['rev-parse', '--short', 'HEAD'], repoPath);

    const response: GitPushPullResponse & { published?: boolean } = {
      success: true,
      output: (stdout || stderr || 'Branch pushed successfully.').trim(),
      newHeadCommit: newHead,
      ...(published ? { published } : {}),
    };

    res.json(response);
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string; killed?: boolean };
    res.status(500).json({
      error: 'GIT_PUSH_FAILED',
      message: error.killed ? 'Push took too long and was stopped. Check the PC\'s internet connection.' : friendlyGitError(error.stderr || error.message, 'push'),
      detail: (error.stderr || '').trim(),
    });
  }
});

/**
 * POST /api/v1/git/pull
 * Body: { projectPath, branch? }
 * Merges (never rebases) so it works whatever pull.rebase is set to, and works for a branch
 * whose upstream isn't set but exists on the remote under the same name.
 */
gitRouter.post('/pull', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.body?.projectPath, res);
  if (!repoPath) return;
  try {
    const { branch } = req.body || {};
    const remote = await preferredRemote(repoPath);
    if (!remote) {
      res.status(400).json({ error: 'NO_REMOTE', message: 'This folder is not linked to GitHub (or any remote) yet, so there is nothing to pull.' });
      return;
    }
    let args: string[];
    if (branch) {
      args = ['pull', '--no-rebase', remote, String(branch)];
    } else if (await currentUpstream(repoPath)) {
      args = ['pull', '--no-rebase'];
    } else {
      const { stdout: current } = await runGit(['branch', '--show-current'], repoPath);
      const onRemote = current
        ? await runGitRaw(['ls-remote', '--exit-code', '--heads', remote, current], repoPath, { env: NETWORK_ENV, timeoutMs: NETWORK_TIMEOUT_MS })
            .then(() => true)
            .catch(() => false)
        : false;
      if (!onRemote) {
        res.status(400).json({
          error: 'NOT_ON_REMOTE',
          message: `"${current || 'This branch'}" isn't on the remote yet, so there is nothing to pull. Push it to publish it.`,
        });
        return;
      }
      args = ['pull', '--no-rebase', remote, current];
    }

    const { stdout, stderr } = await runGitRaw(args, repoPath, { env: NETWORK_ENV, timeoutMs: NETWORK_TIMEOUT_MS });
    const { stdout: newHead } = await runGit(['rev-parse', '--short', 'HEAD'], repoPath);

    const response: GitPushPullResponse = {
      success: true,
      output: (stdout || stderr || 'Branch pulled successfully.').trim(),
      newHeadCommit: newHead,
    };

    res.json(response);
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string; stdout?: string; killed?: boolean };
    const detail = `${error.stdout || ''}\n${error.stderr || ''}`.trim();
    res.status(500).json({
      error: /CONFLICT/.test(detail) ? 'GIT_PULL_CONFLICT' : 'GIT_PULL_FAILED',
      message: error.killed ? 'Pull took too long and was stopped. Check the PC\'s internet connection.' : friendlyGitError(detail || error.message, 'pull'),
      detail,
    });
  }
});

/**
 * GET /api/v1/git/branches
 * Query: projectPath
 */
gitRouter.get('/branches', async (req: Request, res: Response): Promise<void> => {
  try {
    const projectPath = resolveWorkspaceProjectPath(
      req.query.projectPath as string,
      getDefaultRoot(res),
    );
    const validation = validateSafePath(projectPath, projectPath, getAllowedRoots(res));

    if (!validation.isValid) {
      res.status(403).json({ error: 'PATH_NOT_ALLOWED', message: validation.errorMessage });
      return;
    }

    const repoPath = validation.resolvedPath;
    const gitRoot = await resolveGitRoot(repoPath);
    if (!gitRoot) {
      res.json({ branches: [], currentBranch: '' });
      return;
    }

    const { stdout } = await runGit(
      ['branch', '--list', '--format=%(refname:short)%00%(HEAD)'],
      repoPath,
    );

    const branches: string[] = [];
    let currentBranch = '';

    const lines = stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
    for (const line of lines) {
      const [name, isHead] = line.split('\0');
      if (name) {
        branches.push(name.trim());
        if (isHead && isHead.trim() === '*') {
          currentBranch = name.trim();
        }
      }
    }

    res.json({ branches, currentBranch });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({
      error: 'GIT_BRANCHES_FAILED',
      message: error.stderr || error.message || 'Failed to list branches.',
    });
  }
});

// ============================================================================
// Source control panel (terminal tab): history, commit details, branches, fetch, init, undo.
// ============================================================================

const HASH_RE = /^[0-9a-f]{4,40}$/i;
const FS = '\x1f';
const RS = '\x1e';

export interface GitLogEntry {
  hash: string;
  shortHash: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  relative: string;
  refs: string[];
  subject: string;
  /** Not on the remote yet (only set when the repository has a remote). */
  unpushed?: boolean;
}

/** Parses the `git log` format used by /log. Exported for tests. */
export function parseLog(out: string): GitLogEntry[] {
  return out
    .split(RS)
    .map((r) => r.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((record) => {
      const [hash, shortHash, parents, author, email, date, relative, refs, subject] = record.split(FS);
      return {
        hash,
        shortHash,
        parents: (parents || '').split(' ').filter(Boolean),
        author: author || '',
        email: email || '',
        date: date || '',
        relative: relative || '',
        refs: (refs || '')
          .split(', ')
          .map((r) => r.trim())
          .filter((r) => r && !/\/HEAD$/.test(r)),
        subject: (subject || '').trim(),
      };
    })
    .filter((c) => HASH_RE.test(c.hash));
}

/**
 * GET /api/v1/git/log?projectPath&skip&limit
 * Newest first. Marks commits that are not on the remote yet.
 */
gitRouter.get('/log', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.query.projectPath, res);
  if (!repoPath) return;
  try {
    const limit = Math.min(Math.max(parseInt(String(req.query.limit || '40'), 10) || 40, 1), 200);
    const skip = Math.max(parseInt(String(req.query.skip || '0'), 10) || 0, 0);
    if (!(await findRepoRoot(repoPath, res))) {
      res.json({ commits: [], hasMore: false, hasRemote: false });
      return;
    }
    const hasHead = await runGit(['rev-parse', '--verify', '-q', 'HEAD'], repoPath).then(() => true).catch(() => false);
    if (!hasHead) {
      res.json({ commits: [], hasMore: false, hasRemote: Boolean(await preferredRemote(repoPath)) });
      return;
    }
    const { stdout } = await runGitRaw(
      [
        '-c', 'log.showSignature=false',
        'log',
        `--format=%H${FS}%h${FS}%P${FS}%an${FS}%ae${FS}%aI${FS}%ar${FS}%D${FS}%s${RS}`,
        `--skip=${skip}`,
        `--max-count=${limit + 1}`,
        'HEAD',
      ],
      repoPath,
    );
    const all = parseLog(stdout);
    const commits = all.slice(0, limit);
    const hasRemote = Boolean(await preferredRemote(repoPath));
    if (hasRemote) {
      const upstream = await currentUpstream(repoPath);
      const range = upstream ? ['rev-list', '--max-count=1000', `${upstream}..HEAD`] : ['rev-list', '--max-count=1000', 'HEAD', '--not', '--remotes'];
      const unpushed = new Set(
        (await runGit(range, repoPath).then((r) => r.stdout).catch(() => '')).split(/\r?\n/).filter(Boolean),
      );
      for (const c of commits) c.unpushed = unpushed.has(c.hash);
    }
    res.json({ commits, hasMore: all.length > limit, hasRemote });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({ error: 'GIT_LOG_FAILED', message: error.stderr || error.message || 'Failed to read history.' });
  }
});

/** `git show` that compares a merge commit with its first parent (old git: falls back to -m --first-parent). */
async function showChanges(repoPath: string, hash: string, extra: string[], paths: string[] = []): Promise<string> {
  const base = ['-c', 'core.quotePath=false', 'show', '--format=', '-M'];
  const tail = [hash, ...(paths.length ? ['--', ...paths] : [])];
  try {
    return (await runGitRaw([...base, '--diff-merges=first-parent', ...extra, ...tail], repoPath)).stdout;
  } catch {
    return (await runGitRaw([...base, '-m', '--first-parent', ...extra, ...tail], repoPath)).stdout;
  }
}

/** Parses `--name-status -z` and `--numstat -z` output into one list. Exported for tests. */
export function parseCommitFiles(nameStatus: string, numstat: string): Array<{ path: string; oldPath?: string; status: string; added: number | null; removed: number | null }> {
  const files: Array<{ path: string; oldPath?: string; status: string; added: number | null; removed: number | null }> = [];
  const ns = nameStatus.split('\0');
  for (let i = 0; i < ns.length; i++) {
    const code = ns[i].replace(/^\s+/, '');
    if (!code) continue;
    const letter = code[0];
    if (letter === 'R' || letter === 'C') {
      files.push({ status: letter, oldPath: ns[i + 1], path: ns[i + 2], added: null, removed: null });
      i += 2;
    } else {
      files.push({ status: letter, path: ns[i + 1], added: null, removed: null });
      i += 1;
    }
  }
  const counts = new Map<string, [number | null, number | null]>();
  const nm = numstat.split('\0');
  for (let i = 0; i < nm.length; i++) {
    const rec = nm[i].replace(/^\s+/, '');
    if (!rec) continue;
    const m = rec.match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
    if (!m) continue;
    let p = m[3];
    if (p === '') {
      // rename: old and new names follow as their own entries
      p = nm[i + 2];
      i += 2;
    }
    counts.set(p, [m[1] === '-' ? null : Number(m[1]), m[2] === '-' ? null : Number(m[2])]);
  }
  for (const f of files) {
    const c = counts.get(f.path);
    if (c) [f.added, f.removed] = c;
  }
  return files.filter((f) => f.path);
}

/**
 * GET /api/v1/git/commit?projectPath&hash
 * Full message, author, date and the files it changed with +/- line counts.
 */
gitRouter.get('/commit', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.query.projectPath, res);
  if (!repoPath) return;
  const hash = String(req.query.hash || '');
  if (!HASH_RE.test(hash)) {
    res.status(400).json({ error: 'INVALID_HASH', message: 'A commit hash is required.' });
    return;
  }
  try {
    const { stdout: head } = await runGitRaw(['show', '-s', `--format=%H${FS}%h${FS}%P${FS}%an${FS}%ae${FS}%aI${FS}%ar${FS}%B`, hash], repoPath);
    const [full, short, parents, author, email, date, relative, body] = head.split(FS);
    const [nameStatus, numstat] = await Promise.all([
      showChanges(repoPath, hash, ['--name-status', '-z']),
      showChanges(repoPath, hash, ['--numstat', '-z']),
    ]);
    res.json({
      hash: full,
      shortHash: short,
      parents: (parents || '').split(' ').filter(Boolean),
      author,
      email,
      date,
      relative,
      message: (body || '').trim(),
      files: parseCommitFiles(nameStatus, numstat),
    });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({ error: 'GIT_SHOW_FAILED', message: error.stderr || error.message || 'Failed to read the commit.' });
  }
});

/**
 * GET /api/v1/git/commit-diff?projectPath&hash&file&oldFile
 * The change one commit made to one file.
 */
gitRouter.get('/commit-diff', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.query.projectPath, res);
  if (!repoPath) return;
  const hash = String(req.query.hash || '');
  const file = String(req.query.file || '');
  const oldFile = req.query.oldFile ? String(req.query.oldFile) : '';
  if (!HASH_RE.test(hash) || !file) {
    res.status(400).json({ error: 'INVALID_REQUEST', message: 'hash and file are required.' });
    return;
  }
  try {
    const root = (await findRepoRoot(repoPath, res)) || repoPath;
    const diff = await showChanges(root, hash, [], [...(oldFile ? [oldFile] : []), file]);
    res.json({ diff });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({ error: 'GIT_DIFF_FAILED', message: error.stderr || error.message || 'Failed to read the change.' });
  }
});

/**
 * GET /api/v1/git/file-diff?projectPath&file&staged&untracked
 * A working-tree change, run from the repository root (status paths are root-relative).
 * New (untracked) files are shown as all-added lines.
 */
gitRouter.get('/file-diff', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.query.projectPath, res);
  if (!repoPath) return;
  const file = String(req.query.file || '');
  if (!file) {
    res.status(400).json({ error: 'INVALID_REQUEST', message: 'file is required.' });
    return;
  }
  try {
    const root = (await findRepoRoot(repoPath, res)) || repoPath;
    if (req.query.untracked === 'true') {
      const abs = path.resolve(root, file);
      if (!abs.startsWith(path.resolve(root))) {
        res.status(403).json({ error: 'PATH_NOT_ALLOWED', message: 'File is outside the repository.' });
        return;
      }
      const buf = fs.readFileSync(abs);
      if (buf.subarray(0, 8000).includes(0)) {
        res.json({ diff: '', binary: true });
        return;
      }
      const text = buf.subarray(0, 200_000).toString('utf8');
      const lines = text.split(/\r?\n/);
      if (lines[lines.length - 1] === '') lines.pop();
      res.json({ diff: `@@ -0,0 +1,${lines.length} @@ new file\n${lines.map((l) => `+${l}`).join('\n')}`, truncated: buf.length > 200_000 });
      return;
    }
    const args = ['-c', 'core.quotePath=false', 'diff', '-M'];
    if (req.query.staged === 'true') args.push('--cached');
    args.push('--', file);
    const { stdout } = await runGitRaw(args, root);
    res.json({ diff: stdout, binary: /^Binary files /m.test(stdout) });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({ error: 'GIT_DIFF_FAILED', message: error.stderr || error.message || 'Failed to read the change.' });
  }
});

/**
 * GET /api/v1/git/branch-list?projectPath
 * Local branches (newest first, with how far ahead/behind their remote they are) and branches
 * that only exist on the remote.
 */
gitRouter.get('/branch-list', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.query.projectPath, res);
  if (!repoPath) return;
  try {
    if (!(await findRepoRoot(repoPath, res))) {
      res.json({ current: '', local: [], remote: [] });
      return;
    }
    const { stdout } = await runGitRaw(
      [
        'for-each-ref',
        '--sort=-committerdate',
        `--format=%(refname)${FS}%(refname:short)${FS}%(upstream:short)${FS}%(upstream:track)${FS}%(committerdate:relative)${FS}%(subject)${FS}%(HEAD)${RS}`,
        'refs/heads',
        'refs/remotes',
      ],
      repoPath,
    );
    const { stdout: current } = await runGit(['branch', '--show-current'], repoPath).catch(() => ({ stdout: '' }));
    const local: Array<{ name: string; upstream?: string; ahead: number; behind: number; gone?: boolean; relative: string; subject: string; current: boolean }> = [];
    const remote: Array<{ name: string; remote: string; branch: string; relative: string; subject: string }> = [];
    for (const rec of stdout.split(RS)) {
      const r = rec.replace(/^\s+/, '');
      if (!r) continue;
      const [ref, short, upstream, track, relative, subject, head] = r.split(FS);
      if (ref.startsWith('refs/heads/')) {
        local.push({
          name: short,
          ...(upstream ? { upstream } : {}),
          ahead: Number(track?.match(/ahead (\d+)/)?.[1] || 0),
          behind: Number(track?.match(/behind (\d+)/)?.[1] || 0),
          ...(/gone/.test(track || '') ? { gone: true } : {}),
          relative,
          subject,
          current: head === '*',
        });
      } else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) {
        const rest = ref.slice('refs/remotes/'.length);
        const slash = rest.indexOf('/');
        if (slash < 0) continue;
        remote.push({ name: short, remote: rest.slice(0, slash), branch: rest.slice(slash + 1), relative, subject });
      }
    }
    const localNames = new Set(local.map((l) => l.name));
    const tracked = new Set(local.map((l) => l.upstream).filter(Boolean));
    res.json({
      current: current.trim(),
      local,
      remote: remote.filter((r) => !localNames.has(r.branch) && !tracked.has(r.name)),
    });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({ error: 'GIT_BRANCHES_FAILED', message: error.stderr || error.message || 'Failed to list branches.' });
  }
});

/**
 * POST /api/v1/git/fetch { projectPath }
 * Refreshes what the remote has (so ahead/behind are true). No remote: nothing to do.
 */
gitRouter.post('/fetch', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.body?.projectPath, res);
  if (!repoPath) return;
  try {
    const remote = await preferredRemote(repoPath);
    if (!remote) {
      res.json({ success: true, fetched: false });
      return;
    }
    await runGitRaw(['fetch', '--prune', remote], repoPath, { env: NETWORK_ENV, timeoutMs: NETWORK_TIMEOUT_MS });
    res.json({ success: true, fetched: true });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string; killed?: boolean };
    res.status(500).json({
      error: 'GIT_FETCH_FAILED',
      message: error.killed ? 'Checking the remote took too long.' : friendlyGitError(error.stderr || error.message, 'fetch'),
    });
  }
});

/**
 * POST /api/v1/git/init { projectPath }
 * Starts tracking a plain folder with Git (first branch: main).
 */
gitRouter.post('/init', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.body?.projectPath, res);
  if (!repoPath) return;
  try {
    if (await findRepoRoot(repoPath, res)) {
      res.status(409).json({ error: 'ALREADY_A_REPO', message: 'This folder is already tracked by Git.' });
      return;
    }
    await runGit(['init'], repoPath);
    await runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], repoPath);
    res.json({ success: true, branch: 'main' });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({ error: 'GIT_INIT_FAILED', message: error.stderr || error.message || 'Failed to start Git here.' });
  }
});

/**
 * POST /api/v1/git/undo-commit { projectPath, hash }
 * Takes back the last commit when it hasn't been pushed. The changes stay, ready to commit again.
 * `hash` must still be the latest commit, so a stale screen can never undo a different one.
 */
gitRouter.post('/undo-commit', async (req: Request, res: Response): Promise<void> => {
  const repoPath = repoPathFrom(req.body?.projectPath, res);
  if (!repoPath) return;
  const hash = String(req.body?.hash || '');
  try {
    const { stdout: head } = await runGit(['rev-parse', 'HEAD'], repoPath);
    if (!HASH_RE.test(hash) || !head.startsWith(hash)) {
      res.status(409).json({ error: 'NOT_LATEST', message: 'Only the latest commit can be undone. Refresh and try again.' });
      return;
    }
    const { stdout: onRemote } = await runGit(['branch', '-r', '--contains', 'HEAD'], repoPath).catch(() => ({ stdout: '' }));
    if (onRemote.trim()) {
      res.status(409).json({ error: 'ALREADY_PUSHED', message: 'This commit is already pushed, so it can\'t be undone here.' });
      return;
    }
    const hasParent = await runGit(['rev-parse', '--verify', '-q', 'HEAD~1'], repoPath).then(() => true).catch(() => false);
    if (hasParent) await runGit(['reset', '--soft', 'HEAD~1'], repoPath);
    else await runGit(['update-ref', '-d', 'HEAD'], repoPath);
    res.json({ success: true });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string };
    res.status(500).json({ error: 'GIT_UNDO_FAILED', message: error.stderr || error.message || 'Failed to undo the commit.' });
  }
});
