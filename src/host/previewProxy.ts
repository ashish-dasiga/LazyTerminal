/**
 * Preview proxy: lets the phone open a web app that runs on the PC.
 *
 * Dev servers (Vite, Next, CRA, `python -m http.server --bind 127.0.0.1`...) usually listen on
 * localhost only, and Vite rejects requests whose Host header isn't localhost. Asking people to
 * expose them on the LAN also brings up a Windows Firewall prompt for node.exe / python.exe.
 * Instead, the PC app (which is already allowed through the firewall) opens one proxy port per
 * previewed server and forwards HTTP and WebSocket (hot reload) traffic to localhost, with the
 * Host header rewritten so dev servers accept it.
 *
 * Only addresses that a paired phone has used recently (and the PC itself) may connect.
 */
import http from 'http';
import net from 'net';
import { isTrustedHostHeader } from './originGuard';

const ALLOW_WINDOW_MS = 12 * 60 * 60 * 1000;
const FIRST_PROXY_PORT = Number(process.env.LAZY_TERMINAL_PREVIEW_PROXY_PORT || 9873);
const LAST_PROXY_PORT = FIRST_PROXY_PORT + 40;

function normalizeAddress(addr: string | undefined): string {
  return (addr || '').replace(/^::ffff:/, '');
}

function isLoopback(addr: string): boolean {
  return addr === '127.0.0.1' || addr === '::1' || addr.startsWith('127.');
}

interface ProxyEntry {
  targetPort: number;
  proxyPort: number;
  server: http.Server;
  targetHost: string;
}

/** Which loopback address a local server answers on (Windows Vite often binds only ::1). */
export function probeLocalPort(port: number, timeoutMs = 400): Promise<string | null> {
  const tryHost = (host: string) =>
    new Promise<boolean>((resolve) => {
      const sock = net.connect({ host, port });
      const done = (ok: boolean) => {
        sock.destroy();
        resolve(ok);
      };
      sock.setTimeout(timeoutMs, () => done(false));
      sock.once('connect', () => done(true));
      sock.once('error', () => done(false));
    });
  return tryHost('127.0.0.1').then((ok) => (ok ? '127.0.0.1' : tryHost('::1').then((ok6) => (ok6 ? '::1' : null))));
}

class PreviewProxyManager {
  private allowed = new Map<string, number>();
  private proxies = new Map<number, ProxyEntry>();
  private bindHost = '0.0.0.0';

  configure(bindHost: string): void {
    this.bindHost = bindHost || '0.0.0.0';
  }

  /** A paired phone made an authenticated request from this address. */
  allowAddress(addr: string | undefined): void {
    const clean = normalizeAddress(addr);
    if (clean) this.allowed.set(clean, Date.now());
  }

  revokeAll(): void {
    this.allowed.clear();
  }

  isAllowed(addr: string | undefined): boolean {
    const clean = normalizeAddress(addr);
    if (isLoopback(clean)) return true;
    const seen = this.allowed.get(clean);
    return seen !== undefined && Date.now() - seen <= ALLOW_WINDOW_MS;
  }

  getProxyPort(targetPort: number): number | null {
    return this.proxies.get(targetPort)?.proxyPort ?? null;
  }

  /** Start (or reuse) the proxy for a local port and return the proxy's port. */
  async ensureProxy(targetPort: number): Promise<number> {
    const existing = this.proxies.get(targetPort);
    if (existing) return existing.proxyPort;
    const targetHost = (await probeLocalPort(targetPort)) || '127.0.0.1';

    const server = http.createServer((req, res) => {
      if (!this.isAllowed(req.socket.remoteAddress) || !isTrustedHostHeader(req.headers.host)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Lazy Terminal preview: pair this device with the PC first.');
        return;
      }
      const entry = this.proxies.get(targetPort);
      const headers = { ...req.headers, host: `localhost:${targetPort}` };
      if (headers.origin) headers.origin = `http://localhost:${targetPort}`;
      if (headers.referer) {
        headers.referer = String(headers.referer).replace(/^https?:\/\/[^/]+/, `http://localhost:${targetPort}`);
      }
      const upstream = http.request(
        { host: entry?.targetHost || targetHost, port: targetPort, method: req.method, path: req.url, headers },
        (up) => {
          const outHeaders = { ...up.headers };
          // Redirects to localhost would leave the phone; keep them on the proxy.
          if (typeof outHeaders.location === 'string') {
            outHeaders.location = outHeaders.location.replace(
              /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?/i,
              '',
            ) || '/';
          }
          res.writeHead(up.statusCode || 502, outHeaders);
          up.pipe(res);
        },
      );
      upstream.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
        }
        res.end(
          `<body style="font-family:system-ui;background:#111318;color:#ddd;padding:24px">` +
            `<h3>Nothing is answering on port ${targetPort} on the PC</h3>` +
            `<p>Start the app (for example <code>npm run dev</code>) and reload. (${String(err.message).replace(/[<>&]/g, '')})</p></body>`,
        );
      });
      req.pipe(upstream);
    });

    // WebSockets (Vite/Next hot reload): forward the upgrade request and splice the sockets.
    server.on('upgrade', (req, socket, head) => {
      if (!this.isAllowed(req.socket.remoteAddress) || !isTrustedHostHeader(req.headers.host)) {
        socket.destroy();
        return;
      }
      const entry = this.proxies.get(targetPort);
      const upstream = net.connect({ host: entry?.targetHost || targetHost, port: targetPort }, () => {
        const headers = { ...req.headers, host: `localhost:${targetPort}` };
        if (headers.origin) headers.origin = `http://localhost:${targetPort}`;
        let head1 = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
        for (const [k, v] of Object.entries(headers)) {
          for (const val of Array.isArray(v) ? v : [v]) if (val !== undefined) head1 += `${k}: ${val}\r\n`;
        }
        upstream.write(`${head1}\r\n`);
        if (head && head.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    });

    for (let port = FIRST_PROXY_PORT; port <= LAST_PROXY_PORT; port++) {
      if ([...this.proxies.values()].some((p) => p.proxyPort === port)) continue;
      const ok = await new Promise<boolean>((resolve) => {
        server.once('error', () => resolve(false));
        server.listen(port, this.bindHost, () => resolve(true));
      });
      if (ok) {
        server.removeAllListeners('error');
        server.on('error', () => {});
        this.proxies.set(targetPort, { targetPort, proxyPort: port, server, targetHost });
        return port;
      }
    }
    throw new Error('No free port for the preview proxy on the PC.');
  }

  /** Re-check which loopback address the target answers on (after a restart it can change). */
  async refreshTarget(targetPort: number): Promise<void> {
    const entry = this.proxies.get(targetPort);
    if (!entry) return;
    const host = await probeLocalPort(targetPort);
    if (host) entry.targetHost = host;
  }

  closeProxy(targetPort: number): void {
    const entry = this.proxies.get(targetPort);
    if (!entry) return;
    this.proxies.delete(targetPort);
    entry.server.close();
  }

  closeAll(): void {
    for (const port of [...this.proxies.keys()]) this.closeProxy(port);
  }
}

export const previewProxy = new PreviewProxyManager();
