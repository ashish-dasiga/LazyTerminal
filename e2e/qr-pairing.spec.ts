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
    const url = new URL(payload!.replace('lazyterminal://', 'http://'));
    expect(url.searchParams.get('host')).toBe('127.0.0.1');
    expect(url.searchParams.get('port')).toBe(String(host.port));
    expect(url.searchParams.get('code')).toBe(dash.pairingKey.replace('-', ''));
    expect(url.searchParams.get('proto')).toBe('http');
  });

  test('phone scans the QR code, pairs, and both sides show Connected; the used code is retired', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 860 } });
    const pc = await context.newPage();
    const { png, payload } = await readPcQr(pc);
    const usedCode = new URL(payload.replace('lazyterminal://', 'http://')).searchParams.get('code')!;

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
