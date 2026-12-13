import React, { useState, useEffect, useMemo } from 'react';
import { useRelay } from '../context/RelayContext';
import {
  Globe,
  RotateCw,
  Smartphone,
  Tablet,
  Laptop,
  ShieldCheck,
  FileCode,
  Play,
  Monitor,
  Ban,
  QrCode,
  Loader2,
  Square,
  ExternalLink,
  ListChecks,
} from 'lucide-react';
import { ProjectTasks } from './RunDebugScreen';
import { getAppConfig } from '../services/config';
import { DevServer, ProjectFile } from '../types/relay';
import { getBackendAdapter } from '../services';
import { DesktopAppStreamInfo } from '../services/contracts';

type PreviewCategory = 'tasks' | 'web' | 'python' | 'desktop';

function collectPythonFiles(files: ProjectFile[]): string[] {
  const results: string[] = [];
  for (const item of files) {
    if (!item.isDir && item.name.toLowerCase().endsWith('.py')) {
      results.push(item.path);
    }
    if (item.children && item.children.length > 0) {
      results.push(...collectPythonFiles(item.children));
    }
  }
  return results;
}

export function PreviewScreen({ initialCategory = 'web' }: { initialCategory?: PreviewCategory } = {}) {
  const { devServers, refreshDevServers, activeProject, device, currentFolder } = useRelay();

  const [activeCategory, setActiveCategory] = useState<PreviewCategory>(initialCategory);
  const [selectedServerId, setSelectedServerId] = useState<string>('');
  const [viewportMode, setViewportMode] = useState<'mobile' | 'tablet' | 'desktop'>('mobile');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);
  const [showQrModal, setShowQrModal] = useState(false);

  // Start Web Dev Server form state
  const [serverCmd, setServerCmd] = useState('npm run dev');
  const [serverPort, setServerPort] = useState('5173');
  const [serverActionError, setServerActionError] = useState<string | null>(null);
  const [serverActionBusy, setServerActionBusy] = useState(false);

  // Real Python Script execution state
  const workspacePythonFiles = useMemo(
    () => collectPythonFiles(activeProject.files || []),
    [activeProject.files],
  );
  const [pythonScriptPath, setPythonScriptPath] = useState<string>('');
  const [pythonRunning, setPythonRunning] = useState(false);
  const [pythonResult, setPythonResult] = useState<{
    exitCode: number;
    stdout: string;
    stderr: string;
    executionTimeMs: number;
  } | null>(null);
  const [pythonError, setPythonError] = useState<string | null>(null);

  // Real Desktop Stream capability check state
  const [desktopStreamInfo, setDesktopStreamInfo] = useState<DesktopAppStreamInfo | null>(null);


  useEffect(() => {
    if (workspacePythonFiles.length > 0 && !pythonScriptPath) {
      setPythonScriptPath(workspacePythonFiles[0]);
    }
  }, [workspacePythonFiles, pythonScriptPath]);

  useEffect(() => {
    if (activeCategory === 'desktop' && device.isOnline) {
      const adapter = getBackendAdapter();
      adapter.preview
        .getDesktopAppStream('host-desktop')
        .then((info) => setDesktopStreamInfo(info))
        .catch(() => setDesktopStreamInfo(null));
    }
  }, [activeCategory, device.isOnline]);

  const selectedServer: DevServer | undefined =
    devServers.find((s) => s.id === selectedServerId) ||
    devServers.find((s) => s.status === 'active') ||
    devServers[0];

  // The PC app proxies each server on its own port; open it on the same address the phone uses
  // to reach the PC (dev servers themselves usually only listen on the PC's localhost).
  const previewUrl = useMemo(() => {
    if (!selectedServer?.previewPort) return '';
    let host = '';
    try {
      host = new URL(getAppConfig().hostBaseUrl).hostname;
    } catch {
      host = '';
    }
    if (!host) host = window.location.hostname || 'localhost';
    const hostPart = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    return `http://${hostPart}:${selectedServer.previewPort}${selectedServer.route || '/'}`;
  }, [selectedServer?.previewPort, selectedServer?.route]);

  // Find servers already running on the PC, and follow ones that are starting.
  useEffect(() => {
    if (activeCategory !== 'web' || !device.isOnline) return;
    void refreshDevServers();
    const starting = devServers.some((s) => s.status === 'restarting');
    const timer = setInterval(() => void refreshDevServers(), starting ? 2000 : 8000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCategory, device.isOnline, devServers.some((s) => s.status === 'restarting')]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refreshDevServers();
      setIframeKey((k) => k + 1);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleStartServer = async () => {
    const portNum = Number(serverPort);
    if (!serverCmd.trim() || !Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      setServerActionError('Enter a valid command and port (1024–65535).');
      return;
    }
    setServerActionBusy(true);
    setServerActionError(null);
    try {
      const adapter = getBackendAdapter();
      const created = await adapter.preview.startDevServer(
        serverCmd.trim(),
        portNum,
        currentFolder || activeProject.path || undefined,
      );
      await refreshDevServers();
      setSelectedServerId(created.id);
    } catch (err) {
      setServerActionError(err instanceof Error ? err.message : 'Failed to start server');
    } finally {
      setServerActionBusy(false);
    }
  };

  const handleStopServer = async (serverId: string) => {
    setServerActionBusy(true);
    setServerActionError(null);
    try {
      const adapter = getBackendAdapter();
      await adapter.preview.stopDevServer(serverId);
      await refreshDevServers();
    } catch (err) {
      setServerActionError(err instanceof Error ? err.message : 'Failed to stop server');
    } finally {
      setServerActionBusy(false);
    }
  };

  const handleRunPythonScript = async () => {
    const target = pythonScriptPath.trim();
    if (!target) {
      setPythonError('Enter or select a Python (.py) file path relative to the workspace.');
      return;
    }
    setPythonRunning(true);
    setPythonError(null);
    try {
      const adapter = getBackendAdapter();
      const resolvedTarget =
        activeProject.path && !/^[A-Za-z]:[\\/]/.test(target) && !target.startsWith('/')
          ? `${activeProject.path.replace(/[\\/]+$/, '')}\\${target.replace(/\//g, '\\')}`
          : target;
      const res = await adapter.preview.runPythonPreview(resolvedTarget);
      setPythonResult({
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        executionTimeMs: res.executionTimeMs,
      });
    } catch (err) {
      setPythonError(err instanceof Error ? err.message : 'Failed to execute Python script on host.');
    } finally {
      setPythonRunning(false);
    }
  };

  const getViewportWidth = () => {
    switch (viewportMode) {
      case 'mobile':
        return 'max-w-[375px]';
      case 'tablet':
        return 'max-w-[640px]';
      case 'desktop':
        return 'max-w-full';
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 bg-[#111318] text-zinc-100 font-sans w-full min-w-0 max-w-full">
      {/* Web / Python / Desktop */}
      <div className="flex items-center p-1 bg-white/[0.04] rounded-xl text-xs font-medium w-full">
        {([
          ['tasks', 'Tasks', <ListChecks key="t" className="w-3.5 h-3.5 shrink-0" />],
          ['web', 'Web app', <Globe key="g" className="w-3.5 h-3.5 shrink-0" />],
          ['python', 'Python', <FileCode key="p" className="w-3.5 h-3.5 shrink-0" />],
          ['desktop', 'Desktop', <Monitor key="d" className="w-3.5 h-3.5 shrink-0" />],
        ] as Array<[PreviewCategory, string, React.ReactNode]>).map(([id, label, icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveCategory(id)}
            data-testid={`run-tab-${id}`}
            className={`flex-1 min-w-0 py-2 px-1.5 rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
              activeCategory === id ? 'bg-[#262a35] text-white shadow-sm' : 'text-zinc-400 hover:text-white'
            }`}
          >
            {icon}
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {activeCategory === 'tasks' && <ProjectTasks />}

      {/* CATEGORY 1: WEB APP PREVIEW */}
      {activeCategory === 'web' && (
        <div className="w-full space-y-3">
          {/* Servers running on the PC (started here or in the terminal) */}
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] uppercase tracking-wide font-semibold text-zinc-500">
              Running on your PC
            </span>
            <button
              type="button"
              onClick={handleRefresh}
              className="text-[11px] text-zinc-400 hover:text-white flex items-center gap-1 cursor-pointer"
              data-testid="preview-refresh"
            >
              <RotateCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin text-blue-400' : ''}`} />
              <span>Check again</span>
            </button>
          </div>

          {devServers.length === 0 ? (
            <div className="p-5 rounded-xl bg-white/[0.03] border border-dashed border-white/10 text-center space-y-1">
              <p className="text-[13px] text-zinc-200">No web app is running on the PC yet</p>
              <p className="text-xs text-zinc-500">
                Start one below, or run it in the terminal (for example <span className="font-mono">npm run dev</span>). It
                shows up here by itself.
              </p>
            </div>
          ) : (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5" data-testid="preview-server-list">
              {devServers.map((server) => {
                const isSelected = selectedServer?.id === server.id;
                return (
                  <button
                    key={server.id}
                    type="button"
                    onClick={() => setSelectedServerId(server.id)}
                    data-testid={`preview-server-${server.port}`}
                    className={`px-3 py-2 rounded-xl text-left transition-colors shrink-0 cursor-pointer min-w-[150px] border ${
                      isSelected ? 'bg-blue-500/10 border-blue-500/40' : 'bg-white/[0.03] border-white/[0.06] hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          server.status === 'active'
                            ? 'bg-emerald-400'
                            : server.status === 'restarting'
                              ? 'bg-amber-400 animate-pulse'
                              : 'bg-zinc-600'
                        }`}
                      />
                      <span className="text-[13px] font-medium text-zinc-100 font-mono">:{server.port}</span>
                    </div>
                    <div className="text-[11px] text-zinc-500 mt-0.5 truncate">
                      {server.status === 'restarting' ? 'Starting…' : server.status === 'idle' ? 'Stopped' : server.framework}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {selectedServer && (
            <div className="rounded-xl overflow-hidden border border-white/[0.07] bg-[#16181e] flex flex-col w-full" data-testid="preview-frame">
              <div className="px-2 py-1.5 border-b border-white/[0.06] flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="p-1.5 text-zinc-400 hover:text-white rounded-md cursor-pointer shrink-0"
                  title="Reload"
                  aria-label="Reload"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-400' : ''}`} />
                </button>
                <div className="flex items-center gap-1.5 px-2 h-7 bg-black/30 rounded-md min-w-0 flex-1">
                  <ShieldCheck className="w-3 h-3 text-emerald-500 shrink-0" />
                  <span className="truncate text-[11px] text-zinc-300 font-mono">localhost:{selectedServer.port}</span>
                </div>
                <div className="flex items-center p-0.5 bg-black/30 rounded-md shrink-0">
                  {([
                    ['mobile', <Smartphone key="m" className="w-3.5 h-3.5" />, 'Phone width'],
                    ['tablet', <Tablet key="t" className="w-3.5 h-3.5" />, 'Tablet width'],
                    ['desktop', <Laptop key="l" className="w-3.5 h-3.5" />, 'Full width'],
                  ] as Array<['mobile' | 'tablet' | 'desktop', React.ReactNode, string]>).map(([mode, icon, title]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setViewportMode(mode)}
                      className={`p-1 rounded cursor-pointer ${viewportMode === mode ? 'bg-white/10 text-blue-300' : 'text-zinc-500'}`}
                      title={title}
                      aria-label={title}
                    >
                      {icon}
                    </button>
                  ))}
                </div>
                {previewUrl && (
                  <a
                    href={previewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1.5 text-zinc-400 hover:text-white rounded-md cursor-pointer shrink-0"
                    title="Open in the browser"
                    aria-label="Open in the browser"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setShowQrModal(true)}
                  className="p-1.5 text-zinc-400 hover:text-white rounded-md cursor-pointer shrink-0"
                  title="Show the address"
                  aria-label="Show the address"
                >
                  <QrCode className="w-3.5 h-3.5" />
                </button>
                {!selectedServer.detected && (
                  <button
                    type="button"
                    onClick={() => handleStopServer(selectedServer.id)}
                    className="p-1.5 text-rose-400 hover:text-rose-300 rounded-md cursor-pointer shrink-0"
                    title="Stop server"
                    aria-label="Stop server"
                    data-testid="preview-stop"
                  >
                    <Square className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="bg-black/20 p-2 flex items-start justify-center overflow-auto w-full">
                {selectedServer.status === 'active' && previewUrl ? (
                  <div className={`w-full transition-all duration-200 mx-auto ${getViewportWidth()}`}>
                    <iframe
                      key={`${selectedServer.id}-${iframeKey}-${selectedServer.previewPort}`}
                      src={previewUrl}
                      title={selectedServer.name}
                      className="w-full h-[58vh] min-h-[320px] bg-white rounded-lg"
                      data-testid="preview-iframe"
                    />
                  </div>
                ) : (
                  <div className="w-full py-10 text-center space-y-2">
                    {selectedServer.status === 'restarting' ? (
                      <>
                        <Loader2 className="w-5 h-5 mx-auto animate-spin text-blue-400" />
                        <p className="text-xs text-zinc-400">Waiting for the app to start on port {selectedServer.port}…</p>
                      </>
                    ) : (
                      <p className="text-xs text-zinc-400">
                        {selectedServer.status === 'idle'
                          ? 'This server stopped.'
                          : 'The PC app could not open a preview for this port.'}
                      </p>
                    )}
                  </div>
                )}
              </div>
              {selectedServer.logs && selectedServer.logs.length > 0 && (
                <details className="border-t border-white/[0.06]" open={selectedServer.status === 'idle'}>
                  <summary className="px-3 py-2 text-[11px] text-zinc-400 cursor-pointer select-none">Server output</summary>
                  <pre className="px-3 pb-3 max-h-40 overflow-auto text-[10.5px] leading-relaxed text-zinc-400 font-mono whitespace-pre-wrap" data-testid="preview-logs">
                    {selectedServer.logs.join('\n')}
                  </pre>
                </details>
              )}
            </div>
          )}

          {/* Start a server */}
          <details className="rounded-xl bg-white/[0.03] border border-white/[0.06]" open={devServers.length === 0}>
            <summary className="px-3 py-2.5 text-xs font-medium text-zinc-300 cursor-pointer select-none flex items-center gap-2">
              <Play className="w-3.5 h-3.5 text-blue-400" /> Start a web app on the PC
            </summary>
            <div className="px-3 pb-3 space-y-2">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={serverCmd}
                  onChange={(e) => setServerCmd(e.target.value)}
                  placeholder="npm run dev"
                  className="flex-1 min-w-0 h-9 px-2.5 bg-black/30 border border-white/[0.08] rounded-lg text-xs font-mono text-zinc-100 outline-none focus:border-blue-500/60"
                  data-testid="preview-command"
                />
                <input
                  type="number"
                  value={serverPort}
                  onChange={(e) => setServerPort(e.target.value)}
                  placeholder="5173"
                  className="w-20 h-9 px-2 bg-black/30 border border-white/[0.08] rounded-lg text-xs font-mono text-zinc-100 outline-none focus:border-blue-500/60"
                  data-testid="preview-port"
                />
              </div>
              <p className="text-[11px] text-zinc-500">
                Runs in <span className="font-mono">{currentFolder || activeProject.path}</span>. The phone opens it through
                the PC app, so the app can stay on localhost (no firewall prompt).
              </p>
              <button
                type="button"
                disabled={serverActionBusy || !device.isOnline}
                onClick={handleStartServer}
                className="w-full h-9 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                data-testid="preview-start"
              >
                {serverActionBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3 h-3" />}
                Start
              </button>
              {serverActionError && <p className="text-[11px] text-rose-400">{serverActionError}</p>}
            </div>
          </details>
        </div>
      )}

      {/* CATEGORY 2: REAL PYTHON SCRIPT EXECUTION */}
      {activeCategory === 'python' && (
        <div className="w-full space-y-3">
          <div className="p-3 bg-[#16181e] border border-[#252831] rounded-lg space-y-2">
            <span className="text-xs font-medium text-zinc-300 block">
              Execute Python Script on Windows Host
            </span>

            {workspacePythonFiles.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {workspacePythonFiles.map((pyFile) => (
                  <button
                    key={pyFile}
                    type="button"
                    onClick={() => setPythonScriptPath(pyFile)}
                    className={`px-2 py-1 rounded text-[11px] font-mono border cursor-pointer ${
                      pythonScriptPath === pyFile
                        ? 'bg-[#242833] border-[#384052] text-white'
                        : 'bg-[#111318] border-[#252831] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {pyFile}
                  </button>
                ))}
              </div>
            )}

            <div className="flex gap-2">
              <input
                type="text"
                value={pythonScriptPath}
                onChange={(e) => setPythonScriptPath(e.target.value)}
                placeholder="e.g. main.py or scripts/analyze.py"
                className="flex-1 h-8 px-2.5 bg-[#111318] border border-[#2b303b] rounded text-xs font-mono text-zinc-100 outline-none"
              />
              <button
                type="button"
                disabled={pythonRunning || !device.isOnline}
                onClick={handleRunPythonScript}
                className="px-3 h-8 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                {pythonRunning ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3 h-3" />
                )}
                <span>Run</span>
              </button>
            </div>
            {pythonError && <p className="text-[11px] text-rose-400 font-mono">{pythonError}</p>}
          </div>

          <div className="border border-[#252831] rounded-lg overflow-hidden bg-[#16181e] shadow-xl flex flex-col w-full">
            <div className="bg-[#181b22] px-3 py-2 border-b border-[#252831] flex items-center justify-between gap-2 text-xs font-mono">
              <div className="flex items-center gap-2 min-w-0">
                <FileCode className="w-4 h-4 text-zinc-400 shrink-0" />
                <span className="font-semibold text-white truncate">
                  {pythonScriptPath || 'No script selected'}
                </span>
              </div>
              {pythonResult && (
                <span
                  className={`text-[10px] font-mono ${
                    pythonResult.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  Exit Code: {pythonResult.exitCode} ({pythonResult.executionTimeMs}ms)
                </span>
              )}
            </div>

            <div className="bg-[#111318] p-3 min-h-[220px] overflow-auto font-mono text-xs text-zinc-300 space-y-2 w-full">
              {!pythonResult ? (
                <p className="text-zinc-500 text-xs">
                  Select or enter a real <code className="text-zinc-300">.py</code> file in your workspace and press Run to capture live Windows Python stdout/stderr.
                </p>
              ) : (
                <>
                  {pythonResult.stdout && (
                    <pre className="whitespace-pre-wrap leading-relaxed text-zinc-200 font-mono text-[11.5px]">
                      {pythonResult.stdout}
                    </pre>
                  )}
                  {pythonResult.stderr && (
                    <pre className="whitespace-pre-wrap leading-relaxed text-rose-300 font-mono text-[11.5px]">
                      {pythonResult.stderr}
                    </pre>
                  )}
                  {!pythonResult.stdout && !pythonResult.stderr && (
                    <span className="text-zinc-500">(Script completed with no console output)</span>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CATEGORY 3: WINDOWS DESKTOP APP PREVIEW (HONEST CAPABILITY STATE) */}
      {activeCategory === 'desktop' && (
        <div className="w-full space-y-3">
          <div className="border border-[#252831] rounded-lg bg-[#16181e] p-5 text-center space-y-3">
            <div className="w-10 h-10 mx-auto rounded-md bg-[#1c1f26] border border-[#2b303b] flex items-center justify-center text-zinc-400">
              <Monitor className="w-5 h-5" />
            </div>

            <div className="space-y-1 max-w-md mx-auto">
              <h3 className="text-sm font-semibold text-white">
                Desktop Window Stream Not Enabled in Local MVP
              </h3>
              <p className="text-xs text-zinc-400 leading-relaxed">
                {desktopStreamInfo?.reason
                  ? desktopStreamInfo.reason
                  : 'Real-time Windows desktop GUI capture (DXGI/WebRTC) is not active in this local-first companion.'}{' '}
                Launch native Windows executables directly via the PowerShell Terminal or Run & Debug tab.
              </p>
            </div>
          </div>
        </div>
      )}


      {/* LAN URL Modal */}
      {showQrModal && selectedServer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
          <div className="bg-[#181a21] border border-[#2b303b] rounded-lg max-w-sm w-full p-5 space-y-4 text-center shadow-xl">
            <h3 className="text-sm font-semibold text-white">Preview address</h3>
            <p className="text-xs text-zinc-400">
              Any paired device on the same Wi-Fi can open this address in a browser:
            </p>

            <div className="text-[11px] font-mono text-zinc-200 bg-[#111318] p-2.5 rounded border border-[#252831] select-all break-all">
              {previewUrl || 'Not available yet'}
            </div>

            <button
              type="button"
              onClick={() => setShowQrModal(false)}
              className="w-full py-1.5 bg-[#22252e] hover:bg-[#2b2f3b] text-zinc-200 rounded-md text-xs font-medium cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
