import { test, expect, Page, BrowserContext } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { startHostCompanionServer, RunningHostServer } from '../src/host/companionServer';

/**
 * Every phone flow, end to end, against a real host companion running in this process:
 * PC dashboard -> pairing -> reload stays paired -> shell that leaves the project folder ->
 * explorer + editor (verified on disk) -> Git -> AI CLI sign-in and a prompt turn.
 *
 * Runs the same on Linux (bash) and Windows (PowerShell), so it can run in free GitHub
 * Actions runners. AI CLIs use a stand-in (e2e/fixtures/fake-cli) that mirrors the real
 * Claude Code CLI's interface, so no account or paid plan is needed.
 *
 * Screenshots go to test-results/e2e-screens/.
 */

const SHOTS = path.resolve(process.cwd(), 'test-results', 'e2e-screens');
const FAKE_CLI_SRC = path.resolve(process.cwd(), 'e2e', 'fixtures', 'fake-cli');
const isWindows = process.platform === 'win32';

test.describe.serial('Phone flows end to end', () => {
  let host: RunningHostServer;
  let baseUrl = '';
  let tempRoot = '';
  let project = '';
  let fakeBin = '';
  let context: BrowserContext;
  let phone: Page;
  const saved: Record<string, string | undefined> = {};

  const shot = (page: Page, name: string) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

  test.beforeAll(async ({ browser }) => {
    fs.mkdirSync(SHOTS, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lt-phone-'));

    // A small Git project to open from the phone.
    project = path.join(tempRoot, 'my-app');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.writeFileSync(path.join(project, 'src', 'index.ts'), 'export const answer = 41;\nconsole.log(answer);\n');
    fs.writeFileSync(path.join(project, 'README.md'), '# my-app\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: project, windowsHide: true, stdio: 'pipe' });
    git('init', '-b', 'main');
    git('config', 'user.email', 'e2e@lazyterminal.local');
    git('config', 'user.name', 'Lazy Terminal E2E');
    git('add', '.');
    git('commit', '-m', 'initial');

    // Stand-in AI CLI on PATH, plus a private data dir so no real keys or sign-ins are touched.
    fakeBin = path.join(tempRoot, 'bin');
    fs.mkdirSync(fakeBin);
    fs.copyFileSync(path.join(FAKE_CLI_SRC, 'claude.cjs'), path.join(fakeBin, 'claude.cjs'));
    const launcher = isWindows ? 'claude.cmd' : 'claude';
    fs.copyFileSync(path.join(FAKE_CLI_SRC, launcher), path.join(fakeBin, launcher));
    if (!isWindows) fs.chmodSync(path.join(fakeBin, launcher), 0o755);
    for (const k of ['PATH', 'Path', 'LAZY_TERMINAL_DATA_DIR', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'LAZY_TERMINAL_HOST_IP', 'CLAUDE_CONFIG_DIR']) {
      saved[k] = process.env[k];
    }
    const pathKey = isWindows && process.env.Path !== undefined ? 'Path' : 'PATH';
    process.env[pathKey] = `${fakeBin}${path.delimiter}${process.env[pathKey]}`;
    process.env.LAZY_TERMINAL_DATA_DIR = path.join(tempRoot, 'data');
    process.env.LAZY_TERMINAL_HOST_IP = '127.0.0.1';
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    // This flow starts with Claude Code signed out on the PC (never the real ~/.claude).
    process.env.CLAUDE_CONFIG_DIR = path.join(tempRoot, 'claude-config');

    // Default host settings: full PC access (no allowedRoots), starting in the project.
    host = await startHostCompanionServer(
      { hostBind: '127.0.0.1', hostPort: 0, defaultWorkspaceRoot: project },
      { silentLogger: true },
    );
    baseUrl = `http://127.0.0.1:${host.port}`;

    context = await browser.newContext({
      viewport: { width: 412, height: 860 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    phone = await context.newPage();
    if (process.env.E2E_CPU_THROTTLE) {
      const cdp = await context.newCDPSession(phone);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.E2E_CPU_THROTTLE) });
    }
  });

  test.afterEach(async ({}, testInfo) => {
    // On failure, print what the phone shows: CI artifacts aren't always easy to open.
    if (testInfo.status !== testInfo.expectedStatus && phone) {
      const text = await phone.locator('body').innerText().catch(() => '(page closed)');
      console.log(`--- phone screen after "${testInfo.title}" ---\n${text.slice(0, 4000)}`);
    }
  });

  test.afterAll(async () => {
    await context?.close();
    await host?.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  test('PC dashboard shows a QR code, the pairing code and Disconnected', async ({ browser }) => {
    const pcContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pc = await pcContext.newPage();
    await pc.goto(`${baseUrl}/?view=laptop`);
    await expect(pc.getByTestId('pairing-qr')).toBeVisible();
    await expect(pc.getByTestId('pairing-code')).toHaveText(/^\d{3}-\d{3}$/);
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'disconnected');
    await pc.screenshot({ path: path.join(SHOTS, '01-pc-dashboard.png') });
    await pcContext.close();
  });

  test('phone pairs with the code and the PC shows it Connected', async ({ browser }) => {
    await phone.goto(`${baseUrl}/?view=mobile`);
    await expect(phone.getByRole('heading', { name: /Connect to/ })).toBeVisible();
    await shot(phone, '02-phone-pairing');

    const code = host.companion.pairing.getCurrentKeyEnvelope().pairingKey;
    await phone.getByLabel('Pairing Code').fill(code);
    await phone.getByRole('button', { name: 'Connect to PC' }).click();
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible();

    const pcContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pc = await pcContext.newPage();
    await pc.goto(`${baseUrl}/?view=laptop`);
    await expect(pc.getByTestId('phone-connection')).toHaveAttribute('data-state', 'connected', { timeout: 15_000 });
    await pcContext.close();
  });

  test('reloading the phone page keeps it paired', async () => {
    await phone.reload();
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 15_000 });
    await expect(phone.getByRole('heading', { name: /Connect to/ })).toHaveCount(0);
  });

  test('terminal runs commands and can leave the project folder to browse the whole PC', async () => {
    const input = phone.locator('input[placeholder*="Run command on"]');
    const prompt = phone.getByTestId('terminal-prompt-line');
    const run = async (cmd: string) => {
      await input.fill(cmd);
      await input.press('Enter');
    };

    await run('echo HELLO_FROM_PHONE');
    // Output line, not the echoed command (PowerShell may add invisible formatting around it).
    const hello = phone.getByText('HELLO_FROM_PHONE').filter({ hasNotText: 'echo' });
    await expect(hello.last()).toBeVisible();

    // Leave the project: go to the parent folder, then the drive / filesystem root.
    await run('cd ..');
    await expect(prompt).toContainText(path.basename(tempRoot));
    await run('ls');
    await expect(phone.getByText('my-app', { exact: false }).last()).toBeVisible();

    await run(isWindows ? 'cd \\' : 'cd /');
    await expect(prompt).toContainText(isWindows ? /[A-Z]:\\\s*>/ : /\/\s*>/);
    await run('ls');
    await expect(phone.getByText(isWindows ? /Windows|Users/ : /^usr$/).last()).toBeVisible();
    await shot(phone, '03-terminal-whole-pc');
    // Commands typed quickly show once each, with their output once (no echo/output duplicates).
    await expect(phone.getByText('cd ..', { exact: true })).toHaveCount(1);
    await expect(hello).toHaveCount(1);
    // bash lists "my-app"; PowerShell lists it at the end of a table row.
    await expect(phone.getByText(/(^|\s)my-app\s*$/)).toHaveCount(1);
    // ...and output stays under the command that printed it, above the next command.
    await expect
      .poll(async () => {
        const lsOut = await phone.getByText(/(^|\s)my-app\s*$/).boundingBox();
        const cdRoot = await phone.getByText(isWindows ? 'cd \\' : 'cd /', { exact: true }).boundingBox();
        return Boolean(lsOut && cdRoot && lsOut.y < cdRoot.y);
      })
      .toBe(true);

    // And back home.
    await run(`cd "${project}"`);
    await expect(prompt).toContainText('my-app');
  });

  test('explorer opens, edits and saves a file (checked on disk) and creates a new one', async () => {
    await phone.locator('nav button[title="Explorer"]').click();
    await expect(phone.getByTestId('explorer-item-src')).toBeVisible();
    await phone.getByTestId('explorer-item-src').click();
    await phone.getByTestId('explorer-item-index.ts').click();
    await expect(phone.getByTestId('explorer-file-viewer')).toContainText('answer = 41');
    await shot(phone, '04-editor-view');

    await phone.getByTestId('explorer-edit-toggle-btn').click();
    const editor = phone.getByTestId('explorer-editor-textarea');
    await editor.fill('export const answer = 42;\nconsole.log(answer);\n');
    await shot(phone, '05-editor-edit');
    await phone.getByTestId('explorer-save-btn').click();
    await expect
      .poll(() => fs.readFileSync(path.join(project, 'src', 'index.ts'), 'utf8'))
      .toBe('export const answer = 42;\nconsole.log(answer);\n');
    await phone.getByTestId('explorer-close-file-btn').click();

    await phone.getByTestId('explorer-new-file-btn').click();
    await phone.getByTestId('explorer-new-file-input').fill('notes.md');
    await phone.getByTestId('explorer-create-file-submit').click();
    await expect.poll(() => fs.existsSync(path.join(project, 'src', 'notes.md'))).toBe(true);
  });

  test('Git tab shows the change and commits it', async () => {
    await phone.locator('nav button[title="Git"]').click();
    await expect(phone.getByRole('heading', { name: 'Source Control', level: 2 })).toBeVisible();
    await expect(phone.getByText('index.ts').first()).toBeVisible();
    await shot(phone, '06-git-changes');

    await phone.getByPlaceholder(/Commit message/).fill('feat: answer is 42');
    await phone.getByRole('button', { name: /Stage All & Commit/ }).click();
    await expect
      .poll(() => execFileSync('git', ['log', '-1', '--pretty=%s'], { cwd: project, windowsHide: true }).toString().trim())
      .toBe('feat: answer is 42');
  });

  test('AI CLI: sign in from the phone, then run a prompt in the project', async () => {
    await phone.locator('nav button[title="More"]').click();
    await phone.getByRole('button', { name: /CLI Tools/i }).click();
    await expect(phone.getByTestId('agent-status-claude')).toBeVisible({ timeout: 20_000 });

    const panel = phone.getByTestId('ai-signin-claude');
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: /Sign in with browser/ }).click();
    const link = panel.getByRole('link', { name: /Open the sign-in page/ });
    await expect(link).toHaveAttribute('href', /^https:\/\/claude\.ai\/oauth\/authorize/);
    await panel.scrollIntoViewIfNeeded();
    await shot(phone, '07-ai-signin');

    await panel.getByLabel('Claude Code sign-in code').fill('E2E-GOOD-CODE');
    await panel.getByRole('button', { name: 'Send' }).click();
    await expect(phone.getByTestId('ai-signin-claude')).toHaveCount(0, { timeout: 20_000 });
    await expect(phone.getByTestId('agent-status-claude')).not.toContainText(/sign-in needed/i);

    // Start a Claude session from the terminal and send a prompt.
    await phone.locator('nav button[title="Terminal"]').click();
    await phone.getByTestId('session-switcher-btn').click();
    await phone.getByTestId('session-option-claude').click();
    await expect(phone.getByTestId('terminal-prompt-line')).toContainText(/claude/i);
    const input = phone.locator('input[placeholder*="Run command on"], input[placeholder*="Ask"], input[placeholder*="Message"]').first();
    await input.fill('What files are here?');
    await input.press('Enter');
    await expect(phone.getByText(/CLAUDE_STAND_IN_REPLY/).last()).toBeVisible({ timeout: 30_000 });
    await expect(phone.getByText(/README\.md/).last()).toBeVisible();
    await shot(phone, '08-ai-session');
  });
});
