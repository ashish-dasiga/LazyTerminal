import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { SupportedAiProviderId } from './aiProviders';

/**
 * AI chat history and per-session settings.
 *
 * Every AI conversation run from the phone is remembered on the PC (never anywhere else):
 * which CLI, which folder, its title (first message), the CLI's own conversation id (so it can
 * be resumed with that CLI's resume support) and the transcript, so the phone can show the chat
 * and continue it. Files: <data dir>/ai-conversations.json and <data dir>/ai-conversations/<id>.json.
 */

export interface AiSessionSettings {
  model?: string;
  effort?: string;
}

export interface AiConversation {
  id: string;
  provider: SupportedAiProviderId;
  providerSessionId?: string;
  title: string;
  workingDir: string;
  createdAt: string;
  updatedAt: string;
  turns: number;
  settings?: AiSessionSettings;
}

export interface AiTranscriptLine {
  type: string;
  content: string;
}

const MAX_CONVERSATIONS = 200;
const MAX_LINES = 600;
const MAX_LINE_CHARS = 4000;

function dataDir(): string {
  if (process.env.LAZY_TERMINAL_DATA_DIR) return process.env.LAZY_TERMINAL_DATA_DIR;
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LazyTerminal');
  }
  return path.join(os.homedir(), '.config', 'lazy-terminal');
}

const indexFile = () => path.join(dataDir(), 'ai-conversations.json');
const transcriptDir = () => path.join(dataDir(), 'ai-conversations');
const isSafeId = (id: string) => /^[a-f0-9-]{8,64}$/.test(id);

function writePrivate(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readIndex(): AiConversation[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(indexFile(), 'utf8'));
    return Array.isArray(parsed?.conversations) ? parsed.conversations : [];
  } catch {
    return [];
  }
}

export function listConversations(provider?: string): AiConversation[] {
  return readIndex()
    .filter((c) => !provider || c.provider === provider)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getConversation(id: string): (AiConversation & { lines: AiTranscriptLine[] }) | null {
  if (!isSafeId(id)) return null;
  const conv = readIndex().find((c) => c.id === id);
  if (!conv) return null;
  let lines: AiTranscriptLine[] = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(transcriptDir(), `${id}.json`), 'utf8'));
    if (Array.isArray(parsed?.lines)) lines = parsed.lines;
  } catch {
    /* no transcript yet */
  }
  return { ...conv, lines };
}

export function deleteConversation(id: string): boolean {
  if (!isSafeId(id)) return false;
  const all = readIndex();
  const next = all.filter((c) => c.id !== id);
  if (next.length === all.length) return false;
  writePrivate(indexFile(), { conversations: next });
  fs.rmSync(path.join(transcriptDir(), `${id}.json`), { force: true });
  return true;
}

export function newConversationId(): string {
  return crypto.randomUUID();
}

/** Records one finished turn: creates the conversation on its first turn, then keeps it current. */
export function recordTurn(args: {
  id: string;
  provider: SupportedAiProviderId;
  providerSessionId?: string;
  prompt: string;
  workingDir: string;
  lines: AiTranscriptLine[];
  settings?: AiSessionSettings;
}): void {
  if (!isSafeId(args.id)) return;
  try {
    const now = new Date().toISOString();
    const all = readIndex();
    let conv = all.find((c) => c.id === args.id);
    if (!conv) {
      conv = {
        id: args.id,
        provider: args.provider,
        title: args.prompt.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Conversation',
        workingDir: args.workingDir,
        createdAt: now,
        updatedAt: now,
        turns: 0,
      };
      all.push(conv);
    }
    conv.updatedAt = now;
    conv.turns += 1;
    conv.workingDir = args.workingDir;
    // 'continue' means "the CLI's latest conversation", which is not a stable id to resume later.
    if (args.providerSessionId && args.providerSessionId !== 'continue') conv.providerSessionId = args.providerSessionId;
    if (args.settings) conv.settings = { ...args.settings };
    const kept = all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, MAX_CONVERSATIONS);
    writePrivate(indexFile(), { conversations: kept });

    const file = path.join(transcriptDir(), `${args.id}.json`);
    let lines: AiTranscriptLine[] = [];
    try {
      lines = JSON.parse(fs.readFileSync(file, 'utf8')).lines || [];
    } catch {
      /* first turn */
    }
    lines.push({ type: 'input', content: args.prompt.slice(0, MAX_LINE_CHARS) });
    for (const l of args.lines) lines.push({ type: l.type, content: String(l.content).slice(0, MAX_LINE_CHARS) });
    writePrivate(file, { lines: lines.slice(-MAX_LINES) });
    // Drop transcripts of conversations that fell off the list.
    const keepIds = new Set(kept.map((c) => c.id));
    for (const f of fs.readdirSync(transcriptDir())) {
      const id = f.replace(/\.json$/, '');
      if (f.endsWith('.json') && !keepIds.has(id)) fs.rmSync(path.join(transcriptDir(), f), { force: true });
    }
  } catch {
    // History is a convenience: never fail a turn because it could not be saved.
  }
}

// ---------------------------------------------------------------------------
// Slash commands: each CLI's own model / effort settings, usable from the phone.
// ---------------------------------------------------------------------------

interface ProviderSettingsSpec {
  name: string;
  models: string[];
  efforts: string[];
  modelArgs: (model: string) => string[];
  effortArgs?: (effort: string) => string[];
  effortEnv?: (effort: string) => Record<string, string>;
}

export const PROVIDER_SETTINGS: Record<SupportedAiProviderId, ProviderSettingsSpec> = {
  claude: {
    name: 'Claude Code',
    models: ['default', 'sonnet', 'opus', 'haiku', 'opusplan', 'sonnet[1m]'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    modelArgs: (m) => (m === 'default' ? [] : ['--model', m]),
    effortArgs: (e) => ['--effort', e],
  },
  codex: {
    name: 'Codex',
    models: ['gpt-5.5', 'gpt-5.5-codex', 'gpt-5.4-mini'],
    efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    modelArgs: (m) => ['-m', m],
    effortArgs: (e) => ['-c', `model_reasoning_effort="${e}"`],
  },
  gemini: {
    name: 'Gemini CLI',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'],
    efforts: [],
    modelArgs: (m) => ['-m', m],
  },
  antigravity: {
    name: 'Antigravity',
    // `agy models` lists what the signed-in account can use.
    models: [],
    efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    modelArgs: (m) => ['--model', m],
    effortArgs: (e) => ['--effort', e],
  },
};

/** Extra CLI arguments for a session's chosen model and effort. */
export function settingsArgs(provider: SupportedAiProviderId, settings?: AiSessionSettings): string[] {
  const spec = PROVIDER_SETTINGS[provider];
  if (!spec || !settings) return [];
  return [
    ...(settings.model ? spec.modelArgs(settings.model) : []),
    ...(settings.effort && spec.effortArgs ? spec.effortArgs(settings.effort) : []),
  ];
}

const SAFE_VALUE = /^[A-Za-z0-9._:/@\[\]-]{1,80}$/;

export type SlashResult =
  | { handled: false }
  | {
      handled: true;
      message: string;
      settings?: AiSessionSettings;
      newConversation?: boolean;
    };

/**
 * Handles the slash commands that change how the CLI is run (/model, /effort, /new, /status, /help).
 * Any other slash command (e.g. a project's own /review) is passed to the CLI unchanged.
 */
export function handleSlashCommand(
  provider: SupportedAiProviderId,
  input: string,
  current: AiSessionSettings,
  info: { workingDir: string; conversationTitle?: string },
): SlashResult {
  const m = input.trim().match(/^\/([a-z-]+)(?:\s+(.*))?$/i);
  if (!m) return { handled: false };
  const cmd = m[1].toLowerCase();
  const arg = (m[2] || '').trim();
  const spec = PROVIDER_SETTINGS[provider];

  if (cmd === 'help' || cmd === 'commands') {
    const lines = [
      `Commands for ${spec.name}:`,
      `/model ${spec.models.length ? `<${spec.models.join(' | ')} | any model name>` : '<model name>'}  pick the model`,
      ...(spec.efforts.length ? [`/effort <${spec.efforts.join(' | ')}>  how hard it thinks`] : []),
      '/new  start a new conversation (also /clear)',
      '/status  show model, effort and folder',
      '/screenshot  picture of the PC screen, shown in Run > Screen',
      'Past conversations: tap the clock button next to the session name.',
      'Other /commands (like your project’s own) go to the CLI unchanged.',
    ];
    return { handled: true, message: lines.join('\n') };
  }
  if (cmd === 'status') {
    return {
      handled: true,
      message: [
        `${spec.name} · model: ${current.model || 'default'}${spec.efforts.length ? ` · effort: ${current.effort || 'default'}` : ''}`,
        `Folder: ${info.workingDir}`,
        info.conversationTitle ? `Conversation: ${info.conversationTitle}` : 'Conversation: new',
      ].join('\n'),
    };
  }
  if (cmd === 'new' || cmd === 'clear' || cmd === 'reset') {
    return { handled: true, message: 'Started a new conversation. Your next message begins it.', newConversation: true };
  }
  if (cmd === 'model') {
    if (!arg) {
      return {
        handled: true,
        message: `Model: ${current.model || 'default'}.${spec.models.length ? ` Choose with /model ${spec.models.join(', /model ')}.` : ' Set one with /model <name>.'}`,
      };
    }
    if (!SAFE_VALUE.test(arg)) return { handled: true, message: 'That model name has characters that are not allowed.' };
    const model = arg === 'default' ? undefined : arg;
    return { handled: true, message: `Model set to ${arg}. It applies from your next message.`, settings: { ...current, model } };
  }
  if (cmd === 'effort' || cmd === 'thinking' || cmd === 'reasoning') {
    if (!spec.efforts.length) return { handled: true, message: `${spec.name} has no effort setting.` };
    if (!arg) {
      return { handled: true, message: `Effort: ${current.effort || 'default'}. Choose: ${spec.efforts.join(', ')}, or default.` };
    }
    const effort = arg.toLowerCase();
    if (effort === 'default') return { handled: true, message: 'Effort back to default.', settings: { ...current, effort: undefined } };
    if (!spec.efforts.includes(effort)) {
      return { handled: true, message: `Unknown effort "${arg}". Choose: ${spec.efforts.join(', ')}, or default.` };
    }
    return { handled: true, message: `Effort set to ${effort}. It applies from your next message.`, settings: { ...current, effort } };
  }
  return { handled: false };
}

// ---------------------------------------------------------------------------
// The "/" dropdown: every command a CLI offers, plus the model list for /model.
// ---------------------------------------------------------------------------

export interface SlashCommandInfo {
  name: string;
  description: string;
  /** Handled on the PC by Lazy Terminal (settings), rather than sent to the CLI. */
  local?: boolean;
  /** Takes a value picked from a list (models / efforts). */
  options?: 'models' | 'efforts';
}

const LOCAL_COMMANDS: SlashCommandInfo[] = [
  { name: 'model', description: 'Pick the model', local: true, options: 'models' },
  { name: 'effort', description: 'How hard it thinks', local: true, options: 'efforts' },
  { name: 'new', description: 'Start a new conversation', local: true },
  { name: 'clear', description: 'Start a new conversation', local: true },
  { name: 'status', description: 'Model, effort and folder in use', local: true },
  { name: 'screenshot', description: "Picture of the PC's screen, shown in Run > Screen", local: true },
  { name: 'help', description: 'What these commands do', local: true },
];

/** What each built-in Claude Code command does (used when Claude reports its command list). */
const CLAUDE_DESCRIPTIONS: Record<string, string> = {
  context: 'Show what fills the context window',
  compact: 'Summarize the conversation to free up context',
  cost: 'Show the cost and duration of this session',
  init: 'Create a CLAUDE.md guide for this project',
  review: 'Review a pull request',
  'pr-comments': 'Get comments from a GitHub pull request',
  'security-review': 'Security review of the pending changes',
  'release-notes': 'Show Claude Code release notes',
  todos: 'List the current to-dos',
  usage: 'Show plan usage limits',
  memory: 'Show memory files',
  agents: 'List subagents',
  mcp: 'List connected MCP servers',
  'output-style': 'Show the output style',
  insights: 'Report on your Claude Code sessions',
};

/** Claude Code built-ins that work without the interactive screen; replaced by Claude's own list once seen. */
const CLAUDE_DEFAULT_COMMANDS = ['context', 'compact', 'cost', 'init', 'review', 'pr-comments', 'security-review', 'release-notes', 'todos'];

const remembered: Partial<Record<SupportedAiProviderId, string[]>> = {};

export function rememberSlashCommands(provider: SupportedAiProviderId, names: unknown[]): void {
  const clean = names
    .map((n) => String(n).replace(/^\//, '').trim())
    .filter((n) => /^[A-Za-z0-9:_.-]{1,64}$/.test(n));
  if (clean.length) remembered[provider] = Array.from(new Set(clean)).slice(0, 200);
}

export function listSlashCommands(provider: SupportedAiProviderId): SlashCommandInfo[] {
  const spec = PROVIDER_SETTINGS[provider];
  const local = LOCAL_COMMANDS.filter((c) => c.name !== 'effort' || spec.efforts.length > 0);
  const localNames = new Set(local.map((c) => c.name));
  const cliNames = provider === 'claude' ? remembered.claude || CLAUDE_DEFAULT_COMMANDS : remembered[provider] || [];
  const cli = cliNames
    .filter((n) => !localNames.has(n))
    .map((n) => ({ name: n, description: CLAUDE_DESCRIPTIONS[n] || `Run /${n} in ${spec.name}` }));
  return [...local, ...cli];
}

const modelCache: Partial<Record<SupportedAiProviderId, { at: number; models: string[] }>> = {};

/**
 * Models for the /model dropdown. Antigravity can list the models the signed-in account may use
 * (`agy models`); the others have well-known names (any other name can still be typed).
 */
export async function listModels(provider: SupportedAiProviderId, executablePath?: string | null): Promise<string[]> {
  const spec = PROVIDER_SETTINGS[provider];
  if (provider !== 'antigravity' || !executablePath) return spec.models;
  const cached = modelCache[provider];
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.models;
  const { spawn } = await import('child_process');
  const runOnce = () => new Promise<string>((resolve) => {
    let text = '';
    try {
      const isScript = /\.(cmd|bat)$/i.test(executablePath);
      const child = spawn(isScript ? process.env.ComSpec || 'cmd.exe' : executablePath, isScript ? ['/d', '/s', '/c', `"${executablePath}" models`] : ['models'], {
        windowsHide: true,
        windowsVerbatimArguments: isScript,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const timer = setTimeout(() => child.kill(), 15_000);
      child.stdout.on('data', (c) => (text += c.toString()));
      child.on('close', () => {
        clearTimeout(timer);
        resolve(text);
      });
      child.on('error', () => resolve(''));
    } catch {
      resolve('');
    }
  });
  // agy sometimes answers "timed out waiting for available models" the first time: try twice.
  const looksLikeError = (text: string) => !text.trim() || /^\s*error\b/i.test(text);
  let out = await runOnce();
  if (looksLikeError(out)) out = await runOnce();
  if (looksLikeError(out)) out = '';
  const models = out
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[-*•]\s*/, '').split(/\s+/)[0] || '')
    .filter((m) => /^[A-Za-z0-9][A-Za-z0-9._:/@-]{1,79}$/.test(m) && !/^(model|name|id|available|error|warning)/i.test(m));
  const unique = Array.from(new Set(models)).slice(0, 50);
  if (unique.length) modelCache[provider] = { at: Date.now(), models: unique };
  return unique.length ? unique : cached?.models || [];
}
