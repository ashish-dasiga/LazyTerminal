// Smoke test for the packaged desktop shell: launches Electron on dist-electron/main.cjs,
// then checks that the window shows the PC host view and never the phone UI.
// Run after `npm run build:exe` (or after the build steps 1-2 of it).
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const assert = require('assert');

(async () => {
  const main = path.join(__dirname, '..', 'dist-electron', 'main.cjs');
  assert.ok(fs.existsSync(main), 'dist-electron/main.cjs is missing; build first');
  const args = [main];
  if (process.platform === 'linux') args.unshift('--no-sandbox');
  const app = await electron.launch({
    args,
    env: { ...process.env, LAZY_TERMINAL_HOST_PORT: process.env.LAZY_TERMINAL_HOST_PORT || '9871' },
  });
  try {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.waitForSelector('text=Relay Desktop Host', { timeout: 20000 });
    console.log('Window URL:', win.url());

    const switchCount = await win.locator('text=Switch to Mobile App').count();
    assert.strictEqual(switchCount, 0, 'Desktop app must not offer the phone UI');

    // Even a forced attempt to open the phone view must land back on the PC host view.
    await win.goto(win.url().replace('view=laptop', 'view=mobile'));
    await win.waitForSelector('text=Relay Desktop Host', { timeout: 20000 });

    const shot = process.env.LAZY_TERMINAL_SCREENSHOT_DIR;
    if (shot) {
      fs.mkdirSync(shot, { recursive: true });
      await win.screenshot({ path: path.join(shot, 'desktop_shell.png') });
    }
    console.log('PASS: desktop shell shows only the PC host view');
  } finally {
    await app.close();
  }
})().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
