/**
 * GitHub connector for the PC host (free GitHub REST API, personal access token).
 *
 * The token is stored on the PC in the user's app-data folder (owner-only file), never in a
 * repository's .git/config or remote URL. Git commands run by the host (Git tab and terminal
 * sessions started afterwards) get it through GIT_CONFIG_* environment variables as an HTTP
 * Authorization header scoped to https://github.com/.
 */
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const API_BASE = () => (process.env.LAZY_TERMINAL_GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
const GIT_HOST = () => (process.env.LAZY_TERMINAL_GITHUB_GIT_HOST || 'https://github.com/').replace(/\/?$/, '/');

export interface GithubUser {
  login: string;
  name: string | null;
  htmlUrl: string;
}

export interface CreatedRepo {
  fullName: string;
  htmlUrl: string;
  cloneUrl: string;
  private: boolean;
  defaultBranch: string;
  pushed?: { branch: string; output: string } | null;
}

function dataDir(): string {
  if (process.env.LAZY_TERMINAL_DATA_DIR) return process.env.LAZY_TERMINAL_DATA_DIR;
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LazyTerminal');
  }
  return path.join(os.homedir(), '.config', 'lazy-terminal');
}

const tokenFile = () => path.join(dataDir(), 'github.json');

function readToken(): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(tokenFile(), 'utf8'));
    return typeof parsed?.token === 'string' && parsed.token ? parsed.token : null;
  } catch {
    return null;
  }
}

/** Export (or clear) the git auth header in this process's environment. */
function applyGitEnv(token: string | null): void {
  for (const key of Object.keys(process.env)) {
    if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)) delete process.env[key];
  }
  if (!token) return;
  const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = `http.${GIT_HOST()}.extraheader`;
  process.env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basic}`;
}

export function loadGithubToken(): void {
  applyGitEnv(readToken());
}

async function githubRequest<T>(method: string, apiPath: string, token: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE()}${apiPath}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'LazyTerminal-PC-Host',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const detail =
      json?.errors?.map((e: any) => e.message || e.code).filter(Boolean).join('; ') || json?.message || text;
    const err = new Error(
      res.status === 401
        ? 'GitHub rejected the token. Create a new one and connect again.'
        : `GitHub error ${res.status}: ${detail}`,
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return json as T;
}

export async function getGithubStatus(): Promise<{ connected: boolean; user: GithubUser | null; error?: string }> {
  const token = readToken();
  if (!token) return { connected: false, user: null };
  try {
    const u = await githubRequest<any>('GET', '/user', token);
    return { connected: true, user: { login: u.login, name: u.name ?? null, htmlUrl: u.html_url } };
  } catch (err) {
    return { connected: false, user: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Verify a token with GitHub, then store it. */
export async function connectGithub(token: string): Promise<GithubUser> {
  const clean = token.trim();
  if (!/^[A-Za-z0-9_]{20,255}$/.test(clean)) {
    throw new Error('That does not look like a GitHub token (it should start with ghp_ or github_pat_).');
  }
  const u = await githubRequest<any>('GET', '/user', clean);
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(tokenFile(), JSON.stringify({ token: clean, login: u.login }, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    fs.chmodSync(tokenFile(), 0o600);
  } catch {
    // no-op on Windows (file is in the user's own AppData)
  }
  applyGitEnv(clean);
  return { login: u.login, name: u.name ?? null, htmlUrl: u.html_url };
}

export function disconnectGithub(): void {
  try {
    fs.unlinkSync(tokenFile());
  } catch {
    // already gone
  }
  applyGitEnv(null);
}

function runGit(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env: process.env, windowsHide: true, maxBuffer: 4 * 1024 * 1024, timeout: 120_000 },
      (error, stdout, stderr) => {
        if (error) reject(Object.assign(new Error((stderr || error.message).trim()), { stdout, stderr }));
        else resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      });
  });
}

/**
 * Create a repository on the connected account. If `pushFromPath` is a folder on the PC, it is
 * made a git repo if needed, gets `origin` pointing at the new repository, and its current branch
 * is pushed.
 */
export async function createGithubRepo(opts: {
  name: string;
  description?: string;
  private?: boolean;
  pushFromPath?: string;
}): Promise<CreatedRepo> {
  const token = readToken();
  if (!token) throw new Error('Connect GitHub first.');
  const name = opts.name.trim();
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) {
    throw new Error('Repository names can use letters, numbers, ".", "-" and "_" only.');
  }

  const repo = await githubRequest<any>('POST', '/user/repos', token, {
    name,
    description: opts.description?.trim() || undefined,
    private: opts.private !== false,
    auto_init: false,
  });

  const created: CreatedRepo = {
    fullName: repo.full_name,
    htmlUrl: repo.html_url,
    cloneUrl: repo.clone_url,
    private: Boolean(repo.private),
    defaultBranch: repo.default_branch || 'main',
    pushed: null,
  };

  if (opts.pushFromPath) {
    const dir = opts.pushFromPath;
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(`Repository created (${created.htmlUrl}) but folder "${dir}" was not found to push.`);
    }
    const isRepo = await runGit(['rev-parse', '--is-inside-work-tree'], dir).then(() => true, () => false);
    if (!isRepo) {
      await runGit(['init', '-b', 'main'], dir);
    }
    const hasCommit = await runGit(['rev-parse', '--verify', 'HEAD'], dir).then(() => true, () => false);
    if (!hasCommit) {
      await runGit(['add', '-A'], dir);
      await runGit(['commit', '--allow-empty', '-m', 'Initial commit'], dir);
    }
    const remotes = (await runGit(['remote'], dir)).stdout.split(/\s+/).filter(Boolean);
    if (remotes.includes('origin')) {
      await runGit(['remote', 'set-url', 'origin', created.cloneUrl], dir);
    } else {
      await runGit(['remote', 'add', 'origin', created.cloneUrl], dir);
    }
    const branch = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], dir)).stdout || 'main';
    const push = await runGit(['push', '-u', 'origin', branch], dir);
    created.pushed = { branch, output: `${push.stdout}\n${push.stderr}`.trim() };
  }

  return created;
}
