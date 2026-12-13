import React, { useState } from 'react';
import { useRelay } from '../context/RelayContext';
import { 
  Sparkles, 
  Database, 
  Laptop, 
  ChevronRight, 
  Trash2, 
  Play,
  ArrowLeft,
  Type,
  LogOut,
  Shield,
  History,
} from 'lucide-react';
import { OfflineQueueScreen } from './OfflineQueueScreen';
import { CliManagerScreen } from './CliManagerScreen';
import { AiChatsSheet } from '../components/AiChatsSheet';

interface MoreScreenProps {
  onNavigateSubScreen?: (screen: 'cli_manager' | 'queue' | 'pairing') => void;
  onSwitchToTerminal: () => void;
}

export function MoreScreen({ onSwitchToTerminal }: MoreScreenProps) {
  const { 
    device, 
    togglePcOnline, 
    intentQueue, 
    setMobileNav,
    clearIntentQueue,
    fontSize,
    setFontSize,
    disconnectMobile,
  } = useRelay();

  const [chatsOpen, setChatsOpen] = useState(false);
  const [activeSubView, setActiveSubView] = useState<'main' | 'queue_detail' | 'cli_catalog'>('main');

  const queuedCount = intentQueue.filter(
    (i) => i.status === 'queued' || i.status === 'diverged'
  ).length;

  if (activeSubView === 'queue_detail') {
    return (
      <div className="flex-1 flex flex-col h-full overflow-hidden bg-[#121419]">
        <div className="p-3 bg-[#16181e] border-b border-[#252831] flex items-center justify-between shrink-0">
          <button
            onClick={() => setActiveSubView('main')}
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:text-white bg-[#1c1f26] hover:bg-[#232731] border border-[#2b303b] rounded-md transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-zinc-400" />
            <span>Back</span>
          </button>
          <span className="text-xs text-zinc-400 font-medium">Offline Queue</span>
        </div>
        <OfflineQueueScreen onSwitchToTerminal={() => {
          setActiveSubView('main');
          setMobileNav('terminal');
        }} />
      </div>
    );
  }

  if (activeSubView === 'cli_catalog') {
    return (
      <div className="flex-1 flex flex-col h-full overflow-hidden bg-[#121419]">
        <div className="p-3 bg-[#16181e] border-b border-[#252831] flex items-center justify-between shrink-0">
          <button
            onClick={() => setActiveSubView('main')}
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:text-white bg-[#1c1f26] hover:bg-[#232731] border border-[#2b303b] rounded-md transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-zinc-400" />
            <span>Back</span>
          </button>
          <span className="text-xs text-zinc-400 font-medium">AI tools</span>
        </div>
        <CliManagerScreen onSwitchToTerminal={() => {
          setActiveSubView('main');
          setMobileNav('terminal');
        }} />
      </div>
    );
  }

  const row =
    'w-full px-3 py-3 flex items-center justify-between gap-3 transition-colors text-left cursor-pointer hover:bg-white/[0.03]';
  const iconBox = 'w-8 h-8 rounded-lg flex items-center justify-center shrink-0';

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 bg-[#111318] text-zinc-100 font-sans">
      {/* PC connection (this used to be split between More and Settings) */}
      <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] overflow-hidden">
        <div className="p-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className={`${iconBox} ${device.isOnline ? 'bg-emerald-500/10 text-emerald-300' : 'bg-amber-500/10 text-amber-300'}`}>
              <Laptop className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-zinc-100 truncate">{device.deviceName}</div>
              <div className="text-[11px] text-zinc-500 truncate">
                {device.isOnline
                  ? `Connected · ${device.ip}:${device.port} · ${device.pingMs} ms`
                  : 'Offline · commands you type wait on the phone'}
              </div>
            </div>
          </div>
          <button
            onClick={togglePcOnline}
            className={`px-3 h-8 text-xs font-medium rounded-lg transition-colors cursor-pointer shrink-0 ${
              device.isOnline ? 'bg-white/[0.06] hover:bg-white/[0.1] text-zinc-300' : 'bg-emerald-600 hover:bg-emerald-500 text-white'
            }`}
            title={device.isOnline ? 'Pause the PC connection and queue actions offline' : 'Try to reach the PC now'}
          >
            {device.isOnline ? 'Go offline' : 'Reconnect'}
          </button>
        </div>
        <button
          onClick={disconnectMobile}
          className="w-full px-3 py-2.5 flex items-center gap-2 text-xs text-rose-300 hover:bg-rose-500/[0.06] border-t border-white/[0.05] cursor-pointer"
          data-testid="more-disconnect"
        >
          <LogOut className="w-3.5 h-3.5" /> Disconnect from this PC
        </button>
      </div>

      {queuedCount > 0 && device.isOnline && (
        <div className="p-3 rounded-xl bg-emerald-500/[0.07] border border-emerald-500/25 flex items-center justify-between gap-3">
          <span className="text-xs text-emerald-200">
            PC is back. {queuedCount} queued command{queuedCount === 1 ? '' : 's'} waiting for you.
          </span>
          <button
            onClick={() => setActiveSubView('queue_detail')}
            className="px-3 h-8 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium rounded-lg cursor-pointer flex items-center gap-1 shrink-0"
          >
            <Play className="w-3 h-3" /> Review
          </button>
        </div>
      )}

      <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] divide-y divide-white/[0.05] overflow-hidden">
        <button onClick={() => setActiveSubView('cli_catalog')} className={row} data-testid="more-ai-tools">
          <span className="flex items-center gap-3 min-w-0">
            <span className={`${iconBox} bg-violet-500/10 text-violet-300`}>
              <Sparkles className="w-4 h-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-zinc-100">AI CLI Tools</span>
              <span className="block text-[11px] text-zinc-500 truncate">Claude Code, Gemini, Codex, Antigravity: sign in and permissions</span>
            </span>
          </span>
          <ChevronRight className="w-4 h-4 text-zinc-600 shrink-0" />
        </button>

        <button onClick={() => setChatsOpen(true)} className={row} data-testid="more-ai-chats">
          <span className="flex items-center gap-3 min-w-0">
            <span className={`${iconBox} bg-blue-500/10 text-blue-300`}>
              <History className="w-4 h-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-zinc-100">AI chats</span>
              <span className="block text-[11px] text-zinc-500 truncate">Continue a past conversation with any AI tool</span>
            </span>
          </span>
          <ChevronRight className="w-4 h-4 text-zinc-600 shrink-0" />
        </button>

        <button onClick={() => setActiveSubView('queue_detail')} className={row}>
          <span className="flex items-center gap-3 min-w-0">
            <span className={`${iconBox} bg-sky-500/10 text-sky-300`}>
              <Database className="w-4 h-4" />
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-2 text-[13px] font-medium text-zinc-100">
                Offline queue
                {queuedCount > 0 && (
                  <span className="text-[10px] font-mono px-1.5 rounded-full bg-amber-500/20 text-amber-300">{queuedCount}</span>
                )}
              </span>
              <span className="block text-[11px] text-zinc-500 truncate">Commands typed while the PC was offline</span>
            </span>
          </span>
          <ChevronRight className="w-4 h-4 text-zinc-600 shrink-0" />
        </button>

        <div className="px-3 py-3 flex items-center justify-between gap-3">
          <span className="flex items-center gap-3 min-w-0">
            <span className={`${iconBox} bg-white/[0.06] text-zinc-300`}>
              <Type className="w-4 h-4" />
            </span>
            <span className="text-[13px] font-medium text-zinc-100">Text size</span>
          </span>
          <div className="flex items-center gap-1 font-mono" data-testid="more-font-size">
            {[11, 13, 15].map((size) => (
              <button
                key={size}
                onClick={() => setFontSize(size)}
                className={`w-9 h-7 rounded-md text-[11px] cursor-pointer transition-colors ${
                  fontSize === size ? 'bg-blue-600 text-white' : 'bg-white/[0.05] text-zinc-400 hover:text-zinc-200'
                }`}
                title={`${size}px`}
              >
                {size === 11 ? 'S' : size === 13 ? 'M' : 'L'}
              </button>
            ))}
          </div>
        </div>

        {queuedCount > 0 && (
          <button onClick={clearIntentQueue} className={row}>
            <span className="flex items-center gap-3 min-w-0">
              <span className={`${iconBox} bg-rose-500/10 text-rose-300`}>
                <Trash2 className="w-4 h-4" />
              </span>
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-rose-300">Clear offline queue</span>
                <span className="block text-[11px] text-zinc-500 truncate">Discard {queuedCount} saved command(s)</span>
              </span>
            </span>
          </button>
        )}
      </div>

      {chatsOpen && <AiChatsSheet onClose={() => setChatsOpen(false)} />}

      <div className="px-1 flex items-center gap-2 text-[11px] text-zinc-500">
        <Shield className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        <span>Local Wi-Fi only. No cloud relay. Only paired phones can send commands.</span>
      </div>
    </div>
  );
}
