import { test, expect } from '@playwright/test';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { AddressInfo } from 'net';
import { startHostCompanionServer, RunningHostServer } from '../src/host/companionServer';

/**
 * iPhone support without the App Store: the installed PC app (pcOnly) serves the phone web app
 * at /phone/. An iPhone scans the PC's QR code with its Camera app, Safari opens the /pair page,
 * which sends it to /phone/ and pairs, and the page can be added to the Home Screen.
 *
 * The "iPhone" is Chromium with an iPhone user agent and screen. It reaches the PC at a Wi-Fi
 * address (192.168.50.10) through a small proxy, so the page is a plain-http LAN page like on a
 * real iPhone: no in-page camera, Camera app pairing instead.
 */
const LAN_IP = '192.168.50.10';
const SHOTS = path.resolve(process.cwd(), 'test-results', 'e2e-screens');
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

test.describe.serial('iPhone web app served by the PC', () => {
  let host: RunningHostServer;
  let proxy: http.Server;
  let proxyPort = 0;
  let lanUrl = '';
  let tempRoot = '';
  const prevHostIp = process.env.LAZY_TERMINAL_HOST_IP;

  test.beforeAll(async () => {
    fs.mkdirSync(SHOTS, { recursive: true });
    expect(fs.existsSync(path.resolve('dist', 'index.html')), 'run `npm run build` first').toBe(true);
    process.env.LAZY_TERMINAL_HOST_IP = LAN_IP;
    tempRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lt-iphone-'));
    host = await startHostCompanionServer(
      { hostBind: '127.0.0.1', hostPort: 0, defaultWorkspaceRoot: tempRoot, allowedRoots: [tempRoot] },
      { silentLogger: true, pcOnly: true },
    );
    lanUrl = `http://${LAN_IP}:${host.port}`;
    // Forwards the phone's requests for the Wi-Fi address to the host on this machine.
    proxy = http.createServer((req, res) => {
      const target = new URL(req.url || '/');
      const upstream = http.request(
        { host: '127.0.0.1', port: host.port, method: req.method, path: target.pathname + target.search, headers: req.headers },
        (up) => {
          res.writeHead(up.statusCode || 502, up.headers);
          up.pipe(res);
        },
      );
      upstream.on('error', () => res.destroy());
      req.pipe(upstream);
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', () => r()));
    proxyPort = (proxy.address() as AddressInfo).port;
  });

  test.afterAll(async () => {
    await new Promise((r) => proxy?.close(r));
    await host?.close();
    if (prevHostIp === undefined) delete process.env.LAZY_TERMINAL_HOST_IP;
    else process.env.LAZY_TERMINAL_HOST_IP = prevHostIp;
    // Windows may hold the folder for a moment after the PC's shell in it exits.
    if (tempRoot) {
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      } catch {
        /* temp folder; the OS cleans it up */
      }
    }
  });

  test('installed PC app serves /phone/ as a Home Screen web app; the PC window stays PC-only', async ({ request }) => {
    const page = await request.get(`http://127.0.0.1:${host.port}/phone/`);
    expect(page.status()).toBe(200);
    const html = await page.text();
    expect(html).toContain('apple-mobile-web-app-capable');
    expect(html).toContain('apple-mobile-web-app-title');
    expect(html).toContain('href="./manifest.webmanifest"');
    expect(html).not.toContain('manifest.json');

    const manifest = await (await request.get(`http://127.0.0.1:${host.port}/phone/manifest.webmanifest`)).json();
    expect(manifest.start_url).toBe('./?source=pwa');
    expect(manifest.display).toBe('standalone');

    // Without the trailing slash the relative assets would break: redirect, keeping the query.
    const bare = await request.get(`http://127.0.0.1:${host.port}/phone?source=pwa`, { maxRedirects: 0 });
    expect(bare.status()).toBe(302);
    expect(bare.headers()['location']).toBe('/phone/?source=pwa');

    const asset = html.match(/src="\.\/(assets\/[^"]+\.js)"/)?.[1];
    expect(asset).toBeTruthy();
    expect((await request.get(`http://127.0.0.1:${host.port}/phone/${asset}`)).status()).toBe(200);
  });

  test('other devices still get no PC window from the installed app', async () => {
    // Requests through the test proxy come from loopback; check the pcOnly rule from a real LAN source.
    const lanSource = Object.values(os.networkInterfaces())
      .flat()
      .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
    test.skip(!lanSource, 'no non-loopback network address on this machine');
    const lanHost = await startHostCompanionServer(
      { hostBind: '0.0.0.0', hostPort: 0, defaultWorkspaceRoot: tempRoot, allowedRoots: [tempRoot] },
      { silentLogger: true, pcOnly: true },
    );
    try {
      const root = await fetch(`http://${lanSource}:${lanHost.port}/`);
      expect(root.status).toBe(404);
      expect(await root.text()).toContain('/phone/');
      const phone = await fetch(`http://${lanSource}:${lanHost.port}/phone/`);
      expect(phone.status).toBe(200);
      expect(await phone.text()).toContain('apple-mobile-web-app-capable');
    } finally {
      await lanHost.close();
    }
  });

  test('iPhone: Camera app scan opens Safari, pairs by itself, and suggests Add to Home Screen', async ({ browser }) => {
    const pcContext = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const pc = await pcContext.newPage();
    await pc.goto(`http://127.0.0.1:${host.port}/?view=laptop`);
    await expect(pc.getByTestId('iphone-pair-hint')).toContainText('iPhone');
    const qr = pc.getByTestId('pairing-qr').locator('svg');
    await expect(qr).toBeVisible();
    const payload = (await qr.getAttribute('data-qr-value')) || '';
    expect(payload).toContain(`${LAN_IP}:${host.port}/pair?`);
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'disconnected');

    const iphone = await browser.newContext({
      proxy: { server: `http://127.0.0.1:${proxyPort}` },
      userAgent: IPHONE_UA,
      viewport: { width: 393, height: 852 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    const phone = await iphone.newPage();
    // What the iPhone Camera app opens when it reads the QR code.
    await phone.goto(payload);
    await phone.waitForURL(/\/phone\//, { timeout: 15_000 });
    // The used code is removed from the address, so a Home Screen icon never saves it.
    expect(phone.url()).not.toContain('pair=');
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'connected', { timeout: 15_000 });
    await expect(phone.getByTestId('add-to-home-screen')).toBeVisible();
    await phone.screenshot({ path: path.join(SHOTS, '20-iphone-connected.png') });

    // Dismissed for good.
    await phone.getByTestId('add-to-home-screen').getByRole('button', { name: 'Dismiss' }).click();
    await phone.reload();
    await expect(phone.getByTestId('add-to-home-screen')).toHaveCount(0);
    await iphone.close();
    await pcContext.close();
  });

  test('iPhone Home Screen app: no in-page camera on plain http, so it points to the Camera app; code entry pairs', async ({ browser }) => {
    const iphone = await browser.newContext({
      proxy: { server: `http://127.0.0.1:${proxyPort}` },
      userAgent: IPHONE_UA,
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
    });
    await iphone.addInitScript(() => {
      // Opened from the Home Screen icon.
      Object.defineProperty(navigator, 'standalone', { get: () => true });
    });
    const phone = await iphone.newPage();
    await phone.goto(`${lanUrl}/phone/?source=pwa`);
    await expect(phone.getByRole('heading', { name: 'Connect to Windows PC' })).toBeVisible();
    await expect(phone.getByTestId('camera-app-hint')).toBeVisible();
    await expect(phone.getByTestId('scan-qr-button')).toHaveCount(0);
    await expect(phone.getByTestId('add-to-home-screen')).toHaveCount(0);
    // The address is this PC already.
    await expect(phone.getByLabel('Host PC Address')).toHaveValue(lanUrl);
    await phone.screenshot({ path: path.join(SHOTS, '21-iphone-home-screen-app.png') });

    const code = host.companion.pairing.getCurrentKeyEnvelope().pairingKey;
    await phone.getByLabel('Pairing Code').fill(code);
    await phone.getByRole('button', { name: 'Connect to PC' }).click();
    await expect(phone.getByTestId('camera-app-hint')).toHaveCount(0, { timeout: 15_000 });
    await expect(phone.getByLabel('Pairing Code')).toHaveCount(0);
    await iphone.close();
  });
});
