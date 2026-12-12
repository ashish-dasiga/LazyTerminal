/**
 * GitHub connector for the PC host (free GitHub REST API, personal access token).
 *
 * The token is stored on the PC in the user's app-data folder (owner-only file), never in a
 * repository's .git/config or remote URL. Git commands run by the host (Git tab and terminal
 * sessions started afterwards) get it through GIT_CONFIG_* environment variables as an HTTP
 * Authorization header scoped to https://github.com/.
 */
import { execFile, spawn } from 'child_process';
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
  /** Folder on the PC the new repository was cloned into. */
  clonedTo?: string | null;
}

export interface GithubRepoSummary {
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  description: string | null;
  htmlUrl: string;
  updatedAt: string;
  /** The signed-in account is an admin of this repository (only admins can delete it). */
  canAdmin: boolean;
}

/** Thrown when the token is not allowed to delete repositories. */
export class MissingDeleteScopeError extends Error {
  code = 'MISSING_DELETE_SCOPE';
  constructor(message: string) {
    super(message);
  }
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

/**
 * A git author identity for the connected GitHub account, using GitHub's private noreply email
 * (<id>+<login>@users.noreply.github.com) so commits link to the account without exposing an
 * address. null when GitHub isn't connected.
 */
export async function getGithubCommitIdentity(): Promise<{ name: string; email: string } | null> {
  const token = readToken();
  if (!token) return null;
  try {
    const u = await githubRequest<any>('GET', '/user', token);
    if (!u?.login) return null;
    const email = u.id ? `${u.id}+${u.login}@users.noreply.github.com` : `${u.login}@users.noreply.github.com`;
    return { name: u.name || u.login, email };
  } catch {
    return null;
  }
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
    throw new Error('That does not look like a GitHub token (it should start with ghp_, gho_ or github_pat_).');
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
  /** Clone the new repository into this parent folder (ignored when pushing a folder). */
  cloneTo?: string;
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
    // A README makes the new repository clonable right away.
    auto_init: Boolean(opts.cloneTo && !opts.pushFromPath),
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
  } else if (opts.cloneTo) {
    const cloned = await cloneGithubRepo({ repo: created.fullName, parentDir: opts.cloneTo });
    created.clonedTo = cloned.path;
  }

  return created;
}

// ---------------------------------------------------------------------------
// Sign in with the GitHub login that is already on this PC (free, no token to paste)
// ---------------------------------------------------------------------------

function runWithInput(
  command: string,
  args: string[],
  input: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let child;
    try {
      child = spawn(command, args, { env, windowsHide: false, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      resolve({ code: null, stdout: '' });
      return;
    }
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => (stdout += d));
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: null, stdout: '' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout });
    });
    child.stdin.end(input);
  });
}

/** Environment for git/gh without Lazy Terminal's own GitHub auth header. */
function plainEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)) delete env[key];
  }
  return env;
}

/**
 * Finds a GitHub sign-in that already exists on this PC:
 *  1. the GitHub CLI (`gh auth token`), if installed and signed in;
 *  2. Git's credential helper (Git Credential Manager, installed with Git for Windows).
 * With `interactive`, Git Credential Manager may open GitHub's sign-in page in the PC's browser
 * if nobody is signed in yet. Both are free and use GitHub's own sign-in.
 */
export async function findLocalGithubToken(interactive: boolean): Promise<{ token: string; source: string } | null> {
  const host = new URL(GIT_HOST()).host;
  const gh = await runWithInput('gh', ['auth', 'token', '--hostname', host], '', plainEnv({ GH_PROMPT_DISABLED: '1' }), 8000);
  const ghToken = gh.code === 0 ? gh.stdout.trim().split(/\s+/)[0] : '';
  if (ghToken && /^[A-Za-z0-9_]{20,255}$/.test(ghToken)) return { token: ghToken, source: 'GitHub CLI' };

  const request = `protocol=https\nhost=${host}\n\n`;
  const env = plainEnv({
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: interactive ? 'auto' : 'never',
    GCM_GUI_PROMPT: interactive ? 'true' : 'false',
  });
  const fill = await runWithInput('git', ['credential', 'fill'], request, env, interactive ? 5 * 60_000 : 10_000);
  if (fill.code !== 0) return null;
  const fields = Object.fromEntries(
    fill.stdout
      .split(/\r?\n/)
      .map((l) => l.split('='))
      .filter((p) => p.length >= 2)
      .map(([k, ...v]) => [k, v.join('=')]),
  );
  const password = fields.password || '';
  if (!/^[A-Za-z0-9_]{20,255}$/.test(password)) return null;
  // Tell the credential helper the login worked so it keeps it.
  await runWithInput('git', ['credential', 'approve'], `${fill.stdout.trim()}\n\n`, env, 10_000);
  return { token: password, source: process.platform === 'win32' ? 'Git Credential Manager' : 'Git credential helper' };
}

/** Connect using the GitHub login already on this PC. */
export async function signInWithLocalGithub(interactive: boolean): Promise<{ user: GithubUser; source: string }> {
  const found = await findLocalGithubToken(interactive);
  if (!found) {
    throw new Error(
      interactive
        ? process.platform === 'darwin'
          ? 'No GitHub sign-in found on the Mac. On the Mac, run "gh auth login" (GitHub CLI: brew install gh), or install Git Credential Manager (brew install --cask git-credential-manager), then try again.'
          : 'No GitHub sign-in finished on the PC. Make sure Git for Windows is installed (it includes Git Credential Manager), then try again and finish the sign-in window on the PC.'
        : 'No GitHub sign-in found on this PC yet.',
    );
  }
  const user = await connectGithub(found.token);
  return { user, source: found.source };
}

export async function listGithubRepos(): Promise<GithubRepoSummary[]> {
  const token = readToken();
  if (!token) throw new Error('Connect GitHub first.');
  const repos = await githubRequest<any[]>(
    'GET',
    '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member',
    token,
  );
  return (repos || []).map((r) => ({
    fullName: r.full_name,
    name: r.name,
    owner: r.owner?.login || String(r.full_name || '').split('/')[0],
    private: Boolean(r.private),
    description: r.description ?? null,
    htmlUrl: r.html_url,
    updatedAt: r.updated_at,
    canAdmin: Boolean(r.permissions?.admin),
  }));
}

/**
 * The OAuth scopes of a classic token or OAuth app token (GitHub CLI, Git Credential Manager),
 * from GitHub's X-OAuth-Scopes header. null for fine-grained tokens, which have no scopes header.
 */
export async function getTokenScopes(token: string): Promise<string[] | null> {
  const res = await fetch(`${API_BASE()}/user`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'LazyTerminal-PC-Host',
    },
    signal: AbortSignal.timeout(20_000),
  });
  const header = res.headers.get('x-oauth-scopes');
  if (header === null) return null;
  return header
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const DELETE_SCOPE_HELP =
  'Your GitHub sign-in is not allowed to delete repositories (GitHub keeps that separate, as the "delete_repo" permission). ' +
  'To allow it: run "gh auth refresh -h github.com -s delete_repo" on the PC and sign in again here, ' +
  'or create a token with the delete_repo box ticked and paste it.';

/**
 * Permanently delete a repository on GitHub. Like GitHub's own page, the person must type the
 * full name (owner/name) to confirm. Needs admin rights on the repository and a token with the
 * delete_repo scope (classic/OAuth) or "Administration: write" (fine-grained).
 */
export async function deleteGithubRepo(opts: { repo: string; confirm: string }): Promise<{ deleted: string }> {
  const token = readToken();
  if (!token) throw new Error('Connect GitHub first.');
  const { owner, name } = parseRepoRef(opts.repo);
  const fullName = `${owner}/${name}`;
  if ((opts.confirm || '').trim() !== fullName) {
    throw Object.assign(new Error(`To confirm, type the repository name exactly: ${fullName}`), { status: 400 });
  }

  let info: any;
  try {
    info = await githubRequest<any>('GET', `/repos/${owner}/${name}`, token);
  } catch (err) {
    if ((err as { status?: number }).status === 404) {
      throw Object.assign(new Error(`${fullName} was not found on GitHub (already deleted, or no access).`), { status: 404 });
    }
    throw err;
  }
  if (info?.permissions && info.permissions.admin !== true) {
    throw Object.assign(new Error(`Only an admin of ${fullName} can delete it, and this GitHub account is not one.`), {
      status: 403,
    });
  }

  const scopes = await getTokenScopes(token).catch(() => null);
  if (scopes && !scopes.includes('delete_repo')) {
    throw new MissingDeleteScopeError(DELETE_SCOPE_HELP);
  }

  try {
    await githubRequest<void>('DELETE', `/repos/${owner}/${name}`, token);
  } catch (err) {
    if ((err as { status?: number }).status === 403) throw new MissingDeleteScopeError(DELETE_SCOPE_HELP);
    throw err;
  }
  return { deleted: fullName };
}

/** "owner/name", https://github.com/owner/name(.git) or git@github.com:owner/name(.git). */
export function parseRepoRef(ref: string): { owner: string; name: string } {
  const clean = ref.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const m =
    clean.match(/^(?:https?:\/\/[^/]+\/|git@[^:]+:)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/) || null;
  if (!m || m[2] === '.' || m[2] === '..') {
    throw new Error('Enter a repository as owner/name or paste its GitHub URL.');
  }
  return { owner: m[1], name: m[2] };
}

/** Clone a repository into `parentDir/<name>` with the connected account's access. */
export async function cloneGithubRepo(opts: { repo: string; parentDir: string }): Promise<{ path: string; fullName: string }> {
  const { owner, name } = parseRepoRef(opts.repo);
  fs.mkdirSync(opts.parentDir, { recursive: true });
  const dest = path.join(opts.parentDir, name);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
    throw Object.assign(new Error(`The folder ${dest} already exists and is not empty.`), { status: 409, path: dest });
  }
  const url = `${GIT_HOST()}${owner}/${name}.git`;
  await new Promise<void>((resolve, reject) => {
    execFile(
      'git',
      ['clone', '--', url, dest],
      { cwd: opts.parentDir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 15 * 60_000 },
      (error, _stdout, stderr) => {
        if (!error) return resolve();
        const msg = (stderr || error.message).trim();
        reject(
          new Error(
            /not found|could not read|Authentication failed|403/i.test(msg)
              ? `Could not clone ${owner}/${name}: GitHub said no access. Check the name, or connect the GitHub account that owns it. (${msg.split(/\r?\n/).pop()})`
              : `git clone failed: ${msg}`,
          ),
        );
      },
    );
  });
  return { path: dest, fullName: `${owner}/${name}` };
}
