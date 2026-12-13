import { spawn, spawnSync, ChildProcess, ChildProcessWithoutNullStreams } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  CreateSessionRequest,
  ExecuteCommandRequest,
  ExecuteCommandResponse,
  SendSignalRequest,
} from '../services/contracts';
import { TerminalLine, TerminalSession } from '../types/relay';
import {
  HostConfig,
  isPathWithinAllowedRoots,
  resolveAuthorizedWorkingDir,
} from './config';
import { validateCommandSafety } from './commandGuard';
import { findWindowsPython } from '../services/previewService';
import { completePathLine, CompletionResult } from './pathCompletion';
import {
  AiSessionSettings,
  getConversation,
  handleSlashCommand,
  newConversationId,
  recordTurn,
} from './aiConversations';
import {
  executeAiProviderTurn,
  inspectProviderAuth,
  SupportedAiProviderId,
} from './aiProviders';
import { HostLogger } from './logger';

interface KnownCliMeta {
  cliName: string;
  binaryCandidates: string[];
  toolName: string;
  installCommand: string;
}

const KNOWN_AI_CLIS: Record<string, KnownCliMeta> = {
  claude: {
    cliName: 'claude',
    binaryCandidates: ['claude.exe', 'claude.cmd', 'claude'],
    toolName: 'Claude Code',
    installCommand: 'npm install -g @anthropic-ai/claude-code',
  },
  codex: {
    cliName: 'codex',
    binaryCandidates: ['codex.cmd', 'codex.exe', 'codex'],
    toolName: 'OpenAI Codex CLI',
    installCommand: 'npm install -g @openai/codex',
  },
  gemini: {
    cliName: 'gemini',
    binaryCandidates: ['gemini.cmd', 'gemini.exe', 'gemini'],
    toolName: 'Gemini CLI',
    installCommand: 'npm install -g @google/gemini-cli',
  },
  antigravity: {
    cliName: 'agy',
    binaryCandidates: ['agy.exe', 'agy.cmd', 'agy'],
    toolName: 'Antigravity',
    installCommand:
      process.platform === 'win32'
        ? 'irm https://antigravity.google/cli/install.ps1 | iex   (then run "agy" once to sign in)'
        : 'curl -fsSL https://antigravity.google/cli/install.sh | bash   (then run "agy" once to sign in)',
  },
  agy: {
    cliName: 'agy',
    binaryCandidates: ['agy.exe', 'agy.cmd', 'agy'],
    toolName: 'Antigravity',
    installCommand: 'agy --version',
  },
};

interface PendingCommandExecution {
  commandId: string;
  command: string;
  /** id matches the line streamed over SSE, so the phone can drop the duplicate. */
  lines: Array<{ id?: string; type: TerminalLine['type']; content: string; delay?: number }>;
  stdoutRemainder: string;
  stderrRemainder: string;
  totalBytes: number;
  truncated: boolean;
  timeoutHandle: NodeJS.Timeout;
  resolve: (res: ExecuteCommandResponse & { workingDir: string }) => void;
}

interface ManagedSessionState {
  session: TerminalSession;
  proc: ChildProcessWithoutNullStreams | null;
  activeAiChild?: ChildProcess | null;
  providerSessionId?: string;
  /** Chat history id of the AI conversation running in this session (aiConversations.ts). */
  conversationId?: string;
  conversationTitle?: string;
  /** Model / effort picked with /model and /effort. */
  aiSettings?: AiSessionSettings;
  aiCancelled?: boolean;
  readyPromise: Promise<void> | null;
  /** Folder the shell should move to before its next command (set from the Explorer). */
  pendingCd?: string;
  initBuffer: string;
  isInitializing: boolean;
  pending: PendingCommandExecution | null;
  emitter: EventEmitter;
  seqCounter: number;
}

function isAiProviderSessionType(
  type: TerminalSession['type'],
): type is SupportedAiProviderId {
  return (
    type === 'claude' ||
    type === 'gemini' ||
    type === 'codex' ||
    type === 'antigravity'
  );
}

function getExtraUserBinDirs(): string[] {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(home, '.local', 'bin'),
          path.join(appData, 'npm'),
          path.join(localAppData, 'agy', 'bin'),
          path.join(localAppData, 'Programs', 'Antigravity', 'bin'),
        ]
      : [
          path.join(home, '.local', 'bin'),
          // Homebrew (Apple Silicon, then Intel) and common per-user npm / Node installs on a Mac.
          '/opt/homebrew/bin',
          '/opt/homebrew/sbin',
          '/usr/local/bin',
          path.join(home, '.npm-global', 'bin'),
          path.join(home, '.volta', 'bin'),
          path.join(home, '.bun', 'bin'),
          path.join(home, '.antigravity', 'bin'),
        ];
  return candidates.filter((dir) => {
    try {
      return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

function buildAugmentedPathEnv(): string {
  const currentPath = process.env.PATH || process.env.Path || '';
  const parts = currentPath.split(path.delimiter).filter(Boolean);
  const lowerExisting = new Set(parts.map((p) => p.toLowerCase()));
  for (const extra of getExtraUserBinDirs()) {
    if (!lowerExisting.has(extra.toLowerCase())) {
      parts.push(extra);
      lowerExisting.add(extra.toLowerCase());
    }
  }
  return parts.join(path.delimiter);
}

/** The Mac user's login shell (zsh since macOS Catalina), falling back to zsh, then bash. */
function macDefaultShell(): string | null {
  const candidates = [process.env.SHELL || '', '/bin/zsh', '/bin/bash'];
  for (const candidate of candidates) {
    const name = path.basename(candidate);
    if ((name === 'zsh' || name === 'bash') && fs.existsSync(candidate)) return candidate;
  }
  return findExecutableOnPath(['zsh', 'bash', 'sh']);
}

/** Compares version folder names like 2.1.308 numerically (newest first when used in sort). */
function compareVersionsDesc(a: string, b: string): number {
  const pa = a.split(/[.\-]/).map((n) => Number(n) || 0);
  const pb = b.split(/[.\-]/).map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pb[i] || 0) - (pa[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function storeClaudeCodeRoots(localAppData: string): string[] {
  const base = path.join(localAppData, 'Claude-Data');
  try {
    return fs
      .readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^claude/i.test(d.name))
      .map((d) => path.join(base, d.name, 'claude-code'));
  } catch {
    return [];
  }
}

/**
 * Claude Code that came with the Claude desktop app. The app keeps its own copy in a versioned
 * folder (Windows: %APPDATA%\Claude\claude-code\<version>\claude.exe; Mac: ~/Library/Application
 * Support/Claude/claude-code/<version>/...; Microsoft Store: %LOCALAPPDATA%\Claude-Data\claude_*\
 * claude-code\<version>\<hash>\claude.exe). Using it means no separate CLI install. It still needs
 * its own Claude Code sign-in (~/.claude): the desktop app does not share its own sign-in.
 */
export function findClaudeDesktopBundledCli(): string | null {
  const home = os.homedir();
  const roots = process.env.LAZY_TERMINAL_CLAUDE_DESKTOP_DIR
    ? [process.env.LAZY_TERMINAL_CLAUDE_DESKTOP_DIR]
    : process.platform === 'win32'
      ? [
          path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude-code'),
          path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Claude', 'claude-code'),
          // Microsoft Store install: %LOCALAPPDATA%\Claude-Data\claude_<publisher>\claude-code
          ...storeClaudeCodeRoots(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')),
        ]
      : process.platform === 'darwin'
        ? [path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code')]
        : [path.join(home, '.config', 'Claude', 'claude-code')];
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const isRunnable = (file: string) => {
    try {
      const st = fs.statSync(file);
      return st.isFile() && (process.platform === 'win32' || (st.mode & 0o111) !== 0);
    } catch {
      return false;
    }
  };
  for (const root of roots) {
    let versions: string[] = [];
    try {
      versions = fs
        .readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^\d/.test(d.name))
        .map((d) => d.name)
        .sort(compareVersionsDesc);
    } catch {
      continue;
    }
    for (const version of versions) {
      const dir = path.join(root, version);
      // Some installs add one more folder level (e.g. <version>\<hash>\claude.exe).
      let nested: string[] = [];
      try {
        nested = fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && d.name !== 'bin' && !d.name.endsWith('.app'))
          .map((d) => path.join(dir, d.name));
      } catch {
        nested = [];
      }
      for (const name of names) {
        for (const candidate of [
          path.join(dir, name),
          path.join(dir, 'bin', name),
          path.join(dir, 'claude.app', 'Contents', 'MacOS', name),
          ...nested.map((n) => path.join(n, name)),
        ]) {
          if (isRunnable(candidate)) return candidate;
        }
      }
    }
  }
  return null;
}

export function findExecutableOnPath(binaryNames: string[]): string | null {
  const found = findExecutableOnPathOnly(binaryNames);
  if (found) return found;
  // No CLI installed, but the desktop app brought its own copy: use that.
  if (binaryNames.some((n) => /^claude(\.exe|\.cmd)?$/i.test(n))) return findClaudeDesktopBundledCli();
  return null;
}

function findExecutableOnPathOnly(binaryNames: string[]): string | null {
  const pathEnv = buildAugmentedPathEnv();
  const pathDirs = pathEnv.split(path.delimiter).filter(Boolean);
  const pathExts =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';')
      : [''];

  // PATH order wins over name order, as on Windows itself: an earlier folder's claude.cmd beats a later claude.exe.
  for (const dir of pathDirs) {
    for (const name of binaryNames) {
      const hasKnownExt = pathExts.some((ext) =>
        ext && name.toLowerCase().endsWith(ext.toLowerCase()),
      );
      if (hasKnownExt) {
        const directCandidate = path.join(dir, name);
        try {
          if (fs.existsSync(directCandidate) && fs.statSync(directCandidate).isFile()) {
            return directCandidate;
          }
        } catch {
          // ignore
        }
      }
      for (const ext of pathExts) {
        const candidate = path.join(
          dir,
          name.toLowerCase().endsWith(ext.toLowerCase()) ? name : `${name}${ext}`,
        );
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return candidate;
          }
        } catch {
          // ignore inaccessible PATH entry
        }
      }
    }
  }
  return null;
}

export function killProcessTree(pid: number | undefined): void {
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
    // Process may already have exited
  }
}

export class TerminalSessionManager {
  private readonly config: HostConfig;
  private readonly logger: HostLogger;
  private readonly sessions = new Map<string, ManagedSessionState>();
  private readonly resolvedPwshBinary: string;
  private readonly defaultPwshTitle: string;
  private readonly resolvedCmdBinary: string;
  private readonly resolvedBashBinary: string | null;
  private readonly posixDefaultShell: boolean;

  constructor(config: HostConfig, logger: HostLogger) {
    this.config = config;
    this.logger = logger;

    const isWindows = process.platform === 'win32';
    this.resolvedPwshBinary =
      findExecutableOnPath(isWindows ? ['pwsh.exe', 'powershell.exe'] : ['pwsh']) ||
      (isWindows ? 'powershell.exe' : '');
    const isPwsh7 = path
      .basename(this.resolvedPwshBinary)
      .toLowerCase()
      .startsWith('pwsh');
    const isMac = process.platform === 'darwin';
    this.resolvedBashBinary = isWindows
      ? findExecutableOnPath(['bash.exe'])
      : isMac
        ? macDefaultShell()
        : findExecutableOnPath(['bash', 'sh']);
    // A Mac always uses the user's own shell (zsh by default) even if PowerShell is installed.
    // On a Linux dev host without pwsh, the default shell session runs bash so the terminal
    // still works; on Windows it is always PowerShell.
    this.posixDefaultShell = isMac || (!isWindows && !this.resolvedPwshBinary);
    this.defaultPwshTitle = this.posixDefaultShell
      ? isMac
        ? `Terminal (${path.basename(this.resolvedBashBinary || 'zsh')})`
        : `Shell (${path.basename(this.resolvedBashBinary || 'sh')})`
      : isPwsh7
      ? 'PowerShell 7'
      : 'Windows PowerShell';

    this.resolvedCmdBinary = isWindows
      ? findExecutableOnPath(['cmd.exe']) || process.env.ComSpec || 'cmd.exe'
      : '';

    this.seedDefaultSessions();
  }

  private seedDefaultSessions(): void {
    const cwd = this.config.defaultWorkspaceRoot;
    const defaults: Array<{
      id: string;
      title: string;
      type: TerminalSession['type'];
    }> = [
      { id: 'sess-pwsh', title: this.defaultPwshTitle, type: 'powershell' },
    ];
    if (this.resolvedCmdBinary) {
      defaults.push({ id: 'sess-cmd', title: 'Command Prompt (CMD)', type: 'cmd' });
    }

    if (this.resolvedBashBinary && process.platform === 'win32') {
      defaults.push({ id: 'sess-bash', title: 'Bash (WSL / Git Bash)', type: 'bash' });
    }

    for (const item of defaults) {
      this.sessions.set(item.id, {
        session: {
          id: item.id,
          title: item.title,
          type: item.type,
          workingDir: cwd,
          history: [],
          buffer: [],
          isRunning: false,
        },
        proc: null,
        readyPromise: null,
        initBuffer: '',
        isInitializing: false,
        pending: null,
        emitter: new EventEmitter(),
        seqCounter: 0,
      });
    }
  }

  public listSessions(): TerminalSession[] {
    return Array.from(this.sessions.values()).map((entry) => ({
      ...entry.session,
      history: [...entry.session.history],
      buffer: [...entry.session.buffer],
    }));
  }

  public getSession(sessionId: string): TerminalSession | undefined {
    const state = this.sessions.get(sessionId);
    if (!state) return undefined;
    return {
      ...state.session,
      history: [...state.session.history],
      buffer: [...state.session.buffer],
    };
  }

  public createSession(req: CreateSessionRequest): TerminalSession {
    const dirResult = resolveAuthorizedWorkingDir(req.workingDir, this.config);
    if (!dirResult.ok) {
      throw new Error(dirResult.error);
    }

    const id = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const normalizedTitle =
      req.type === 'powershell' && (!req.title || req.title === 'PowerShell')
        ? this.defaultPwshTitle
        : req.title || `Session (${req.type})`;

    const session: TerminalSession = {
      id,
      title: normalizedTitle,
      type: req.type,
      workingDir: dirResult.resolvedPath,
      history: [],
      buffer: [],
      isRunning: false,
    };

    const managed: ManagedSessionState = {
      session,
      proc: null,
      activeAiChild: null,
      providerSessionId: undefined,
      aiCancelled: false,
      readyPromise: null,
      initBuffer: '',
      isInitializing: false,
      pending: null,
      emitter: new EventEmitter(),
      seqCounter: 0,
    };

    if (isAiProviderSessionType(req.type)) {
      const meta = KNOWN_AI_CLIS[req.type];
      const foundBin = meta ? findExecutableOnPath(meta.binaryCandidates) : null;
      if (meta && foundBin) {
        const auth = inspectProviderAuth(req.type, foundBin);
        this.pushToSessionBuffer(
          managed,
          'system',
          `[${meta.toolName}] Bound to ${session.workingDir} (${foundBin} · ${auth.authDetail || auth.authStatus}). Enter a prompt or CLI flags.`,
        );
      } else if (meta) {
        this.pushToSessionBuffer(
          managed,
          'error',
          `[${meta.toolName}] Not installed on the PC's PATH. Install with: ${meta.installCommand}`,
        );
      }
    }

    this.sessions.set(id, managed);

    this.logger.info('Created terminal session', {
      sessionId: id,
      type: req.type,
      workingDir: session.workingDir,
    });

    return {
      ...session,
      buffer: [...session.buffer],
    };
  }

  private ensureManagedSession(
    sessionId: string,
    requestedWorkingDir?: string,
  ): ManagedSessionState {
    let state = this.sessions.get(sessionId);
    if (!state) {
      const dirRes = resolveAuthorizedWorkingDir(requestedWorkingDir, this.config);
      const initialDir = dirRes.ok
        ? dirRes.resolvedPath
        : this.config.defaultWorkspaceRoot;
      const inferredType: TerminalSession['type'] = sessionId.includes('claude')
        ? 'claude'
        : sessionId.includes('gemini')
        ? 'gemini'
        : sessionId.includes('codex')
        ? 'codex'
        : sessionId.includes('antigravity')
        ? 'antigravity'
        : sessionId.includes('cmd')
        ? 'cmd'
        : sessionId.includes('bash')
        ? 'bash'
        : 'powershell';

      state = {
        session: {
          id: sessionId,
          title:
            inferredType === 'claude'
              ? 'Claude Code'
              : inferredType === 'gemini'
              ? 'Gemini CLI'
              : inferredType === 'codex'
              ? 'OpenAI Codex'
              : inferredType === 'antigravity'
              ? 'Antigravity'
              : inferredType === 'cmd'
              ? 'Command Prompt (CMD)'
              : inferredType === 'bash'
              ? 'Bash'
              : this.defaultPwshTitle,
          type: inferredType,
          workingDir: initialDir,
          history: [],
          buffer: [],
          isRunning: false,
        },
        proc: null,
        activeAiChild: null,
        providerSessionId: undefined,
        aiCancelled: false,
        readyPromise: null,
        initBuffer: '',
        isInitializing: false,
        pending: null,
        emitter: new EventEmitter(),
        seqCounter: 0,
      };
      this.sessions.set(sessionId, state);
    }
    return state;
  }

  /** Which wire protocol a shell session speaks: PowerShell, cmd.exe or POSIX sh. */
  private shellKind(type: TerminalSession['type']): 'pwsh' | 'cmd' | 'bash' {
    if (type === 'cmd') return 'cmd';
    if (type === 'bash') return 'bash';
    return this.posixDefaultShell ? 'bash' : 'pwsh';
  }

  private async ensureShellProcess(
    state: ManagedSessionState,
  ): Promise<ChildProcessWithoutNullStreams> {
    if (state.proc && !state.proc.killed && state.proc.exitCode === null) {
      if (state.readyPromise) {
        await state.readyPromise;
      }
      return state.proc;
    }

    const shellType = this.shellKind(state.session.type);
    let binary = this.resolvedPwshBinary;
    let args: string[] = [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      '-',
    ];
    let needsPwshUtf8Init = true;

    if (shellType === 'cmd') {
      if (!this.resolvedCmdBinary) {
        throw new Error('Command Prompt (cmd.exe) is only available on a Windows host.');
      }
      binary = this.resolvedCmdBinary;
      args = ['/Q', '/K', 'chcp 65001 >nul & prompt $P$G'];
      needsPwshUtf8Init = false;
    } else if (shellType === 'bash') {
      if (!this.resolvedBashBinary) {
        throw new Error(
          'Bash executable is not installed or not found on the host PATH.',
        );
      }
      binary = this.resolvedBashBinary;
      const shellName = path.basename(binary).toLowerCase();
      // Skip rc files: prompts, themes and plugins would mix into the output. PATH comes from the app.
      args = shellName.startsWith('bash') ? ['--norc', '--noprofile'] : shellName.startsWith('zsh') ? ['-f'] : [];
      needsPwshUtf8Init = false;
    }

    const augmentedPath = buildAugmentedPathEnv();
    const spawnCwd =
      fs.existsSync(state.session.workingDir) &&
      fs.statSync(state.session.workingDir).isDirectory()
        ? state.session.workingDir
        : this.config.defaultWorkspaceRoot;
    state.session.workingDir = spawnCwd;

    const child = spawn(binary, args, {
      cwd: spawnCwd,
      env: {
        ...process.env,
        PATH: augmentedPath,
        Path: augmentedPath,
        TERM: 'xterm-256color',
        PYTHONIOENCODING: 'utf-8',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    state.proc = child;
    state.session.activePid = child.pid;
    state.initBuffer = '';
    state.isInitializing = needsPwshUtf8Init;

    let resolveReady: (() => void) | null = null;
    if (needsPwshUtf8Init) {
      state.readyPromise = new Promise<void>((res) => {
        resolveReady = res;
      });
    } else {
      state.readyPromise = null;
    }

    const readyFallbackTimer = needsPwshUtf8Init
      ? setTimeout(() => {
          if (state.isInitializing) {
            state.isInitializing = false;
            state.initBuffer = '';
            resolveReady?.();
          }
        }, 10000)
      : null;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk: string) => {
      if (state.isInitializing) {
        state.initBuffer += chunk;
        const markerIdx = state.initBuffer.indexOf('__LT_SHELL_READY__');
        if (markerIdx !== -1) {
          if (readyFallbackTimer) clearTimeout(readyFallbackTimer);
          const after = state.initBuffer
            .slice(markerIdx + '__LT_SHELL_READY__'.length)
            .replace(/^\r?\n/, '');
          state.isInitializing = false;
          state.initBuffer = '';
          resolveReady?.();
          if (after.length > 0) {
            this.handleProcessOutput(state, after, 'output');
          }
        }
        return;
      }
      // A slow shell can print its start-up marker after the fallback timer gave up on it.
      const cleaned = chunk.includes('__LT_SHELL_READY__') ? chunk.replace(/__LT_SHELL_READY__\r?\n?/g, '') : chunk;
      if (!cleaned) return;
      this.handleProcessOutput(state, cleaned, 'output');
    });

    child.stderr.on('data', (chunk: string) => {
      if (state.isInitializing) {
        return;
      }
      this.handleProcessOutput(state, chunk, 'error');
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      const reason =
        err.code === 'ENOENT'
          ? `Shell "${binary}" was not found on this PC. Install PowerShell or check PATH.`
          : `Shell "${binary}" failed: ${err.message}`;
      this.logger.error('Terminal shell process error', { sessionId: state.session.id, reason });
      if (readyFallbackTimer) clearTimeout(readyFallbackTimer);
      if (state.isInitializing) {
        state.isInitializing = false;
        resolveReady?.();
      }
      state.proc = null;
      state.readyPromise = null;
      state.session.activePid = undefined;
      state.session.isRunning = false;
      const pending = state.pending;
      if (pending) {
        state.pending = null;
        clearTimeout(pending.timeoutHandle);
        this.appendOutputLine(state, pending, 'error', reason);
        pending.resolve({
          commandId: pending.commandId,
          lines: pending.lines,
          exitCode: 127,
          workingDir: state.session.workingDir,
        });
      } else {
        this.pushToSessionBuffer(state, 'error', reason);
      }
    });
    child.stdin.on('error', () => {
      // Writing to a shell that failed to start raises EPIPE; the 'error'/'exit' handlers report it.
    });

    child.on('exit', (code) => {
      if (readyFallbackTimer) clearTimeout(readyFallbackTimer);
      if (state.isInitializing) {
        state.isInitializing = false;
        resolveReady?.();
      }
      state.proc = null;
      state.readyPromise = null;
      state.session.activePid = undefined;
      state.session.isRunning = false;

      if (state.pending) {
        const pending = state.pending;
        state.pending = null;
        clearTimeout(pending.timeoutHandle);
        if (pending.stdoutRemainder.trim()) {
          this.appendOutputLine(state, pending, 'output', pending.stdoutRemainder);
        }
        if (pending.stderrRemainder.trim()) {
          this.appendOutputLine(state, pending, 'error', pending.stderrRemainder);
        }
        pending.resolve({
          commandId: pending.commandId,
          lines: pending.lines,
          exitCode: code ?? 1,
          workingDir: state.session.workingDir,
        });
      }
    });

    if (needsPwshUtf8Init) {
      child.stdin.write(
        '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); $PSDefaultParameterValues[\'*:Encoding\'] = \'utf8\'; [Console]::Out.WriteLine("__LT_SHELL_READY__")\n',
      );
      await state.readyPromise;
    }

    return child;
  }

  private appendOutputLine(
    state: ManagedSessionState,
    pending: PendingCommandExecution,
    lineType: TerminalLine['type'],
    content: string,
  ): void {
    const clean = content.replace(/\r$/, '');
    const byteLen = Buffer.byteLength(clean, 'utf8');
    if (pending.totalBytes + byteLen > this.config.maxOutputBytes) {
      if (!pending.truncated) {
        pending.truncated = true;
        const truncMsg = `[Output truncated at ${this.config.maxOutputBytes} bytes limit]`;
        const truncLine = this.pushToSessionBuffer(state, 'error', truncMsg);
        pending.lines.push({ id: truncLine.id, type: 'error', content: truncMsg });
      }
      return;
    }

    pending.totalBytes += byteLen;
    const line = this.pushToSessionBuffer(state, lineType, clean);
    pending.lines.push({ id: line.id, type: lineType, content: clean });
  }

  private pushToSessionBuffer(
    state: ManagedSessionState,
    lineType: TerminalLine['type'],
    content: string,
  ): TerminalLine {
    state.seqCounter += 1;
    const line: TerminalLine = {
      id: `ln-${Date.now()}-${state.seqCounter}`,
      type: lineType,
      content,
      timestamp: new Date().toLocaleTimeString('en-US', { hour12: false }),
      seq: state.seqCounter,
    };
    state.session.buffer.push(line);
    if (state.session.buffer.length > 500) {
      state.session.buffer.shift();
    }
    state.emitter.emit('line', line);
    return line;
  }

  private handleProcessOutput(
    state: ManagedSessionState,
    chunk: string,
    stream: 'output' | 'error',
  ): void {
    const pending = state.pending;
    if (!pending) {
      return;
    }

    const sentinelPrefix = `__LT_DONE_${pending.commandId}__:`;

    if (stream === 'error') {
      pending.stderrRemainder += chunk;
      const parts = pending.stderrRemainder.split(/\r?\n/);
      pending.stderrRemainder = parts.pop() ?? '';
      for (const line of parts) {
        if (line.trim().length > 0) {
          this.appendOutputLine(state, pending, 'error', line);
        }
      }
      return;
    }

    pending.stdoutRemainder += chunk;
    const parts = pending.stdoutRemainder.split(/\r?\n/);
    pending.stdoutRemainder = parts.pop() ?? '';

    for (const rawLine of parts) {
      const sentinelIndex = rawLine.indexOf(sentinelPrefix);
      if (sentinelIndex !== -1) {
        const beforeSentinel = rawLine.slice(0, sentinelIndex).trimEnd();
        if (beforeSentinel.length > 0) {
          this.appendOutputLine(state, pending, 'output', beforeSentinel);
        }

        const afterPrefix = rawLine.slice(sentinelIndex + sentinelPrefix.length);
        const colonIdx = afterPrefix.indexOf(':');
        const exitCodeStr =
          colonIdx !== -1 ? afterPrefix.slice(0, colonIdx) : afterPrefix;
        const reportedCwd =
          colonIdx !== -1 ? afterPrefix.slice(colonIdx + 1).trim() : '';

        this.completePendingCommand(
          state,
          pending,
          Number.isFinite(Number(exitCodeStr)) ? Number(exitCodeStr) : 0,
          reportedCwd,
        );
        return;
      }

      this.appendOutputLine(state, pending, 'output', rawLine);
    }

    const remSentinelIdx = pending.stdoutRemainder.indexOf(sentinelPrefix);
    if (remSentinelIdx !== -1 && pending.stdoutRemainder.endsWith('__END__')) {
      const before = pending.stdoutRemainder.slice(0, remSentinelIdx).trimEnd();
      if (before.length > 0) {
        this.appendOutputLine(state, pending, 'output', before);
      }
      const afterPrefix = pending.stdoutRemainder
        .slice(remSentinelIdx + sentinelPrefix.length)
        .replace(/__END__$/, '');
      const colonIdx = afterPrefix.indexOf(':');
      const exitCodeStr =
        colonIdx !== -1 ? afterPrefix.slice(0, colonIdx) : afterPrefix;
      const reportedCwd =
        colonIdx !== -1 ? afterPrefix.slice(colonIdx + 1).trim() : '';
      pending.stdoutRemainder = '';
      this.completePendingCommand(
        state,
        pending,
        Number.isFinite(Number(exitCodeStr)) ? Number(exitCodeStr) : 0,
        reportedCwd,
      );
    }
  }

  private completePendingCommand(
    state: ManagedSessionState,
    pending: PendingCommandExecution,
    exitCode: number,
    reportedCwd: string,
  ): void {
    if (state.pending !== pending) {
      return;
    }
    state.pending = null;
    clearTimeout(pending.timeoutHandle);

    if (pending.stderrRemainder.trim().length > 0) {
      this.appendOutputLine(state, pending, 'error', pending.stderrRemainder.trimEnd());
      pending.stderrRemainder = '';
    }

    // Verify working directory confinement after command execution
    if (reportedCwd) {
      if (isPathWithinAllowedRoots(reportedCwd, this.config.allowedRoots)) {
        state.session.workingDir = path.resolve(reportedCwd);
      } else {
        const revertDir = state.session.workingDir;
        if (state.proc && !state.proc.killed) {
          const kind = this.shellKind(state.session.type);
          if (kind === 'cmd') {
            state.proc.stdin.write(`cd /d "${revertDir}"\r\n`);
          } else if (kind === 'bash') {
            state.proc.stdin.write(`cd "${revertDir.replace(/\\/g, '/')}"\n`);
          } else {
            state.proc.stdin.write(
              `Set-Location -LiteralPath '${revertDir.replace(/'/g, "''")}'\n`,
            );
          }
        }
        const msg = `Directory change to "${reportedCwd}" blocked: outside authorized workspace roots. Reverted to "${revertDir}".`;
        this.appendOutputLine(state, pending, 'error', msg);
      }
    }

    state.session.isRunning = false;
    state.emitter.emit('commandComplete', {
      commandId: pending.commandId,
      exitCode,
      workingDir: state.session.workingDir,
    });

    pending.resolve({
      commandId: pending.commandId,
      lines: pending.lines,
      exitCode,
      workingDir: state.session.workingDir,
    });
  }

  private detectMissingAiCli(command: string): KnownCliMeta | null {
    const firstToken = command.trim().split(/\s+/)[0]?.toLowerCase();
    if (!firstToken || !KNOWN_AI_CLIS[firstToken]) {
      return null;
    }
    const meta = KNOWN_AI_CLIS[firstToken];
    const found = findExecutableOnPath(meta.binaryCandidates);
    if (found) {
      return null;
    }
    return meta;
  }

  private readonly commandChains = new Map<string, { tail: Promise<unknown> }>();

  /** Commands typed quickly run in order: each waits up to 3s for the one before it instead of being refused. */
  public executeCommand(
    req: ExecuteCommandRequest,
  ): Promise<ExecuteCommandResponse & { workingDir?: string }> {
    let chain = this.commandChains.get(req.sessionId);
    if (!chain) this.commandChains.set(req.sessionId, (chain = { tail: Promise.resolve() }));
    const own = chain;
    const grace = new Promise<void>((r) => setTimeout(r, 3000).unref());
    // A still-running command (dev server, long prompt) gets the busy message as before.
    const run = Promise.race([own.tail, grace]).then(() =>
      // Closed or Ctrl+C'd while waiting: drop it rather than reopen a shell.
      this.commandChains.get(req.sessionId) === own
        ? this.executeCommandNow(req)
        : { commandId: '', exitCode: 130, lines: [{ type: 'system' as const, content: `Skipped: ${req.command.trim()}` }] },
    );
    own.tail = run.catch(() => {});
    return run;
  }

  private async executeCommandNow(
    req: ExecuteCommandRequest,
  ): Promise<ExecuteCommandResponse & { workingDir?: string }> {
    const commandId = `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const state = this.ensureManagedSession(req.sessionId, req.workingDir);

    // 1. Validate command safety
    const safety = validateCommandSafety(req.command);
    if (!safety.allowed) {
      this.logger.warn('Blocked unsafe or invalid terminal command', {
        sessionId: req.sessionId,
        code: safety.code,
        reason: safety.reason,
      });
      const errMsg = `[SECURITY GUARD: ${safety.code}] ${safety.reason}`;
      this.pushToSessionBuffer(state, 'error', errMsg);
      return {
        commandId,
        exitCode: 126,
        workingDir: state.session.workingDir,
        lines: [{ type: 'error', content: errMsg }],
      };
    }

    // 2. Validate requested working directory if explicitly supplied
    if (req.workingDir) {
      const dirCheck = resolveAuthorizedWorkingDir(req.workingDir, this.config);
      if (!dirCheck.ok) {
        this.logger.warn('Blocked terminal command in unauthorized working directory', {
          sessionId: req.sessionId,
          requestedDir: req.workingDir,
        });
        this.pushToSessionBuffer(state, 'error', dirCheck.error);
        return {
          commandId,
          exitCode: 126,
          workingDir: state.session.workingDir,
          lines: [{ type: 'error', content: dirCheck.error }],
        };
      }
      if (
        (state.session.history.length === 0 || isAiProviderSessionType(state.session.type)) &&
        !dirCheck.mappedFromVirtual
      ) {
        if (
          isAiProviderSessionType(state.session.type) &&
          state.session.workingDir.toLowerCase() !== dirCheck.resolvedPath.toLowerCase()
        ) {
          state.providerSessionId = undefined;
        }
        state.session.workingDir = dirCheck.resolvedPath;
      }
    }

    // 3. Check if an uninstalled AI CLI was invoked (or if this session is bound to an uninstalled AI CLI)
    const missingCli = isAiProviderSessionType(state.session.type)
      ? (() => {
          const meta = KNOWN_AI_CLIS[state.session.type];
          return meta && !findExecutableOnPath(meta.binaryCandidates) ? meta : null;
        })()
      : this.detectMissingAiCli(req.command);
    if (missingCli) {
      const msg = `'${missingCli.cliName}' is not installed on the PC's PATH. Install with: ${missingCli.installCommand}`;
      this.pushToSessionBuffer(state, 'error', msg);
      return {
        commandId,
        exitCode: 127,
        workingDir: state.session.workingDir,
        lines: [{ type: 'error', content: msg }],
        interceptCliPrompt: {
          toolName: missingCli.toolName,
          cliName: missingCli.cliName,
          installCommand: missingCli.installCommand,
        },
      };
    }

    // 3b. A bare `claude` / `gemini` / `codex` / `agy` typed into a shell session would start the
    // CLI's interactive TUI, which cannot run without a real console and would hang until the
    // timeout. Point the user at the dedicated AI session instead.
    if (!isAiProviderSessionType(state.session.type)) {
      const tokens = req.command.trim().split(/\s+/);
      const first = tokens[0]?.toLowerCase().replace(/\.(exe|cmd)$/, '');
      if (tokens.length === 1 && first && KNOWN_AI_CLIS[first]) {
        const meta = KNOWN_AI_CLIS[first];
        const msg = `${meta.toolName} is interactive and can't run inside this shell. Open a "${meta.toolName}" session from the session menu and type your prompt there, or run it with a prompt, e.g. ${meta.cliName} -p "explain this repo".`;
        this.pushToSessionBuffer(state, 'input', req.command.trim());
        this.pushToSessionBuffer(state, 'system', msg);
        return {
          commandId,
          exitCode: 0,
          workingDir: state.session.workingDir,
          lines: [{ type: 'system', content: msg }],
        };
      }
    }

    // 3c. On Windows, `python` without Python installed runs the Microsoft Store placeholder, which
    // pops up the Store on the PC. Use the py launcher if that's what is installed, else explain.
    let commandToRun = req.command;
    if (process.platform === 'win32' && !isAiProviderSessionType(state.session.type) && this.shellKind(state.session.type) !== 'bash') {
      const m = req.command.trim().match(/^(python3?)(\.exe)?(?=\s|$)/i);
      if (m) {
        const { pythonExe, py } = findWindowsPython();
        const rest = req.command.trim().slice(m[0].length);
        if (pythonExe) {
          // Windows Python has no python3.exe, so `python3` is the Store stub: run `python`, which an active venv still wins.
          if (/^python3/i.test(m[1])) commandToRun = `python${rest}`;
        } else if (py) {
          commandToRun = `py -3${rest}`;
        } else {
          const msg =
            'Python is not installed on this PC, so Windows would open the Microsoft Store instead. Install Python for free from https://www.python.org/downloads/ (tick "Add python.exe to PATH"), then try again.';
          this.pushToSessionBuffer(state, 'input', req.command.trim());
          this.pushToSessionBuffer(state, 'system', msg);
          return {
            commandId,
            exitCode: 127,
            workingDir: state.session.workingDir,
            lines: [{ type: 'system', content: msg }],
          };
        }
      }
    }

    // 4. Reject concurrent execution on the same session while busy
    if (state.pending) {
      const busyMsg =
        'Session currently has an active command running. Wait for completion or send SIGINT (Ctrl+C).';
      return {
        commandId,
        exitCode: 1,
        workingDir: state.session.workingDir,
        lines: [{ type: 'error', content: busyMsg }],
      };
    }

    const trimmedCmd = req.command.trim();
    state.session.history = [
      trimmedCmd,
      ...state.session.history.filter((h) => h !== trimmedCmd),
    ].slice(0, 100);
    this.pushToSessionBuffer(state, 'input', trimmedCmd);
    // What the shell actually runs (may differ from what was typed, see 3c).
    const shellCmd = commandToRun.trim();

    // 5. Dedicated AI CLI session execution (Claude Code, Gemini CLI, Codex CLI, Antigravity)
    if (isAiProviderSessionType(state.session.type)) {
      const providerId = state.session.type;
      // The CLI's own settings (/model, /effort, /new, /status, /help), handled here because print
      // mode can't take them. Other /commands go to the CLI unchanged.
      const slash = trimmedCmd.startsWith('/')
        ? handleSlashCommand(providerId, trimmedCmd, state.aiSettings || {}, {
            workingDir: state.session.workingDir,
            conversationTitle: state.conversationTitle,
          })
        : ({ handled: false } as const);
      if (slash.handled) {
        if (slash.settings) state.aiSettings = slash.settings;
        if (slash.newConversation) {
          state.providerSessionId = undefined;
          state.conversationId = undefined;
          state.conversationTitle = undefined;
        }
        this.pushToSessionBuffer(state, 'system', slash.message);
        state.emitter.emit('commandComplete', { commandId, exitCode: 0, workingDir: state.session.workingDir });
        return {
          commandId,
          exitCode: 0,
          workingDir: state.session.workingDir,
          lines: [{ type: 'system', content: slash.message }],
        };
      }
      const meta = KNOWN_AI_CLIS[providerId];
      const executablePath = findExecutableOnPath(meta.binaryCandidates)!;
      // Agent turns (Codex editing a project, etc.) often take minutes. LAZY_TERMINAL_AI_TIMEOUT_MS overrides.
      const aiTimeoutMs = Math.max(
        this.config.commandTimeoutMs,
        Number(process.env.LAZY_TERMINAL_AI_TIMEOUT_MS) || 10 * 60_000,
      );

      state.session.isRunning = true;
      state.aiCancelled = false;

      return new Promise<ExecuteCommandResponse & { workingDir: string }>((resolve) => {
        const noopTimer = setTimeout(() => {}, aiTimeoutMs + 5000);
        const pending: PendingCommandExecution = {
          commandId,
          command: trimmedCmd,
          lines: [],
          stdoutRemainder: '',
          stderrRemainder: '',
          totalBytes: 0,
          truncated: false,
          timeoutHandle: noopTimer,
          resolve,
        };
        state.pending = pending;

        void executeAiProviderTurn({
          providerId,
          executablePath,
          rawInput: trimmedCmd,
          workingDir: state.session.workingDir,
          providerSessionId: state.providerSessionId,
          settings: state.aiSettings,
          envOverrides: req.envOverrides,
          augmentedPath: buildAugmentedPathEnv(),
          timeoutMs: aiTimeoutMs,
          onLine: (type, content) => {
            if (state.pending === pending) {
              this.appendOutputLine(state, pending, type, content);
            }
          },
          onSpawn: (aiChild) => {
            state.activeAiChild = aiChild;
            state.session.activePid = aiChild.pid;
          },
          isCancelled: () => Boolean(state.aiCancelled),
        }).then((turnRes) => {
          clearTimeout(noopTimer);
          if (state.pending !== pending) {
            return;
          }
          state.pending = null;
          state.activeAiChild = null;
          state.session.activePid = undefined;
          state.session.isRunning = false;
          state.providerSessionId = turnRes.nextProviderSessionId;
          if (!state.conversationId) {
            state.conversationId = newConversationId();
            state.conversationTitle = trimmedCmd.replace(/\s+/g, ' ').slice(0, 80);
          }
          recordTurn({
            id: state.conversationId,
            provider: providerId,
            providerSessionId: turnRes.nextProviderSessionId,
            prompt: trimmedCmd,
            workingDir: state.session.workingDir,
            lines: pending.lines.map((l) => ({ type: l.type, content: l.content })),
            settings: state.aiSettings,
          });

          state.emitter.emit('commandComplete', {
            commandId,
            exitCode: turnRes.exitCode,
            workingDir: state.session.workingDir,
          });

          resolve({
            commandId,
            lines: pending.lines,
            exitCode: turnRes.exitCode,
            workingDir: state.session.workingDir,
          });
        });
      });
    }

    let child: ChildProcessWithoutNullStreams;
    try {
      child = await this.ensureShellProcess(state);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.pushToSessionBuffer(state, 'error', message);
      return {
        commandId,
        exitCode: 1,
        workingDir: state.session.workingDir,
        lines: [{ type: 'error', content: message }],
      };
    }

    state.session.isRunning = true;

    return new Promise<ExecuteCommandResponse & { workingDir: string }>((resolve) => {
      const timeoutHandle = setTimeout(() => {
        if (state.pending && state.pending.commandId === commandId) {
          this.logger.warn('Terminal command timed out; killing process tree', {
            sessionId: state.session.id,
            commandId,
            timeoutMs: this.config.commandTimeoutMs,
          });
          const timeoutMsg = `[Command timed out after ${this.config.commandTimeoutMs}ms and was terminated]`;
          this.appendOutputLine(state, state.pending, 'error', timeoutMsg);
          const pendingRef = state.pending;
          state.pending = null;
          state.session.isRunning = false;
          killProcessTree(child.pid);
          state.proc = null;
          state.readyPromise = null;
          pendingRef.resolve({
            commandId,
            lines: pendingRef.lines,
            exitCode: 124,
            workingDir: state.session.workingDir,
          });
        }
      }, this.config.commandTimeoutMs);

      const pending: PendingCommandExecution = {
        commandId,
        command: trimmedCmd,
        lines: [],
        stdoutRemainder: '',
        stderrRemainder: '',
        totalBytes: 0,
        truncated: false,
        timeoutHandle,
        resolve,
      };
      state.pending = pending;

      const envEntries = Object.entries(req.envOverrides || {}).filter(([k]) =>
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(k),
      );

      const cdTarget = state.pendingCd;
      state.pendingCd = undefined;
      const kind = this.shellKind(state.session.type);
      if (kind === 'cmd') {
        const envCommands = envEntries
          .map(([k, v]) => `set "${k}=${String(v).replace(/"/g, '')}"`)
          .join('\r\n');
        const payload =
          [
            ...(cdTarget ? [`cd /d "${cdTarget.replace(/"/g, '')}"`] : []),
            ...(envCommands ? [envCommands] : []),
            shellCmd,
            `echo __LT_DONE_${commandId}__:%ERRORLEVEL%:%CD%`,
          ].join('\r\n') + '\r\n';
        child.stdin.write(payload);
      } else if (kind === 'bash') {
        const envCommands = envEntries
          .map(([k, v]) => `export ${k}='${String(v).replace(/'/g, "'\\''")}'`)
          .join('\n');
        const payload =
          [
            ...(cdTarget ? [`cd '${cdTarget.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`] : []),
            ...(envCommands ? [envCommands] : []),
            shellCmd,
            `__lt_ec=$?; printf "__LT_DONE_${commandId}__:%d:%s\\n" "$__lt_ec" "$(pwd -W 2>/dev/null || pwd)"`,
          ].join('\n') + '\n';
        child.stdin.write(payload);
      } else {
        // Persistent Windows PowerShell / PowerShell 7:
        // Base64 dot-sourced ScriptBlock preserves caller scope ($vars, Set-Location, functions),
        // streams output live through Out-Host, surfaces parse/terminating errors cleanly, and never hangs on syntax errors.
        const envSetup = envEntries
          .map(([k, v]) => `$env:${k} = '${String(v).replace(/'/g, "''")}'`)
          .join('\n');
        const cdLine = cdTarget ? `Set-Location -LiteralPath '${cdTarget.replace(/'/g, "''")}'` : '';
        const fullScript = [cdLine, envSetup, shellCmd].filter(Boolean).join('\n');
        const b64 = Buffer.from(fullScript, 'utf8').toString('base64');

        const singleLinePayload =
          `$global:LASTEXITCODE = 0; $__lt_failed = $false; $Error.Clear(); ` +
          `try { $__lt_src = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}')); ` +
          `$__lt_sb = [ScriptBlock]::Create($__lt_src); . $__lt_sb | Out-Host; ` +
          `if ($Error.Count -gt 0 -and -not $global:LASTEXITCODE) { $__lt_failed = $true } } ` +
          `catch { [Console]::Error.WriteLine(($_ | Out-String).TrimEnd()); $__lt_failed = $true }; ` +
          `$__lt_ec = if ($global:LASTEXITCODE -and $global:LASTEXITCODE -ne 0) { $global:LASTEXITCODE } elseif ($__lt_failed) { 1 } else { 0 }; ` +
          `[Console]::Out.WriteLine("__LT_DONE_${commandId}__:$($__lt_ec):$((Get-Location).Path)")\n`;

        child.stdin.write(singleLinePayload);
      }
    });
  }

  /**
   * Move a session to another folder without printing a command, so the Explorer and the
   * terminal stay on the same folder. A shell that is already running gets a quiet cd; a shell
   * that hasn't started yet just starts there.
   */
  public setWorkingDir(
    sessionId: string,
    workingDir: string,
  ): { ok: true; workingDir: string } | { ok: false; status: number; error: string } {
    const dirCheck = resolveAuthorizedWorkingDir(workingDir, this.config);
    if (!dirCheck.ok) return { ok: false, status: 403, error: dirCheck.error };
    const target = dirCheck.resolvedPath;
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      return { ok: false, status: 404, error: `Folder "${target}" was not found on the PC.` };
    }
    const state = this.ensureManagedSession(sessionId, target);
    if (state.session.workingDir.toLowerCase() === target.toLowerCase()) {
      return { ok: true, workingDir: state.session.workingDir };
    }
    if (state.pending) {
      return { ok: false, status: 409, error: 'A command is still running in this terminal.' };
    }
    if (isAiProviderSessionType(state.session.type)) {
      // An AI conversation belongs to one folder: the next prompt starts a new one here.
      state.providerSessionId = undefined;
    } else if (state.proc && !state.proc.killed && state.proc.exitCode === null) {
      // Not written to the shell now (a raw line could interleave with its start-up or output):
      // the next command starts with this cd, inside its tracked payload.
      state.pendingCd = target;
    }
    state.session.workingDir = target;
    return { ok: true, workingDir: target };
  }

  /**
   * Continue a past AI conversation in this session: the CLI resumes it by its own id, and the
   * session shows the saved transcript so the chat reads on.
   */
  public resumeConversation(
    sessionId: string,
    conversationId: string,
  ):
    | { ok: true; title: string; workingDir: string; provider: string; buffer: TerminalLine[] }
    | { ok: false; status: number; error: string } {
    const conv = getConversation(conversationId);
    if (!conv) return { ok: false, status: 404, error: 'That conversation was not found on the PC.' };
    const state = this.sessions.get(sessionId);
    if (!state) return { ok: false, status: 404, error: 'Session not found.' };
    if (state.session.type !== conv.provider) {
      return { ok: false, status: 400, error: `Open a ${conv.provider} session to continue this conversation.` };
    }
    if (state.pending) return { ok: false, status: 409, error: 'Wait for the current reply to finish first.' };
    const dirCheck = resolveAuthorizedWorkingDir(conv.workingDir, this.config);
    if (dirCheck.ok && fs.existsSync(dirCheck.resolvedPath)) state.session.workingDir = dirCheck.resolvedPath;
    state.providerSessionId = conv.providerSessionId;
    state.conversationId = conv.id;
    state.conversationTitle = conv.title;
    state.aiSettings = conv.settings ? { ...conv.settings } : undefined;
    state.session.buffer = [];
    state.emitter.emit('clear');
    this.pushToSessionBuffer(state, 'system', `Continuing "${conv.title}"`);
    for (const line of conv.lines) {
      const type = (['input', 'output', 'error', 'system'].includes(line.type) ? line.type : 'output') as TerminalLine['type'];
      this.pushToSessionBuffer(state, type, line.content);
    }
    if (!conv.providerSessionId) {
      this.pushToSessionBuffer(
        state,
        'system',
        'This CLI did not give the conversation an id, so it continues from the transcript above as a new chat.',
      );
    }
    return {
      ok: true,
      title: conv.title,
      workingDir: state.session.workingDir,
      provider: conv.provider,
      buffer: state.session.buffer,
    };
  }

  /** Tab completion: completes the last word of `line` as a path in the session's folder. */
  public completeLine(sessionId: string, line: string): CompletionResult {
    const state = this.sessions.get(sessionId);
    const workingDir = state?.session.workingDir;
    if (!workingDir) return { lines: [], matches: [] };
    const result = completePathLine(line, workingDir);
    // Only offer names from folders the phone is allowed to reach.
    if (!result.searchDir || !resolveAuthorizedWorkingDir(result.searchDir, this.config).ok) {
      return { lines: [], matches: [] };
    }
    return { lines: result.lines, matches: result.matches };
  }

  public sendSignal(req: SendSignalRequest): void {
    const state = this.sessions.get(req.sessionId);
    if (!state) return;
    if (req.signal !== 'CLEAR') this.commandChains.delete(req.sessionId);

    if (req.signal === 'CLEAR') {
      state.session.buffer = [];
      state.emitter.emit('clear');
      return;
    }

    state.aiCancelled = true;
    const sigMsg = `^C\n[${req.signal}] Process interrupted by client signal.`;
    if (state.pending) {
      const pending = state.pending;
      state.pending = null;
      clearTimeout(pending.timeoutHandle);
      this.appendOutputLine(state, pending, 'error', sigMsg);
      state.session.isRunning = false;
      if (state.activeAiChild) {
        killProcessTree(state.activeAiChild.pid);
        state.activeAiChild = null;
        state.session.activePid = undefined;
      }
      if (state.proc) {
        killProcessTree(state.proc.pid);
        state.proc = null;
        state.readyPromise = null;
        state.session.activePid = undefined;
      }
      pending.resolve({
        commandId: pending.commandId,
        lines: pending.lines,
        exitCode: 130,
        workingDir: state.session.workingDir,
      });
    } else if (state.activeAiChild || state.proc) {
      if (state.activeAiChild) {
        killProcessTree(state.activeAiChild.pid);
        state.activeAiChild = null;
      }
      if (state.proc) {
        killProcessTree(state.proc.pid);
        state.proc = null;
        state.readyPromise = null;
      }
      state.session.activePid = undefined;
      state.session.isRunning = false;
      this.pushToSessionBuffer(state, 'error', sigMsg);
    }

    this.logger.info('Sent signal to terminal session', {
      sessionId: req.sessionId,
      signal: req.signal,
    });
  }

  public closeSession(sessionId: string): void {
    this.commandChains.delete(sessionId);
    const state = this.sessions.get(sessionId);
    if (!state) return;

    state.aiCancelled = true;
    if (state.pending) {
      clearTimeout(state.pending.timeoutHandle);
      state.pending.resolve({
        commandId: state.pending.commandId,
        lines: state.pending.lines,
        exitCode: 143,
        workingDir: state.session.workingDir,
      });
      state.pending = null;
    }

    if (state.activeAiChild) {
      killProcessTree(state.activeAiChild.pid);
      state.activeAiChild = null;
    }

    if (state.proc) {
      killProcessTree(state.proc.pid);
      state.proc = null;
      state.readyPromise = null;
    }

    state.emitter.removeAllListeners();
    this.sessions.delete(sessionId);

    this.logger.info('Closed terminal session and cleaned up process tree', {
      sessionId,
    });
  }

  public subscribeSession(
    sessionId: string,
    onLine: (line: TerminalLine) => void,
  ): () => void {
    const state = this.ensureManagedSession(sessionId);
    state.emitter.on('line', onLine);
    return () => {
      state.emitter.off('line', onLine);
    };
  }

  public shutdownAll(): void {
    for (const sessionId of Array.from(this.sessions.keys())) {
      this.closeSession(sessionId);
    }
  }
}
