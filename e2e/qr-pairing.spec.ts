import { test, expect, Page, BrowserContext } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startHostCompanionServer, RunningHostServer } from '../src/host/companionServer';

/**
 * QR pairing and phone connection state, end to end against a real host companion:
 * the PC dashboard renders a real QR code, a phone (Playwright with a fake camera that films
 * the PC screen) scans it, pairs, and both sides show the true connection state.
 */
test.describe.serial('QR pairing and accurate connection state', () => {
  let host: RunningHostServer;
  let baseUrl = '';
  let tempRoot = '';
  const prevHostIp = process.env.LAZY_TERMINAL_HOST_IP;
  const prevTimeout = process.env.LAZY_TERMINAL_PHONE_TIMEOUT_MS;

  test.beforeAll(async () => {
    // The QR code must point at an address the test phone can reach: loopback here.
    process.env.LAZY_TERMINAL_HOST_IP = '127.0.0.1';
    tempRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lt-qr-'));
    host = await startHostCompanionServer(
      { hostBind: '127.0.0.1', hostPort: 0, defaultWorkspaceRoot: tempRoot, allowedRoots: [tempRoot] },
      { silentLogger: true },
    );
    baseUrl = `http://127.0.0.1:${host.port}`;
  });

  test.afterAll(async () => {
    await host?.close();
    if (prevHostIp === undefined) delete process.env.LAZY_TERMINAL_HOST_IP;
    else process.env.LAZY_TERMINAL_HOST_IP = prevHostIp;
    if (prevTimeout === undefined) delete process.env.LAZY_TERMINAL_PHONE_TIMEOUT_MS;
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  /** Opens the PC dashboard and returns a PNG of its QR code plus the payload it encodes. */
  async function readPcQr(pc: Page): Promise<{ png: Buffer; payload: string }> {
    await pc.goto(`${baseUrl}/?view=laptop`);
    const qr = pc.getByTestId('pairing-qr').locator('svg');
    await expect(qr).toBeVisible();
    const payload = (await qr.getAttribute('data-qr-value')) || '';
    const png = await pc.getByTestId('pairing-qr').screenshot();
    return { png, payload };
  }

  /** A phone whose camera films the given image (the PC's QR code). */
  async function phoneWithCamera(context: BrowserContext, png: Buffer): Promise<Page> {
    const phone = await context.newPage();
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
    await phone.addInitScript((src: string) => {
      localStorage.removeItem('lazy_terminal_host_url');
      localStorage.removeItem('lazy_terminal_session_token');
      const img = new Image();
      img.src = src;
      navigator.mediaDevices.getUserMedia = async () => {
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;
        const ctx = canvas.getContext('2d')!;
        const draw = () => {
          ctx.fillStyle = '#333';
          ctx.fillRect(0, 0, 640, 480);
          const side = 360;
          ctx.drawImage(img, (640 - side) / 2, (480 - side) / 2, side, side);
          requestAnimationFrame(draw);
        };
        draw();
        return canvas.captureStream(15);
      };
    }, dataUrl);
    return phone;
  }

  test('PC dashboard shows name, address with port, code and a QR code with all of them', async ({ page }) => {
    const dash = host.companion.pairing.getDashboard();
    await page.goto(`${baseUrl}/?view=laptop`);
    await expect(page.getByTestId('host-name')).toHaveText(os.hostname());
    await expect(page.getByTestId('connection-url')).toHaveText(`http://127.0.0.1:${host.port}`);
    await expect(page.getByTestId('pairing-code')).toHaveText(dash.pairingKey);
    await expect(page.getByTestId('host-server-status')).toContainText('running');
    await expect(page.getByTestId('phone-connection')).toHaveAttribute('data-state', 'disconnected');
    // No separate "connect to phone" mode, no fake window controls, no self-pairing button.
    await expect(page.getByText('Pair Local Session')).toHaveCount(0);
    await expect(page.getByText('Switch to Mobile App')).toHaveCount(0);
    await expect(page.getByText('✕')).toHaveCount(0);

    const payload = await page.getByTestId('pairing-qr').locator('svg').getAttribute('data-qr-value');
    // A plain http link to the PC, so any camera app can open it.
    const url = new URL(payload!);
    expect(url.protocol).toBe('http:');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).toBe(String(host.port));
    expect(url.pathname).toBe('/pair');
    expect(url.searchParams.get('code')).toBe(dash.pairingKey.replace('-', ''));
  });

  test('phone scans the QR code, pairs, and both sides show Connected; the used code is retired', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 860 } });
    const pc = await context.newPage();
    const { png, payload } = await readPcQr(pc);
    const usedCode = new URL(payload).searchParams.get('code')!;

    const phone = await phoneWithCamera(context, png);
    // The phone app is served from the PC here, but starts pointed at a wrong address: the
    // QR code alone must give it the right one.
    await phone.addInitScript(() => localStorage.setItem('lazy_terminal_host_url', 'http://127.0.0.1:1'));
    await phone.goto(`${baseUrl}/?view=mobile`);
    await phone.getByTestId('scan-qr-button').click();

    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 20_000 });
    expect(await phone.evaluate(() => localStorage.getItem('lazy_terminal_host_url'))).toBe(baseUrl);

    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'connected', { timeout: 10_000 });
    await expect(pc.getByTestId('phone-connection')).toContainText('Connected');
    // Single use: the PC now shows a different code.
    await expect(pc.getByTestId('pairing-code')).not.toHaveText(`${usedCode.slice(0, 3)}-${usedCode.slice(3)}`);
    const reuse = await (
      await fetch(`${baseUrl}/api/v1/tunnel/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingKey: usedCode }),
      })
    ).json();
    expect(reuse.success).toBe(false);

    // Phone closes the app: the PC shows Disconnected without waiting for a timeout.
    await phone.close({ runBeforeUnload: true });
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'disconnected', { timeout: 10_000 });
    await context.close();
  });

  test("phone's own camera app: the QR opens the PC's page, which opens the app; it fills in address and code and connects", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 860 } });
    const pc = await context.newPage();
    const { payload } = await readPcQr(pc);
    const code = new URL(payload).searchParams.get('code')!;

    // What Android's browser gets when the camera app opens the QR link: a page that opens the
    // installed app (intent link with the app's package), or the download page if it isn't installed.
    const androidUa =
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
    const html = await (await fetch(payload, { headers: { 'User-Agent': androidUa } })).text();
    const intentHref = html.match(/href="(intent:\/\/pair\?[^"]+)"/)?.[1]?.replace(/&amp;/g, '&');
    expect(intentHref).toBeTruthy();
    expect(intentHref).toContain('#Intent;scheme=lazyterminal;package=com.lazyterm.app;');
    expect(intentHref).toContain('S.browser_fallback_url=');
    // The PC shows that a phone is connecting as soon as the page opens.
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'connecting', { timeout: 10_000 });

    // The same page in the phone's browser: address and code are shown for typing too.
    const browserPage = await context.newPage();
    await browserPage.goto(payload);
    await expect(browserPage.getByTestId('pair-address')).toHaveText(baseUrl);
    await expect(browserPage.getByTestId('pair-code')).toHaveText(`${code.slice(0, 3)}-${code.slice(3)}`);
    const appLink = (await browserPage.getByTestId('open-app').getAttribute('data-app-link'))!;
    expect(appLink.startsWith('lazyterminal://pair?')).toBe(true);
    expect(intentHref!.slice('intent://pair'.length, intentHref!.indexOf('#'))).toBe(appLink.slice('lazyterminal://pair'.length));
    await browserPage.close();

    // Android opens the app with that link (the APK passes it in as ?pair=). The app starts
    // pointed at a wrong address with an old session saved: the link alone must pair it.
    const phone = await context.newPage();
    await phone.addInitScript(() => {
      if (sessionStorage.getItem('lt-test-seeded')) return;
      sessionStorage.setItem('lt-test-seeded', '1');
      localStorage.setItem('lazy_terminal_host_url', 'http://127.0.0.1:1');
      localStorage.setItem('lazy_terminal_session_token', 'stale-token-from-another-pc');
    });
    await phone.goto(`${baseUrl}/?view=mobile&source=apk&pair=${encodeURIComponent(appLink)}`);
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 20_000 });
    expect(await phone.evaluate(() => localStorage.getItem('lazy_terminal_host_url'))).toBe(baseUrl);
    expect(new URL(phone.url()).searchParams.get('pair')).toBeNull();
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'connected', { timeout: 10_000 });
    await expect(pc.getByTestId('pairing-code')).not.toHaveText(`${code.slice(0, 3)}-${code.slice(3)}`);

    // App already open and paired, then the person scans the (new) QR code again: it pairs again.
    const firstToken = await phone.evaluate(() => localStorage.getItem('lazy_terminal_session_token'));
    const next = await readPcQr(pc);
    const nextCode = new URL(next.payload).searchParams.get('code')!;
    const nextAppLink = `lazyterminal://pair?v=1&proto=http&host=127.0.0.1&port=${host.port}&code=${nextCode}`;
    await phone.evaluate((link) => (window as unknown as { __ltHandlePairUri: (l: string) => void }).__ltHandlePairUri(link), nextAppLink);
    await expect
      .poll(() => phone.evaluate(() => localStorage.getItem('lazy_terminal_session_token')), { timeout: 15_000 })
      .not.toBe(firstToken);
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 15_000 });
    await expect(pc.getByTestId('pairing-code')).not.toHaveText(`${nextCode.slice(0, 3)}-${nextCode.slice(3)}`);
    await context.close();
  });

  test('a QR code from something else is rejected without connecting', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 860 } });
    // A QR code for a public web address, not a Lazy Terminal PC.
    const QRCode = (await import('qrcode')).default;
    const png = await QRCode.toBuffer('https://example.com/?code=123456', { margin: 4, width: 300 });
    const phone = await phoneWithCamera(context, png);
    await phone.goto(`${baseUrl}/?view=mobile`);
    await phone.getByTestId('scan-qr-button').click();
    await expect(phone.getByRole('status')).toContainText('not on your local network', { timeout: 15_000 });
    await expect(phone.getByTestId('terminal-prompt-line')).toHaveCount(0);
    await context.close();
  });

  test('manual address and code still work; phone that stops sending heartbeats drops to Disconnected', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 860 } });
    const pc = await context.newPage();
    await pc.goto(`${baseUrl}/?view=laptop`);
    await expect(pc.getByTestId('pairing-code')).toHaveText(/^\d{3}-\d{3}$/);
    const code = (await pc.getByTestId('pairing-code').textContent())!.trim();

    const phone = await context.newPage();
    await phone.goto(`${baseUrl}/?view=mobile`);
    await phone.getByLabel('Host PC Address').fill(baseUrl);
    await phone.getByLabel('Pairing Code').fill(code);
    await phone.getByRole('button', { name: 'Connect to PC' }).click();
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 15_000 });
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'connected', { timeout: 10_000 });

    // Simulate the phone losing Wi-Fi: every request from it fails from now on.
    await phone.route('**/api/**', (route) => route.abort('internetdisconnected'));
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'disconnected', {
      timeout: 25_000,
    });
    await context.close();
  });

  test('host restart ends phone sessions: phone returns to pairing, PC shows Disconnected', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 860 } });
    const pc = await context.newPage();
    await pc.goto(`${baseUrl}/?view=laptop`);
    await expect(pc.getByTestId('pairing-code')).toHaveText(/^\d{3}-\d{3}$/);
    const code = (await pc.getByTestId('pairing-code').textContent())!.trim();
    const phone = await context.newPage();
    await phone.goto(`${baseUrl}/?view=mobile`);
    await phone.getByLabel('Pairing Code').fill(code);
    await phone.getByRole('button', { name: 'Connect to PC' }).click();
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 15_000 });
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'connected', { timeout: 10_000 });

    // Stop, then start again (what happens when the PC app restarts: all sessions are gone).
    await pc.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(pc.getByTestId('host-server-status')).toContainText('stopped');
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'disconnected');
    await pc.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(pc.getByTestId('host-server-status')).toContainText('running');

    await expect(phone.getByRole('heading', { name: 'Connect to Windows PC' })).toBeVisible({ timeout: 15_000 });
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'disconnected');
    await context.close();
  });
});
