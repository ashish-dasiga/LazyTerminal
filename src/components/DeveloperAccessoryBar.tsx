import React, { useState, useRef, KeyboardEvent } from 'react';
import { useRelay } from '../context/RelayContext';
import { Send, CornerDownLeft, ArrowUp, ArrowDown, X, Square, Keyboard, Folder, File, Image as ImageIcon } from 'lucide-react';
import { AiAttachButton, AiAttachment, promptWithAttachments } from './AiAttachments';

interface DeveloperAccessoryBarProps {
  onFocusInput?: () => void;
}

const AI_TYPES = new Set(['claude', 'codex', 'gemini', 'antigravity']);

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
  const { executeCommand, sendSignal, history, device, activeSession, completeLine } = useRelay();

  const [inputVal, setInputVal] = useState('');
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [showKeys, setShowKeys] = useState<boolean>(true);
  const inputRef = useRef<HTMLInputElement>(null);
  // Tab completion state: the matches for the line the user typed, and which one is shown.
  const tabRef = useRef<{ typed: string; lines: string[]; index: number; shown: string } | null>(null);
  const [tabHint, setTabHint] = useState<string>('');
  const [attachments, setAttachments] = useState<AiAttachment[]>([]);

  const isAi = AI_TYPES.has(activeSession.type);

  const suggestions =
    activeSession.type === 'build'
      ? ['npm run dev', 'npm run build', 'npm test']
      : ['git status', 'git pull', 'npm install', 'npm run dev', 'ls'];

  const canSend = Boolean(inputVal.trim()) || (isAi && attachments.length > 0);

  const handleSend = () => {
    if (!canSend) return;
    if (isAi && attachments.length > 0) {
      executeCommand(promptWithAttachments(inputVal.trim() || 'Please look at the attached items.', attachments));
      setAttachments([]);
    } else {
      executeCommand(inputVal);
    }
    setInputVal('');
    tabRef.current = null;
    setTabHint('');
    setHistoryIndex(-1);
  };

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
    const lines = await completeLine(typed);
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

      {isAi && /^\/\S*$/.test(inputVal) && (
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar" data-testid="ai-slash-suggestions">
          {(activeSession.type === 'claude' || activeSession.type === 'codex' || activeSession.type === 'antigravity'
            ? ['/model', '/effort', '/new', '/status', '/help']
            : ['/model', '/new', '/status', '/help']
          )
            .filter((c) => c.startsWith(inputVal.toLowerCase()))
            .map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  setInputVal(c === '/new' || c === '/status' || c === '/help' ? c : `${c} `);
                  inputRef.current?.focus();
                }}
                className={`${key} text-blue-200 whitespace-nowrap`}
              >
                {c}
              </button>
            ))}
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
