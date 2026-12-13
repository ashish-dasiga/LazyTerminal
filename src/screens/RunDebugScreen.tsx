import React, { useState, useEffect } from 'react';
import { useRelay } from '../context/RelayContext';
import { Play, Loader2 } from 'lucide-react';
import { getBackendAdapter } from '../services';
import { apiRequest } from '../services/apiClient';

interface DetectedTaskItem {
  id: string;
  name: string;
  description: string;
  cmd: string;
}

/** The project's scripts (package.json, Cargo, Python…): one tap runs them in the terminal. */
export function ProjectTasks() {
  const {
    executeCommand,
    setMobileNav,
    activeProject,
    device,
  } = useRelay();

  const [isExecutingScript, setIsExecutingScript] = useState<string | null>(null);
  const [detectedTasks, setDetectedTasks] = useState<DetectedTaskItem[]>([]);
  const [detectedProjectType, setDetectedProjectType] = useState<string>('');
  const [loadingTasks, setLoadingTasks] = useState(false);

  useEffect(() => {
    const adapter = getBackendAdapter();
    if (adapter.isMock) {
      setDetectedProjectType('Mock Workspace');
      setDetectedTasks([
        {
          id: 'dev-server',
          name: 'npm run dev',
          description: 'Start local Vite dev server',
          cmd: 'npm run dev',
        },
      ]);
      return;
    }

    if (!device.isOnline || !activeProject.path) {
      setDetectedTasks([]);
      setDetectedProjectType('');
      return;
    }

    let cancelled = false;
    setLoadingTasks(true);
    apiRequest<{
      projectPath: string;
      projectType: string;
      availableTasks: Array<{
        id: string;
        name: string;
        description: string;
        cmd: string;
        args?: string[];
      }>;
    }>(`/api/v1/run-debug/detect?path=${encodeURIComponent(activeProject.path)}`)
      .then((res) => {
        if (cancelled) return;
        setDetectedProjectType(res.projectType || 'Workspace');
        const mapped = (res.availableTasks || []).map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          cmd: Array.isArray(t.args) && t.args.length > 0 ? `${t.cmd} ${t.args.join(' ')}` : t.cmd,
        }));
        setDetectedTasks(mapped);
      })
      .catch(() => {
        if (!cancelled) {
          setDetectedTasks([]);
          setDetectedProjectType('');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingTasks(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeProject.path, device.isOnline]);

  const handleRunScript = async (cmd: string, scriptId: string) => {
    setIsExecutingScript(scriptId);
    setMobileNav('terminal');
    try {
      await executeCommand(cmd);
    } finally {
      setIsExecutingScript(null);
    }
  };

  return (
    <div className="space-y-2" data-testid="project-tasks">
          {/* Detected Workspace Scripts List */}
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-medium text-zinc-400">
                Workspace Tasks ({detectedTasks.length})
              </span>
              {detectedProjectType && (
                <span className="text-[10px] font-mono text-zinc-500">{detectedProjectType}</span>
              )}
            </div>

            {loadingTasks ? (
              <div className="p-4 bg-[#16181e] border border-[#252831] rounded-lg flex items-center gap-2 text-xs text-zinc-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
                <span>Inspecting workspace manifests on Windows PC...</span>
              </div>
            ) : detectedTasks.length === 0 ? (
              <div className="p-4 bg-[#16181e] border border-[#252831] rounded-lg text-xs text-zinc-400 leading-relaxed">
                No <code className="font-mono text-zinc-300">package.json</code>,{' '}
                <code className="font-mono text-zinc-300">Cargo.toml</code>, or Python task manifests
                detected in <code className="font-mono text-zinc-300">{activeProject.path || 'current workspace'}</code>.
                Type any command in the Terminal to run it.
              </div>
            ) : (
              detectedTasks.map((s) => (
                <div
                  key={s.id}
                  className="p-3 bg-[#16181e] border border-[#252831] hover:border-[#313645] rounded-lg flex items-center justify-between transition-colors"
                >
                  <div className="space-y-0.5 min-w-0 pr-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-zinc-100 font-mono">{s.name}</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-[#20232c] text-zinc-400">
                        Windows Host
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 truncate font-mono">{s.description}</p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleRunScript(s.cmd, s.id)}
                    disabled={isExecutingScript === s.id}
                    className="px-3 py-1 bg-[#1c1f26] hover:bg-[#232731] text-zinc-200 border border-[#2b303b] rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
                  >
                    {isExecutingScript === s.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3 h-3 text-zinc-400" />
                    )}
                    <span>Run</span>
                  </button>
                </div>
              ))
            )}
          </div>
    </div>
  );
}

/** Kept for older links: Run & Debug now lives in the Run tab. */
export function RunDebugScreen() {
  return (
    <div className="flex-1 overflow-y-auto p-3 bg-[#111318] text-zinc-100 font-sans">
      <ProjectTasks />
    </div>
  );
}
