/**
 * Sign-in for AI CLIs from the phone.
 *
 * - Browser sign-in: runs the CLI's own login command on the PC (`claude auth login`,
 *   `codex login`). The CLI opens a browser on the PC; the sign-in URL is also returned so the
 *   person can open it on the phone, and a code the page shows can be sent back to the CLI.
 * - API keys: stored on the PC in the user's app-data folder (owner-only file) and exported to
 *   the host process environment, so every AI session the host spawns picks them up.
 */
import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { resolveWindowsExecutableSpawn, withSpecEnv } from './aiProviders';
import { killProcessTree } from './terminalManager';

export type AuthProviderId = 'claude' | 'codex' | 'gemini' | 'antigravity';

const API_KEY_ENV: Record<AuthProviderId, string | null> = {
  claude: 'ANTHROPIC_API_KEY',
  codex: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  antigravity: null,
};

const LOGIN_ARGS: Record<AuthProviderId, string[] | null> = {
  claude: ['auth', 'login'],
  codex: ['login'],
  gemini: null,
  antigravity: null,
};

/** Whether the login page hands the person a code to paste back into the CLI. */
const ACCEPTS_PASTED_CODE: Record<AuthProviderId, boolean> = {
  claude: true,
  codex: false,
  gemini: false,
  antigravity: false,
};

const LOGIN_TIMEOUT_MS = 10 * 60_000;

export interface LoginState {
  provider: AuthProviderId;
  running: boolean;
  url: string | null;
  acceptsCode: boolean;
  exitCode: number | null;
  output: string[];
  message: string;
}

interface ActiveLogin {
  child: ChildProcess;
  state: LoginState;
  timer: NodeJS.Timeout;
}

const activeLogins = new Map<AuthProviderId, ActiveLogin>();
const finishedLogins = new Map<AuthProviderId, LoginState>();

export function isAuthProvider(id: string): id is AuthProviderId {
  return id === 'claude' || id === 'codex' || id === 'gemini' || id === 'antigravity';
}

export function getAuthCapabilities(provider: AuthProviderId) {
  return {
    browserLogin: Boolean(LOGIN_ARGS[provider]),
    acceptsCode: ACCEPTS_PASTED_CODE[provider],
    apiKeyEnv: API_KEY_ENV[provider],
  };
}

function dataDir(): string {
  if (process.env.LAZY_TERMINAL_DATA_DIR) return process.env.LAZY_TERMINAL_DATA_DIR;
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LazyTerminal');
  }
  return path.join(os.homedir(), '.config', 'lazy-terminal');
}

function keysFile(): string {
  return path.join(dataDir(), 'ai-keys.json');
}

/** Keys live in a .env file in the user's app-data folder on the PC (never in a repository). */
export function aiEnvFile(): string {
  return path.join(dataDir(), '.env');
}

function readLegacyKeys(): Record<string, string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(keysFile(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Minimal .env parser: KEY=value lines, optional quotes, # comments. */
export function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '');
    }
    out[m[1]] = value;
  }
  return out;
}

function readEnvFile(): Record<string, string> {
  try {
    return parseEnvText(fs.readFileSync(aiEnvFile(), 'utf8'));
  } catch {
    return {};
  }
}

function readStoredKeys(): Record<string, string> {
  return { ...readLegacyKeys(), ...readEnvFile() };
}

/** Variables Lazy Terminal reads from its .env file. */
const STORED_ENV_NAMES = [
  ...(Object.values(API_KEY_ENV).filter(Boolean) as string[]),
  'GEMINI_MODEL',
];

/** Export stored keys into this process's environment (does not override keys already set). */
export function loadStoredApiKeys(): void {
  const stored = readStoredKeys();
  for (const envName of STORED_ENV_NAMES) {
    if (stored[envName] && !process.env[envName]) {
      process.env[envName] = stored[envName];
    }
  }
}

/** Sets or removes KEY=value lines in the .env file, keeping every other line. */
function writeEnvValues(values: Record<string, string | null>): void {
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(aiEnvFile(), 'utf8').split(/\r?\n/);
  } catch {
    lines = ['# Lazy Terminal: API keys used by AI tools on this PC. Keep this file private.'];
  }
  for (const [name, value] of Object.entries(values)) {
    const idx = lines.findIndex((l) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(l));
    if (value === null) {
      if (idx >= 0) lines.splice(idx, 1);
    } else if (idx >= 0) {
      lines[idx] = `${name}=${value}`;
    } else {
      lines.push(`${name}=${value}`);
    }
  }
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(aiEnvFile(), `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(aiEnvFile(), 0o600);
  } catch {
    // chmod is a no-op on Windows; the file lives in the user's own AppData folder
  }
}

function removeLegacyKey(envName: string): void {
  const legacy = readLegacyKeys();
  if (!(envName in legacy)) return;
  delete legacy[envName];
  try {
    if (Object.keys(legacy).length === 0) fs.unlinkSync(keysFile());
    else fs.writeFileSync(keysFile(), JSON.stringify(legacy, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // ignore
  }
}

const GEMINI_API_BASE = () =>
  (process.env.LAZY_TERMINAL_GEMINI_API || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');

/**
 * Checks a Google AI Studio key with the free "list models" call (costs nothing, uses no quota
 * for generation) and picks a Flash model, since free-tier keys only get Flash models.
 */
export async function verifyGeminiKey(key: string): Promise<{ model: string | null }> {
  const res = await fetch(`${GEMINI_API_BASE()}/v1beta/models?pageSize=200`, {
    headers: { 'x-goog-api-key': key },
    signal: AbortSignal.timeout(15_000),
  }).catch((err: unknown) => {
    throw new Error(`Could not reach Google to check the key: ${err instanceof Error ? err.message : String(err)}`);
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new Error('Google rejected this key. Copy it again from aistudio.google.com/apikey.');
  }
  if (!res.ok) throw new Error(`Google returned HTTP ${res.status} while checking the key.`);
  const body = (await res.json().catch(() => ({}))) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  };
  const flash = (body.models || [])
    .map((m) => ({ id: String(m.name || '').replace(/^models\//, ''), methods: m.supportedGenerationMethods || [] }))
    .filter(
      (m) =>
        /flash/i.test(m.id) &&
        !/image|tts|audio|live|embedding|exp|preview|thinking/i.test(m.id) &&
        (m.methods.length === 0 || m.methods.includes('generateContent')),
    )
    .map((m) => m.id);
  const pick = (re: RegExp) => flash.filter((id) => re.test(id)).sort().reverse()[0];
  const model = pick(/^gemini-[\d.]+-flash$/) || pick(/flash-latest$/) || pick(/flash(?!-lite)/) || flash.sort().reverse()[0] || null;
  return { model };
}

/** Save (or clear, with an empty key) the API key for a provider in the PC's .env file. */
export async function saveApiKey(
  provider: AuthProviderId,
  key: string,
): Promise<{ envName: string; cleared: boolean; envFile: string; model?: string | null }> {
  const envName = API_KEY_ENV[provider];
  if (!envName) {
    throw new Error(`${provider} does not support API key sign-in.`);
  }
  const clean = key.trim();
  if (clean && !/^[\x21-\x7e]{8,512}$/.test(clean)) {
    throw new Error('That does not look like a valid API key.');
  }

  let model: string | null | undefined;
  const updates: Record<string, string | null> = { [envName]: clean || null };
  if (clean && provider === 'gemini') {
    ({ model } = await verifyGeminiKey(clean));
    // Free-tier keys only work with Flash models; pin one unless the user chose a model.
    const userModel = readEnvFile().GEMINI_MODEL;
    if (model && !userModel) {
      updates.GEMINI_MODEL = model;
      process.env.GEMINI_MODEL = model;
    }
  }
  if (!clean && provider === 'gemini') {
    updates.GEMINI_MODEL = null;
    delete process.env.GEMINI_MODEL;
  }
  writeEnvValues(updates);
  removeLegacyKey(envName);

  if (clean) process.env[envName] = clean;
  else delete process.env[envName];
  return { envName, cleared: !clean, envFile: aiEnvFile(), ...(model !== undefined ? { model } : {}) };
}

function snapshot(provider: AuthProviderId): LoginState | null {
  const active = activeLogins.get(provider);
  if (active) return { ...active.state, output: [...active.state.output] };
  const done = finishedLogins.get(provider);
  return done ? { ...done, output: [...done.output] } : null;
}

export function getLoginState(provider: AuthProviderId): LoginState | null {
  return snapshot(provider);
}

/**
 * Start the CLI's browser sign-in on the PC. Resolves once the CLI prints its sign-in URL
 * (or after a few seconds if it prints none).
 */
export function startBrowserLogin(provider: AuthProviderId, executablePath: string): Promise<LoginState> {
  const args = LOGIN_ARGS[provider];
  if (!args) {
    return Promise.reject(new Error(`${provider} has no browser sign-in command. Use an API key instead.`));
  }

  cancelLogin(provider);
  finishedLogins.delete(provider);

  const spec = resolveWindowsExecutableSpawn(executablePath, args);
  const child = spawn(spec.command, spec.args, {
    cwd: os.homedir(),
    env: withSpecEnv(spec, { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const state: LoginState = {
    provider,
    running: true,
    url: null,
    acceptsCode: ACCEPTS_PASTED_CODE[provider],
    exitCode: null,
    output: [],
    message: 'Starting sign-in on your PC...',
  };

  const timer = setTimeout(() => cancelLogin(provider), LOGIN_TIMEOUT_MS);
  activeLogins.set(provider, { child, state, timer });

  return new Promise<LoginState>((resolve) => {
    let resolved = false;
    const finish = () => {
      if (!resolved) {
        resolved = true;
        resolve(snapshot(provider) || state);
      }
    };

    const onText = (chunk: Buffer | string) => {
      // eslint-disable-next-line no-control-regex
      const text = chunk.toString().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        state.output.push(t);
        if (state.output.length > 40) state.output.shift();
        const url = t.match(/https:\/\/\S+/);
        if (url && !state.url) {
          state.url = url[0];
          state.message = state.acceptsCode
            ? 'A browser opened on your PC. Sign in there, or open the link on this phone and paste the code it shows.'
            : 'A browser opened on your PC. Finish signing in there.';
          finish();
        }
      }
    };
    child.stdout?.on('data', onText);
    child.stderr?.on('data', onText);
    child.stdin?.on('error', () => {});

    child.on('error', (err) => {
      state.running = false;
      state.exitCode = 1;
      state.message = `Could not start sign-in: ${err.message}`;
      clearTimeout(timer);
      activeLogins.delete(provider);
      finishedLogins.set(provider, state);
      finish();
    });

    child.on('exit', (code) => {
      state.running = false;
      state.exitCode = code ?? 1;
      state.message = code === 0 ? 'Signed in.' : state.message.startsWith('Sign-in cancelled')
        ? state.message
        : `Sign-in ended (exit code ${code ?? 'unknown'}).`;
      clearTimeout(timer);
      activeLogins.delete(provider);
      finishedLogins.set(provider, state);
      finish();
    });

    setTimeout(finish, 8000);
  });
}

/** Send the code from the sign-in page to the waiting CLI. */
export function submitLoginCode(provider: AuthProviderId, code: string): LoginState {
  const active = activeLogins.get(provider);
  if (!active || !active.child.stdin || active.child.stdin.destroyed) {
    throw new Error('No sign-in is waiting for a code. Start sign-in again.');
  }
  const clean = code.trim();
  if (!clean || clean.length > 2048 || /[\r\n]/.test(clean)) {
    throw new Error('Paste the code exactly as the sign-in page shows it.');
  }
  active.child.stdin.write(`${clean}\n`);
  active.state.message = 'Code sent. Waiting for the CLI to confirm...';
  return snapshot(provider)!;
}

export function cancelLogin(provider: AuthProviderId): void {
  const active = activeLogins.get(provider);
  if (!active) return;
  active.state.message = 'Sign-in cancelled.';
  clearTimeout(active.timer);
  // CLIs waiting for a pasted code ignore SIGTERM, and on Windows the CLI runs under a shim:
  // kill the whole tree.
  killProcessTree(active.child.pid);
}

export function cancelAllLogins(): void {
  for (const provider of Array.from(activeLogins.keys())) cancelLogin(provider);
}

// Don't leave a CLI login waiting in the background after the host exits.
process.once('exit', cancelAllLogins);
