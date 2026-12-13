import os from 'os';
import net from 'net';
import type { Request, Response, NextFunction } from 'express';

const isLoopbackName = (h: string) =>
  h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h) || h === '::ffff:127.0.0.1';

const ownAddresses = () =>
  new Set(
    Object.values(os.networkInterfaces())
      .flat()
      .map((i) => i?.address.toLowerCase())
      .filter(Boolean) as string[],
  );

/** Web pages allowed to call the PC: the app itself (Android WebView, iOS, Electron, dev server) and pages on this PC. */
export function isTrustedOrigin(origin: string): boolean {
  if (origin === 'capacitor://localhost' || origin === 'ionic://localhost') return true;
  let host: string;
  try {
    host = new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return false;
  }
  return isLoopbackName(host) || ownAddresses().has(host);
}

/** Host header must name this PC (an IP, localhost or its own name): blocks DNS-rebinding pages. */
export function isTrustedHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const host = hostHeader.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  const me = os.hostname().toLowerCase();
  return net.isIP(host) !== 0 || isLoopbackName(host) || host === me || host === `${me}.local` || host === `${me}.lan`;
}

/** CORS for the app only: other websites (even in a browser on this PC) can't read the pairing code or call the API. */
export function localCors(req: Request, res: Response, next: NextFunction) {
  if (!isTrustedHostHeader(req.headers.host)) {
    res.status(403).json({ error: { code: 'HOST_NOT_ALLOWED', message: 'Unknown Host header.', retryable: false } });
    return;
  }
  const origin = req.headers.origin;
  if (origin) {
    // Same-origin pages (e.g. the emulator's 10.0.2.2 or a .local name) are fine: the Host check above already passed.
    if (!isTrustedOrigin(origin) && origin !== `http://${req.headers.host}`) {
      res.status(403).json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This website may not use Lazy Terminal.', retryable: false } });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Session-Token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}
