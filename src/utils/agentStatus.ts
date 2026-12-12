import { AiCliTool } from '../types/relay';

export type AgentStatusKind = 'ready' | 'auth_required' | 'unverified' | 'not_installed' | 'launch_failed';

/**
 * One honest status per AI agent, from what the PC actually found:
 * installed and signed in / sign-in needed / sign-in not checkable / not installed / failed to start.
 */
export function describeAgentStatus(tool?: AiCliTool): { kind: AgentStatusKind; label: string; badgeClass: string } {
  if (!tool || (!tool.executablePath && tool.status === 'unavailable')) {
    return { kind: 'not_installed', label: 'Not installed', badgeClass: 'bg-zinc-800/80 text-zinc-400 border border-zinc-700/50' };
  }
  if (tool.launchFailed) {
    return { kind: 'launch_failed', label: 'Launch failed', badgeClass: 'bg-rose-950/50 text-rose-300 border border-rose-800/40' };
  }
  if (tool.authStatus === 'authenticated') {
    return { kind: 'ready', label: 'Signed in on PC', badgeClass: 'bg-emerald-950/40 text-emerald-300 border border-emerald-800/40' };
  }
  if (tool.authStatus === 'unauthenticated') {
    return { kind: 'auth_required', label: 'Sign-in needed', badgeClass: 'bg-amber-950/60 text-amber-300 border border-amber-800/40' };
  }
  return { kind: 'unverified', label: 'Ready', badgeClass: 'bg-zinc-800 text-zinc-300' };
}
