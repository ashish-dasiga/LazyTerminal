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

function readStoredKeys(): Record<string, string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(keysFile(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Export stored keys into this process's environment (does not override keys already set). */
export function loadStoredApiKeys(): void {
  const stored = readStoredKeys();
  for (const envName of Object.values(API_KEY_ENV)) {
    if (envName && stored[envName] && !process.env[envName]) {
      process.env[envName] = stored[envName];
    }
  }
}

/** Save (or clear, with an empty key) the API key for a provider. */
export function saveApiKey(provider: AuthProviderId, key: string): { envName: string; cleared: boolean } {
  const envName = API_KEY_ENV[provider];
  if (!envName) {
    throw new Error(`${provider} does not support API key sign-in.`);
  }
  const clean = key.trim();
  if (clean && !/^[\x21-\x7e]{8,512}$/.test(clean)) {
    throw new Error('That does not look like a valid API key.');
  }
  const stored = readStoredKeys();
  if (clean) stored[envName] = clean;
  else delete stored[envName];

  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(keysFile(), JSON.stringify(stored, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(keysFile(), 0o600);
  } catch {
    // chmod is a no-op on Windows; the file lives in the user's own AppData folder
  }

  if (clean) process.env[envName] = clean;
  else delete process.env[envName];
  return { envName, cleared: !clean };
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
