import { test, expect, Page, BrowserContext } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { startHostCompanionServer, RunningHostServer } from '../src/host/companionServer';
import { clearObservedAuth } from '../src/host/aiProviders';

/**
 * The PC already has Claude Code and Antigravity signed in: the phone pairs by scanning the QR
 * code and uses those CLIs straight away, with no sign-in, API key or billing on the phone.
 *
 * Stand-in CLIs (e2e/fixtures/fake-cli) mirror the real ones: Claude Code's account sign-in
 * is <CLAUDE_CONFIG_DIR>/.credentials.json and an API key in the environment would be billed;
 * Antigravity's sign-in is only known once a prompt runs.
 */

const SHOTS = path.resolve(process.cwd(), 'test-results', 'e2e-screens');
const FAKE_CLI_SRC = path.resolve(process.cwd(), 'e2e', 'fixtures', 'fake-cli');
const isWindows = process.platform === 'win32';

test.describe.serial('AI CLIs use the sign-in already on the PC (no Claude CLI installed, only the desktop app copy)', () => {
  let host: RunningHostServer;
  let baseUrl = '';
  let tempRoot = '';
  let project = '';
  let context: BrowserContext;
  let phone: Page;
  const saved: Record<string, string | undefined> = {};
  const ENV_KEYS = [
    'PATH',
    'Path',
    'LAZY_TERMINAL_DATA_DIR',
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'LAZY_TERMINAL_HOST_IP',
    'CLAUDE_CONFIG_DIR',
    'AGY_STAND_IN_SIGNED_OUT',
    'LAZY_TERMINAL_CLAUDE_DESKTOP_DIR',
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_MODEL',
  ];
  let desktopClaudeDir = '';

  test.beforeAll(async ({ browser }) => {
    fs.mkdirSync(SHOTS, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lt-pcsign-'));
    project = path.join(tempRoot, 'my-app');
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, 'README.md'), '# my-app\n');

    const installFake = (name: string, dir: string) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(FAKE_CLI_SRC, `${name}.cjs`), path.join(dir, `${name}.cjs`));
      const launcher = isWindows ? `${name}.cmd` : name;
      fs.copyFileSync(path.join(FAKE_CLI_SRC, launcher), path.join(dir, launcher));
      if (!isWindows) fs.chmodSync(path.join(dir, launcher), 0o755);
    };
    // Antigravity CLI installed normally (on PATH).
    const fakeBin = path.join(tempRoot, 'bin');
    installFake('agy', fakeBin);
    // No Claude Code CLI installed: only the Claude desktop app's own copy, in its versioned folder.
    desktopClaudeDir = path.join(tempRoot, 'Claude', 'claude-code');
    installFake('claude', path.join(desktopClaudeDir, '2.1.9'));
    // Newest copy one folder deeper, like the Microsoft Store app (<version>\\<hash>\\claude.exe).
    installFake('claude', path.join(desktopClaudeDir, '2.1.308', 'a1b2c3'));

    for (const k of ENV_KEYS) saved[k] = process.env[k];
    const pathKey = isWindows && process.env.Path !== undefined ? 'Path' : 'PATH';
    // Keep any real `claude` on this machine out of the way (the stand-in launchers still need node).
    const nodeDir = path.join(tempRoot, 'node-bin');
    fs.mkdirSync(nodeDir);
    if (!isWindows) fs.symlinkSync(process.execPath, path.join(nodeDir, 'node'));
    const hasClaude = (dir: string) =>
      ['claude', 'claude.exe', 'claude.cmd'].some((n) => fs.existsSync(path.join(dir, n)));
    const kept = (process.env[pathKey] || '').split(path.delimiter).filter((d) => d && !hasClaude(d));
    process.env[pathKey] = [fakeBin, nodeDir, ...kept].join(path.delimiter);
    process.env.LAZY_TERMINAL_CLAUDE_DESKTOP_DIR = desktopClaudeDir;
    process.env.LAZY_TERMINAL_DATA_DIR = path.join(tempRoot, 'data');
    process.env.LAZY_TERMINAL_HOST_IP = '127.0.0.1';
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    delete process.env.AGY_STAND_IN_SIGNED_OUT;
    // Someone once saved an API key on this PC: with an account sign-in it must not be billed.
    process.env.ANTHROPIC_API_KEY = 'sk-ant-e2e-should-not-be-used';
    // ...and Claude Code was once pointed at OpenRouter's free model (env and settings.json).
    process.env.ANTHROPIC_BASE_URL = 'https://openrouter.ai/api';
    process.env.ANTHROPIC_MODEL = 'openrouter/free';

    // Claude Code signed in once on the PC with a Claude account (`claude auth login`), not an API key.
    const claudeConfig = path.join(tempRoot, 'claude-config');
    fs.mkdirSync(claudeConfig);
    fs.writeFileSync(
      path.join(claudeConfig, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'e2e-access', refreshToken: 'e2e-refresh', subscriptionType: 'pro' } }),
    );
    fs.writeFileSync(path.join(claudeConfig, 'settings.json'), JSON.stringify({ model: 'openrouter/free' }));
    process.env.CLAUDE_CONFIG_DIR = claudeConfig;

    host = await startHostCompanionServer(
      { hostBind: '127.0.0.1', hostPort: 0, defaultWorkspaceRoot: project },
      { silentLogger: true },
    );
    baseUrl = `http://127.0.0.1:${host.port}`;
    context = await browser.newContext({ viewport: { width: 412, height: 860 }, isMobile: true, hasTouch: true });
    phone = await context.newPage();
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus && phone) {
      const text = await phone.locator('body').innerText().catch(() => '(page closed)');
      console.log(`--- phone screen after "${testInfo.title}" ---\n${text.slice(0, 4000)}`);
    }
  });

  test.afterAll(async () => {
    await context?.close();
    await host?.close();
    // What this suite's prompts proved about sign-ins must not leak into other suites.
    clearObservedAuth();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test('scanning the QR code connects the phone with no typing', async () => {
    const qr = host.companion.pairing.getCurrentKeyEnvelope().qrPayload;
    // The camera app opens the QR link; the PC's page hands this link to the app.
    const html = await (await fetch(qr)).text();
    const appLink = html.match(/data-app-link="([^"]+)"/)![1].replace(/&amp;/g, '&');
    await phone.goto(`${baseUrl}/?view=mobile&source=apk&pair=${encodeURIComponent(appLink)}`);
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 20_000 });
  });

  test('CLI Tools shows Claude Code signed in on the PC: no sign-in, no API key', async () => {
    await phone.locator('nav button[title="More"]').click();
    await phone.getByRole('button', { name: /CLI Tools/i }).click();
    await expect(phone.getByTestId('agent-status-claude')).toHaveText(/Signed in on PC/, { timeout: 30_000 });
    await expect(phone.getByTestId('pc-signin-claude')).toContainText('No API key or extra billing');
    await expect(phone.getByTestId('ai-signin-claude')).toHaveCount(0);
    // Runs the Claude desktop app's own copy of Claude Code (newest version), no CLI install needed.
    const claudeCard = phone.getByTestId('pc-signin-claude').locator('xpath=..');
    await expect(claudeCard).toContainText(path.join('claude-code', '2.1.308'));
    // Antigravity can't be checked without a prompt: it is ready to use, with no sign-in form open.
    await expect(phone.getByTestId('agent-status-antigravity')).toHaveText(/Ready/);
    await expect(phone.getByTestId('pc-signin-antigravity')).toContainText('USES PC SIGN-IN');
    await expect(phone.getByTestId('ai-signin-antigravity')).toBeHidden();
    await phone.getByTestId('pc-signin-claude').scrollIntoViewIfNeeded();
    await phone.screenshot({ path: path.join(SHOTS, '09-pc-signin-cli-tools.png') });
  });

  test('"hi" to Claude Code from the phone gets an answer through the PC\'s Claude account', async () => {
    await phone.locator('nav button[title="Terminal"]').click();
    await phone.getByTestId('session-switcher-btn').click();
    await phone.getByTestId('session-option-claude').click();
    await expect(phone.getByTestId('terminal-prompt-line')).toContainText(/claude/i);
    const input = phone.locator('input[placeholder*="Run command on"], input[placeholder*="Ask"], input[placeholder*="Message"]').first();
    await input.fill('hi');
    await input.press('Enter');
    await expect(phone.getByText(/CLAUDE_STAND_IN_REPLY to "hi"/).last()).toBeVisible({ timeout: 30_000 });
    await expect(phone.getByText(/using Claude account/).last()).toBeVisible();
    await expect(phone.getByText(/billed to API key/)).toHaveCount(0);
    await expect(phone.getByText(/issue with the selected model/)).toHaveCount(0);
    await phone.screenshot({ path: path.join(SHOTS, '10-claude-hi.png') });
  });

  test('Antigravity answers with the PC\'s Google sign-in, then shows as signed in', async () => {
    await phone.getByTestId('session-switcher-btn').click();
    await phone.getByTestId('session-option-antigravity').click();
    await expect(phone.getByTestId('terminal-prompt-line')).toContainText(/antigravity/i);
    await expect(phone.getByText(/\[Antigravity\] Bound to/).last()).toBeVisible();
    const input = phone.locator('input[placeholder*="Run command on"], input[placeholder*="Ask"], input[placeholder*="Message"]').first();
    await input.fill('hi');
    await input.press('Enter');
    await expect(phone.getByText(/AGY_STAND_IN_REPLY to "hi"/).last()).toBeVisible({ timeout: 30_000 });

    await phone.locator('nav button[title="More"]').click();
    await phone.getByRole('button', { name: /CLI Tools/i }).click();
    await expect(phone.getByTestId('agent-status-antigravity')).toHaveText(/Signed in on PC/, { timeout: 30_000 });
  });
});
