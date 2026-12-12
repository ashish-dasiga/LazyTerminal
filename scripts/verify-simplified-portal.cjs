const { chromium } = require('@playwright/test');
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const assert = require('assert');

async function testSimplifiedPortal() {
  console.log('=== Verifying Simplified Download Portal (3 Options Only) ===');

  const app = express();
  const distPath = path.join(process.cwd(), 'dist');
  assert.ok(fs.existsSync(distPath), 'dist/ directory must exist');
  app.use(express.static(distPath));

  app.get('*', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`Test server running at ${baseUrl}`);

  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  
  try {
    // 1. Desktop Viewport Test
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    console.log('1. Verifying Clean Title & Icon Theme...');
    await page.waitForSelector('text=Lazy Terminal', { timeout: 5000 });
    const imgVisible = await page.locator('img[alt="Lazy Terminal Icon"]').isVisible();
    assert.ok(imgVisible, 'App icon must be visible');

    console.log('2. Verifying EXACTLY 3 download options...');
    const downloadApk = page.locator('a:has-text("Download APK")');
    const downloadExe = page.locator('a:has-text("Download EXE")');
    assert.ok(await downloadApk.isVisible(), 'Download APK option must exist');
    assert.ok(await downloadExe.isVisible(), 'Download EXE option must exist');
    const downloadDmg = page.locator('a:has-text("Download for Mac")');
    assert.ok(await downloadDmg.isVisible(), 'Download for Mac option must exist');

    // Verify there are no extra options or tabs
    const allLinks = await page.locator('a[href*="/releases/"]').all();
    console.log(`Total download links on page: ${allLinks.length}`);
    assert.strictEqual(allLinks.length, 3, 'There must be EXACTLY 3 download options on the page!');

    // Links must point at the GitHub Release assets built by CI (nothing is committed to git)
    const apkHref = await downloadApk.getAttribute('href');
    console.log(`APK link href: ${apkHref}`);
    assert.ok(/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/latest\/download\/LazyTerminal\.apk$/.test(apkHref), 'APK link must point to the latest GitHub Release asset');

    const exeHref = await downloadExe.getAttribute('href');
    console.log(`EXE link href: ${exeHref}`);
    assert.ok(/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/latest\/download\/LazyTerminal-Windows-Setup\.exe$/.test(exeHref), 'EXE link must point to the latest GitHub Release asset');

    const dmgHref = await downloadDmg.getAttribute('href');
    console.log(`Mac link href: ${dmgHref}`);
    assert.ok(/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/latest\/download\/LazyTerminal-Mac\.dmg$/.test(dmgHref), 'Mac link must point to the latest GitHub Release asset');

    console.log('3. Verifying install steps are shown...');
    assert.ok(await page.locator('text=SmartScreen').isVisible(), 'Windows install steps must be visible');
    assert.ok(await page.locator('text=install unknown apps').isVisible(), 'Android install steps must be visible');
    assert.ok(await page.locator('text=Open Anyway').isVisible(), 'Mac install steps must be visible');

    console.log('4. Verifying the Android visitor sees the APK first...');
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
    });
    await phone.goto(baseUrl, { waitUntil: 'networkidle' });
    const firstTitle = await phone.locator('a').first().innerText();
    assert.ok(firstTitle.includes('Download APK'), 'Android visitors should see the APK first');
    assert.ok(await phone.locator('[data-testid="download-apk"] >> text=For this device').isVisible(), 'APK should be marked for this device');
    if (process.env.LAZY_TERMINAL_SCREENSHOT_DIR) {
      await phone.screenshot({ path: path.join(process.env.LAZY_TERMINAL_SCREENSHOT_DIR, 'portal_android.png'), fullPage: true });
    }
    await phone.close();

    // Capture screenshots if directory configured
    const screenshotDir = process.env.LAZY_TERMINAL_SCREENSHOT_DIR;
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      const screenshotDesktop = path.join(screenshotDir, 'simplified_portal_desktop.png');
      await page.screenshot({ path: screenshotDesktop, fullPage: true });
      console.log(`Saved desktop screenshot: ${screenshotDesktop}`);

      // Mobile Viewport Screenshot
      await page.setViewportSize({ width: 390, height: 844 });
      const screenshotMobile = path.join(screenshotDir, 'simplified_portal_mobile.png');
      await page.screenshot({ path: screenshotMobile, fullPage: true });
      console.log(`Saved mobile screenshot: ${screenshotMobile}`);
    }

    console.log('\n--- ALL VERIFICATION CHECKS PASSED SUCCESSFULLY ---');
  } finally {
    await browser.close();
    server.close();
  }
}

testSimplifiedPortal().catch(err => {
  console.error('Verification failed:', err);
  process.exit(1);
});
