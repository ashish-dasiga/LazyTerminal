import React, { useState, useEffect, useRef } from 'react';
import { useRelay } from '../context/RelayContext';
import { parseAnsiToHtml } from '../services/mockDaemon';
import { SessionDrawer } from '../components/SessionDrawer';
import { DeveloperAccessoryBar } from '../components/DeveloperAccessoryBar';
import { CliMissingInterceptor } from '../components/CliMissingInterceptor';
import { Clock, Search, X, Wrench, ShieldQuestion, Check, Loader2 } from 'lucide-react';
import { apiRequest } from '../services/apiClient';
import { SourceControlPanel } from '../components/sourceControl/SourceControlPanel';

const PERMISSION_MARKER = '[LT_PERMISSION_REQUEST]';

interface PermissionRequest {
  provider: string;
  denials: Array<{ tool: string; detail: string }>;
}

function parsePermissionRequest(content: string): PermissionRequest | null {
  const idx = content.indexOf(PERMISSION_MARKER);
  if (idx < 0) return null;
  try {
    const parsed = JSON.parse(content.slice(idx + PERMISSION_MARKER.length));
    return Array.isArray(parsed?.denials) ? parsed : null;
  } catch {
    return null;
  }
}

/** "mcp__claude_ai_Gmail__send_message" -> "Gmail · send message" */
function friendlyToolName(tool: string): string {
  const m = tool.match(/^mcp__(?:claude_ai_)?([^_]+(?:_[^_]+)*?)__(.+)$/);
  if (m) return `${m[1].replace(/_/g, ' ')} · ${m[2].replace(/_/g, ' ')}`;
  return tool;
}

/** Claude was denied a tool in a phone prompt: let the person allow it and retry. */
function PermissionCard({ request, lineId }: { request: PermissionRequest; lineId: string }) {
  const { executeCommand, activeSession } = useRelay();
  const storageKey = `lt.perm.${activeSession.id}.${lineId}`;
  const [state, setState] = useState<'idle' | 'busy' | 'allowed' | 'denied' | 'error'>(
    () => (sessionStorage.getItem(storageKey) as 'allowed' | 'denied' | null) || 'idle',
  );
  const [error, setError] = useState<string | null>(null);
  const tools = request.denials.map((d) => d.tool);

  const allow = async (scope: 'once' | 'always') => {
    setState('busy');
    setError(null);
    try {
      await apiRequest('/api/v1/ai/permissions', { method: 'POST', body: { tools, scope }, retries: 0 });
      sessionStorage.setItem(storageKey, 'allowed');
      setState('allowed');
      await executeCommand('You now have permission for that tool. Please try again.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState('error');
    }
  };

  return (
    <div className="my-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3 font-sans" data-testid="ai-permission-card">
      <div className="flex items-center gap-2 text-[13px] font-medium text-amber-200">
        <ShieldQuestion className="w-4 h-4 shrink-0" />
        Allow {request.provider === 'claude' ? 'Claude' : 'the agent'} to use {tools.length === 1 ? 'this tool' : 'these tools'}?
      </div>
      <ul className="mt-2 space-y-1">
        {request.denials.map((d) => (
          <li key={d.tool} className="text-xs text-zinc-300">
            <span className="font-medium text-zinc-100">{friendlyToolName(d.tool)}</span>
            {d.detail && <span className="block text-[11px] text-zinc-500 font-mono break-all">{d.detail}</span>}
          </li>
        ))}
      </ul>
      {state === 'allowed' ? (
        <p className="mt-2 text-xs text-emerald-300 flex items-center gap-1.5">
          <Check className="w-3.5 h-3.5" /> Allowed. Asked it to try again.
        </p>
      ) : state === 'denied' ? (
        <p className="mt-2 text-xs text-zinc-500">Not allowed.</p>
      ) : (
        <>
        <p className="mt-2 text-[11px] leading-relaxed text-zinc-400" data-testid="ai-permission-help">
          Agents ask before using a tool that isn&apos;t allowed yet. <span className="text-zinc-300">Allow once</span> is for
          this request only; <span className="text-zinc-300">Always allow</span> stops it asking for this tool (change it
          later in More, AI CLI Tools, Permissions).
        </p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={state === 'busy'}
            onClick={() => allow('once')}
            className="h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-black text-xs font-semibold cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
            data-testid="ai-permission-allow-once"
          >
            {state === 'busy' && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Allow once
          </button>
          <button
            type="button"
            disabled={state === 'busy'}
            onClick={() => allow('always')}
            className="h-8 px-3 rounded-lg bg-white/10 hover:bg-white/15 text-zinc-100 text-xs font-medium cursor-pointer disabled:opacity-50"
            data-testid="ai-permission-allow-always"
          >
            Always allow
          </button>
          <button
            type="button"
            disabled={state === 'busy'}
            onClick={() => {
              sessionStorage.setItem(storageKey, 'denied');
              setState('denied');
            }}
            className="h-8 px-3 rounded-lg text-zinc-400 hover:text-zinc-200 text-xs cursor-pointer"
          >
            Don't allow
          </button>
        </div>
        </>
      )}
      {error && <p className="mt-2 text-[11px] text-rose-300">{error}</p>}
    </div>
  );
}

const TOOL_LINE = /^\[(Claude|Gemini) Tool: (.+)\]$|^\[Codex (runs|tool|searched|edited|added|deleted|modified|update)\]?\s*(.*)$/;

export function TerminalScreen() {
  const {
    activeSession,
    activeProject,
    fontSize,
    setMobileNav,
    refreshGitStatus,
  } = useRelay();
  const [scmOpen, setScmOpen] = useState(false);
  const [scmRefreshKey, setScmRefreshKey] = useState(0);

  const [searchQuery, setSearchQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [autoScrollLocked, setAutoScrollLocked] = useState(true);
  const bufferEndRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom on new lines if locked
  useEffect(() => {
    if (autoScrollLocked && bufferEndRef.current) {
      bufferEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeSession.buffer, autoScrollLocked]);

  // Hide reconciliation logs; host 'system' lines (AI tool use, CLI hints, signals) stay visible.
  const visibleBuffer = activeSession.buffer.filter((line) => {
    if (line.type === 'reconciled_exec') return false;
    return true;
  });

  const promptPath = activeSession.workingDir || activeProject.path;
  const isAiSession = ['claude', 'codex', 'gemini', 'antigravity'].includes(activeSession.type);

  const filteredBuffer = searchQuery.trim()
    ? visibleBuffer.filter((line) =>
        line.content.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : visibleBuffer;

  return (
    <div className="relative flex flex-col h-full bg-[#111318] select-text">
      {/* 1. Compact Session Switcher Header & Toolbar */}
      <SessionDrawer
        showSearch={showSearch}
        setShowSearch={setShowSearch}
        autoScrollLocked={autoScrollLocked}
        setAutoScrollLocked={setAutoScrollLocked}
        sourceControlCwd={promptPath}
        onOpenSourceControl={() => setScmOpen(true)}
        sourceControlRefreshKey={scmRefreshKey}
      />

      {scmOpen && (
        <SourceControlPanel
          cwd={promptPath}
          onClose={() => {
            setScmOpen(false);
            setScmRefreshKey((k) => k + 1);
          }}
          onOpenGitTab={() => {
            setScmOpen(false);
            setMobileNav('git');
          }}
          onChanged={() => {
            refreshGitStatus().catch(() => {});
          }}
        />
      )}

      {/* 2. Expandable Search Bar (when active) */}
      {showSearch && (
        <div className="bg-[#181a21] px-3 py-1.5 border-b border-[#262a33] flex items-center gap-2 shrink-0 animate-in slide-in-from-top-1 duration-100">
          <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search terminal output..."
            className="w-full bg-transparent text-xs font-mono text-zinc-200 placeholder:text-zinc-500 outline-none"
            autoFocus
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="text-xs text-zinc-400 hover:text-white p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={() => setShowSearch(false)}
            className="text-[11px] text-zinc-400 hover:text-white font-mono cursor-pointer pl-1"
          >
            Done
          </button>
        </div>
      )}

      {/* 3. Authentic Monospace Terminal Buffer */}
      <div
        ref={containerRef}
        className="flex-1 overflow-y-auto px-4 py-3.5 font-mono leading-relaxed transition-all relative"
        style={{ fontSize: `${fontSize}px` }}
      >
        {filteredBuffer.map((line) => {
          // Command Input line
          if (line.type === 'input') {
            return (
              <div
                key={line.id}
                className={`mt-3 mb-1 flex items-start gap-2 text-zinc-200 ${
                  isAiSession ? 'rounded-xl bg-blue-500/[0.08] border border-blue-500/15 px-3 py-2 font-sans' : ''
                }`}
              >
                {!isAiSession && <span className="text-zinc-500 font-bold select-none shrink-0">$</span>}
                <span className={`font-medium text-zinc-100 break-words min-w-0 ${isAiSession ? 'text-[13px]' : ''}`}>
                  {line.content}
                </span>
                <span className="text-[10px] text-zinc-600 select-none ml-auto shrink-0 pt-0.5">
                  {line.timestamp}
                </span>
              </div>
            );
          }

          // Offline Intent Buffered line
          if (line.type === 'intent_buffered') {
            return (
              <div
                key={line.id}
                className="py-1 text-amber-300 font-mono text-xs flex items-center gap-1.5"
              >
                <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="font-medium text-amber-300">
                  [queued #{String(line.seq || 0).padStart(2, '0')}]
                </span>
                <span className="text-zinc-400">Buffered locally (PC offline)</span>
              </div>
            );
          }

          // Reconciled output line
          if (line.type === 'reconciled_exec') {
            return (
              <div
                key={line.id}
                className="py-0.5 whitespace-pre-wrap break-all leading-relaxed text-zinc-200 font-mono text-xs"
                dangerouslySetInnerHTML={{ __html: parseAnsiToHtml(line.content) }}
              />
            );
          }

          // AI Thought output line
          if (line.type === 'ai_thought') {
            return (
              <div
                key={line.id}
                className="py-0.5 whitespace-pre-wrap break-all leading-relaxed text-zinc-400 font-mono text-xs italic"
                dangerouslySetInnerHTML={{ __html: parseAnsiToHtml(line.content) }}
              />
            );
          }

          if (line.type === 'system') {
            const permission = parsePermissionRequest(line.content);
            if (permission) {
              return <PermissionCard key={line.id} request={permission} lineId={line.id} />;
            }
            const tool = line.content.match(TOOL_LINE);
            if (tool) {
              const label = tool[2] ? friendlyToolName(tool[2]) : `${tool[3]} ${tool[4] || ''}`.trim();
              return (
                <div key={line.id} className="py-0.5">
                  <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-white/[0.05] px-2.5 py-0.5 text-[11px] text-zinc-400 font-sans">
                    <Wrench className="w-3 h-3 shrink-0 text-zinc-500" />
                    <span className="truncate">{label}</span>
                  </span>
                </div>
              );
            }
          }

          // Standard output or error
          return (
            <div
              key={line.id}
              className={`py-0.5 whitespace-pre-wrap break-all leading-relaxed ${
                line.type === 'error'
                  ? 'text-rose-400'
                  : line.type === 'system'
                  ? 'text-sky-400/80 text-xs'
                  : 'text-zinc-300'
              }`}
              dangerouslySetInnerHTML={{ __html: parseAnsiToHtml(line.content) }}
            />
          );
        })}

        {/* Running process indicator */}
        {activeSession.isRunning && (
          <div className="flex items-center gap-2 text-xs text-emerald-400 py-2 font-mono">
            <span className="inline-block w-2 h-2 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin"></span>
            <span>Process running on PC...</span>
          </div>
        )}

        {/* Authentic terminal prompt line with blinking cursor */}
        <div
          className="mt-3 pt-1 flex items-center gap-1.5 text-zinc-300 select-none text-xs"
          data-testid="terminal-prompt-line"
        >
          {activeSession.type === 'cmd' ? (
            <>
              <span className="truncate max-w-[240px] font-medium">{promptPath}</span>
              <span className="text-zinc-500 font-bold">&gt;</span>
            </>
          ) : activeSession.type === 'bash' ? (
            <>
              <span className="truncate max-w-[240px] font-medium text-emerald-400">{promptPath.replace(/\\/g, '/')}</span>
              <span className="text-zinc-500 font-bold">$</span>
            </>
          ) : activeSession.type === 'codex' ? (
            <>
              <span className="text-cyan-400 font-medium">codex</span>
              <span className="truncate max-w-[200px] font-medium">{promptPath}</span>
              <span className="text-zinc-500 font-bold">&gt;</span>
            </>
          ) : activeSession.type === 'gemini' ? (
            <>
              <span className="text-blue-400 font-medium">gemini</span>
              <span className="truncate max-w-[200px] font-medium">{promptPath}</span>
              <span className="text-zinc-500 font-bold">&gt;</span>
            </>
          ) : activeSession.type === 'claude' ? (
            <>
              <span className="text-purple-400 font-medium">claude</span>
              <span className="truncate max-w-[200px] font-medium">{promptPath}</span>
              <span className="text-zinc-500 font-bold">&gt;</span>
            </>
          ) : activeSession.type === 'antigravity' ? (
            <>
              <span className="text-amber-400 font-medium">antigravity</span>
              <span className="truncate max-w-[190px] font-medium">{promptPath}</span>
              <span className="text-zinc-500 font-bold">&gt;</span>
            </>
          ) : activeSession.type === 'build' ? (
            <>
              <span className="text-orange-400 font-medium">[dev-server]</span>
              <span className="truncate max-w-[190px] font-medium">{promptPath}</span>
              <span className="text-zinc-500 font-bold">&gt;</span>
            </>
          ) : (
            <>
              <span className="text-zinc-400 font-medium">
                {/powershell/i.test(activeSession.title) ? 'PS' : '$'}
              </span>
              <span className="truncate max-w-[220px] font-medium">{promptPath}</span>
              <span className="text-zinc-500 font-bold">&gt;</span>
            </>
          )}
          <span className="w-2 h-3.5 bg-zinc-300 inline-block terminal-cursor ml-0.5"></span>
        </div>

        <div ref={bufferEndRef} />
      </div>

      {/* 4. Missing CLI Interceptor Banner (shows if unregistered tool typed) */}
      <CliMissingInterceptor />

      {/* 5. Command Input & Keyboard Accessory Bar directly below terminal */}
      <DeveloperAccessoryBar />
    </div>
  );
}
