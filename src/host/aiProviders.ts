import { spawn, spawnSync, ChildProcess } from 'child_process';
import { rememberSlashCommands, settingsArgs, type AiSessionSettings } from './aiConversations';
import {
  claudePermissionArgs,
  PERMISSION_REQUEST_MARKER,
  PermissionDenial,
  summarizeToolInput,
} from './aiPermissions';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { redactSecrets } from '../services/cliDetector';
import { LineType } from '../types/relay';

export type SupportedAiProviderId = 'claude' | 'gemini' | 'codex' | 'antigravity';

export interface ResolvedSpawnSpec {
  command: string;
  args: string[];
  resolvedViaNodeShim: boolean;
  scriptPath?: string;
  /** Extra environment the child needs (e.g. ELECTRON_RUN_AS_NODE when Node is the app's own exe). */
  env?: Record<string, string>;
}

/** Merges a spawn spec's extra environment into the child environment. */
export function withSpecEnv(
  spec: ResolvedSpawnSpec,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return spec.env ? { ...env, ...spec.env } : env;
}

let cachedSystemNode: string | null | undefined;

/** Finds a real node.exe / node on PATH or in the default Node.js install folder. */
function findSystemNode(): string | null {
  if (cachedSystemNode !== undefined) return cachedSystemNode;
  const names = process.platform === 'win32' ? ['node.exe'] : ['node'];
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'darwin') {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  }
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
      if (base) dirs.push(path.join(base, 'nodejs'));
    }
  }
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir.replace(/^"|"$/g, ''), name);
      try {
        if (fs.statSync(candidate).isFile()) {
          cachedSystemNode = candidate;
          return candidate;
        }
      } catch {
        // not here
      }
    }
  }
  cachedSystemNode = null;
  return null;
}

/**
 * Which Node runs an npm CLI's .js entry point. Inside the installed desktop app,
 * process.execPath is "Lazy Terminal.exe" (Electron), not Node: running a CLI script with it
 * starts a second copy of the app, which hits the single-instance lock and prints
 * "Another instance is already running. Exiting redundant process." with no CLI output.
 * Prefer the real Node on PATH, else run Electron in plain-Node mode.
 */
export function resolveNodeRuntime(): { command: string; env?: Record<string, string> } {
  const isElectron = Boolean((process.versions as Record<string, string | undefined>).electron);
  if (!isElectron) return { command: process.execPath };
  const systemNode = findSystemNode();
  if (systemNode) return { command: systemNode };
  return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

export interface ProviderAuthInspection {
  authStatus: 'authenticated' | 'unauthenticated' | 'unknown' | 'not_installed';
  authDetail?: string;
  launchSupported: boolean;
}

export interface ExecuteAiProviderTurnOptions {
  providerId: SupportedAiProviderId;
  executablePath: string;
  rawInput: string;
  workingDir: string;
  providerSessionId?: string;
  /** Model / effort picked with /model and /effort on the phone. */
  settings?: AiSessionSettings;
  envOverrides?: Record<string, string>;
  augmentedPath: string;
  timeoutMs: number;
  onLine: (type: LineType, content: string) => void;
  onSpawn?: (child: ChildProcess) => void;
  isCancelled?: () => boolean;
}

export interface ExecuteAiProviderTurnResult {
  exitCode: number;
  nextProviderSessionId?: string;
}

/**
 * Resolves a Windows executable or npm `.cmd` wrapper into a direct `shell: false` spawn spec.
 * For npm `.cmd` wrappers (like `gemini.cmd` and `codex.cmd`), extracts the underlying Node `.js`
 * entrypoint so prompts with spaces, quotes, `&`, `|`, `%`, or newlines are passed via OS argv
 * without any `cmd.exe` shell interpolation or metacharacter mangling.
 */
export function resolveWindowsExecutableSpawn(
  executablePath: string,
  args: string[],
): ResolvedSpawnSpec {
  const isWinBatch =
    process.platform === 'win32' && /\.(cmd|bat)$/i.test(executablePath);

  if (isWinBatch) {
    try {
      const wrapperContent = fs.readFileSync(executablePath, 'utf8');
      const shimMatch = wrapperContent.match(
        /(?:%dp0%|%~dp0)[\\/]?([^"\r\n]+?\.(?:m|c)?js)/i,
      );
      if (shimMatch && shimMatch[1]) {
        const baseDir = path.dirname(executablePath);
        const candidateScript = path.resolve(baseDir, shimMatch[1]);
        if (fs.existsSync(candidateScript) && fs.statSync(candidateScript).isFile()) {
          const localNode = path.join(baseDir, 'node.exe');
          const runtime =
            fs.existsSync(localNode) && fs.statSync(localNode).isFile()
              ? { command: localNode }
              : resolveNodeRuntime();
          return {
            command: runtime.command,
            args: [candidateScript, ...args],
            resolvedViaNodeShim: true,
            scriptPath: candidateScript,
            ...(runtime.env ? { env: runtime.env } : {}),
          };
        }
      }
    } catch {
      // Fall back to ComSpec without shell interpolation below
    }

    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', executablePath, ...args],
      resolvedViaNodeShim: false,
    };
  }

  return {
    command: executablePath,
    args,
    resolvedViaNodeShim: false,
  };
}

/**
 * Tokenizes a CLI command string while respecting single and double quotes.
 */
export function tokenizeCliInput(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\' && i + 1 < input.length && input[i + 1] === quote) {
        current += quote;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // Process already exited
  }
}

function probeCommandOutput(
  executablePath: string,
  args: string[],
  timeoutMs = 4500,
): { status: number | null; stdout: string; stderr: string } {
  const spec = resolveWindowsExecutableSpawn(executablePath, args);
  const res = spawnSync(spec.command, spec.args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
    windowsHide: true,
    env: withSpecEnv(spec, {
      ...process.env,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    }),
  });
  return {
    status: res.status,
    stdout: String(res.stdout || ''),
    stderr: String(res.stderr || ''),
  };
}

/** Claude Code keeps its config (and, on Windows/Linux, its sign-in) here. */
function claudeConfigDir(): string {
  const custom = (process.env.CLAUDE_CONFIG_DIR || '').trim();
  return custom || path.join(os.homedir(), '.claude');
}

/**
 * True when Claude Code on this PC is signed in with a Claude account (Pro/Max/Team), read from
 * its credentials file without running it. macOS keeps the sign-in in the Keychain instead, so
 * there `claude auth status` decides. Never reads or returns the token itself.
 */
export function hasClaudeAccountLoginOnPc(): boolean {
  try {
    const file = path.join(claudeConfigDir(), '.credentials.json');
    if (!fs.existsSync(file) || fs.statSync(file).size < 20 || fs.statSync(file).size > 1_000_000) return false;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const oauth = parsed?.claudeAiOauth;
    return Boolean(oauth && (oauth.refreshToken || oauth.accessToken));
  } catch {
    return false;
  }
}

/** Set when `claude auth status` reported a Claude account sign-in (Mac keeps it in the Keychain). */
let claudeAccountLoginReported = false;

/** Env settings that send Claude Code to an API key or another provider instead of the account. */
const CLAUDE_PROVIDER_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
];

/** True for model names Claude Code accepts with a Claude account (aliases or claude-* ids). */
export function isClaudeAccountModel(model: string): boolean {
  return /^(default|best|sonnet|opus|haiku|opusplan|sonnet\[1m\]|opus\[1m\]|claude-[\w.\-\[\]]+)$/i.test(model.trim());
}

/** The model Claude Code's user settings pick, if any (~/.claude/settings.json "model"). */
function claudeSettingsModel(): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(claudeConfigDir(), 'settings.json'), 'utf8'));
    return typeof parsed?.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null;
  } catch {
    return null;
  }
}

/**
 * How a phone prompt should run Claude Code. With a Claude account signed in on the PC, prompts
 * use that account: API keys and other-provider settings (e.g. an OpenRouter base URL and model)
 * are left out, and a non-Claude model from settings.json is replaced with Sonnet. This applies
 * only to runs started from the phone; nothing on the PC is changed.
 * LAZY_TERMINAL_CLAUDE_KEEP_PC_PROVIDER=1 keeps the PC's own provider settings instead.
 */
export function claudeAccountRunPlan(envOverrides?: Record<string, string>): {
  useAccount: boolean;
  dropEnv: string[];
  modelArgs: string[];
} {
  const keep = process.env.LAZY_TERMINAL_CLAUDE_KEEP_PC_PROVIDER === '1';
  const account = hasClaudeAccountLoginOnPc() || claudeAccountLoginReported;
  if (keep || !account || envOverrides?.ANTHROPIC_API_KEY) return { useAccount: false, dropEnv: [], modelArgs: [] };
  const envModel = (process.env.ANTHROPIC_MODEL || '').trim();
  const settingsModel = claudeSettingsModel();
  const configured = settingsModel || '';
  const needsModel = (envModel && !isClaudeAccountModel(envModel) && !configured) || (configured && !isClaudeAccountModel(configured));
  return { useAccount: true, dropEnv: CLAUDE_PROVIDER_ENV, modelArgs: needsModel ? ['--model', 'sonnet'] : [] };
}

/**
 * What prompts sent from the phone showed about each CLI's sign-in on this PC: a prompt that
 * got an answer proves the PC's sign-in works; an auth error proves it doesn't. Used for CLIs
 * whose sign-in can't be read without running them (Antigravity keeps it in the OS keyring).
 */
const observedAuth = new Map<string, { ok: boolean; at: number }>();

export function recordObservedAuth(providerId: string, ok: boolean): void {
  observedAuth.set(providerId.toLowerCase(), { ok, at: Date.now() });
}

export function clearObservedAuth(providerId?: string): void {
  if (providerId) observedAuth.delete(providerId.toLowerCase());
  else observedAuth.clear();
}

const AUTH_FAILURE_RE =
  /not logged in|please run \/login|authentication[ _](required|failed)|invalid api key|unauthori[sz]ed|\b401\b|sign.?in required|login required/i;

/** Detail shown for a CLI that will use whatever sign-in the PC already has. */
const USES_PC_SIGNIN = 'Uses the sign-in already on this PC. Send a prompt to start.';

/**
 * Inspects real Windows authentication/configuration state for a CLI provider without exposing secrets.
 */
export function inspectProviderAuth(
  providerId: string,
  executablePath: string | null | undefined,
): ProviderAuthInspection {
  if (!executablePath) {
    return {
      authStatus: 'not_installed',
      authDetail: 'Executable not found on the PC\'s PATH',
      launchSupported: false,
    };
  }

  const normalized = providerId.toLowerCase();
  const home = os.homedir();

  if (normalized === 'claude') {
    // Signed in to Claude Code on the PC already: the phone uses that, no API key or billing.
    if (hasClaudeAccountLoginOnPc()) {
      return {
        authStatus: 'authenticated',
        authDetail: 'Signed in on this PC with your Claude account',
        launchSupported: true,
      };
    }
    if (process.env.CLAUDE_CODE_OAUTH_TOKEN) {
      return {
        authStatus: 'authenticated',
        authDetail: 'Claude account token configured on this PC',
        launchSupported: true,
      };
    }
    if (process.env.ANTHROPIC_API_KEY) {
      return {
        authStatus: 'authenticated',
        authDetail: 'Environment credential configured',
        launchSupported: true,
      };
    }

    // Claude Code can take several seconds to start on Windows (npm shim + Node), so give the
    // check time instead of reporting "not signed in" when it is just slow.
    const probe = probeCommandOutput(executablePath, ['auth', 'status'], 15_000);
    const trimmed = probe.stdout.trim();
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && parsed.loggedIn === true) {
        const method = typeof parsed.authMethod === 'string' ? parsed.authMethod : 'login';
        if (/claude\.ai|oauth|subscription/i.test(method)) claudeAccountLoginReported = true;
        return {
          authStatus: 'authenticated',
          authDetail: `Signed in on this PC (${method})`,
          launchSupported: true,
        };
      }
      return {
        authStatus: 'unauthenticated',
        authDetail: 'Not signed in. Use "Sign in" in CLI Tools on your phone, or run "claude auth login" on the PC.',
        launchSupported: true,
      };
    } catch {
      if (/logged\s*in.*true/i.test(trimmed)) {
        return {
          authStatus: 'authenticated',
          authDetail: 'Logged in',
          launchSupported: true,
        };
      }
      const seen = observedAuth.get('claude');
      if (seen) {
        return seen.ok
          ? { authStatus: 'authenticated', authDetail: 'Signed in on this PC', launchSupported: true }
          : {
              authStatus: 'unauthenticated',
              authDetail: 'Claude Code said it is not signed in on this PC. Sign in below, or run "claude" on the PC once.',
              launchSupported: true,
            };
      }
      return {
        authStatus: 'unknown',
        authDetail: USES_PC_SIGNIN,
        launchSupported: true,
      };
    }
  }

  if (normalized === 'gemini') {
    if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) {
      return {
        authStatus: 'authenticated',
        authDetail: `Google AI Studio key set${process.env.GEMINI_MODEL ? ` (model ${process.env.GEMINI_MODEL})` : ''}. Free while the key's Google Cloud project has no billing account.`,
        launchSupported: true,
      };
    }

    const geminiDir = path.join(home, '.gemini');
    const oauthCredsPath = path.join(geminiDir, 'oauth_creds.json');
    const accountsPath = path.join(geminiDir, 'google_accounts.json');

    try {
      const hasGoogleLogin =
        (fs.existsSync(oauthCredsPath) && fs.statSync(oauthCredsPath).size > 10) ||
        (fs.existsSync(accountsPath) &&
          (() => {
            const raw = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
            return Boolean(raw && (raw.active || (Array.isArray(raw.accounts) && raw.accounts.length > 0)));
          })());
      if (hasGoogleLogin) {
        // Since 18 June 2026 Google no longer serves Gemini CLI for free personal Google accounts
        // (only Code Assist Standard/Enterprise licences), so a Google login alone may not work.
        return {
          authStatus: 'unknown',
          authDetail:
            'Signed in with Google. Free personal accounts lost Gemini CLI access on 18 June 2026; if prompts fail, add a free AI Studio API key or use Antigravity instead.',
          launchSupported: true,
        };
      }
    } catch {
      // Ignore malformed local metadata
    }

    return {
      authStatus: 'unauthenticated',
      authDetail: 'Paste a free Google AI Studio API key below (aistudio.google.com/apikey). Google sign-in no longer has a free tier for Gemini CLI.',
      launchSupported: true,
    };
  }

  if (normalized === 'codex') {
    if (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY) {
      return {
        authStatus: 'authenticated',
        authDetail: 'API key configured (optional, billed by OpenAI)',
        launchSupported: true,
      };
    }

    const codexAuthPath = path.join(home, '.codex', 'auth.json');
    try {
      if (fs.existsSync(codexAuthPath) && fs.statSync(codexAuthPath).size > 10) {
        return {
          authStatus: 'authenticated',
          authDetail: 'Signed in on this PC (~/.codex)',
          launchSupported: true,
        };
      }
    } catch {
      // Ignore
    }

    const probe = probeCommandOutput(executablePath, ['login', 'status'], 15_000);
    const combined = `${probe.stdout}\n${probe.stderr}`;
    if (/logged in/i.test(combined) && !/not logged in/i.test(combined)) {
      return {
        authStatus: 'authenticated',
        authDetail: redactSecrets(combined.trim().split(/\r?\n/)[0] || 'Logged in'),
        launchSupported: true,
      };
    }

    return {
      authStatus: 'unauthenticated',
      authDetail: 'Not signed in. Use "Sign in" for Codex in CLI Tools on your phone, or run "codex login" on the PC.',
      launchSupported: true,
    };
  }

  if (normalized === 'antigravity' || normalized === 'agy') {
    // agy keeps its Google sign-in in the OS keyring, so it is only known once a prompt has run.
    const seen = observedAuth.get('antigravity');
    if (seen?.ok) {
      return { authStatus: 'authenticated', authDetail: 'Signed in on this PC with Google', launchSupported: true };
    }
    if (seen && !seen.ok) {
      return {
        authStatus: 'unauthenticated',
        authDetail: 'Antigravity is not signed in on this PC. Run "agy" once on the PC and sign in with Google.',
        launchSupported: true,
      };
    }
    return {
      authStatus: 'unknown',
      authDetail: USES_PC_SIGNIN,
      launchSupported: true,
    };
  }

  return {
    authStatus: 'unknown',
    launchSupported: true,
  };
}

const PROVIDER_BINARY_ALIASES: Record<SupportedAiProviderId, string[]> = {
  claude: ['claude', 'claude.exe', 'claude.cmd'],
  gemini: ['gemini', 'gemini.cmd', 'gemini.exe'],
  codex: ['codex', 'codex.cmd', 'codex.exe'],
  antigravity: ['antigravity', 'agy', 'agy.exe', 'agy.cmd'],
};

const DIRECT_SUBCOMMANDS = new Set([
  'auth',
  'login',
  'logout',
  'mcp',
  'doctor',
  'config',
  'update',
  'exec',
  'skills',
  'extensions',
  'hooks',
]);

function parseProviderInput(
  providerId: SupportedAiProviderId,
  rawInput: string,
): { mode: 'direct_args'; args: string[] } | { mode: 'prompt'; prompt: string } {
  const trimmed = rawInput.trim();
  const tokens = tokenizeCliInput(trimmed);
  if (tokens.length > 0) {
    const firstLower = tokens[0].toLowerCase();
    const aliases = PROVIDER_BINARY_ALIASES[providerId];
    if (aliases.includes(firstLower)) {
      if (tokens.length === 1) {
        return { mode: 'direct_args', args: ['--version'] };
      }
      const second = tokens[1];
      if (second.startsWith('-') || DIRECT_SUBCOMMANDS.has(second.toLowerCase())) {
        return { mode: 'direct_args', args: tokens.slice(1) };
      }
      // e.g. `claude "Explain this folder"` -> prompt mode
      return { mode: 'prompt', prompt: tokens.slice(1).join(' ') };
    }
  }
  return { mode: 'prompt', prompt: trimmed };
}

function buildSafeChildEnv(
  augmentedPath: string,
  envOverrides?: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: augmentedPath,
    Path: augmentedPath,
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    TERM: 'xterm-256color',
  };

  if (envOverrides) {
    for (const [k, v] of Object.entries(envOverrides)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
        env[k] = String(v);
      }
    }
  }
  return env;
}

function emitMultiline(
  onLine: (type: LineType, content: string) => void,
  type: LineType,
  rawText: string,
): void {
  const safe = redactSecrets(rawText);
  const lines = safe.split(/\r?\n/);
  for (const line of lines) {
    if (line.trim().length > 0) {
      onLine(type, line);
    }
  }
}

async function runDirectArgsTurn(
  opts: ExecuteAiProviderTurnOptions,
  args: string[],
): Promise<ExecuteAiProviderTurnResult> {
  const spec = resolveWindowsExecutableSpawn(opts.executablePath, args);
  const env = withSpecEnv(spec, buildSafeChildEnv(opts.augmentedPath, opts.envOverrides));

  return new Promise<ExecuteAiProviderTurnResult>((resolve) => {
    const child = spawn(spec.command, spec.args, {
      cwd: opts.workingDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    opts.onSpawn?.(child);

    let outRem = '';
    let errRem = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      opts.onLine('error', `[Command timed out after ${opts.timeoutMs}ms]`);
      killTree(child.pid);
    }, opts.timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk: string) => {
      outRem += chunk;
      const parts = outRem.split(/\r?\n/);
      outRem = parts.pop() ?? '';
      for (const line of parts) {
        if (line.trim().length > 0) {
          opts.onLine('output', redactSecrets(line));
        }
      }
    });

    child.stderr.on('data', (chunk: string) => {
      errRem += chunk;
      const parts = errRem.split(/\r?\n/);
      errRem = parts.pop() ?? '';
      for (const line of parts) {
        if (
          line.trim().length > 0 &&
          !/256-color support not detected|Ripgrep is not available/i.test(line)
        ) {
          opts.onLine('error', redactSecrets(line));
        }
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      opts.onLine('error', redactSecrets(err.message));
      resolve({ exitCode: 1, nextProviderSessionId: opts.providerSessionId });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (outRem.trim()) opts.onLine('output', redactSecrets(outRem));
      if (errRem.trim() && !/256-color support not detected|Ripgrep is not available/i.test(errRem)) {
        opts.onLine('error', redactSecrets(errRem));
      }
      resolve({
        exitCode: timedOut ? 124 : code ?? 1,
        nextProviderSessionId: opts.providerSessionId,
      });
    });
  });
}

async function runClaudePromptTurn(
  opts: ExecuteAiProviderTurnOptions,
  prompt: string,
): Promise<ExecuteAiProviderTurnResult> {
  const plan = claudeAccountRunPlan(opts.envOverrides);
  const cliArgs = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    // A model picked with /model wins over the default this app would otherwise pass.
    ...(opts.settings?.model ? [] : plan.modelArgs),
    ...settingsArgs('claude', opts.settings),
    // Print mode cannot show Claude's own approval prompts, so pre-approve shell commands and file
    // edits, and send anything else Claude gets denied to the phone for approval (aiPermissions.ts).
    ...claudePermissionArgs(),
    ...(opts.providerSessionId ? ['--resume', opts.providerSessionId] : []),
  ];
  const spec = resolveWindowsExecutableSpawn(opts.executablePath, cliArgs);
  const env = withSpecEnv(spec, buildSafeChildEnv(opts.augmentedPath, opts.envOverrides));
  // With an API key or another provider in the environment Claude Code bills that instead of the
  // Claude account signed in on the PC. When the PC has an account sign-in, use the account.
  for (const key of plan.dropEnv) delete env[key];

  return new Promise<ExecuteAiProviderTurnResult>((resolve) => {
    const child = spawn(spec.command, spec.args, {
      cwd: opts.workingDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    opts.onSpawn?.(child);

    let outRem = '';
    let errRem = '';
    let candidateSessionId: string | undefined;
    let sawTurnError = false;
    let timedOut = false;
    const emittedFingerprints = new Set<string>();

    const timer = setTimeout(() => {
      timedOut = true;
      opts.onLine('error', `[Claude Code timed out after ${opts.timeoutMs}ms]`);
      killTree(child.pid);
    }, opts.timeoutMs);

    const handleStdoutLine = (rawLine: string) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;

      if (!trimmed.startsWith('{')) {
        opts.onLine('output', redactSecrets(trimmed));
        return;
      }

      try {
        const evt = JSON.parse(trimmed);
        // Claude lists the slash commands this session can run (built-ins and the project's own).
        if (evt.type === 'system' && evt.subtype === 'init' && Array.isArray(evt.slash_commands)) {
          rememberSlashCommands('claude', evt.slash_commands);
        }
        if (typeof evt.session_id === 'string' && evt.session_id) {
          candidateSessionId = evt.session_id;
        }

        if (evt.type === 'assistant' && evt.message && Array.isArray(evt.message.content)) {
          const isApiErr = Boolean(evt.is_api_error_message || evt.error);
          if (isApiErr) sawTurnError = true;

          for (const block of evt.message.content) {
            if (block.type === 'tool_use' && block.name) {
              opts.onLine('system', `[Claude Tool: ${block.name}]`);
            } else if (block.type === 'text' && typeof block.text === 'string') {
              const cleanText = redactSecrets(block.text).trim();
              if (cleanText) {
                emittedFingerprints.add(cleanText);
                emitMultiline(opts.onLine, isApiErr ? 'error' : 'output', cleanText);
              }
            }
          }
          return;
        }

        if (evt.type === 'result') {
          const isError = Boolean(evt.is_error);
          if (Array.isArray(evt.permission_denials) && evt.permission_denials.length > 0) {
            const seen = new Set<string>();
            const denials: PermissionDenial[] = [];
            for (const d of evt.permission_denials) {
              const tool = typeof d?.tool_name === 'string' ? d.tool_name : '';
              if (!tool || seen.has(tool)) continue;
              seen.add(tool);
              denials.push({ tool, detail: redactSecrets(summarizeToolInput(d.tool_input)) });
            }
            if (denials.length > 0) {
              opts.onLine('system', `${PERMISSION_REQUEST_MARKER}${JSON.stringify({ provider: 'claude', denials })}`);
            }
          }
          if (isError) sawTurnError = true;
          if (typeof evt.result === 'string' && evt.result.trim()) {
            const cleanResult = redactSecrets(evt.result).trim();
            if (!emittedFingerprints.has(cleanResult)) {
              emittedFingerprints.add(cleanResult);
              emitMultiline(opts.onLine, isError ? 'error' : 'output', cleanResult);
            }
          }
          return;
        }
      } catch {
        opts.onLine('output', redactSecrets(trimmed));
      }
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk: string) => {
      outRem += chunk;
      const parts = outRem.split(/\r?\n/);
      outRem = parts.pop() ?? '';
      for (const line of parts) {
        handleStdoutLine(line);
      }
    });

    child.stderr.on('data', (chunk: string) => {
      errRem += chunk;
      const parts = errRem.split(/\r?\n/);
      errRem = parts.pop() ?? '';
      for (const line of parts) {
        const t = line.trim();
        if (!t) continue;
        // Suppress non-fatal internal model warning noise if structured JSON error follows
        if (t.startsWith('[claude-code:unrecognized_model]')) continue;
        opts.onLine('error', redactSecrets(t));
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      opts.onLine('error', redactSecrets(err.message));
      resolve({ exitCode: 1, nextProviderSessionId: opts.providerSessionId });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (outRem.trim()) handleStdoutLine(outRem);
      if (errRem.trim() && !errRem.trim().startsWith('[claude-code:unrecognized_model]')) {
        opts.onLine('error', redactSecrets(errRem.trim()));
      }
      const exitCode = timedOut ? 124 : code ?? (sawTurnError ? 1 : 0);
      resolve({
        exitCode,
        nextProviderSessionId:
          exitCode === 0 && !sawTurnError
            ? candidateSessionId || opts.providerSessionId
            : opts.providerSessionId,
      });
    });
  });
}

interface GeminiAttemptOutcome {
  exitCode: number;
  sessionId?: string;
  hitServiceUnavailable503: boolean;
  emittedAnyAssistantOutput: boolean;
}

function runGeminiSingleAttempt(
  opts: ExecuteAiProviderTurnOptions,
  prompt: string,
  modelOverride: string | undefined,
  allow503FastFallback: boolean,
): Promise<GeminiAttemptOutcome> {
  const configuredModel = modelOverride || opts.settings?.model || process.env.GEMINI_MODEL;
  const cliArgs = [
    '--skip-trust',
    ...(configuredModel ? ['-m', configuredModel] : []),
    ...(opts.providerSessionId ? ['--resume', opts.providerSessionId] : []),
    '-p',
    prompt,
    '-o',
    'stream-json',
  ];

  const spec = resolveWindowsExecutableSpawn(opts.executablePath, cliArgs);
  const env = withSpecEnv(spec, buildSafeChildEnv(opts.augmentedPath, opts.envOverrides));
  // With a free AI Studio key, use it even if an old Google sign-in is cached (free personal
  // Google sign-in no longer works for Gemini CLI). Never switches to anything paid.
  if (env.GEMINI_API_KEY && !env.GEMINI_DEFAULT_AUTH_TYPE) {
    env.GEMINI_DEFAULT_AUTH_TYPE = 'gemini-api-key';
  }

  return new Promise<GeminiAttemptOutcome>((resolve) => {
    const child = spawn(spec.command, spec.args, {
      cwd: opts.workingDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    opts.onSpawn?.(child);

    let outRem = '';
    let errRem = '';
    let assistantDeltaBuffer = '';
    let sessionId: string | undefined;
    let sawStructuredError = false;
    let hitServiceUnavailable503 = false;
    let emittedAnyAssistantOutput = false;
    let abortedFor503Fallback = false;
    let timedOut = false;
    const fatalStderrLines: string[] = [];

    const flushDeltaBuffer = () => {
      if (assistantDeltaBuffer.trim().length > 0) {
        emittedAnyAssistantOutput = true;
        emitMultiline(opts.onLine, 'output', assistantDeltaBuffer);
      }
      assistantDeltaBuffer = '';
    };

    const timer = setTimeout(() => {
      timedOut = true;
      flushDeltaBuffer();
      opts.onLine('error', `[Gemini CLI timed out after ${opts.timeoutMs}ms]`);
      killTree(child.pid);
    }, opts.timeoutMs);

    const handleStdoutLine = (rawLine: string) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
      if (!trimmed.startsWith('{')) {
        opts.onLine('output', redactSecrets(trimmed));
        return;
      }

      try {
        const evt = JSON.parse(trimmed);
        if (evt.type === 'init' && typeof evt.session_id === 'string') {
          sessionId = evt.session_id;
          return;
        }

        if (evt.type === 'message' && evt.role === 'assistant' && typeof evt.content === 'string') {
          assistantDeltaBuffer += evt.content;
          const parts = assistantDeltaBuffer.split(/\r?\n/);
          assistantDeltaBuffer = parts.pop() ?? '';
          for (const completeLine of parts) {
            if (completeLine.length > 0) {
              emittedAnyAssistantOutput = true;
              opts.onLine('output', redactSecrets(completeLine));
            }
          }
          return;
        }

        if (evt.type === 'tool_use' && evt.tool_name) {
          flushDeltaBuffer();
          opts.onLine('system', `[Gemini Tool: ${evt.tool_name}]`);
          return;
        }

        if (evt.type === 'result') {
          flushDeltaBuffer();
          if (evt.status === 'error') {
            sawStructuredError = true;
            const errMsg =
              typeof evt.error?.message === 'string'
                ? evt.error.message
                : 'Gemini CLI returned an error result.';
            if (/503|high demand|UNAVAILABLE/i.test(errMsg)) {
              hitServiceUnavailable503 = true;
              if (allow503FastFallback) {
                return;
              }
            }
            emitMultiline(opts.onLine, 'error', errMsg);
          }
          return;
        }
      } catch {
        opts.onLine('output', redactSecrets(trimmed));
      }
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk: string) => {
      outRem += chunk;
      const parts = outRem.split(/\r?\n/);
      outRem = parts.pop() ?? '';
      for (const line of parts) {
        handleStdoutLine(line);
      }
    });

    child.stderr.on('data', (chunk: string) => {
      errRem += chunk;
      const parts = errRem.split(/\r?\n/);
      errRem = parts.pop() ?? '';
      for (const line of parts) {
        const t = line.trim();
        if (!t) continue;
        if (/256-color support not detected|Ripgrep is not available/i.test(t)) {
          continue;
        }
        if (/status\s*[:=]?\s*503|high demand|Service Unavailable/i.test(t)) {
          hitServiceUnavailable503 = true;
          if (allow503FastFallback && !emittedAnyAssistantOutput && !abortedFor503Fallback) {
            abortedFor503Fallback = true;
            killTree(child.pid);
          }
          continue;
        }
        if (!t.startsWith('at ')) {
          fatalStderrLines.push(t);
        }
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      opts.onLine('error', redactSecrets(err.message));
      resolve({
        exitCode: 1,
        sessionId,
        hitServiceUnavailable503: false,
        emittedAnyAssistantOutput,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (outRem.trim()) handleStdoutLine(outRem);
      flushDeltaBuffer();

      if (abortedFor503Fallback) {
        resolve({
          exitCode: 1,
          sessionId,
          hitServiceUnavailable503: true,
          emittedAnyAssistantOutput,
        });
        return;
      }

      const exitCode = timedOut ? 124 : code ?? (sawStructuredError ? 1 : 0);
      if (exitCode !== 0 && !sawStructuredError && fatalStderrLines.length > 0) {
        emitMultiline(opts.onLine, 'error', fatalStderrLines.slice(0, 4).join('\n'));
      }

      resolve({
        exitCode,
        sessionId,
        hitServiceUnavailable503,
        emittedAnyAssistantOutput,
      });
    });
  });
}

async function runGeminiPromptTurn(
  opts: ExecuteAiProviderTurnOptions,
  prompt: string,
): Promise<ExecuteAiProviderTurnResult> {
  const hasExplicitModel = Boolean(
    process.env.GEMINI_MODEL || opts.envOverrides?.GEMINI_MODEL,
  );
  const first = await runGeminiSingleAttempt(opts, prompt, undefined, !hasExplicitModel);

  if (
    first.hitServiceUnavailable503 &&
    !first.emittedAnyAssistantOutput &&
    !hasExplicitModel &&
    !opts.isCancelled?.()
  ) {
    opts.onLine(
      'system',
      '[Gemini] Default auto model reported 503 high demand; retrying with gemini-3.5-flash-lite...',
    );
    const fallback = await runGeminiSingleAttempt(
      opts,
      prompt,
      'gemini-3.5-flash-lite',
      false,
    );
    return {
      exitCode: fallback.exitCode,
      nextProviderSessionId:
        fallback.exitCode === 0
          ? fallback.sessionId || opts.providerSessionId
          : opts.providerSessionId,
    };
  }

  return {
    exitCode: first.exitCode,
    nextProviderSessionId:
      first.exitCode === 0
        ? first.sessionId || opts.providerSessionId
        : opts.providerSessionId,
  };
}

interface JsonLinesTurnHandlers {
  label: string;
  /** Called for every JSON object on stdout. */
  onEvent: (evt: any) => void;
  /** stderr lines worth showing only if the turn fails. */
  keepStderr?: (line: string) => boolean;
}

/**
 * Runs one non-interactive CLI turn whose stdout is JSON Lines, streaming events as they arrive.
 * Non-JSON stdout lines are shown as plain output so nothing the CLI prints is lost.
 */
function runJsonLinesTurn(
  opts: ExecuteAiProviderTurnOptions,
  cliArgs: string[],
  handlers: JsonLinesTurnHandlers,
): Promise<{ exitCode: number; stderrTail: string[] }> {
  const spec = resolveWindowsExecutableSpawn(opts.executablePath, cliArgs);
  const env = withSpecEnv(spec, buildSafeChildEnv(opts.augmentedPath, opts.envOverrides));

  return new Promise((resolve) => {
    const child = spawn(spec.command, spec.args, {
      cwd: opts.workingDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    opts.onSpawn?.(child);

    let outRem = '';
    let errRem = '';
    let timedOut = false;
    const stderrTail: string[] = [];

    const timer = setTimeout(() => {
      timedOut = true;
      opts.onLine('error', `[${handlers.label} timed out after ${Math.round(opts.timeoutMs / 1000)}s]`);
      killTree(child.pid);
    }, opts.timeoutMs);

    const handleStdoutLine = (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      if (trimmed.startsWith('{')) {
        try {
          handlers.onEvent(JSON.parse(trimmed));
          return;
        } catch {
          // fall through: print as text
        }
      }
      opts.onLine('output', redactSecrets(raw.replace(/\s+$/, '')));
    };
    const handleStderrLine = (raw: string) => {
      const t = raw.trim();
      if (!t || /256-color support not detected|Ripgrep is not available/i.test(t)) return;
      if (!handlers.keepStderr || handlers.keepStderr(t)) {
        stderrTail.push(redactSecrets(t));
        if (stderrTail.length > 12) stderrTail.shift();
      }
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      outRem += chunk;
      const parts = outRem.split(/\r?\n/);
      outRem = parts.pop() ?? '';
      parts.forEach(handleStdoutLine);
    });
    child.stderr.on('data', (chunk: string) => {
      errRem += chunk;
      const parts = errRem.split(/\r?\n/);
      errRem = parts.pop() ?? '';
      parts.forEach(handleStderrLine);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      opts.onLine('error', `[${handlers.label}] could not start: ${redactSecrets(err.message)}`);
      resolve({ exitCode: 1, stderrTail });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (outRem.trim()) handleStdoutLine(outRem);
      if (errRem.trim()) handleStderrLine(errRem);
      resolve({ exitCode: timedOut ? 124 : code ?? 1, stderrTail });
    });
  });
}

/**
 * Codex CLI turn: `codex exec --json`, resumed with `codex exec ... resume <thread id>` so each
 * prompt continues the same Codex conversation. Uses the CLI's own saved sign-in (ChatGPT account
 * or whatever the user set up with `codex login`); Lazy Terminal never adds an API key.
 */
async function runCodexPromptTurn(
  opts: ExecuteAiProviderTurnOptions,
  prompt: string,
): Promise<ExecuteAiProviderTurnResult> {
  // Without a writable sandbox, `codex exec` is read-only and every file edit is refused.
  // workspace-write keeps Codex inside the working folder. Override with LAZY_TERMINAL_CODEX_SANDBOX
  // (read-only | workspace-write | danger-full-access).
  const sandbox = process.env.LAZY_TERMINAL_CODEX_SANDBOX || 'workspace-write';
  const common = ['exec', '--json', '--skip-git-repo-check', '--sandbox', sandbox, ...settingsArgs('codex', opts.settings)];
  const cliArgs = opts.providerSessionId
    ? [...common, 'resume', '--', opts.providerSessionId, prompt]
    : [...common, '--', prompt];

  let threadId: string | undefined;
  let sawFailure = false;
  let sawAnswer = false;

  const res = await runJsonLinesTurn(opts, cliArgs, {
    label: 'Codex CLI',
    onEvent: (evt) => {
      const type = String(evt?.type || '');
      if (type === 'thread.started' && typeof evt.thread_id === 'string') {
        threadId = evt.thread_id;
        return;
      }
      if (type === 'turn.failed' || type === 'error') {
        sawFailure = true;
        const msg = evt?.error?.message || evt?.message || 'Codex reported an error.';
        emitMultiline(opts.onLine, 'error', String(msg));
        return;
      }
      if (type !== 'item.started' && type !== 'item.completed') return;
      const item = evt.item || {};
      const itemType = String(item.type || item.item_type || '');
      if (type === 'item.started') {
        if (itemType === 'command_execution' && item.command) {
          opts.onLine('system', `[Codex runs] ${redactSecrets(String(item.command))}`);
        }
        return;
      }
      switch (itemType) {
        case 'agent_message':
        case 'assistant_message':
          if (typeof item.text === 'string' && item.text.trim()) {
            sawAnswer = true;
            emitMultiline(opts.onLine, 'output', item.text);
          }
          break;
        case 'command_execution': {
          const code = typeof item.exit_code === 'number' ? item.exit_code : undefined;
          if (code !== undefined && code !== 0) {
            opts.onLine('system', `[Codex command exited with ${code}]`);
          }
          break;
        }
        case 'file_change':
          for (const change of Array.isArray(item.changes) ? item.changes : []) {
            if (change?.path) opts.onLine('system', `[Codex ${change.kind || 'edited'}] ${change.path}`);
          }
          break;
        case 'mcp_tool_call':
          opts.onLine('system', `[Codex tool] ${item.server || ''} ${item.tool || ''}`.trim());
          break;
        case 'web_search':
          if (item.query) opts.onLine('system', `[Codex searched] ${item.query}`);
          break;
        case 'error':
          if (item.message) {
            sawFailure = true;
            emitMultiline(opts.onLine, 'error', String(item.message));
          }
          break;
        default:
          break;
      }
    },
    keepStderr: (line) => !/failed to load skill/i.test(line),
  });

  if (res.exitCode !== 0 && !sawFailure && res.stderrTail.length > 0) {
    emitMultiline(opts.onLine, 'error', explainCodexFailure(res.stderrTail.slice(-6).join('\n')));
  } else if (res.exitCode === 0 && !sawAnswer && !sawFailure) {
    opts.onLine('system', '[Codex finished without a text answer]');
  }
  const ok = res.exitCode === 0 && !sawFailure;
  return {
    exitCode: ok ? 0 : res.exitCode || 1,
    nextProviderSessionId: ok ? threadId || opts.providerSessionId : opts.providerSessionId,
  };
}

function explainCodexFailure(stderr: string): string {
  if (/not logged in|login|401|unauthorized/i.test(stderr)) {
    return `${stderr}\nCodex is not signed in on this PC. Use "Sign in" for Codex in CLI Tools on your phone, or run "codex login" on the PC.`;
  }
  if (/unexpected argument|unrecognized|--json/i.test(stderr)) {
    return `${stderr}\nThis Codex CLI is too old for Lazy Terminal. Update it on the PC with: npm install -g @openai/codex@latest`;
  }
  return stderr;
}

/**
 * Antigravity CLI (`agy`) turn in headless print mode with JSON output; follow-up prompts resume
 * the same conversation by id. Uses the Google account signed in to `agy` on the PC.
 */
async function runAntigravityPromptTurn(
  opts: ExecuteAiProviderTurnOptions,
  prompt: string,
): Promise<ExecuteAiProviderTurnResult> {
  const resumeArgs =
    opts.providerSessionId && opts.providerSessionId !== 'continue'
      ? ['--conversation', opts.providerSessionId]
      : opts.providerSessionId
      ? ['--continue']
      : [];
  // The prompt goes last: --print takes the next argument as its value.
  const cliArgs = ['--output-format', 'json', ...settingsArgs('antigravity', opts.settings), ...resumeArgs, '-p', prompt];

  let conversationId: string | undefined;
  let sawFailure = false;
  let sawAnswer = false;
  const res = await runJsonLinesTurn(opts, cliArgs, {
    label: 'Antigravity CLI',
    onEvent: (evt) => {
      if (typeof evt?.conversation_id === 'string') conversationId = evt.conversation_id;
      const err = evt?.error?.message || (typeof evt?.error === 'string' ? evt.error : '');
      if (err || evt?.status === 'error') {
        sawFailure = true;
        emitMultiline(opts.onLine, 'error', String(err || 'Antigravity returned an error.'));
      }
      const text = typeof evt?.response === 'string' ? evt.response : typeof evt?.result === 'string' ? evt.result : '';
      if (text.trim()) {
        sawAnswer = true;
        emitMultiline(opts.onLine, 'output', text);
      }
    },
  });

  // Older agy builds have no --output-format: run again in plain text mode.
  if (res.exitCode !== 0 && !sawAnswer && res.stderrTail.some((l) => /output-format|unknown (flag|option)/i.test(l))) {
    const plain = await runDirectArgsTurn(opts, [...(opts.providerSessionId ? ['--continue'] : []), '-p', prompt]);
    return {
      exitCode: plain.exitCode,
      nextProviderSessionId: plain.exitCode === 0 ? 'continue' : opts.providerSessionId,
    };
  }

  if (res.exitCode !== 0 && !sawFailure && res.stderrTail.length > 0) {
    const tail = res.stderrTail.slice(-6).join('\n');
    emitMultiline(
      opts.onLine,
      'error',
      /auth|sign.?in|login/i.test(tail)
        ? `${tail}\nAntigravity is not signed in on this PC. Open a terminal on the PC, run "agy" once and sign in with your Google account.`
        : tail,
    );
  } else if (res.exitCode === 0 && !sawAnswer && !sawFailure) {
    opts.onLine('system', '[Antigravity finished without a text answer]');
  }
  const ok = res.exitCode === 0 && !sawFailure;
  return {
    exitCode: ok ? 0 : res.exitCode || 1,
    nextProviderSessionId: ok ? conversationId || 'continue' : opts.providerSessionId,
  };
}

/**
 * Executes a single turn inside a dedicated AI CLI session (`claude`, `gemini`, `codex`, `antigravity`).
 */
export async function executeAiProviderTurn(
  opts: ExecuteAiProviderTurnOptions,
): Promise<ExecuteAiProviderTurnResult> {
  const parsed = parseProviderInput(opts.providerId, opts.rawInput);
  if (parsed.mode === 'direct_args') {
    return runDirectArgsTurn(opts, parsed.args);
  }

  // Learn from the turn whether the PC's sign-in works, so the phone stops (or starts) asking.
  let sawAuthFailure = false;
  let sawOutput = false;
  const watched: ExecuteAiProviderTurnOptions = {
    ...opts,
    onLine: (type, content) => {
      if (type === 'error' && AUTH_FAILURE_RE.test(content)) sawAuthFailure = true;
      if (type === 'output' && content.trim()) {
        if (AUTH_FAILURE_RE.test(content)) sawAuthFailure = true;
        else sawOutput = true;
      }
      opts.onLine(type, content);
    },
  };

  let result: ExecuteAiProviderTurnResult;
  switch (opts.providerId) {
    case 'claude':
      result = await runClaudePromptTurn(watched, parsed.prompt);
      break;
    case 'gemini':
      result = await runGeminiPromptTurn(watched, parsed.prompt);
      break;
    case 'codex':
      result = await runCodexPromptTurn(watched, parsed.prompt);
      break;
    case 'antigravity':
      result = await runAntigravityPromptTurn(watched, parsed.prompt);
      break;
  }
  if (sawAuthFailure) recordObservedAuth(opts.providerId, false);
  else if (result.exitCode === 0 && sawOutput) recordObservedAuth(opts.providerId, true);
  return result;
}
