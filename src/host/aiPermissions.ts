/**
 * Which tools Claude Code may use when a prompt comes from the phone.
 *
 * Phone prompts run Claude Code in print mode (`claude -p`), where Claude can't show its own
 * "Allow?" dialog, so any tool that isn't pre-approved is silently denied. To avoid that:
 *  - running commands (PowerShell, Bash, so also python/npm/git...) and editing files in the
 *    workspace are allowed by default, because that's what you ask a coding agent to do;
 *  - any other tool Claude was denied (for example a Gmail or other connector tool) is shown on
 *    the phone with Allow once / Always allow buttons, and the turn is retried;
 *  - "Allow everything" skips all checks (Claude's bypassPermissions mode).
 * Settings live on the PC (app data folder), never in the person's own ~/.claude settings.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

export type ClaudePermissionMode = 'ask' | 'allow_all';

export interface AiPermissionSettings {
  claudeMode: ClaudePermissionMode;
  /** Tools the person chose "Always allow" for on the phone. */
  claudeAllowedTools: string[];
}

/** Allowed without asking: shell commands (any program, including python) and file tools. */
export const DEFAULT_CLAUDE_ALLOWED_TOOLS = [
  'Bash',
  'PowerShell',
  'Read',
  'Edit',
  'MultiEdit',
  'Write',
  'NotebookEdit',
  'Glob',
  'Grep',
  'LS',
  'TodoWrite',
  'WebFetch',
  'WebSearch',
];

const TOOL_NAME = /^[A-Za-z0-9_.:*()\- ]{1,200}$/;

function dataDir(): string {
  if (process.env.LAZY_TERMINAL_DATA_DIR) return process.env.LAZY_TERMINAL_DATA_DIR;
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LazyTerminal');
  }
  return path.join(os.homedir(), '.config', 'lazy-terminal');
}

const settingsFile = () => path.join(dataDir(), 'ai-permissions.json');

/** Tools allowed for the next turn only ("Allow once"). */
let oneTimeTools: string[] = [];

export function readAiPermissionSettings(): AiPermissionSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    return {
      claudeMode: raw?.claudeMode === 'allow_all' ? 'allow_all' : 'ask',
      claudeAllowedTools: Array.isArray(raw?.claudeAllowedTools)
        ? raw.claudeAllowedTools.filter((t: unknown) => typeof t === 'string' && TOOL_NAME.test(t))
        : [],
    };
  } catch {
    return { claudeMode: 'ask', claudeAllowedTools: [] };
  }
}

function writeSettings(next: AiPermissionSettings): void {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
}

export function updateAiPermissionSettings(patch: {
  claudeMode?: ClaudePermissionMode;
  allowTools?: string[];
  removeTools?: string[];
}): AiPermissionSettings {
  const current = readAiPermissionSettings();
  const add = (patch.allowTools || []).filter((t) => TOOL_NAME.test(t));
  const remove = new Set(patch.removeTools || []);
  const next: AiPermissionSettings = {
    claudeMode: patch.claudeMode === 'allow_all' || patch.claudeMode === 'ask' ? patch.claudeMode : current.claudeMode,
    claudeAllowedTools: Array.from(new Set([...current.claudeAllowedTools, ...add])).filter((t) => !remove.has(t)),
  };
  writeSettings(next);
  return next;
}

export function grantToolsOnce(tools: string[]): void {
  oneTimeTools = Array.from(new Set([...oneTimeTools, ...tools.filter((t) => TOOL_NAME.test(t))]));
}

/**
 * CLI arguments for the next Claude turn. One-time grants are used up here.
 * LAZY_TERMINAL_CLAUDE_PERMISSION_MODE still overrides the mode (e.g. "plan" or "default").
 */
export function claudePermissionArgs(): string[] {
  const settings = readAiPermissionSettings();
  const once = oneTimeTools;
  oneTimeTools = [];
  const envMode = process.env.LAZY_TERMINAL_CLAUDE_PERMISSION_MODE;
  if (!envMode && settings.claudeMode === 'allow_all') {
    return ['--permission-mode', 'bypassPermissions'];
  }
  const allowed = Array.from(new Set([...DEFAULT_CLAUDE_ALLOWED_TOOLS, ...settings.claudeAllowedTools, ...once]));
  return ['--allowedTools', allowed.join(','), '--permission-mode', envMode || 'acceptEdits'];
}

/** Prefix of the terminal line that asks the phone to approve tools (followed by JSON). */
export const PERMISSION_REQUEST_MARKER = '[LT_PERMISSION_REQUEST]';

export interface PermissionDenial {
  tool: string;
  detail: string;
}

/** Short, readable summary of what the tool was going to do. */
export function summarizeToolInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const o = input as Record<string, unknown>;
  const pick = o.command ?? o.file_path ?? o.path ?? o.url ?? o.query ?? o.to ?? o.subject ?? o.pattern;
  const text = typeof pick === 'string' ? pick : JSON.stringify(o);
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}
