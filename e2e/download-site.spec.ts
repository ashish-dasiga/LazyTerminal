import { test, expect } from '@playwright/test';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { AddressInfo } from 'net';

/**
 * The GitHub Pages download site, served from the built dist/ exactly as the deploy workflow
 * publishes it. Checks phone and desktop layouts and that both buttons point at files that
 * really exist in the latest GitHub Release.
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

test('phone: both downloads visible, no sideways scrolling, links go to the latest release', async ({ page }) => {
  await page.goto(siteUrl, { waitUntil: 'networkidle' });
  const apk = page.locator('a', { hasText: 'Download APK' });
  const exe = page.locator('a', { hasText: 'Download EXE' });
  await expect(apk).toBeVisible();
  await expect(exe).toBeVisible();
  await expect(page.locator('img[alt="Lazy Terminal Icon"]').first()).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  const apkHref = (await apk.getAttribute('href'))!;
  const exeHref = (await exe.getAttribute('href'))!;
  expect(apkHref.startsWith(RELEASE_BASE)).toBe(true);
  expect(exeHref.startsWith(RELEASE_BASE)).toBe(true);

  const assets = await releaseAssets();
  test.info().annotations.push({ type: 'release assets', description: assets ? assets.join(', ') : 'GitHub API not reachable' });
  if (assets) {
    expect(assets).toContain(apkHref.slice(RELEASE_BASE.length));
    expect(assets).toContain(exeHref.slice(RELEASE_BASE.length));
  }
  await page.screenshot({ path: path.join(SHOTS, '10-download-site-phone.png'), fullPage: true });
});

test('desktop: both downloads side by side', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(siteUrl, { waitUntil: 'networkidle' });
  const apkBox = await page.locator('a', { hasText: 'Download APK' }).boundingBox();
  const exeBox = await page.locator('a', { hasText: 'Download EXE' }).boundingBox();
  expect(apkBox && exeBox).toBeTruthy();
  expect(Math.abs(apkBox!.y - exeBox!.y)).toBeLessThan(40);
  await page.screenshot({ path: path.join(SHOTS, '11-download-site-desktop.png') });
  await context.close();
});
