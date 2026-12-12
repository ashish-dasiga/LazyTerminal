/**
 * Reads the pairing QR code shown on the PC.
 *
 * Format (written by the host, see buildPairingQrPayload in src/host/pairingManager.ts):
 *   lazyterminal://pair?v=1&proto=http&host=192.168.1.20&port=9871&code=123456&name=MY-PC
 *
 * Also accepted: the older relay://pair?host=..&port=..&key=123-456 form, and a plain
 * http://<ip>:<port>/?code=123456 link.
 *
 * A QR code is untrusted input: only local-network addresses, a valid port and a 6-digit code
 * are accepted. Pairing still has to be approved by the PC, which checks the code.
 */

export interface PairingTarget {
  hostUrl: string;
  host: string;
  port: number;
  code: string;
  hostName?: string;
}

export type PairingParseResult =
  | { ok: true; target: PairingTarget }
  | { ok: false; error: string };

const NOT_LAZY_TERMINAL =
  "This QR code isn't a Lazy Terminal pairing code. Scan the QR code on the Lazy Terminal window on your PC.";

/** True for addresses a phone can reach on the same Wi-Fi (private ranges, emulator, .local names). */
export function isLocalNetworkHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if ([ipv4[1], ipv4[2], ipv4[3], ipv4[4]].some((p) => Number(p) > 255)) return false;
    return (
      a === 10 ||
      a === 127 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT / hotspot ranges
    );
  }
  if (h === 'localhost') return true;
  // mDNS names like my-pc.local
  return /^[a-z0-9-]{1,63}\.local$/.test(h);
}

export function parsePairingPayload(raw: string): PairingParseResult {
  const text = (raw || '').trim();
  if (!text || text.length > 512) return { ok: false, error: NOT_LAZY_TERMINAL };

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: NOT_LAZY_TERMINAL };
  }

  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  let host = '';
  let portText = '';
  let codeText = '';
  let proto = 'http';
  let hostName: string | undefined;

  if (scheme === 'lazyterminal' || scheme === 'relay') {
    // Custom schemes parse as opaque URLs in some engines, so read the query by hand.
    const route = text.replace(/^[a-z]+:\/\//i, '').split('?')[0].replace(/\/+$/, '').toLowerCase();
    if (route !== 'pair') return { ok: false, error: NOT_LAZY_TERMINAL };
    const params = new URLSearchParams(text.includes('?') ? text.slice(text.indexOf('?') + 1) : '');
    const version = params.get('v');
    if (version && version !== '1') {
      return {
        ok: false,
        error: 'This QR code comes from a newer Lazy Terminal on your PC. Update the app on your phone.',
      };
    }
    host = params.get('host') || '';
    portText = params.get('port') || '9871';
    codeText = params.get('code') || params.get('key') || '';
    proto = (params.get('proto') || 'http').toLowerCase();
    hostName = params.get('name') || undefined;
  } else if (scheme === 'http' || scheme === 'https') {
    host = url.hostname;
    portText = url.port || (scheme === 'https' ? '443' : '80');
    codeText = url.searchParams.get('code') || url.searchParams.get('key') || '';
    proto = scheme;
    hostName = url.searchParams.get('name') || undefined;
  } else {
    return { ok: false, error: NOT_LAZY_TERMINAL };
  }

  if (proto !== 'http' && proto !== 'https') {
    return { ok: false, error: NOT_LAZY_TERMINAL };
  }
  if (!host) return { ok: false, error: 'The QR code has no PC address in it.' };
  if (!isLocalNetworkHost(host)) {
    return {
      ok: false,
      error: `The QR code points to ${host}, which is not on your local network. Lazy Terminal only connects to PCs on the same Wi-Fi.`,
    };
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'The QR code has an invalid port number.' };
  }
  const code = codeText.replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(code)) {
    return { ok: false, error: 'The QR code has no valid pairing code. Refresh the code on your PC and scan again.' };
  }

  const cleanName = hostName ? hostName.replace(/[^\w .\-]/g, '').slice(0, 40) : undefined;
  return {
    ok: true,
    target: {
      hostUrl: `${proto}://${host}:${port}`,
      host,
      port,
      code,
      hostName: cleanName || undefined,
    },
  };
}

/** Formats a 6-digit code the way the PC shows it (123-456). */
export function formatPairingCode(code: string): string {
  const digits = code.replace(/\D/g, '').slice(0, 6);
  return digits.length > 3 ? `${digits.slice(0, 3)}-${digits.slice(3)}` : digits;
}

/**
 * Tells the PC that this phone is about to pair, so the PC shows "Connecting".
 * Also a quick reachability check: resolves false if the PC can't be reached.
 */
export async function announcePairing(hostUrl: string, timeoutMs = 5000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${hostUrl.replace(/\/+$/, '')}/api/v1/pairing/announce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    });
    // An older PC app without this endpoint (404) is still reachable.
    return res.ok || res.status === 404;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/*
 * Pairing links that arrive from outside the app (the phone's camera app opened a QR code, or
 * the PC's /pair page opened the app). They can arrive while the app is still starting or is
 * paired with a PC already, so they wait here until the connect screen takes them.
 */
let pendingPairLink: string | null = null;
const pairLinkListeners = new Set<() => void>();

export function queuePairLink(link: string): void {
  if (!link || link.length > 512) return;
  pendingPairLink = link;
  pairLinkListeners.forEach((listener) => listener());
}

export function takePendingPairLink(): string | null {
  const link = pendingPairLink;
  pendingPairLink = null;
  return link;
}

export function hasPendingPairLink(): boolean {
  return pendingPairLink !== null;
}

export function onPairLink(listener: () => void): () => void {
  pairLinkListeners.add(listener);
  return () => {
    pairLinkListeners.delete(listener);
  };
}

/**
 * Reads a pairing link the app was opened with (?pair=<link>), removes it from the address bar
 * so a reload doesn't pair again, and queues it. Runs before the app first renders.
 * Returns true when a valid pairing link was found.
 */
export function captureStartupPairLink(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    const link = params.get('pair');
    if (!link) return false;
    params.delete('pair');
    const rest = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
    queuePairLink(link);
    return parsePairingPayload(link).ok;
  } catch {
    // ignore a malformed address
    return false;
  }
}
