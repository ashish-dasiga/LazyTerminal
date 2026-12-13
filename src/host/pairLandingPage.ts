import { isLocalNetworkHost } from '../utils/pairingLink';
import { buildPairingAppLink } from './pairingManager';

/** Android package of the Lazy Terminal phone app (scripts/build_android_apk.cjs). */
export const ANDROID_PACKAGE = 'com.lazyterm.app';
/** Where a phone without the app is sent to download it. */
export const APP_DOWNLOAD_URL = 'https://ashish-dasiga.github.io/LazyTerminal/';

export interface PairLandingInput {
  /** Host header the phone used to reach this PC (it is reachable at that address). */
  requestHost: string | undefined;
  /** The PC's best LAN address, used when the Host header is not a LAN address. */
  fallbackIp: string;
  port: number;
  query: Record<string, unknown>;
  hostName: string;
}

export interface PairLanding {
  appLink: string;
  intentLink: string;
  /** The phone web app on this PC, pairing itself on open (iPhone: no app to install). */
  webAppLink: string;
  code: string;
  address: string;
  pcName: string;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/**
 * What the PC's QR code opens when scanned with any camera app: a page on the PC that hands
 * the address and code over to the phone app. The code comes only from the QR link itself;
 * this page never shows or checks the PC's current code (no way to guess codes here).
 */
export function resolvePairLanding(input: PairLandingInput): PairLanding | null {
  const rawCode = String(input.query.code ?? '').replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(rawCode)) return null;

  let ip = input.fallbackIp;
  try {
    const reached = new URL(`http://${input.requestHost || ''}`).hostname;
    if (reached && isLocalNetworkHost(reached)) ip = reached;
  } catch {
    // keep the PC's own LAN address
  }
  const queryName = String(input.query.name ?? '').replace(/[^\w .\-]/g, '').slice(0, 40);
  const pcName = queryName || input.hostName.replace(/[^\w .\-]/g, '').slice(0, 40) || 'your PC';
  const opts = { ip, port: input.port, pairingKey: rawCode, hostName: pcName };
  const appLink = buildPairingAppLink(opts);
  const query = appLink.slice(appLink.indexOf('?'));
  // Android Chrome / Samsung Internet open the installed app from an intent: link and fall
  // back to the download page when the app is not installed.
  const intentLink =
    `intent://pair${query}#Intent;scheme=lazyterminal;package=${ANDROID_PACKAGE};` +
    `S.browser_fallback_url=${encodeURIComponent(APP_DOWNLOAD_URL)};end`;
  const address = `http://${ip}:${input.port}`;
  const webAppLink = `${address}/phone/?source=pwa&pair=${encodeURIComponent(appLink)}`;
  return { appLink, intentLink, webAppLink, code: rawCode, address, pcName };
}

export function renderPairLandingPage(landing: PairLanding | null): string {
  const head = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Connect to Lazy Terminal</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0c0e14;color:#e4e4e7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:360px;padding:28px 22px;text-align:center}
h1{font-size:20px;margin:0 0 8px}
p{font-size:14px;line-height:1.5;color:#a1a1aa;margin:8px 0}
a.btn{display:block;margin:22px 0 14px;padding:14px;border-radius:12px;background:#2563eb;color:#fff;font-weight:600;text-decoration:none;font-size:16px}
.box{margin-top:18px;padding:12px;border-radius:12px;background:#151821;border:1px solid #262a36;font-size:13px;text-align:left}
.box b{color:#fff;font-family:ui-monospace,Consolas,monospace}
a{color:#60a5fa}
</style></head><body><main>`;
  if (!landing) {
    return `${head}<h1>Lazy Terminal PC</h1>
<p>Scan the QR code shown in the Lazy Terminal window on your PC with your phone.</p>
<p><a href="${APP_DOWNLOAD_URL}">Get the phone app</a></p></main></body></html>`;
  }
  const code = `${landing.code.slice(0, 3)}-${landing.code.slice(3)}`;
  return `${head}<h1>Connecting to ${escapeHtml(landing.pcName)}</h1>
<p id="lt-status">Opening the Lazy Terminal app...</p>
<a class="btn" id="lt-open" data-testid="open-app" href="${escapeHtml(landing.intentLink)}" data-app-link="${escapeHtml(landing.appLink)}" data-web-app-link="${escapeHtml(landing.webAppLink)}">Open Lazy Terminal</a>
<p id="lt-get-app">Don't have the app yet? <a href="${APP_DOWNLOAD_URL}">Download it</a>, open it, and scan this QR code again.</p>
<p id="lt-ios" hidden>On iPhone there's nothing to install: Lazy Terminal opens right here in Safari.</p>
<div class="box">Or type these in the app:<br>PC address: <b data-testid="pair-address">${escapeHtml(landing.address)}</b><br>Pairing code: <b data-testid="pair-code">${code}</b></div>
<script>
(function(){
  var a=document.getElementById('lt-open');
  var ua=navigator.userAgent;
  var android=/Android/i.test(ua);
  // iPhone, iPad (iPadOS says Macintosh but has touch): no app needed, open the web app.
  var ios=/iPhone|iPad|iPod/i.test(ua)||(/Macintosh/i.test(ua)&&navigator.maxTouchPoints>1);
  if(ios){
    a.href=a.getAttribute('data-web-app-link');
    document.getElementById('lt-get-app').hidden=true;
    document.getElementById('lt-ios').hidden=false;
  } else if(!android){a.href=a.getAttribute('data-app-link');}
  if(android||ios){setTimeout(function(){window.location.replace(a.href);},60);}
  setTimeout(function(){document.getElementById('lt-status').textContent='If the app did not open, tap the button below.';},1800);
})();
</script></main></body></html>`;
}
