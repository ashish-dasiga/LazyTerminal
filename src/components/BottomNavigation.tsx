import React from 'react';
import { useRelay } from '../context/RelayContext';
import { 
  Terminal as TerminalIcon, 
  Folder, 
  GitBranch, 
  Play, 
  MoreHorizontal
} from 'lucide-react';
import { MobileNavSection } from '../types/relay';

export function BottomNavigation() {
  const { mobileNav, setMobileNav, intentQueue } = useRelay();

  const queuedCount = intentQueue.filter(
    (i) => i.status === 'queued' || i.status === 'diverged'
  ).length;

  const tabs: Array<{ id: MobileNavSection; label: string; icon: React.ReactNode; badge?: number | string }> = [
    {
      id: 'terminal',
      label: 'Terminal',
      icon: <TerminalIcon className="w-4 h-4" />,
    },
    {
      id: 'explorer',
      label: 'Explorer',
      icon: <Folder className="w-4 h-4" />,
    },
    {
      id: 'git',
      label: 'Git',
      icon: <GitBranch className="w-4 h-4" />,
    },
    {
      id: 'preview',
      label: 'Run',
      icon: <Play className="w-4 h-4" />,
    },
    {
      id: 'more',
      label: 'More',
      icon: <MoreHorizontal className="w-4 h-4" />,
      badge: queuedCount > 0 ? queuedCount : undefined,
    },
  ];

  return (
    <nav className="bg-[#13151a] border-t border-white/[0.06] px-2 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] z-30 shrink-0 select-none">
      <div className="grid grid-cols-5 items-center max-w-md mx-auto">
        {tabs.map((tab) => {
          const isActive =
            mobileNav === tab.id ||
            (tab.id === 'preview' && (mobileNav === 'run' || mobileNav === 'screen')) ||
            (tab.id === 'more' && mobileNav === 'settings');

          return (
            <button
              key={tab.id}
              onClick={() => setMobileNav(tab.id)}
              className={`flex flex-col items-center justify-center min-h-[48px] py-1 rounded-xl transition-colors cursor-pointer relative ${
                isActive
                  ? 'text-blue-300 font-medium'
                  : 'text-zinc-500 hover:text-zinc-200'
              }`}
              title={tab.label}
            >
              <div className={`relative px-4 py-1 rounded-full transition-colors ${isActive ? 'bg-blue-500/15' : ''}`}>
                {tab.icon}
                {tab.badge && (
                  <span className="absolute -top-0.5 right-1.5 min-w-[14px] h-[14px] px-1 bg-amber-500/20 text-amber-300 border border-amber-600/40 font-mono font-semibold text-[8.5px] rounded-full flex items-center justify-center">
                    {tab.badge}
                  </span>
                )}
              </div>
              <span className="text-[10.5px] tracking-tight mt-0.5">
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
