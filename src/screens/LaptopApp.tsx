import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  RefreshCw,
  Smartphone,
  Play,
  Square,
  Server,
  Wifi,
  Monitor,
  Link2,
  KeyRound,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import { apiRequest } from '../services/apiClient';
import { HostDashboardResponse } from '../services/contracts';
import { QrCodeView } from '../components/QrCodeView';
import { formatPairingCode } from '../utils/pairingLink';

const POLL_MS = 2000;

function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function CopyButton({ text, label, testId }: { text: string; label: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={!text}
      onClick={() => {
        navigator.clipboard?.writeText(text).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#2e3442] bg-[#1e222b] hover:bg-[#292f3b] text-[11px] text-zinc-300 hover:text-white cursor-pointer disabled:opacity-40"
      title={`Copy ${label}`}
    >
      {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/**
 * The Windows host window. Everything needed to connect a phone is on this one screen:
 * PC name, LAN address and port, pairing code, a scannable QR code, the host server state
 * and the real phone connection state (driven by phone heartbeats, never assumed).
 */
export function LaptopApp() {
  const [dash, setDash] = useState<HostDashboardResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [busy, setBusy] = useState<'regen' | 'server' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<HostDashboardResponse>('/api/v1/host/dashboard', {
        skipAuth: true,
        timeoutMs: 4000,
        retries: 0,
      });
      setDash(res);
      setSecondsLeft(res.expiresInSeconds);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    load();
    const poll = setInterval(load, POLL_MS);
    const tick = setInterval(() => {
      setNow(Date.now());
      setSecondsLeft((s) => Math.max(0, s - 1));
    }, 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  // When the code runs out, fetch right away: the host issues a new one.
  useEffect(() => {
    if (dash && dash.serverStatus === 'running' && secondsLeft === 0) load();
  }, [secondsLeft, dash, load]);

  const regenerate = async () => {
    setBusy('regen');
    setActionError(null);
    try {
      await apiRequest('/api/v1/pairing/generate', { method: 'POST', skipAuth: true, retries: 0 });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const toggleServer = async () => {
    if (!dash) return;
    setBusy('server');
    setActionError(null);
    try {
      await apiRequest('/api/v1/host/daemon/control', {
        method: 'POST',
        skipAuth: true,
        retries: 0,
        body: { status: dash.serverStatus === 'running' ? 'stop' : 'start' },
      });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const disconnectPhone = async (id: string) => {
    try {
      await apiRequest(`/api/v1/host/phones/${encodeURIComponent(id)}/disconnect`, {
        method: 'POST',
        skipAuth: true,
        retries: 0,
      });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const hostReachable = Boolean(dash) && !loadError;
  const running = hostReachable && dash!.serverStatus === 'running';
  const phone = dash?.phoneConnection;
  const phoneState = running && phone ? phone.state : 'disconnected';
  const displayCode = dash?.pairingKey ? formatPairingCode(dash.pairingKey) : '';

  return (
    <div className="flex-1 flex flex-col h-full bg-[#14161c] text-zinc-100 select-text overflow-hidden font-sans">
      {/* Header: branding only. The window's own title bar has the minimize/maximize/close buttons. */}
      <header className="px-5 py-3 bg-[#111318] border-b border-[#252830] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <img src="./icon.jpeg" alt="Lazy Terminal" className="w-9 h-9 rounded-lg object-cover border border-[#2b313d]" />
          <div>
            <div className="text-sm font-bold tracking-tight text-white">Lazy Terminal</div>
            <div className="text-[11px] text-zinc-500">PC host · {dash?.hostName || '...'}</div>
          </div>
        </div>
        <div
          data-testid="host-server-status"
          className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-[11px] font-medium border ${
            running
              ? 'bg-emerald-950/40 border-emerald-800/50 text-emerald-300'
              : 'bg-rose-950/40 border-rose-800/50 text-rose-300'
          }`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${running ? 'bg-emerald-400' : 'bg-rose-400'}`} />
          {!hostReachable ? 'Host server not responding' : running ? 'Host server running' : 'Host server stopped'}
        </div>
      </header>

      <main className="flex-1 overflow-y-auto p-5 md:p-6">
        <div className="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-[auto_1fr] gap-5">
          {/* QR pairing */}
          <section className="bg-[#1a1d24] border border-[#282d38] rounded-xl p-5 flex flex-col items-center gap-4">
            <h2 className="text-sm font-semibold text-white self-start flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-blue-400" /> Connect your phone
            </h2>
            <div data-testid="pairing-qr" className="flex items-center justify-center" style={{ minHeight: 276 }}>
              {running && dash?.qrPayload ? (
                <QrCodeView
                  value={dash.qrPayload}
                  size={260}
                  fgColor="#0b0d12"
                  bgColor="#ffffff"
                  includeIcon={false}
                  margin={3}
                  ariaLabel="Pairing QR code"
                />
              ) : (
                <div className="w-[276px] h-[276px] rounded-xl border border-dashed border-[#30364a] flex items-center justify-center text-xs text-zinc-500 text-center px-6">
                  {hostReachable ? 'Start the host server to show a pairing QR code.' : 'Waiting for the host server...'}
                </div>
              )}
            </div>
            <ol className="text-xs text-zinc-400 space-y-1 self-stretch list-decimal list-inside">
              <li>Put your phone on the same Wi-Fi as this PC.</li>
              <li>
                <span className="text-zinc-200 font-medium">Android:</span> install Lazy Terminal from{' '}
                <a href="https://ashish-dasiga.github.io/LazyTerminal/" target="_blank" rel="noreferrer" className="text-blue-400 underline">the download page</a>, open it and tap{' '}
                <span className="text-zinc-200 font-medium">Scan QR Code</span>.
              </li>
              <li data-testid="iphone-pair-hint">
                <span className="text-zinc-200 font-medium">iPhone:</span> point the Camera app at this code. No app
                to install.
              </li>
            </ol>
            <p className="text-[11px] text-zinc-500 self-stretch">
              Only needed once: the phone stays paired. If Windows asks about the firewall, allow Lazy Terminal on private
              networks so the phone can reach this PC.
            </p>
            {running && (
              <div className="self-stretch flex items-center justify-between text-[11px] text-zinc-500">
                <span data-testid="code-expiry">
                  New code in {formatCountdown(secondsLeft)} · changes after each pairing
                </span>
                <button
                  type="button"
                  onClick={regenerate}
                  disabled={busy === 'regen'}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#2e3442] bg-[#1e222b] hover:bg-[#292f3b] text-zinc-300 hover:text-white cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${busy === 'regen' ? 'animate-spin' : ''}`} /> New code
                </button>
              </div>
            )}
          </section>

          <div className="flex flex-col gap-5 min-w-0">
            {/* Phone connection state */}
            <section
              data-testid="phone-connection"
              data-state={phoneState}
              className={`rounded-xl p-4 border ${
                phoneState === 'connected'
                  ? 'bg-emerald-950/25 border-emerald-800/50'
                  : phoneState === 'connecting'
                  ? 'bg-amber-950/20 border-amber-800/50'
                  : 'bg-[#1a1d24] border-[#282d38]'
              }`}
            >
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">Phone</div>
              {phoneState === 'connected' && phone ? (
                <div className="space-y-2">
                  {phone.phones.map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-emerald-200 truncate">Connected · {p.label}</div>
                          <div className="text-[11px] text-zinc-400">
                            Paired at {formatClock(p.connectedAt)} · last heard {Math.max(0, Math.round((now - p.lastSeenAt) / 1000))}s ago
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => disconnectPhone(p.id)}
                        className="shrink-0 px-2.5 py-1 rounded-md border border-[#2e3442] bg-[#1a1d24] hover:bg-[#252833] text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                      >
                        Disconnect
                      </button>
                    </div>
                  ))}
                </div>
              ) : phoneState === 'connecting' ? (
                <div className="flex items-center gap-2.5">
                  <Loader2 className="w-4 h-4 text-amber-300 animate-spin" />
                  <div>
                    <div className="text-sm font-semibold text-amber-200">Connecting{phone?.connectingLabel ? ` · ${phone.connectingLabel}` : ''}</div>
                    <div className="text-[11px] text-zinc-400">A phone reached this PC and is checking the pairing code.</div>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-zinc-500 shrink-0" />
                  <div>
                    <div className="text-sm font-semibold text-zinc-200">Disconnected</div>
                    <div className="text-[11px] text-zinc-500">
                      {running ? 'No phone is connected. Scan the QR code to connect.' : 'The host server is stopped, so no phone can connect.'}
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Connection details */}
            <section className="bg-[#1a1d24] border border-[#282d38] rounded-xl p-4 space-y-3">
              <h2 className="text-xs font-semibold text-zinc-200">Connection details</h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 text-xs items-center">
                <dt className="text-zinc-500 flex items-center gap-1.5"><Monitor className="w-3.5 h-3.5" /> PC name</dt>
                <dd data-testid="host-name" className="font-mono text-zinc-200 truncate">{dash?.hostName || '...'}</dd>

                <dt className="text-zinc-500 flex items-center gap-1.5"><Wifi className="w-3.5 h-3.5" /> Local IP</dt>
                <dd data-testid="host-ip" className="font-mono text-zinc-200">{dash?.primaryIp || '...'}</dd>

                <dt className="text-zinc-500 flex items-center gap-1.5"><Link2 className="w-3.5 h-3.5" /> Address</dt>
                <dd className="flex items-center gap-2 min-w-0">
                  <span data-testid="connection-url" className="font-mono text-zinc-100 truncate">{dash?.connectionUrl || '...'}</span>
                  <CopyButton text={dash?.connectionUrl || ''} label="address" testId="copy-url" />
                </dd>

                <dt className="text-zinc-500 flex items-center gap-1.5"><KeyRound className="w-3.5 h-3.5" /> Pairing code</dt>
                <dd className="flex items-center gap-2">
                  <span data-testid="pairing-code" className="font-mono text-2xl font-bold tracking-widest text-white">
                    {running ? displayCode || '---' : '---'}
                  </span>
                  <CopyButton text={running ? displayCode : ''} label="pairing code" testId="copy-code" />
                </dd>
              </dl>
              {dash && dash.addresses.length > 1 && (
                <details className="text-[11px] text-zinc-500">
                  <summary className="cursor-pointer hover:text-zinc-300">
                    Phone can't connect? This PC has {dash.addresses.length} network addresses
                  </summary>
                  <ul className="mt-1.5 space-y-0.5 font-mono">
                    {dash.addresses.map((a) => (
                      <li key={a.address}>
                        {a.url} <span className="text-zinc-600">({a.interfaceName})</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1">The QR code uses the first one. Type another into the phone if your Wi-Fi uses it.</p>
                </details>
              )}
            </section>

            {/* Host server */}
            <section className="bg-[#1a1d24] border border-[#282d38] rounded-xl p-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <Server className="w-4 h-4 text-zinc-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-200">
                    Host server {running ? 'running' : hostReachable ? 'stopped' : 'not responding'}
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    {running
                      ? `Listening on port ${dash!.port} (${dash!.protocol.toUpperCase()}) on your local network`
                      : hostReachable
                      ? 'Phones are disconnected and pairing is off until you start it.'
                      : loadError || 'Starting...'}
                  </div>
                </div>
              </div>
              {hostReachable && (
                <button
                  type="button"
                  onClick={toggleServer}
                  disabled={busy === 'server'}
                  className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-white cursor-pointer disabled:opacity-50 ${
                    running ? 'bg-rose-600 hover:bg-rose-500' : 'bg-emerald-600 hover:bg-emerald-500'
                  }`}
                >
                  {running ? <Square className="w-3 h-3 fill-white" /> : <Play className="w-3 h-3 fill-white" />}
                  {running ? 'Stop' : 'Start'}
                </button>
              )}
            </section>

            {actionError && (
              <div role="alert" className="text-xs text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
                {actionError}
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="px-5 py-2 border-t border-[#252830] bg-[#111318] text-[11px] text-zinc-500 flex items-center gap-2 shrink-0">
        <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
        Local Wi-Fi only. No cloud relay. Pairing codes expire and work once.
      </footer>
    </div>
  );
}

export default LaptopApp;
