import React, { useState, useRef, useEffect, KeyboardEvent } from 'react';
import { apiRequest } from '../services/apiClient';
import { useRelay } from '../context/RelayContext';
import { Send, CornerDownLeft, ArrowUp, ArrowDown, X, Square, Keyboard, Folder, File, Image as ImageIcon, Camera, Loader2 } from 'lucide-react';
import { AiAttachButton, AiAttachment, promptWithAttachments } from './AiAttachments';
import { requestScreenshot } from './ScreenshotsPanel';

interface DeveloperAccessoryBarProps {
  onFocusInput?: () => void;
}

const AI_TYPES = new Set(['claude', 'codex', 'gemini', 'antigravity']);

interface SlashCommand {
  name: string;
  description: string;
  local?: boolean;
  options?: 'models' | 'efforts';
}
interface CommandCatalog {
  commands: SlashCommand[];
  models: string[];
  efforts: string[];
}
/** What each AI tool offers in the "/" menu (fetched once per tool from the PC). */
const catalogCache = new Map<string, CommandCatalog>();
const FALLBACK_COMMANDS: SlashCommand[] = [
  { name: 'model', description: 'Pick the model', local: true, options: 'models' },
  { name: 'effort', description: 'How hard it thinks', local: true, options: 'efforts' },
  { name: 'new', description: 'Start a new conversation', local: true },
  { name: 'status', description: 'Model, effort and folder in use', local: true },
  { name: 'help', description: 'What these commands do', local: true },
];

/** One row of the dropdown above the message box. */
interface MenuItem {
  key: string;
  label: string;
  detail?: string;
  isFolder?: boolean;
  pick: () => void;
}

const AI_NAMES: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
};

/**
 * Composer under the terminal. Shell sessions get one scrollable row of keys (Esc, Tab, Ctrl+C,
 * history, symbols, suggestions); AI sessions get a plain message box with a Stop button,
 * because those keys mean nothing to an AI agent.
 */
export function DeveloperAccessoryBar(_props: DeveloperAccessoryBarProps) {
  const { executeCommand, sendSignal, history, device, activeSession, completeLine, setMobileNav } = useRelay();

  const [inputVal, setInputVal] = useState('');
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [showKeys, setShowKeys] = useState<boolean>(true);
  const inputRef = useRef<HTMLInputElement>(null);
  // Tab completion state: the matches for the line the user typed, and which one is shown.
  const tabRef = useRef<{ typed: string; lines: string[]; index: number; shown: string } | null>(null);
  const [tabHint, setTabHint] = useState<string>('');
  const [attachments, setAttachments] = useState<AiAttachment[]>([]);

  const isAi = AI_TYPES.has(activeSession.type);
  const [shotNotice, setShotNotice] = useState<{ state: 'busy' | 'done' | 'error'; text: string } | null>(null);

  /** /screenshot is answered by the phone and the PC app, not the CLI, so it works while the agent is busy. */
  const runLocalCommand = (text: string): boolean => {
    if (!isAi || !/^\/(screenshot|screen|ss)\s*$/i.test(text.trim())) return false;
    setShotNotice({ state: 'busy', text: 'Taking a screenshot of the PC…' });
    requestScreenshot('ai')
      .then(() => setShotNotice({ state: 'done', text: 'Screenshot saved in Run > Screen.' }))
      .catch((err) => setShotNotice({ state: 'error', text: err instanceof Error ? err.message : String(err) }));
    return true;
  };

  // Live path suggestions while typing a shell command (cd ash… -> Ashish Dasiga).
  const [pathMenu, setPathMenu] = useState<{ line: string; lines: string[]; matches: string[] } | null>(null);
  const [menuIndex, setMenuIndex] = useState(-1);
  const [menuClosedFor, setMenuClosedFor] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CommandCatalog | null>(null);
  const completeSeq = useRef(0);

  useEffect(() => {
    if (isAi || !device.isOnline || !/\S\s/.test(inputVal) || inputVal.length > 2000) {
      setPathMenu(null);
      return;
    }
    const seq = ++completeSeq.current;
    const line = inputVal;
    const timer = window.setTimeout(async () => {
      const res = await completeLine(line);
      if (seq !== completeSeq.current) return;
      setPathMenu({ line, ...res });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [inputVal, isAi, device.isOnline, completeLine]);

  // The "/" menu: every command this AI tool has, plus its models and effort levels.
  const wantsCatalog = isAi && inputVal.startsWith('/');
  useEffect(() => {
    if (!wantsCatalog) return;
    const provider = activeSession.type;
    // Show what we know at once (or the basic list); refresh in the background, since Claude
    // reports its full list after its first reply and agy can take a while to list models.
    const cached = catalogCache.get(provider);
    setCatalog(cached || null);
    let cancelled = false;
    apiRequest<CommandCatalog>(`/api/v1/ai/commands?provider=${encodeURIComponent(provider)}`, { retries: 0, timeoutMs: 45000 })
      .then((res) => {
        if (cancelled || !Array.isArray(res.commands)) return;
        const next = { commands: res.commands, models: res.models || [], efforts: res.efforts || [] };
        catalogCache.set(provider, next);
        setCatalog(next);
      })
      .catch(() => {
        if (!cancelled && !cached) setCatalog(null);
      });
    return () => {
      cancelled = true;
    };
  }, [wantsCatalog, activeSession.type]);

  const suggestions =
    activeSession.type === 'build'
      ? ['npm run dev', 'npm run build', 'npm test']
      : ['git status', 'git pull', 'npm install', 'npm run dev', 'ls'];

  const canSend = Boolean(inputVal.trim()) || (isAi && attachments.length > 0);

  const handleSend = () => {
    if (!canSend) return;
    if (attachments.length === 0 && runLocalCommand(inputVal)) {
      // handled on the phone
    } else if (isAi && attachments.length > 0) {
      executeCommand(promptWithAttachments(inputVal.trim() || 'Please look at the attached items.', attachments));
      setAttachments([]);
    } else {
      executeCommand(inputVal);
    }
    setInputVal('');
    tabRef.current = null;
    setTabHint('');
    setHistoryIndex(-1);
    setPathMenu(null);
    setMenuIndex(-1);
  };

  const sendNow = (text: string) => {
    if (!runLocalCommand(text)) executeCommand(text);
    setInputVal('');
    setMenuIndex(-1);
    inputRef.current?.focus();
  };

  const fillInput = (text: string) => {
    setInputVal(text);
    setMenuIndex(-1);
    tabRef.current = null;
    setTabHint('');
    inputRef.current?.focus();
  };

  const buildMenu = (): { items: MenuItem[]; title: string; testId: string } | null => {
    if (menuClosedFor === inputVal) return null;
    if (isAi) {
      if (!inputVal.startsWith('/')) return null;
      const commands = catalog?.commands?.length ? catalog.commands : FALLBACK_COMMANDS;
      const option = /^\/(model|effort|thinking|reasoning)\s+(\S*)$/i.exec(inputVal);
      if (option) {
        const isModel = option[1].toLowerCase() === 'model';
        const all = (isModel ? catalog?.models : catalog?.efforts) || [];
        const typed = option[2].toLowerCase();
        const items: MenuItem[] = all
          .filter((v) => v.toLowerCase().includes(typed))
          .map((v) => ({ key: v, label: v, pick: () => sendNow(`/${isModel ? 'model' : 'effort'} ${v}`) }));
        if (option[2] && !all.some((v) => v.toLowerCase() === typed)) {
          items.push({ key: '__typed', label: option[2], detail: 'Use this name', pick: () => sendNow(`/${isModel ? 'model' : 'effort'} ${option[2]}`) });
        }
        if (!catalog && items.length === 0) items.push({ key: '__loading', label: 'Loading the list from the PC…', pick: () => undefined });
        return { items, title: isModel ? 'Models' : 'Effort', testId: 'ai-option-menu' };
      }
      if (!/^\/\S*$/.test(inputVal)) return null;
      const typed = inputVal.slice(1).toLowerCase();
      const ranked = commands
        .filter((c) => c.name.toLowerCase().includes(typed))
        .sort((a, b) => Number(!b.name.toLowerCase().startsWith(typed)) - Number(!a.name.toLowerCase().startsWith(typed)));
      const items: MenuItem[] = ranked.map((c) => ({
        key: c.name,
        label: `/${c.name}`,
        detail: c.description,
        pick: () => (c.options ? fillInput(`/${c.name} `) : sendNow(`/${c.name}`)),
      }));
      return { items, title: `${AI_NAMES[activeSession.type] || 'Agent'} commands`, testId: 'ai-slash-menu' };
    }
    if (!pathMenu || pathMenu.line !== inputVal || pathMenu.lines.length === 0) return null;
    // Nothing more to offer once the line already is the only match (a file was picked).
    if (pathMenu.lines.length === 1 && pathMenu.lines[0] === inputVal) return null;
    const items: MenuItem[] = pathMenu.lines.map((line, i) => {
      const name = pathMenu.matches[i] || line;
      const isFolder = /[\\/]$/.test(name);
      return { key: line, label: isFolder ? name.slice(0, -1) : name, isFolder, pick: () => fillInput(line) };
    });
    return { items, title: 'Matching files and folders', testId: 'terminal-path-menu' };
  };
  const menu = buildMenu();
  const menuOpen = Boolean(menu && menu.items.length > 0);

  /** Tab: complete the last word as a path; pressing Tab again cycles through the matches. */
  const handleTab = async (backwards = false) => {
    inputRef.current?.focus();
    const current = tabRef.current;
    if (current && current.shown === inputVal && current.lines.length > 0) {
      const n = current.lines.length;
      const index = (current.index + (backwards ? n - 1 : 1)) % n;
      current.index = index;
      current.shown = current.lines[index];
      setInputVal(current.shown);
      setTabHint(n > 1 ? `${index + 1} of ${n}` : '');
      return;
    }
    const typed = inputVal;
    const { lines } = await completeLine(typed);
    if (lines.length === 0) {
      tabRef.current = null;
      setTabHint('No matches');
      window.setTimeout(() => setTabHint(''), 1200);
      return;
    }
    tabRef.current = { typed, lines, index: 0, shown: lines[0] };
    setInputVal(lines[0]);
    setTabHint(lines.length > 1 ? `1 of ${lines.length}` : '');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (menuOpen && menu) {
      const n = menu.items.length;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setMenuIndex((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i <= 0 ? n - 1 : i - 1)));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuClosedFor(inputVal);
        return;
      }
      // Enter takes the highlighted row; in the "/" menu the first row counts as highlighted.
      const pickIndex = menuIndex >= 0 ? menuIndex : isAi ? 0 : -1;
      if ((e.key === 'Enter' && pickIndex >= 0) || (e.key === 'Tab' && isAi)) {
        e.preventDefault();
        menu.items[Math.max(0, pickIndex)].pick();
        return;
      }
    }
    if (e.key === 'Tab' && !isAi) {
      e.preventDefault();
      void handleTab(e.shiftKey);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      handleSend();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      navigateHistory('up');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      navigateHistory('down');
    }
  };

  const navigateHistory = (dir: 'up' | 'down') => {
    if (history.length === 0) return;
    if (dir === 'up') {
      const nextIdx = Math.min(historyIndex + 1, history.length - 1);
      setHistoryIndex(nextIdx);
      setInputVal(history[nextIdx] || '');
    } else {
      const nextIdx = Math.max(historyIndex - 1, -1);
      setHistoryIndex(nextIdx);
      setInputVal(nextIdx === -1 ? '' : history[nextIdx]);
    }
  };

  const insertText = (char: string) => {
    setInputVal((prev) => prev + char);
    inputRef.current?.focus();
  };

  const key =
    'h-8 min-w-[36px] px-2.5 shrink-0 rounded-md bg-white/[0.04] hover:bg-white/[0.08] active:bg-white/[0.12] text-zinc-300 text-[11px] font-mono flex items-center justify-center transition-colors cursor-pointer';

  const placeholder = !device.isOnline
    ? 'Draft command (queued until the PC is back)…'
    : isAi
      ? `Message ${AI_NAMES[activeSession.type] || 'the agent'}…`
      : `Run command on ${activeSession.workingDir ? activeSession.workingDir.split(/[\\/]/).filter(Boolean).pop() || activeSession.workingDir : 'PC'}…`;

  return (
    <div className="bg-[#13151a] border-t border-white/[0.06] px-3 pt-2 pb-2.5 space-y-2 shrink-0 z-20 select-none">
      {!isAi && showKeys && (
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar" data-testid="terminal-keys">
          <button onClick={() => { setInputVal(''); inputRef.current?.blur(); }} className={key} title="Escape">
            Esc
          </button>
          <button onClick={() => void handleTab()} className={key} title="Complete the path (press again to cycle)" data-testid="terminal-tab">
            Tab
          </button>
          <button onClick={() => sendSignal('SIGINT')} className={`${key} hover:text-rose-200`} title="Send SIGINT (Ctrl+C)">
            Ctrl+C
          </button>
          <button onClick={() => sendSignal('SIGINT')} className={key} title="Send EOF (Ctrl+D)">
            Ctrl+D
          </button>
          <button onClick={() => navigateHistory('up')} className={key} title="Previous command in history (↑)">
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button onClick={() => navigateHistory('down')} className={key} title="Next command in history (↓)">
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          {['|', '~', '/', '-', '>'].map((c) => (
            <button key={c} onClick={() => insertText(c)} className={key} title={`Insert ${c}`}>
              {c}
            </button>
          ))}
          <button onClick={() => sendSignal('CLEAR')} className={`${key} hover:text-rose-300`} title="Clear screen">
            Clear
          </button>
          <span className="w-px h-4 bg-white/10 shrink-0" />
          {suggestions.map((sug) => (
            <button
              key={sug}
              onClick={() => {
                setInputVal(sug);
                inputRef.current?.focus();
              }}
              className={`${key} text-zinc-400 whitespace-nowrap`}
            >
              {sug}
            </button>
          ))}
        </div>
      )}

      {isAi && shotNotice && (
        <div
          data-testid="screenshot-notice"
          className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs ${
            shotNotice.state === 'error' ? 'bg-rose-500/10 text-rose-200' : 'bg-blue-500/10 text-blue-100'
          }`}
        >
          {shotNotice.state === 'busy' ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Camera className="w-3.5 h-3.5 shrink-0" />}
          <span className="flex-1 min-w-0">{shotNotice.text}</span>
          {shotNotice.state === 'done' && (
            <button
              type="button"
              onClick={() => {
                setShotNotice(null);
                setMobileNav('screen');
              }}
              className="px-2.5 py-1 rounded-lg bg-blue-600 text-white font-medium cursor-pointer"
              data-testid="screenshot-view"
            >
              View
            </button>
          )}
          {shotNotice.state !== 'busy' && (
            <button type="button" onClick={() => setShotNotice(null)} className="p-1 text-zinc-400 cursor-pointer" aria-label="Dismiss">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {isAi && attachments.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar" data-testid="ai-attachments">
          {attachments.map((a) => {
            const Icon = a.kind === 'folder' ? Folder : a.kind === 'image' ? ImageIcon : File;
            return (
              <span
                key={a.path}
                title={a.path}
                className="flex items-center gap-1.5 h-7 pl-2 pr-1 shrink-0 max-w-[200px] rounded-lg bg-white/[0.06] text-[11px] text-zinc-200"
              >
                <Icon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="truncate">{a.name}</span>
                <button
                  type="button"
                  onClick={() => setAttachments((list) => list.filter((x) => x.path !== a.path))}
                  className="p-0.5 text-zinc-500 hover:text-white cursor-pointer"
                  aria-label={`Remove ${a.name}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            );
          })}
        </div>
      )}

      <div className="relative flex items-center gap-2">
        {menuOpen && menu && (
          <div
            data-testid={menu.testId}
            className="absolute bottom-full left-0 right-0 mb-2 max-h-64 overflow-y-auto rounded-xl border border-white/[0.08] bg-[#1a1d24] shadow-2xl shadow-black/60 py-1 z-30"
            onMouseDown={(e) => e.preventDefault()}
          >
            <div className="px-3 pt-1 pb-1.5 text-[10px] uppercase tracking-wider text-zinc-500">{menu.title}</div>
            {menu.items.map((item, i) => (
              <button
                key={item.key}
                type="button"
                data-testid="menu-option"
                onClick={item.pick}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-left cursor-pointer transition-colors ${
                  i === menuIndex ? 'bg-blue-500/15' : 'hover:bg-white/[0.05] active:bg-white/[0.08]'
                }`}
              >
                {!isAi &&
                  (item.isFolder ? (
                    <Folder className="w-3.5 h-3.5 text-blue-300 shrink-0" />
                  ) : (
                    <File className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  ))}
                <span className={`font-mono text-xs truncate ${isAi ? 'text-blue-200' : 'text-zinc-100'}`}>{item.label}</span>
                {item.detail && <span className="text-[11px] text-zinc-500 truncate ml-auto pl-2">{item.detail}</span>}
              </button>
            ))}
          </div>
        )}
        {isAi && (
          <AiAttachButton
            sessionId={activeSession.id}
            startDir={activeSession.workingDir || ''}
            disabled={!device.isOnline}
            onAdd={(a) => setAttachments((list) => (list.some((x) => x.path === a.path) ? list : [...list, a]))}
          />
        )}
        {!isAi && (
          <button
            type="button"
            onClick={() => setShowKeys((v) => !v)}
            className={`h-11 w-9 shrink-0 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
              showKeys ? 'text-blue-300 bg-blue-500/10' : 'text-zinc-500 bg-white/[0.04]'
            }`}
            title={showKeys ? 'Hide keys' : 'Show keys'}
            aria-label={showKeys ? 'Hide keys' : 'Show keys'}
          >
            <Keyboard className="w-4 h-4" />
          </button>
        )}
        <div className="relative flex-1 flex items-center">
          {!isAi && (
            <span className="absolute left-3 text-zinc-500 font-mono text-xs pointer-events-none select-none">$</span>
          )}
          <input
            ref={inputRef}
            type="text"
            value={inputVal}
            onChange={(e) => {
              setInputVal(e.target.value);
              setMenuIndex(-1);
              tabRef.current = null;
              setTabHint('');
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={`w-full h-11 ${isAi ? 'pl-3.5 font-sans text-[13px]' : 'pl-7 font-mono text-xs'} pr-8 bg-[#1a1d24] border border-white/[0.07] focus:border-blue-500/70 rounded-xl text-zinc-100 placeholder:text-zinc-500 outline-none transition-colors`}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck="false"
          />
          {tabHint && (
            <span
              data-testid="terminal-tab-hint"
              className="absolute right-8 px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-mono text-zinc-400 pointer-events-none"
            >
              {tabHint}
            </span>
          )}
          {inputVal && (
            <button
              onClick={() => setInputVal('')}
              className="absolute right-2.5 p-1 text-zinc-500 hover:text-white cursor-pointer transition-colors"
              title="Clear input"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {activeSession.isRunning && !canSend ? (
          <button
            onClick={() => sendSignal('SIGINT')}
            className="h-11 w-11 rounded-xl flex items-center justify-center bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 cursor-pointer shrink-0"
            title={isAi ? 'Stop the agent' : 'Stop the running command (Ctrl+C)'}
            aria-label="Stop"
            data-testid="terminal-stop-btn"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </button>
        ) : (
          <button
            onClick={handleSend}
            disabled={!canSend}
            className={`h-11 w-11 rounded-xl flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
              canSend
                ? device.isOnline
                  ? 'bg-blue-600 hover:bg-blue-500 text-white'
                  : 'bg-amber-600 hover:bg-amber-500 text-white'
                : 'bg-white/[0.04] text-zinc-600 cursor-not-allowed'
            }`}
            title={device.isOnline ? 'Send to the PC' : 'Buffer locally while offline'}
            aria-label="Send"
          >
            {device.isOnline ? <Send className="w-4 h-4" /> : <CornerDownLeft className="w-4 h-4" />}
          </button>
        )}
      </div>
    </div>
  );
}
