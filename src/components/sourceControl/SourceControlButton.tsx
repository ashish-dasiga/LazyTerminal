import React, { useEffect, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { gitApi } from './gitApi';

/**
 * The terminal's top-right source control button: shows the branch of the folder the terminal is
 * in, and a dot with the number of changed files. Re-checks when the folder changes and every 10 s.
 */
export function SourceControlButton({ cwd, onOpen, refreshKey }: { cwd: string; onOpen: () => void; refreshKey?: number }) {
  const [info, setInfo] = useState<{ repo: boolean; branch: string; changes: number; ahead: number; behind: number } | null>(null);

  useEffect(() => {
    if (!cwd) return;
    let alive = true;
    const load = () =>
      gitApi
        .status(cwd)
        .then((s) => {
          if (!alive) return;
          const files = new Set((s.changedFiles || []).map((f) => f.path));
          setInfo({ repo: s.isGitRepo !== false, branch: s.branch, changes: files.size, ahead: s.ahead || 0, behind: s.behind || 0 });
        })
        .catch(() => alive && setInfo(null));
    load();
    const t = window.setInterval(() => document.visibilityState === 'visible' && load(), 10_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [cwd, refreshKey]);

  const label = info?.repo ? info.branch : 'Git';
  const title = info?.repo
    ? `Source control: ${info.branch}${info.changes ? `, ${info.changes} changed file${info.changes === 1 ? '' : 's'}` : ''}`
    : 'Source control';

  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="scm-open"
      title={title}
      aria-label={title}
      className="relative h-8 pl-2 pr-2.5 rounded-full flex items-center gap-1.5 bg-violet-400/[0.08] hover:bg-violet-400/[0.14] text-violet-200 cursor-pointer transition-colors max-w-[118px] font-sans"
    >
      <GitBranch className="w-3.5 h-3.5 shrink-0" />
      <span className={`text-[11.5px] font-medium truncate ${info?.repo ? '' : 'text-violet-200/70'}`}>{label}</span>
      {info?.repo && (info.changes > 0 || info.ahead > 0 || info.behind > 0) && (
        <span
          className={`shrink-0 min-w-[16px] h-4 px-1 rounded-full text-[10px] leading-4 font-semibold text-center ${
            info.changes > 0 ? 'bg-amber-300 text-black' : 'bg-sky-300 text-black'
          }`}
          data-testid="scm-open-badge"
        >
          {info.changes > 0 ? info.changes : info.behind > 0 ? `↓${info.behind}` : `↑${info.ahead}`}
        </span>
      )}
    </button>
  );
}
