import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import fs from 'fs';
import { AiCliTool } from '../types/relay';
import { CliStatusResponse, InstallToolResponse } from './contracts';
import {
  inspectProviderAuth,
  resolveWindowsExecutableSpawn,
  withSpecEnv,
} from '../host/aiProviders';
import { findClaudeDesktopBundledCli, killProcessTree } from '../host/terminalManager';

const IS_WINDOWS = process.platform === 'win32';

const execFileAsync = promisify(execFile);

export type CapabilitySupportLevel = 'verified' | 'unverified' | 'unsupported';

export interface CliCapabilityMatrixEntry {
  id: string;
  name: string;
  vendor: string;
  windowsSupport: CapabilitySupportLevel;
  authMechanism: string;
  nonInteractiveCheck: CapabilitySupportLevel;
  interactivePtySession: CapabilitySupportLevel;
  autonomousDaemonBridge: CapabilitySupportLevel;
  notes: string;
}

export interface CliMetadataConfig {
  id: string;
  name: string;
  cliName: string;
  binaryCandidates: string[];
  description: string;
  vendor: string;
  versionArgs: string[];
  installCommand: string;
  installScope: string;
  runCommand: string;
  permissionsRequired: string[];
  capabilities: string[];
  authEnvVars: string[];
  isAutomationRuntime?: boolean;
}

export interface CliLaunchRequest {
  toolId: string;
  workingDir?: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface CliLaunchResponse {
  toolId: string;
  launched: boolean;
  status:
    | 'running'
    | 'completed'
    | 'requires_auth'
    | 'requires_pty'
    | 'unsupported'
    | 'not_installed'
    | 'error';
  executablePath?: string;
  workingDir: string;
  version?: string;
  exitCode?: number | null;
  output: string;
  redactedEnvKeys: string[];
}

export const SUPPORTED_CLI_DEFINITIONS: CliMetadataConfig[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    cliName: 'claude',
    binaryCandidates: ['claude.exe', 'claude.cmd', 'claude'],
    description:
      'Anthropic agentic CLI for full-codebase navigation, editing, and tool execution on Windows PC.',
    vendor: 'Anthropic PBC',
    versionArgs: ['--version'],
    installCommand: 'npm install -g @anthropic-ai/claude-code',
    installScope: 'Global Node.js packages / ~/.local/bin',
    runCommand: 'claude',
    permissionsRequired: [
      'Native Shell Execution',
      'File System Read/Write',
      'Child Process Spawning',
    ],
    capabilities: [
      'Multi-turn session (--resume)',
      'Structured JSON streaming',
      'Workspace tool execution',
    ],
    authEnvVars: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
  },
  {
    id: 'codex',
    name: 'OpenAI Codex',
    cliName: 'codex',
    binaryCandidates: ['codex.exe', 'codex.cmd', 'codex'],
    description: 'Code synthesizer and shell automation assistant powered by OpenAI models.',
    vendor: 'OpenAI Inc.',
    versionArgs: ['--version'],
    installCommand: 'npm install -g @openai/codex',
    installScope: IS_WINDOWS ? 'Global Node.js packages (%APPDATA%\\npm)' : 'Global Node.js packages (npm install -g)',
    runCommand: 'codex',
    permissionsRequired: ['Native Shell Execution', 'File System Read'],
    capabilities: ['codex exec --json', 'Session resume', 'Edits inside the working folder'],
    authEnvVars: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    cliName: 'gemini',
    binaryCandidates: ['gemini.exe', 'gemini.cmd', 'gemini'],
    description:
      'Developer multi-turn workspace reasoning CLI with grounding in your local repo.',
    vendor: 'Google LLC',
    versionArgs: ['--version'],
    installCommand: 'npm install -g @google/gemini-cli',
    installScope: IS_WINDOWS ? 'Global Node.js packages (%APPDATA%\\npm)' : 'Global Node.js packages (npm install -g)',
    runCommand: 'gemini',
    permissionsRequired: ['Native Shell Execution', 'File System Read/Write'],
    capabilities: ['Multi-turn session (--resume)', 'Structured JSON streaming', 'Repo search'],
    authEnvVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    cliName: 'agy',
    // Only the Antigravity CLI (agy). The IDE's own `antigravity` command opens the editor and is
    // not a CLI agent, so having the IDE installed does not count as having the CLI.
    binaryCandidates: ['agy.exe', 'agy.cmd', 'agy'],
    description: 'Google Antigravity CLI agent (agy), headless mode with your Google account.',
    vendor: 'Google LLC',
    versionArgs: ['--version'],
    installCommand: IS_WINDOWS
      ? 'irm https://antigravity.google/cli/install.ps1 | iex'
      : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    installScope: IS_WINDOWS
      ? 'Windows PowerShell installer (%LOCALAPPDATA%\\agy\\bin)'
      : 'Official install script (installs agy for this user)',
    runCommand: 'agy',
    permissionsRequired: ['Agent Runtime Control', 'Autonomous Workspace Execution'],
    capabilities: ['Headless mode (-p, JSON output)', 'Conversation resume'],
    authEnvVars: [],
  },
];

const SECRET_KEY_PATTERN =
  /(api[_-]?key|token|secret|password|authorization|credential|private[_-]?key)/i;
const SECRET_VALUE_PATTERN =
  /(sk-[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|Bearer\s+[A-Za-z0-9._-]{12,})/g;

/**
 * Redacts API keys, bearer tokens, and secret assignments from logs/output.
 */
export function redactSecrets(input: string): string {
  if (!input) return '';
  return input
    .replace(SECRET_VALUE_PATTERN, '[REDACTED_SECRET]')
    .replace(
      /((?:ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|TOKEN|SECRET|PASSWORD)\s*[:=]\s*)([^\s"'`]+)/gi,
      '$1[REDACTED_SECRET]',
    );
}

/**
 * Filters environment variables so sensitive credentials are never logged or leaked.
 */
export function sanitizeLaunchEnv(
  customEnv: Record<string, string> = {},
): { mergedEnv: NodeJS.ProcessEnv; redactedKeys: string[] } {
  const redactedKeys: string[] = [];
  const safeCustomEnv: Record<string, string> = {};

  for (const [key, value] of Object.entries(customEnv)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      redactedKeys.push(key);
    } else {
      safeCustomEnv[key] = value;
    }
  }

  return {
    mergedEnv: {
      ...process.env,
      ...safeCustomEnv,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    },
    redactedKeys,
  };
}

/**
 * Returns the S1 Capability Audit Matrix listing verified, unverified, and unsupported features.
 */
export function getCapabilityMatrix(): CliCapabilityMatrixEntry[] {
  return [
    {
      id: 'claude',
      name: 'Claude Code',
      vendor: 'Anthropic PBC',
      windowsSupport: 'verified',
      authMechanism: 'Anthropic OAuth (`claude auth login`) or `ANTHROPIC_API_KEY`',
      nonInteractiveCheck: 'verified',
      interactivePtySession: 'verified',
      autonomousDaemonBridge: 'unsupported',
      notes:
        'Verified native Windows binary (`claude.exe`) supporting multi-turn `-p ... --output-format stream-json --resume <id>`.',
    },
    {
      id: 'codex',
      name: 'OpenAI Codex',
      vendor: 'OpenAI Inc.',
      windowsSupport: 'verified',
      authMechanism: 'OpenAI OAuth (`codex login`) or `OPENAI_API_KEY`',
      nonInteractiveCheck: 'verified',
      interactivePtySession: 'verified',
      autonomousDaemonBridge: 'unsupported',
      notes:
        'Verified Windows npm Node entrypoint (`codex.js`) supporting `codex exec` and `codex exec resume`.',
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      vendor: 'Google LLC',
      windowsSupport: 'verified',
      authMechanism: 'Google OAuth (`~/.gemini`) or `GEMINI_API_KEY`',
      nonInteractiveCheck: 'verified',
      interactivePtySession: 'verified',
      autonomousDaemonBridge: 'unsupported',
      notes:
        'Verified Windows npm Node entrypoint (`gemini.js`) supporting multi-turn `-p ... -o stream-json --resume <id>`.',
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      vendor: 'Google LLC',
      windowsSupport: 'verified',
      authMechanism: 'Google account sign-in cached by `agy` (run `agy` once on the PC)',
      nonInteractiveCheck: 'verified',
      interactivePtySession: 'unverified',
      autonomousDaemonBridge: 'unsupported',
      notes:
        'Uses the official Antigravity CLI (`agy`) headless mode: `agy --output-format json -p <prompt>`, resumed with `--conversation <id>`. The Antigravity IDE alone does not provide this CLI.',
    },
  ];
}

/**
 * Searches system PATH and common Windows install directories for executable candidates.
 */
export function findExecutableOnPath(candidateNames: string[]): string | null {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const pathDirs = pathEnv.split(path.delimiter).filter(Boolean);

  const homeDir = process.env.USERPROFILE || process.env.HOME || '';
  const additionalDirs = [
    path.join(homeDir, '.local', 'bin'),
    path.join(homeDir, 'AppData', 'Roaming', 'npm'),
    path.join(homeDir, 'AppData', 'Local', 'agy', 'bin'),
    path.join(homeDir, 'AppData', 'Local', 'Programs', 'agy', 'bin'),
  ].filter((d) => fs.existsSync(d));

  const allDirs = Array.from(new Set([...pathDirs, ...additionalDirs]));

  for (const dir of allDirs) {
    for (const name of candidateNames) {
      const fullPath = path.join(dir, name);
      try {
        if (fs.existsSync(fullPath)) {
          const stats = fs.statSync(fullPath);
          if (stats.isFile()) {
            return fullPath;
          }
        }
      } catch {
        // Ignore file access permission errors during traversal
      }
    }
  }

  // No Claude Code CLI installed, but the Claude desktop app brought its own copy.
  if (candidateNames.some((n) => /^claude(\.exe|\.cmd)?$/i.test(n))) return findClaudeDesktopBundledCli();
  return null;
}

/**
 * Executes an executable or Windows .cmd/.bat wrapper safely without shell:true deprecation warnings.
 */
async function runExecutableSafe(
  exePath: string,
  args: string[],
  options: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<{ stdout: string; stderr: string }> {
  const timeout = options.timeout ?? 5000;
  const env = options.env ?? process.env;
  const spec = resolveWindowsExecutableSpawn(exePath, args);

  const res = await execFileAsync(spec.command, spec.args, {
    cwd: options.cwd,
    timeout,
    windowsHide: true,
    maxBuffer: 1024 * 64,
    env: withSpecEnv(spec, env),
  });
  return { stdout: String(res.stdout || ''), stderr: String(res.stderr || '') };
}

/**
 * Executes executable with versionArgs to extract live version string.
 */
export async function queryExecutableVersion(
  exePath: string,
  args: string[] = ['--version'],
): Promise<string | null> {
  try {
    const { stdout, stderr } = await runExecutableSafe(exePath, args, { timeout: 5000 });
    const output = (stdout || stderr || '').trim();
    if (!output) return null;
    const firstLine = output.split(/[\r\n]+/)[0].trim();
    return redactSecrets(firstLine.substring(0, 80));
  } catch {
    return null;
  }
}

/**
 * Inspects a specific CLI tool by identifier or command name.
 */
export async function inspectCliStatus(nameOrId: string): Promise<CliStatusResponse> {
  const def = SUPPORTED_CLI_DEFINITIONS.find(
    (d) => d.id === nameOrId.toLowerCase() || d.cliName === nameOrId.toLowerCase(),
  );

  const candidates = def
    ? def.binaryCandidates
    : [nameOrId, `${nameOrId}.exe`, `${nameOrId}.cmd`];
  const foundPath = findExecutableOnPath(candidates);

  if (!foundPath) {
    return {
      cliName: nameOrId,
      isInstalled: false,
      authStatus: 'not_installed',
    };
  }

  const version = await queryExecutableVersion(foundPath, def?.versionArgs || ['--version']);
  if (!version) {
    // Found on disk but it does not even answer --version: launching it for a prompt would fail too.
    return {
      cliName: nameOrId,
      isInstalled: true,
      path: foundPath,
      version: 'Did not start',
      authStatus: 'unknown',
      authDetail: `Found at ${foundPath} but "${path.basename(foundPath)} --version" failed. Reinstall it or check that Node.js is installed.`,
      launchFailed: true,
    };
  }
  const auth = inspectProviderAuth(def?.id || nameOrId, foundPath);

  return {
    cliName: nameOrId,
    isInstalled: true,
    path: foundPath,
    version,
    authStatus: auth.authStatus,
    authDetail: auth.authDetail,
  };
}

/**
 * Returns full AiCliTool array populated with real host detection state.
 */
export async function getLiveCliCatalog(): Promise<AiCliTool[]> {
  const tools: AiCliTool[] = [];

  for (const def of SUPPORTED_CLI_DEFINITIONS) {
    const status = await inspectCliStatus(def.id);
    let uiStatus: AiCliTool['status'] = 'unavailable';
    if (status.isInstalled) {
      uiStatus = status.authStatus === 'unauthenticated' || status.launchFailed ? 'needs_setup' : 'installed';
    }

    tools.push({
      id: def.id,
      name: def.name,
      cliName: def.cliName,
      description: def.description,
      vendor: def.vendor,
      status: uiStatus,
      version: status.version || 'Not installed',
      installCommand: def.installCommand,
      installScope: def.installScope,
      runCommand: def.runCommand,
      permissionsRequired: def.permissionsRequired,
      capabilities: def.capabilities,
      executablePath: status.path,
      authStatus: status.authStatus,
      authDetail: status.authDetail,
      launchSupported: status.isInstalled && !status.launchFailed,
      launchFailed: Boolean(status.launchFailed),
    });
  }

  return tools;
}

/**
 * Phase S3: Agent-specific launch adapter with working-directory validation,
 * secret redaction, and honest unsupported/manual-auth states.
 */
export async function launchCliAgent(req: CliLaunchRequest): Promise<CliLaunchResponse> {
  const toolId = (req.toolId || '').toLowerCase().trim();
  const workingDir = path.resolve(req.workingDir || process.cwd());
  const { mergedEnv, redactedKeys } = sanitizeLaunchEnv(req.env);

  const def = SUPPORTED_CLI_DEFINITIONS.find((d) => d.id === toolId || d.cliName === toolId);
  if (!def) {
    return {
      toolId: req.toolId,
      launched: false,
      status: 'unsupported',
      workingDir,
      output: `Tool '${req.toolId}' is not in the verified Windows CLI catalog.`,
      redactedEnvKeys: redactedKeys,
    };
  }

  if (!fs.existsSync(workingDir) || !fs.statSync(workingDir).isDirectory()) {
    return {
      toolId: def.id,
      launched: false,
      status: 'error',
      workingDir,
      output: `Invalid working directory: '${workingDir}' does not exist or is not a directory.`,
      redactedEnvKeys: redactedKeys,
    };
  }

  const status = await inspectCliStatus(def.id);
  if (!status.isInstalled || !status.path) {
    return {
      toolId: def.id,
      launched: false,
      status: 'not_installed',
      workingDir,
      output: `${def.name} is not installed on this Windows host. Install with: ${def.installCommand}`,
      redactedEnvKeys: redactedKeys,
    };
  }

  if (def.isAutomationRuntime && (!req.args || req.args.length === 0)) {
    // (No catalog entry is an automation-only runtime any more; kept for custom definitions.)
    return {
      toolId: def.id,
      launched: false,
      status: 'unsupported',
      executablePath: status.path,
      workingDir,
      version: status.version,
      output: `Antigravity binary (${status.version}) is present at '${status.path}', but headless autonomous agent streaming is unsupported without an active IDE daemon bridge.`,
      redactedEnvKeys: redactedKeys,
    };
  }

  const safeArgs = req.args && req.args.length > 0 ? req.args : ['--version'];
  try {
    const { stdout, stderr } = await runExecutableSafe(status.path, safeArgs, {
      cwd: workingDir,
      timeout: 8000,
      env: mergedEnv,
    });
    const combined = redactSecrets((stdout || stderr || '').trim());
    return {
      toolId: def.id,
      launched: true,
      status: 'completed',
      executablePath: status.path,
      workingDir,
      version: status.version,
      exitCode: 0,
      output:
        combined ||
        `${def.name} (${status.version}) verified in ${workingDir}. Attach to host terminal session for interactive prompts.`,
      redactedEnvKeys: redactedKeys,
    };
  } catch (err: any) {
    const rawMsg = redactSecrets(
      String(err.stderr || err.stdout || err.message || 'Unknown launch error').trim(),
    );
    const needsAuth = /auth|login|api[_ -]?key|unauthorized|credential/i.test(rawMsg);
    return {
      toolId: def.id,
      launched: false,
      status: needsAuth ? 'requires_auth' : 'error',
      executablePath: status.path,
      workingDir,
      version: status.version,
      exitCode: typeof err.code === 'number' ? err.code : 1,
      output: needsAuth
        ? `${def.name} requires manual authentication in an interactive terminal session: ${rawMsg}`
        : `Failed to launch ${def.name}: ${rawMsg}`,
      redactedEnvKeys: redactedKeys,
    };
  }
}

/**
 * Handles authorized installation check with structured log output.
 */
export async function executeInstallTool(toolId: string): Promise<InstallToolResponse> {
  const def = SUPPORTED_CLI_DEFINITIONS.find((d) => d.id === toolId);
  if (!def) {
    return {
      toolId,
      success: false,
      installedVersion: '',
      outputLog: `Error: Tool ID '${toolId}' is not recognized in supported catalog.`,
    };
  }

  const existing = await inspectCliStatus(def.id);
  if (existing.isInstalled) {
    return {
      toolId,
      success: true,
      installedVersion: existing.version || 'Installed',
      outputLog: `Tool '${def.name}' is already installed at: ${existing.path}`,
    };
  }

  // Run the vendor's official installer on the PC. Arguments are fixed per tool (no user input).
  let command: string;
  let args: string[];
  let extraEnv: Record<string, string> | undefined;
  const npmPackage: Record<string, string> = {
    claude: '@anthropic-ai/claude-code',
    codex: '@openai/codex',
    gemini: '@google/gemini-cli',
  };
  if (npmPackage[def.id]) {
    const npmPath = findExecutableOnPath(process.platform === 'win32' ? ['npm.cmd', 'npm.exe'] : ['npm']);
    if (!npmPath) {
      return {
        toolId,
        success: false,
        installedVersion: '',
        outputLog: 'Node.js (npm) is not installed on this PC. Install Node.js LTS from https://nodejs.org first.',
      };
    }
    const spec = resolveWindowsExecutableSpawn(npmPath, ['install', '-g', npmPackage[def.id]]);
    command = spec.command;
    args = spec.args;
    extraEnv = spec.env;
  } else if (def.id === 'antigravity' && process.platform === 'win32') {
    command = 'powershell.exe';
    args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://antigravity.google/cli/install.ps1 | iex'];
  } else if (def.id === 'antigravity') {
    // macOS / Linux: Google's official install script.
    command = '/bin/bash';
    args = ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'];
  } else {
    return {
      toolId,
      success: false,
      installedVersion: '',
      outputLog: `Automatic install of ${def.name} is not supported on this PC. Run: ${def.installCommand}`,
    };
  }

  const log: string[] = [];
  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn(command, args, {
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      log.push('[Install timed out after 10 minutes]');
      killProcessTree(child.pid);
    }, 10 * 60_000);
    const collect = (chunk: Buffer) => {
      log.push(...chunk.toString().split(/\r?\n/).filter((l) => l.trim()));
      if (log.length > 200) log.splice(0, log.length - 200);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (err) => {
      clearTimeout(timer);
      log.push(err.message);
      resolve(1);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
  });

  const after = await inspectCliStatus(def.id);
  return {
    toolId,
    success: exitCode === 0 && after.isInstalled,
    installedVersion: after.version || '',
    outputLog: log.slice(-40).join('\n') || `Installer exited with code ${exitCode}`,
  };
}
