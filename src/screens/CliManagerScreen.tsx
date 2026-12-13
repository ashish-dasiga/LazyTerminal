import React, { useEffect, useState } from 'react';
import { describeAgentStatus } from '../utils/agentStatus';
import { useRelay } from '../context/RelayContext';
import { AiCliTool } from '../types/relay';
import { AiSignInPanel } from '../components/AiSignInPanel';
import { AiPermissionsPanel } from '../components/AiPermissionsPanel';
import {
  Sparkles,
  Cpu,
  Terminal,
  ShieldCheck,
  ShieldAlert,
  Check,
  Play,
  Download,
  Lock,
  Loader2,
  RotateCw,
  X,
} from 'lucide-react';
import { SetupSteps } from '../components/SetupSteps';

/** What each AI tool costs (checked Dec 2026). Free tools are listed first. */
const TOOL_PRICING: Record<string, { free: boolean; note: string; link?: { label: string; url: string } }> = {
  antigravity: {
    free: true,
    note: 'Free with a personal Google account (weekly limit). Sign in with Google once on the PC.',
    link: { label: 'Antigravity plans', url: 'https://antigravity.google/docs/plans' },
  },
  gemini: {
    free: true,
    note: 'Free with a Google AI Studio API key (Flash models, about 250 requests a day). No card needed.',
    link: { label: 'Get a free API key', url: 'https://aistudio.google.com/apikey' },
  },
  claude: {
    free: false,
    note: 'Needs a Claude Pro or Max plan (Claude Code does not work on a free Claude account).',
  },
  codex: {
    free: false,
    note: 'Needs a ChatGPT plan such as Plus (API keys are billed).',
  },
};

interface CliManagerScreenProps {
  onSwitchToTerminal: () => void;
}

export function CliManagerScreen({ onSwitchToTerminal }: CliManagerScreenProps) {
  const {
    cliTools,
    refreshCliTools,
    installCliTool,
    createSession,
    sessions,
    setActiveSessionId,
  } = useRelay();

  const [selectedToolForAuth, setSelectedToolForAuth] = useState<AiCliTool | null>(null);
  const [userConfirmedTrust, setUserConfirmedTrust] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [installResult, setInstallResult] = useState<{ tool: string; success: boolean; outputLog: string } | null>(null);
  const orderedTools = [...cliTools].sort(
    (a, b) => Number(!TOOL_PRICING[a.id]?.free) - Number(!TOOL_PRICING[b.id]?.free),
  );

  // Sign-in state on the PC can change (signed in there, or a prompt just proved it works):
  // check again whenever this screen opens.
  useEffect(() => {
    refreshCliTools().catch(() => {});
  }, [refreshCliTools]);

  const handleRefreshCatalog = async () => {
    setIsRefreshing(true);
    try {
      await refreshCliTools();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleLaunch = async (tool: AiCliTool) => {
    const sessionType =
      tool.id === 'claude'
        ? 'claude'
        : tool.id === 'codex'
        ? 'codex'
        : tool.id === 'gemini'
        ? 'gemini'
        : tool.id === 'antigravity'
        ? 'antigravity'
        : 'powershell';

    const existing = sessions.find((s) => s.type === sessionType);
    if (existing) {
      setActiveSessionId(existing.id);
    } else {
      await createSession(`${tool.name}`, sessionType);
    }
    onSwitchToTerminal();
  };

  const handleAuthorizeInstall = async () => {
    if (!selectedToolForAuth) return;
    setIsInstalling(true);
    const result = await installCliTool(selectedToolForAuth.id);
    if (result) setInstallResult({ tool: selectedToolForAuth.name, ...result });
    setIsInstalling(false);
    setSelectedToolForAuth(null);
    setUserConfirmedTrust(false);
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-[#121419] text-zinc-100 font-sans">
      {/* Header Info */}
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-zinc-400" />
            <h2 className="text-sm font-semibold text-zinc-100 tracking-tight">
              AI tools
            </h2>
          </div>
          <p className="text-xs text-zinc-400">
            Install, sign in, and choose what agents may do on your PC.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefreshCatalog}
          className="px-2.5 py-1 bg-[#16181e] hover:bg-[#1e2129] border border-[#252831] rounded-md text-xs text-zinc-300 flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
          title="Re-scan Windows PC CLI binaries and authentication status"
        >
          <RotateCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-blue-400' : 'text-zinc-400'}`} />
          <span>Refresh</span>
        </button>
      </div>

      <SetupSteps
        testId="setup-ai"
        title="Using an AI agent for the first time"
        steps={[
          <>Already use Claude Code, Codex or Antigravity on the PC? It shows <span className="text-emerald-300">SIGNED IN ON PC</span>: just tap Launch.</>,
          <>Not installed? Tap <span className="text-zinc-200">Install on PC</span> and confirm. Free choices: Antigravity (Google account) and Gemini (free AI Studio key).</>,
          <>Not signed in? Open the tool&apos;s sign-in box below and follow it once; the sign-in stays on your PC.</>,
          <>While it works, the agent may ask to use a tool: tap <span className="text-zinc-200">Allow once</span> or <span className="text-zinc-200">Always allow</span> on the card.</>,
        ]}
      />

      {/* What agents may do without asking (merged from the old AI permissions page) */}
      <details className="rounded-lg bg-[#16181e] border border-[#252831] group" data-testid="ai-permissions-section">
        <summary className="p-3 flex items-center gap-3 cursor-pointer select-none list-none">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-semibold text-zinc-200">Permissions</span>
            <span className="block text-[11px] text-zinc-500">What agents may do without asking. Nothing installs without your OK.</span>
          </span>
        </summary>
        <div className="border-t border-[#252831]">
          <AiPermissionsPanel />
        </div>
      </details>

      {/* Agents Catalog List */}
      <div className="space-y-2.5">
        {installResult && (
          <div
            className={`p-2.5 rounded-md border text-[11px] space-y-1 ${
              installResult.success
                ? 'bg-emerald-950/30 border-emerald-800/40 text-emerald-200'
                : 'bg-rose-950/30 border-rose-800/40 text-rose-200'
            }`}
          >
            <div className="font-semibold">
              {installResult.success ? `${installResult.tool} installed on your PC.` : `${installResult.tool} was not installed.`}
            </div>
            <pre className="whitespace-pre-wrap break-all font-mono text-[10px] text-zinc-300 max-h-40 overflow-y-auto">
              {installResult.outputLog}
            </pre>
            <button type="button" onClick={() => setInstallResult(null)} className="underline text-zinc-400 cursor-pointer">
              Dismiss
            </button>
          </div>
        )}
        {orderedTools.map((tool) => {
          const pricing = TOOL_PRICING[tool.id];
          const isInstalled =
            tool.status === 'installed' ||
            tool.status === 'needs_setup' ||
            tool.status === 'running' ||
            Boolean(tool.executablePath);
          const needsAuth = isInstalled && tool.authStatus === 'unauthenticated';
          const isAuthenticated = isInstalled && tool.authStatus === 'authenticated';
          // Installed and not known to be signed out: it uses the sign-in already on the PC.
          const usesPcSignIn = isInstalled && !needsAuth;

          return (
            <div
              key={tool.id}
              className="p-3.5 bg-[#16181e] border border-[#252831] rounded-lg space-y-2.5"
            >
              {/* Top Row: Title + Status + Vendor */}
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="p-2 rounded bg-[#1c1f26] border border-[#2b303b] text-zinc-400 shrink-0">
                    {tool.id === 'claude' ? (
                      <Sparkles className="w-4 h-4" />
                    ) : tool.id === 'codex' ? (
                      <Cpu className="w-4 h-4" />
                    ) : (
                      <Terminal className="w-4 h-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-xs font-semibold text-white">{tool.name}</h3>
                      <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-[#20232d] text-zinc-400 border border-[#2c3240]">
                        {tool.cliName}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-500 flex items-center gap-2 mt-0.5 flex-wrap">
                      <span>{tool.vendor}</span>
                      <span>·</span>
                      <span className="font-mono text-zinc-300">{tool.version}</span>
                    </div>
                  </div>
                </div>

                {/* Status Indicator */}
                <div className="shrink-0 flex flex-col items-end gap-1">
                  {(() => {
                    const st = describeAgentStatus(tool);
                    return (
                      <span
                        data-testid={`agent-status-${tool.id}`}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-medium ${st.badgeClass}`}
                      >
                        {st.kind === 'ready' && <Check className="w-3 h-3 text-emerald-400" />}
                        {st.label}
                      </span>
                    );
                  })()}
                </div>
              </div>

              {/* Description */}
              <p className="text-xs text-zinc-400 leading-relaxed">{tool.description}</p>

              {usesPcSignIn && (
                <div
                  data-testid={`pc-signin-${tool.id}`}
                  className="flex items-start gap-1.5 text-[11px] leading-relaxed text-emerald-300"
                >
                  <span className="shrink-0 px-1.5 rounded text-[10px] font-mono border bg-emerald-950/40 border-emerald-800/40">
                    {isAuthenticated ? 'SIGNED IN ON PC' : 'USES PC SIGN-IN'}
                  </span>
                  <span>
                    {isAuthenticated
                      ? `Uses the ${tool.name} sign-in on your PC. No API key or extra billing.`
                      : `Uses the ${tool.name} sign-in already on your PC. Just launch it and send a prompt.`}
                  </span>
                </div>
              )}

              {pricing && !usesPcSignIn && (
                <div
                  data-testid={`pricing-${tool.id}`}
                  className={`flex items-start gap-1.5 text-[11px] leading-relaxed ${
                    pricing.free ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  <span
                    className={`shrink-0 px-1.5 rounded text-[10px] font-mono border ${
                      pricing.free
                        ? 'bg-emerald-950/40 border-emerald-800/40'
                        : 'bg-amber-950/40 border-amber-800/40'
                    }`}
                  >
                    {pricing.free ? 'FREE' : 'PAID PLAN NEEDED'}
                  </span>
                  <span>
                    {pricing.note}{' '}
                    {pricing.link && (
                      <a href={pricing.link.url} target="_blank" rel="noreferrer" className="underline text-blue-400">
                        {pricing.link.label}
                      </a>
                    )}
                  </span>
                </div>
              )}

              {/* Capabilities & Permissions */}
              <div className="space-y-1 text-xs">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-zinc-500 font-mono text-[11px]">Capabilities:</span>
                  {tool.capabilities.map((cap) => (
                    <span
                      key={cap}
                      className="px-1.5 py-0.2 bg-[#1c1f26] text-zinc-300 rounded text-[10px] font-mono border border-[#282b35]"
                    >
                      {cap}
                    </span>
                  ))}
                </div>

                <div className="flex items-center gap-1.5 text-zinc-500 text-[10px] font-mono">
                  <Lock className="w-3 h-3 text-zinc-500 shrink-0" />
                  <span className="truncate">Sandbox: {tool.permissionsRequired.join(', ')}</span>
                </div>

                {tool.authDetail && (
                  <div className="text-[10px] font-mono text-zinc-400 truncate">
                    Auth: <span className="text-zinc-300">{tool.authDetail}</span>
                  </div>
                )}
              </div>

              {needsAuth && (
                <AiSignInPanel toolId={tool.id} toolName={tool.name} onChanged={refreshCliTools} />
              )}
              {usesPcSignIn && !isAuthenticated && (
                <details className="text-[11px] text-zinc-400">
                  <summary className="cursor-pointer select-none">Not signed in on the PC yet?</summary>
                  <div className="pt-2">
                    <AiSignInPanel toolId={tool.id} toolName={tool.name} onChanged={refreshCliTools} />
                  </div>
                </details>
              )}

              {/* Action Buttons */}
              <div className="pt-2 border-t border-[#22252e] flex items-center justify-between gap-2">
                <span
                  className="text-[11px] font-mono text-zinc-500 truncate min-w-0"
                  title={tool.executablePath || tool.installScope}
                >
                  {tool.executablePath ? (
                    <>
                      Binary: <span className="text-zinc-300">{tool.executablePath}</span>
                    </>
                  ) : (
                    <>
                      Target: <span className="text-zinc-300">{tool.installScope}</span>
                    </>
                  )}
                </span>

                <div className="flex items-center gap-2 shrink-0">
                  {isInstalled ? (
                    <button
                      type="button"
                      onClick={() => handleLaunch(tool)}
                      className="px-3 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Play className="w-3 h-3" /> Launch in Terminal
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedToolForAuth(tool);
                        setUserConfirmedTrust(false);
                      }}
                      className="px-3 py-1 bg-[#1c1f26] hover:bg-[#232731] text-zinc-200 border border-[#2b303b] rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Download className="w-3 h-3" /> Install on PC
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Authorization Modal */}
      {selectedToolForAuth && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-[#181a21] border border-[#2b303b] rounded-lg max-w-lg w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-[#1c1f26] border border-[#2b303b] rounded-md">
                  <ShieldAlert className="w-5 h-5 text-zinc-300" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-white">Security Authorization</h3>
                  <p className="text-xs text-zinc-400">
                    Authorize installation of {selectedToolForAuth.name} on Windows PC
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedToolForAuth(null)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <div className="p-3 bg-[#111318] border border-[#252831] rounded-md space-y-1">
                <div className="text-zinc-500 text-[10px] font-mono uppercase">
                  Execution Command
                </div>
                <div className="font-mono text-zinc-100 text-xs bg-[#16181e] p-2 rounded border border-[#242732] select-all">
                  {selectedToolForAuth.installCommand}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-zinc-300">
                <div className="p-2 bg-[#111318] rounded border border-[#252831]">
                  <span className="text-zinc-500 block text-[10px]">Vendor</span>
                  <span className="text-white">{selectedToolForAuth.vendor}</span>
                </div>
                <div className="p-2 bg-[#111318] rounded border border-[#252831]">
                  <span className="text-zinc-500 block text-[10px]">Version</span>
                  <span className="text-zinc-200">{selectedToolForAuth.version}</span>
                </div>
              </div>
            </div>

            <label className="flex items-center gap-2 cursor-pointer text-xs text-zinc-300 font-sans">
              <input
                type="checkbox"
                checked={userConfirmedTrust}
                onChange={(e) => setUserConfirmedTrust(e.target.checked)}
                className="w-4 h-4 rounded border-zinc-700 text-blue-600 focus:ring-0 cursor-pointer"
              />
              <span>I confirm authorization of this native CLI installation</span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#242732]">
              <button
                type="button"
                onClick={() => setSelectedToolForAuth(null)}
                className="px-3 py-1.5 text-xs text-zinc-400 hover:text-white rounded cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!userConfirmedTrust || isInstalling}
                onClick={handleAuthorizeInstall}
                className={`px-4 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                  userConfirmedTrust && !isInstalling
                    ? 'bg-blue-600 text-white hover:bg-blue-500'
                    : 'bg-[#22252e] text-zinc-600 cursor-not-allowed'
                }`}
              >
                {isInstalling ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Installing...
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" /> Authorize & Install
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
