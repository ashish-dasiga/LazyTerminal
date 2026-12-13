import { test, expect } from '@playwright/test';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { AddressInfo } from 'net';

/**
 * The GitHub Pages download site, served from the built dist/ exactly as the deploy workflow
 * publishes it. Checks phone and desktop layouts and that every button points at a file that
 * really exists in the latest GitHub Release.
 *
 * LIVE_SITE_URL=https://ashish-dasiga.github.io/LazyTerminal/ also checks the published site.
 */

const SHOTS = path.resolve(process.cwd(), 'test-results', 'e2e-screens');
const REPO = process.env.GITHUB_REPOSITORY || 'ashish-dasiga/LazyTerminal';
const RELEASE_BASE = `https://github.com/${REPO}/releases/latest/download/`;

let server: http.Server;
let siteUrl = '';

test.beforeAll(async () => {
  const dist = path.resolve(process.cwd(), 'dist');
  expect(fs.existsSync(path.join(dist, 'index.html')), 'run `npm run build` first').toBe(true);
  fs.mkdirSync(SHOTS, { recursive: true });
  const app = express();
  // The deploy workflow copies these next to index.html.
  app.get('/LazyTerminal/icon.jpeg', (_req, res) => res.sendFile(path.resolve('icon.jpeg')));
  app.use('/LazyTerminal', express.static(dist));
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  siteUrl = process.env.LIVE_SITE_URL || `http://127.0.0.1:${(server.address() as AddressInfo).port}/LazyTerminal/`;
});

test.afterAll(async () => {
  await new Promise((r) => server?.close(r));
});

async function releaseAssets(): Promise<string[] | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { assets?: Array<{ name: string }> };
    return (json.assets || []).map((a) => a.name);
  } catch {
    return null;
  }
}

test('phone: all three downloads visible, no sideways scrolling, links go to the latest release', async ({ page }) => {
  await page.goto(siteUrl, { waitUntil: 'networkidle' });
  const apk = page.locator('a', { hasText: 'Download APK' });
  const exe = page.locator('a', { hasText: 'Download EXE' });
  const dmg = page.locator('a', { hasText: 'Download for Mac' });
  await expect(apk).toBeVisible();
  await expect(exe).toBeVisible();
  await expect(dmg).toBeVisible();
  await expect(page.locator('img[alt="Lazy Terminal Icon"]').first()).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  const apkHref = (await apk.getAttribute('href'))!;
  const exeHref = (await exe.getAttribute('href'))!;
  const dmgHref = (await dmg.getAttribute('href'))!;
  expect(apkHref.startsWith(RELEASE_BASE)).toBe(true);
  expect(exeHref.startsWith(RELEASE_BASE)).toBe(true);
  expect(dmgHref).toBe(`${RELEASE_BASE}LazyTerminal-Mac.dmg`);

  const assets = await releaseAssets();
  test.info().annotations.push({ type: 'release assets', description: assets ? assets.join(', ') : 'GitHub API not reachable' });
  if (assets) {
    expect(assets).toContain(apkHref.slice(RELEASE_BASE.length));
    expect(assets).toContain(exeHref.slice(RELEASE_BASE.length));
    // Releases before v1.0.5 had no Mac build; once a release ships one, the link must match it.
    if (assets.some((a) => a.endsWith('.dmg'))) expect(assets).toContain(dmgHref.slice(RELEASE_BASE.length));
  }
  await page.screenshot({ path: path.join(SHOTS, '10-download-site-phone.png'), fullPage: true });
});

test('desktop: all three downloads side by side', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(siteUrl, { waitUntil: 'networkidle' });
  const apkBox = await page.locator('a', { hasText: 'Download APK' }).boundingBox();
  const exeBox = await page.locator('a', { hasText: 'Download EXE' }).boundingBox();
  const dmgBox = await page.locator('a', { hasText: 'Download for Mac' }).boundingBox();
  expect(apkBox && exeBox && dmgBox).toBeTruthy();
  expect(Math.abs(apkBox!.y - exeBox!.y)).toBeLessThan(40);
  expect(Math.abs(dmgBox!.y - exeBox!.y)).toBeLessThan(40);
  await page.screenshot({ path: path.join(SHOTS, '11-download-site-desktop.png') });
  await context.close();
});

test('Mac visitor: the Mac download comes first with its open-anyway steps', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  });
  const page = await context.newPage();
  await page.goto(siteUrl, { waitUntil: 'networkidle' });
  await expect(page.locator('a[href*="/releases/"]').first()).toHaveText(/Download for Mac/);
  await expect(page.locator('[data-testid="download-dmg"]').getByText('For this device')).toBeVisible();
  await expect(page.getByText('Open Anyway')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, '12-download-site-mac.png') });
  await context.close();
});

test('iPhone visitor: the iPhone setup comes first and walks through Add to Home Screen', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  await page.goto(siteUrl, { waitUntil: 'networkidle' });
  const card = page.getByTestId('setup-iphone');
  await expect(card.getByText('For this device')).toBeVisible();
  // iPhone has nothing to download: still exactly three release downloads on the page.
  await expect(page.locator('a[href*="/releases/"]')).toHaveCount(3);
  await card.getByRole('button', { name: 'Set up iPhone' }).click();
  await expect(page.locator('#iphone')).toBeInViewport();
  await page.getByTestId('iphone-step-3').click();
  await expect(page.getByTestId('iphone-step-3')).toHaveAttribute('aria-current', 'step');
  await expect(page.getByText('Add to Home Screen', { exact: true }).last()).toBeVisible();
  // The feature demo switches when picked.
  await page.getByTestId('feature-git').click();
  await expect(page.getByTestId('feature-git')).toHaveAttribute('aria-selected', 'true');
  await context.close();
});
