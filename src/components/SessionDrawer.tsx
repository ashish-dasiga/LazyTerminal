import React, { useState } from 'react';
import { describeAgentStatus } from '../utils/agentStatus';
import { useRelay } from '../context/RelayContext';
import {
  Terminal,
  Sparkles,
  Cpu,
  Flame,
  ChevronDown,
  X,
  Check,
  Search,
  Lock,
  Unlock,
  SlidersHorizontal,
  Trash2,
  Bot,
  Boxes,
  Plus,
} from 'lucide-react';
import { TerminalSession } from '../types/relay';
import { AiChatsSheet } from './AiChatsSheet';
import { History } from 'lucide-react';
import { SourceControlButton } from './sourceControl/SourceControlButton';

interface SessionHeaderProps {
  showSearch: boolean;
  setShowSearch: (show: boolean) => void;
  autoScrollLocked: boolean;
  setAutoScrollLocked: (locked: boolean) => void;
  /** Folder the terminal is in, and how to open source control for it. */
  sourceControlCwd?: string;
  onOpenSourceControl?: () => void;
  sourceControlRefreshKey?: number;
}

export function SessionDrawer({
  showSearch,
  setShowSearch,
  autoScrollLocked,
  setAutoScrollLocked,
  sourceControlCwd,
  onOpenSourceControl,
  sourceControlRefreshKey,
}: SessionHeaderProps) {
  const {
    sessions,
    activeSessionId,
    setActiveSessionId,
    activeSession,
    createSession,
    closeSession,
    fontSize,
    setFontSize,
    sendSignal,
    cliTools,
    devServers,
  } = useRelay();

  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isOptionsOpen, setIsOptionsOpen] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(false);

  const getSessionIcon = (type: TerminalSession['type']) => {
    switch (type) {
      case 'claude':
        return <Sparkles className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
      case 'codex':
        return <Cpu className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
      case 'gemini':
        return <Bot className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
      case 'antigravity':
        return <Boxes className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
      case 'build':
        return <Flame className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
      default:
        return <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
    }
  };

  const claudeTool = cliTools.find((t) => t.id === 'claude');
  const codexTool = cliTools.find((t) => t.id === 'codex');
  const geminiTool = cliTools.find((t) => t.id === 'gemini');
  const antigravityTool = cliTools.find((t) => t.id === 'antigravity');

  const getToolStatusBadge = (tool?: typeof claudeTool) => {
    const st = describeAgentStatus(tool);
    return { status: st.label, badgeClass: st.badgeClass };
  };

  const claudeStatus = getToolStatusBadge(claudeTool);
  const codexStatus = getToolStatusBadge(codexTool);
  const geminiStatus = getToolStatusBadge(geminiTool);
  const antigravityStatus = getToolStatusBadge(antigravityTool);

  const pwshSessionsCount = sessions.filter((s) => s.type === 'powershell').length;
  const primaryPwshTitle =
    sessions.find((s) => s.type === 'powershell')?.title || 'Windows PowerShell';
  const hasBashSession = sessions.some((s) => s.type === 'bash');
  // A Mac or Linux host has no Command Prompt; the host only offers CMD on Windows.
  const hostIsPosix = /^(Terminal|Shell) \(/.test(primaryPwshTitle);

  const shellOptions = [
    {
      id: 'powershell',
      title: primaryPwshTitle,
      type: 'powershell' as const,
      subtitle: hostIsPosix ? 'Persistent shell session on your Mac or PC' : 'Persistent Windows PowerShell host session',
      status: 'Ready',
      badgeClass: 'bg-zinc-800 text-zinc-300',
      icon: <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
    },
    ...(hostIsPosix
      ? []
      : [
          {
            id: 'cmd',
            title: 'Command Prompt (CMD)',
            type: 'cmd' as const,
            subtitle: 'Windows cmd.exe environment',
            status: 'Ready',
            badgeClass: 'bg-zinc-800 text-zinc-300',
            icon: <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
          },
        ]),
    ...(hasBashSession
      ? [
          {
            id: 'bash',
            title: 'Bash (WSL / Git Bash)',
            type: 'bash' as const,
            subtitle: 'Detected bash.exe on Windows PATH',
            status: 'Ready',
            badgeClass: 'bg-zinc-800 text-zinc-300',
            icon: <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
          },
        ]
      : []),
  ];

  const aiCodingToolOptions = [
    {
      id: 'claude',
      title: 'Claude Code',
      type: 'claude' as const,
      subtitle: `Anthropic CLI · ${claudeTool?.version || 'Not detected'}`,
      status: claudeStatus.status,
      badgeClass: claudeStatus.badgeClass,
      icon: <Sparkles className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
    },
    {
      id: 'gemini',
      title: 'Gemini CLI',
      type: 'gemini' as const,
      subtitle: `Google CLI · ${geminiTool?.version || 'Not detected'}`,
      status: geminiStatus.status,
      badgeClass: geminiStatus.badgeClass,
      icon: <Bot className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
    },
    {
      id: 'codex',
      title: 'Codex CLI',
      type: 'codex' as const,
      subtitle: `OpenAI CLI · ${codexTool?.version || 'Not detected'}`,
      status: codexStatus.status,
      badgeClass: codexStatus.badgeClass,
      icon: <Cpu className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
    },
    {
      id: 'antigravity',
      title: 'Antigravity',
      type: 'antigravity' as const,
      subtitle: `Google agy CLI · ${antigravityTool?.version || 'Not detected'}`,
      status: antigravityStatus.status,
      badgeClass: antigravityStatus.badgeClass,
      icon: <Boxes className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
    },
  ];

  const devSessionOptions = [
    {
      id: 'build',
      title: 'Dev Server Shell',
      type: 'build' as const,
      subtitle:
        devServers.length > 0
          ? `${devServers.length} active server(s) on host`
          : 'Dedicated shell for build / dev commands',
      status: '',
      badgeClass: '',
      icon: <Flame className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
    },
  ];

  const handleSelectOption = (title: string, type: TerminalSession['type']) => {
    const existing = sessions.find((s) => s.type === type);
    if (existing) {
      setActiveSessionId(existing.id);
    } else {
      createSession(title, type);
    }
    setIsMenuOpen(false);
  };

  const handleNewPowerShellSession = () => {
    createSession(`${primaryPwshTitle} #${pwshSessionsCount + 1}`, 'powershell');
    setIsMenuOpen(false);
  };

  const renderOptionRow = (opt: {
    id: string;
    title: string;
    type: TerminalSession['type'];
    subtitle: string;
    status: string;
    badgeClass: string;
    icon: React.ReactNode;
  }) => {
    const existingSession = sessions.find((s) => s.type === opt.type);
    const isActive = existingSession
      ? existingSession.id === activeSessionId
      : activeSession.type === opt.type;

    return (
      <div
        key={opt.id}
        data-testid={`session-option-${opt.id}`}
        onClick={() => handleSelectOption(opt.title, opt.type)}
        className={`flex items-center justify-between px-2.5 py-1.5 rounded transition-colors cursor-pointer ${
          isActive
            ? 'bg-[#242833] text-white font-medium'
            : 'text-zinc-300 hover:bg-[#1f222b]'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 mr-2">
          {opt.icon}
          <div className="truncate">
            <div className="flex items-center gap-1.5 truncate">
              <span className="truncate text-xs font-mono">{opt.title}</span>
            </div>
            <div className="text-[10px] text-zinc-500 font-sans truncate">{opt.subtitle}</div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {opt.status ? (
            <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${opt.badgeClass}`}>
              {opt.status}
            </span>
          ) : null}
          {isActive && <Check className="w-3.5 h-3.5 text-blue-400" />}
        </div>
      </div>
    );
  };

  return (
    <div
      className={`bg-[#111318] border-b border-white/[0.05] px-3 py-1.5 flex items-center justify-between text-xs font-mono select-none shrink-0 ${
        isMenuOpen ? 'z-50' : 'z-20'
      }`}
    >
      {/* Left: Compact Session Switcher */}
      <div className="relative flex items-center gap-1.5">
        <button
          onClick={() => setIsMenuOpen(!isMenuOpen)}
          data-testid="session-switcher-btn"
          className="group flex items-center gap-2 pl-2.5 pr-2 h-8 bg-white/[0.05] hover:bg-white/[0.08] rounded-full transition-colors text-zinc-300 hover:text-white cursor-pointer text-xs font-sans"
          title="Switch session (shells and AI agents)"
        >
          {getSessionIcon(activeSession.type)}
          <span className="font-medium text-zinc-100 truncate max-w-[170px]">
            {activeSession.title}
          </span>
          <ChevronDown
            className={`w-3 h-3 text-zinc-400 transition-transform duration-150 ml-0.5 ${
              isMenuOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
        <button
          type="button"
          onClick={() => setChatsOpen(true)}
          data-testid="ai-history-btn"
          className="h-8 w-8 rounded-full flex items-center justify-center bg-white/[0.05] hover:bg-white/[0.08] text-zinc-400 hover:text-white cursor-pointer"
          title="AI chats: continue a past conversation"
          aria-label="AI chats"
        >
          <History className="w-3.5 h-3.5" />
        </button>

        {isMenuOpen && (
          <>
            <div
              className="fixed inset-0 z-40 bg-black/25 backdrop-blur-[1px]"
              onClick={() => setIsMenuOpen(false)}
            />
            <div
              className="absolute top-9 left-0 z-50 w-[315px] max-w-[calc(100vw-24px)] max-h-[310px] overflow-y-auto overscroll-contain bg-[#191c23] border border-[#2b303b] rounded-lg shadow-2xl p-1.5 text-xs font-mono space-y-2 animate-in fade-in duration-100"
              style={{
                scrollbarWidth: 'thin',
                scrollbarColor: '#3f3f46 #18181b',
              }}
            >
              {/* Header with + New Shell action */}
              <div className="px-2 py-1 text-[10px] text-zinc-400 uppercase tracking-wider font-semibold border-b border-[#242832] flex items-center justify-between sticky top-0 bg-[#191c23] z-10 -mt-1.5 -mx-1.5 p-1.5 rounded-t-lg">
                <span>Terminal Sessions ({sessions.length})</span>
                <button
                  type="button"
                  onClick={handleNewPowerShellSession}
                  data-testid="new-powershell-session-btn"
                  className="px-1.5 py-0.5 bg-[#222631] hover:bg-[#2b3140] text-zinc-200 border border-[#343a49] rounded text-[10px] normal-case font-mono flex items-center gap-1 cursor-pointer transition-colors"
                  title="Create a new isolated PowerShell session"
                >
                  <Plus className="w-2.5 h-2.5 text-blue-400" />
                  <span>New Shell</span>
                </button>
              </div>

              {/* Active Host Sessions List (supports multi-session switching & closing) */}
              {sessions.length > 0 && (
                <div className="space-y-0.5">
                  <div className="px-2 py-0.5 text-[10px] text-zinc-400 uppercase font-semibold tracking-wider">
                    Active Host Sessions
                  </div>
                  {sessions.map((sess) => {
                    const isSelected = sess.id === activeSessionId;
                    return (
                      <div
                        key={sess.id}
                        data-testid={`active-session-row-${sess.id}`}
                        onClick={() => {
                          setActiveSessionId(sess.id);
                          setIsMenuOpen(false);
                        }}
                        className={`flex items-center justify-between px-2.5 py-1.5 rounded transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[#242833] text-white font-medium'
                            : 'text-zinc-300 hover:bg-[#1f222b]'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0 mr-2">
                          {getSessionIcon(sess.type)}
                          <div className="truncate">
                            <div className="truncate text-xs font-mono">{sess.title}</div>
                            {sess.workingDir && (
                              <div className="text-[10px] text-zinc-500 font-mono truncate">
                                {sess.workingDir}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {isSelected && <Check className="w-3.5 h-3.5 text-blue-400" />}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              closeSession(sess.id);
                            }}
                            data-testid={`close-session-${sess.id}`}
                            className="p-1 text-zinc-500 hover:text-rose-400 rounded transition-colors cursor-pointer"
                            title="Close host session"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Group 1: Shells */}
              <div className="pt-1.5 border-t border-[#242832] space-y-0.5">
                <div className="px-2 py-0.5 text-[10px] text-zinc-400 uppercase font-semibold tracking-wider">
                  Shells
                </div>
                {shellOptions.map(renderOptionRow)}
              </div>

              {/* Group 2: AI Coding Tools */}
              <div className="pt-1.5 border-t border-[#242832] space-y-0.5">
                <div className="px-2 py-0.5 text-[10px] text-zinc-400 uppercase font-semibold tracking-wider">
                  AI Coding Tools
                </div>
                {aiCodingToolOptions.map(renderOptionRow)}
              </div>

              {/* Group 3: Development Sessions */}
              <div className="pt-1.5 border-t border-[#242832] space-y-0.5">
                <div className="px-2 py-0.5 text-[10px] text-zinc-400 uppercase font-semibold tracking-wider">
                  Development Sessions
                </div>
                {devSessionOptions.map(renderOptionRow)}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Right: Minimal Terminal Utilities */}
      <div className="flex items-center gap-0.5">
        {onOpenSourceControl && sourceControlCwd && (
          <SourceControlButton cwd={sourceControlCwd} onOpen={onOpenSourceControl} refreshKey={sourceControlRefreshKey} />
        )}
        <button
          onClick={() => setShowSearch(!showSearch)}
          className={`p-2 rounded-lg transition-colors cursor-pointer ${
            showSearch
              ? 'bg-[#222631] text-blue-400'
              : 'text-zinc-400 hover:text-zinc-200 hover:bg-[#1c1f26]'
          }`}
          title="Search buffer"
        >
          <Search className="w-3.5 h-3.5" />
        </button>

        <div className="relative">
          <button
            onClick={() => setIsOptionsOpen(!isOptionsOpen)}
            className="p-2 text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer"
            title="Terminal view options"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>

          {isOptionsOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setIsOptionsOpen(false)} />
              <div className="absolute right-0 top-9 z-50 w-52 bg-[#191c23] border border-[#2b303b] rounded-lg shadow-xl p-2 space-y-2 text-xs font-mono animate-in fade-in duration-100">
                <div className="flex items-center justify-between text-zinc-300">
                  <span className="text-[11px] text-zinc-400">Font Size</span>
                  <div className="flex items-center gap-1 bg-[#20242e] px-1.5 py-0.5 rounded border border-[#2b303b]">
                    <button
                      onClick={() => setFontSize((s) => Math.max(10, s - 1))}
                      className="px-1 text-zinc-400 hover:text-white cursor-pointer"
                    >
                      -
                    </button>
                    <span className="text-[11px] text-zinc-200 font-semibold">{fontSize}px</span>
                    <button
                      onClick={() => setFontSize((s) => Math.min(18, s + 1))}
                      className="px-1 text-zinc-400 hover:text-white cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>

                <button
                  onClick={() => setAutoScrollLocked(!autoScrollLocked)}
                  className="w-full flex items-center justify-between text-[11px] text-zinc-300 cursor-pointer"
                  title={autoScrollLocked ? 'Auto-scroll is on' : 'Auto-scroll is paused'}
                >
                  <span className="flex items-center gap-1.5">
                    {autoScrollLocked ? <Lock className="w-3 h-3 text-emerald-400" /> : <Unlock className="w-3 h-3" />}
                    Follow new output
                  </span>
                  <span className={autoScrollLocked ? 'text-emerald-400' : 'text-zinc-500'}>{autoScrollLocked ? 'On' : 'Off'}</span>
                </button>

                <button
                  onClick={() => {
                    sendSignal('CLEAR');
                    setIsOptionsOpen(false);
                  }}
                  className="w-full pt-1.5 border-t border-[#242832] flex items-center gap-1.5 text-rose-400 hover:text-rose-300 text-[11px] cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" /> Clear Buffer
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      {chatsOpen && (
        <AiChatsSheet
          onClose={() => setChatsOpen(false)}
          provider={['claude', 'codex', 'gemini', 'antigravity'].includes(activeSession.type) ? activeSession.type : undefined}
        />
      )}
    </div>
  );
}
