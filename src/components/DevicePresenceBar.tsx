import React from 'react';
import { useRelay } from '../context/RelayContext';
import { Menu, GitBranch, ChevronDown, FolderOpen, WifiOff, RefreshCw } from 'lucide-react';

interface DevicePresenceBarProps {
  onOpenProjectDrawer?: () => void;
  onOpenReconciliation?: () => void;
  onOpenDrawer?: () => void;
}

/**
 * Top bar: menu, the open folder + branch (tap to switch), and the PC's connection state.
 * When the PC can't be reached a banner explains what still works and retries on its own.
 */
export function DevicePresenceBar({ onOpenProjectDrawer, onOpenDrawer }: DevicePresenceBarProps) {
  const { device, activeProject, togglePcOnline, intentQueue } = useRelay();
  const [retrying, setRetrying] = React.useState(false);

  const queued = intentQueue.filter((i) => i.status === 'queued' || i.status === 'diverged').length;
  const branch = activeProject.branch.replace('*', '');
  const showBranch = activeProject.isGitRepo !== false && branch && branch !== 'local';

  const retry = () => {
    setRetrying(true);
    togglePcOnline();
    setTimeout(() => setRetrying(false), 2500);
  };

  return (
    <>
      <header className="bg-[#13151a] border-b border-white/[0.06] pl-1.5 pr-3 flex items-center gap-1.5 z-30 shrink-0 select-none h-12 text-zinc-100 font-sans">
        <button
          onClick={onOpenDrawer}
          className="p-2 text-zinc-400 hover:text-zinc-100 rounded-lg hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
          title="Open Navigation Menu"
          aria-label="Open Navigation Menu"
        >
          <Menu className="w-[18px] h-[18px]" />
        </button>

        <button
          onClick={onOpenProjectDrawer}
          className="min-w-0 flex-1 flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/[0.05] transition-colors cursor-pointer text-left"
          title={`Workspace: ${activeProject.name} (Branch: ${activeProject.branch}) · ${activeProject.path}`}
          data-testid="workspace-switcher"
        >
          <FolderOpen className="w-4 h-4 text-blue-400 shrink-0" />
          <span className="min-w-0 flex flex-col leading-tight">
            <span className="text-[13px] font-semibold truncate">{activeProject.name}</span>
            {showBranch && (
              <span className="text-[10.5px] text-zinc-500 font-mono truncate flex items-center gap-1">
                <GitBranch className="w-2.5 h-2.5 shrink-0" />
                {branch}
              </span>
            )}
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
        </button>

        <div
          className={`flex items-center gap-1.5 pl-2 pr-2.5 h-7 rounded-full text-[11px] shrink-0 ${
            device.isOnline ? 'bg-emerald-500/10 text-emerald-300' : 'bg-amber-500/10 text-amber-300'
          }`}
          title={`PC: ${device.deviceName} · ${device.isOnline ? `connected (${device.pingMs} ms)` : 'offline'}`}
          data-testid="pc-status"
          data-online={device.isOnline ? 'true' : 'false'}
        >
          <span className="relative flex w-2 h-2">
            {!device.isOnline && <span className="absolute inset-0 rounded-full bg-amber-400 animate-ping opacity-60" />}
            <span className={`relative w-2 h-2 rounded-full ${device.isOnline ? 'bg-emerald-400' : 'bg-amber-400'}`} />
          </span>
          <span className="truncate max-w-[84px] font-medium">{device.deviceName}</span>
        </div>
      </header>

      {!device.isOnline && (
        <div
          className="px-3 py-2 bg-amber-500/[0.08] border-b border-amber-500/20 flex items-center gap-2.5 text-[11.5px] text-amber-100/90 shrink-0"
          data-testid="offline-banner"
          role="status"
        >
          <WifiOff className="w-4 h-4 text-amber-300 shrink-0" />
          <span className="flex-1 min-w-0 leading-snug">
            <span className="font-semibold text-amber-200">PC offline.</span> Reconnecting by itself. You can still browse
            what's loaded; commands you send are kept on the phone{queued > 0 ? ` (${queued} waiting)` : ''} and run only
            after you approve them.
          </span>
          <button
            type="button"
            onClick={retry}
            className="h-7 px-2.5 rounded-md bg-amber-400/15 hover:bg-amber-400/25 text-amber-100 font-medium flex items-center gap-1 cursor-pointer shrink-0"
            data-testid="offline-retry"
          >
            <RefreshCw className={`w-3 h-3 ${retrying ? 'animate-spin' : ''}`} /> Retry
          </button>
        </div>
      )}
    </>
  );
}
