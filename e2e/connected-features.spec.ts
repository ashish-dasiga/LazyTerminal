import { test, expect, Page, BrowserContext } from '@playwright/test';
import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { startHostCompanionServer, RunningHostServer } from '../src/host/companionServer';

/**
 * The phone features that have to work together, end to end against a real host:
 *  - the terminal and the Explorer stay on the same folder, both ways;
 *  - Preview opens a web app that only listens on the PC's localhost (through the PC app),
 *    including one started outside the app;
 *  - Claude Code may run commands from the phone without a prompt, and any other tool it is
 *    denied shows Allow buttons on the phone instead of failing silently;
 *  - the PC going away: the phone shows it is offline, queues commands, and reconnects by itself
 *    when the PC app comes back (no new QR scan), still asking before running queued commands.
 * Runs on Linux, Windows and macOS runners. Screenshots go to test-results/e2e-screens/.
 */

const SHOTS = path.resolve(process.cwd(), 'test-results', 'e2e-screens');
const FAKE_CLI_SRC = path.resolve(process.cwd(), 'e2e', 'fixtures', 'fake-cli');
const isWindows = process.platform === 'win32';

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

test.describe.serial('Connected features', () => {
  let host: RunningHostServer;
  let hostPort = 0;
  let baseUrl = '';
  let tempRoot = '';
  let project = '';
  let context: BrowserContext;
  let phone: Page;
  let outsideServer: http.Server | null = null;
  // The phone app's own files, served apart from the PC (like the Android app, which bundles them),
  // so the app still opens while the PC is off.
  let appServer: http.Server | null = null;
  let appUrl = '';
  const saved: Record<string, string | undefined> = {};
  const shot = (name: string) => phone.screenshot({ path: path.join(SHOTS, `${name}.png`) });

  const startHost = () =>
    startHostCompanionServer(
      { hostBind: '127.0.0.1', hostPort, defaultWorkspaceRoot: project },
      { silentLogger: true, rememberPhones: true },
    );

  test.beforeAll(async ({ browser }) => {
    fs.mkdirSync(SHOTS, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lt-conn-'));
    project = path.join(tempRoot, 'web-app');
    fs.mkdirSync(path.join(project, 'src', 'components'), { recursive: true });
    fs.writeFileSync(path.join(project, 'src', 'components', 'Button.tsx'), 'export const Button = 1;\n');
    fs.writeFileSync(path.join(project, 'README.md'), '# web-app\n');
    // A tiny web app that, like Vite, only listens on localhost and rejects other Host headers.
    fs.writeFileSync(
      path.join(project, 'server.cjs'),
      `const http = require('http');
const port = Number(process.env.PORT || 5199);
http.createServer((req, res) => {
  if (!/^localhost(:\\d+)?$/.test(req.headers.host || '')) { res.writeHead(403); return res.end('Blocked host'); }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<h1 id="hello">HELLO_FROM_PC_WEB_APP</h1>');
}).listen(port, '127.0.0.1');
`,
    );

    const fakeBin = path.join(tempRoot, 'bin');
    fs.mkdirSync(fakeBin);
    fs.copyFileSync(path.join(FAKE_CLI_SRC, 'claude.cjs'), path.join(fakeBin, 'claude.cjs'));
    const launcher = isWindows ? 'claude.cmd' : 'claude';
    fs.copyFileSync(path.join(FAKE_CLI_SRC, launcher), path.join(fakeBin, launcher));
    if (!isWindows) fs.chmodSync(path.join(fakeBin, launcher), 0o755);
    for (const k of ['PATH', 'Path', 'LAZY_TERMINAL_DATA_DIR', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'LAZY_TERMINAL_HOST_IP', 'CLAUDE_CONFIG_DIR', 'LAZY_TERMINAL_PREVIEW_PROXY_PORT', 'LAZY_TERMINAL_FAKE_SCREENSHOT']) {
      saved[k] = process.env[k];
    }
    const pathKey = isWindows && process.env.Path !== undefined ? 'Path' : 'PATH';
    process.env[pathKey] = `${fakeBin}${path.delimiter}${process.env[pathKey]}`;
    process.env.LAZY_TERMINAL_DATA_DIR = path.join(tempRoot, 'data');
    process.env.LAZY_TERMINAL_HOST_IP = '127.0.0.1';
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    // Claude Code is signed in on this PC (stand-in credentials, never the real ~/.claude).
    process.env.CLAUDE_CONFIG_DIR = path.join(tempRoot, 'claude-config');
    fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json'), '{}');

    hostPort = await freePort();
    host = await startHost();
    baseUrl = `http://127.0.0.1:${host.port}`;

    context = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const dist = path.resolve(process.cwd(), 'dist');
    appServer = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      let file = path.join(dist, urlPath);
      if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
      const ext = path.extname(file);
      const type = ext === '.js' ? 'text/javascript' : ext === '.css' ? 'text/css' : ext === '.html' ? 'text/html' : 'application/octet-stream';
      res.writeHead(200, { 'content-type': type });
      fs.createReadStream(file).pipe(res);
    });
    await new Promise<void>((r) => appServer!.listen(0, '127.0.0.1', () => r()));
    appUrl = `http://127.0.0.1:${(appServer.address() as net.AddressInfo).port}`;

    phone = await context.newPage();
    await phone.goto(`${appUrl}/?view=mobile`);
    await phone.getByLabel('Host PC Address').fill(baseUrl);
    await phone.getByLabel('Pairing Code').fill(host.companion.pairing.getCurrentKeyEnvelope().pairingKey);
    await phone.getByRole('button', { name: 'Connect to PC' }).click();
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 15_000 });
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus && phone) {
      const text = await phone.locator('body').innerText().catch(() => '(page closed)');
      console.log(`--- phone screen after "${testInfo.title}" ---\n${text.slice(0, 4000)}`);
    }
  });

  test.afterAll(async () => {
    await context?.close();
    outsideServer?.close();
    appServer?.close();
    await host?.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const terminalInput = () => phone.locator('input[placeholder*="Run command on"]');
  const run = async (cmd: string) => {
    await terminalInput().fill(cmd);
    await terminalInput().press('Enter');
  };

  test('cd in the terminal moves the Explorer, and opening a folder in the Explorer moves the terminal', async () => {
    const prompt = phone.getByTestId('terminal-prompt-line');
    await run('cd src');
    await expect(prompt).toContainText(/src\s*[>$]/);

    await phone.locator('nav button[title="Explorer"]').click();
    await expect(phone.getByTestId('explorer-breadcrumb')).toContainText('src');
    await expect(phone.getByTestId('explorer-item-components')).toBeVisible();
    await expect(phone.getByTestId('explorer-terminal-link')).toHaveAttribute('data-linked', 'true');
    await shot('10-explorer-follows-terminal');

    // Open a folder in the Explorer: the shell goes there too, without an echoed cd.
    await phone.getByTestId('explorer-item-components').click();
    await expect(phone.getByTestId('explorer-item-Button.tsx')).toBeVisible();
    await expect(phone.getByTestId('explorer-terminal-link')).toHaveAttribute('data-linked', 'true');
    await phone.getByTestId('explorer-terminal-link').click();
    await expect(prompt).toContainText(/components\s*[>$]/);
    await run(isWindows ? '(Get-Location).Path' : 'pwd');
    await expect(phone.getByText(new RegExp(`components\\s*$`)).last()).toBeVisible();
    await run('ls');
    await expect(phone.getByText(/Button\.tsx/).last()).toBeVisible();
    await shot('11-terminal-follows-explorer');

    // Back to the project root from the breadcrumb, and the shell follows.
    await phone.locator('nav button[title="Explorer"]').click();
    await phone.getByTestId('explorer-breadcrumb').getByRole('button', { name: 'web-app' }).click();
    await expect(phone.getByTestId('explorer-item-server.cjs')).toBeVisible();
    await phone.locator('nav button[title="Terminal"]').click();
    await expect(prompt).toContainText(/web-app\s*[>$]/);
  });

  test('Tab completes paths in the terminal and cycles through matches', async () => {
    await phone.locator('nav button[title="Terminal"]').click();
    const input = terminalInput();
    // cd only offers folders.
    await input.fill('cd s');
    await input.press('Tab');
    await expect(input).toHaveValue(/^cd src[\\/]$/);
    // Other commands get folders first, then files; Tab again cycles.
    await input.fill('cat s');
    await phone.getByTestId('terminal-tab').click();
    await expect(input).toHaveValue(/^cat src[\\/]$/);
    await expect(phone.getByTestId('terminal-tab-hint')).toHaveText('1 of 2');
    await phone.getByTestId('terminal-tab').click();
    await expect(input).toHaveValue('cat server.cjs');
    await expect(phone.getByTestId('terminal-tab-hint')).toHaveText('2 of 2');
    // Completing inside a folder.
    await input.fill('ls src/components/B');
    await input.press('Tab');
    await expect(input).toHaveValue('ls src/components/Button.tsx');
    await input.fill('');
  });

  test('Typing a path shows a live dropdown of matching folders and files', async () => {
    const input = terminalInput();
    const menu = phone.getByTestId('terminal-path-menu');
    await input.fill('cd ');
    await expect(menu).toBeVisible();
    await expect(menu).toContainText('src');
    // Matches narrow as you type, without pressing anything.
    await input.pressSequentially('s');
    await expect(menu.getByTestId('menu-option')).toHaveCount(1);
    await shot('18-path-dropdown');
    await menu.getByTestId('menu-option').first().click();
    await expect(input).toHaveValue(/^cd src[\\/]$/);
    // Picking a folder lists what is inside it next.
    await expect(menu).toContainText('components');
    await input.pressSequentially('comp');
    await menu.getByText('components').click();
    await expect(input).toHaveValue(/^cd src[\\/]components[\\/]$/);
    await input.fill('cat src/components/Bu');
    await expect(menu.getByTestId('menu-option')).toHaveCount(1);
    await menu.getByTestId('menu-option').click();
    await expect(input).toHaveValue('cat src/components/Button.tsx');
    // A file is a finished path: the dropdown closes.
    await expect(menu).toHaveCount(0);
    await input.fill('');
  });

  test('Preview opens a localhost-only web app on the phone, through the PC app', async () => {
    await phone.locator('nav button[title="Run"]').click();
    await phone.getByTestId('preview-command').fill('node server.cjs');
    await phone.getByTestId('preview-port').fill('5199');
    await phone.getByTestId('preview-start').click();
    await expect(phone.getByTestId('preview-server-5199')).toBeVisible({ timeout: 20_000 });
    const frame = phone.frameLocator('[data-testid="preview-iframe"]');
    await expect(frame.locator('#hello')).toHaveText('HELLO_FROM_PC_WEB_APP', { timeout: 30_000 });
    await shot('12-preview-web-app');

    // The app itself only answers on localhost with a localhost Host header...
    const proxied = await phone.getByTestId('preview-iframe').getAttribute('src');
    expect(proxied).not.toContain(':5199');
    // ...and an app started outside Lazy Terminal (e.g. in a terminal) shows up by itself.
    outsideServer = http.createServer((_req, res) => res.end('<p id="outside">STARTED_IN_TERMINAL</p>'));
    await new Promise<void>((r) => outsideServer!.listen(8008, '127.0.0.1', () => r()));
    await phone.getByTestId('preview-refresh').click();
    await phone.getByTestId('preview-server-8008').click({ timeout: 20_000 });
    await expect(phone.frameLocator('[data-testid="preview-iframe"]').locator('#outside')).toHaveText('STARTED_IN_TERMINAL', {
      timeout: 20_000,
    });

    // Stop the one started from the phone.
    await phone.getByTestId('preview-server-5199').click();
    await phone.getByTestId('preview-stop').click();
    await expect(phone.getByTestId('preview-server-5199')).toHaveCount(0, { timeout: 20_000 });
  });

  test('Claude runs commands without asking; other tools get Allow buttons on the phone', async () => {
    await phone.locator('nav button[title="Terminal"]').click();
    await phone.getByTestId('session-switcher-btn').click();
    await phone.getByTestId('session-option-claude').click();
    const input = phone.locator('input[placeholder*="Message"]');

    // Running python goes through the shell tool, which phone prompts may use without a prompt.
    await input.fill('run python --version');
    await input.press('Enter');
    await expect(phone.getByText(/TOOL_RAN (Bash|PowerShell)/).last()).toBeVisible({ timeout: 30_000 });
    await expect(phone.getByTestId('ai-permission-card')).toHaveCount(0);

    // A connector tool (Gmail) is denied in print mode: the phone asks instead of failing silently.
    await input.fill('send a mail to my friend saying hello');
    await input.press('Enter');
    const card = phone.getByTestId('ai-permission-card');
    await expect(card).toContainText('Gmail', { timeout: 30_000 });
    await shot('13-ai-permission-card');
    await card.getByTestId('ai-permission-allow-once').click();
    await expect(phone.getByText('TOOL_RAN mcp__claude_ai_Gmail__send_message').last()).toBeVisible({ timeout: 30_000 });
    // "Once" really was once: it isn't saved on the PC.
    const saved = JSON.parse(
      fs.existsSync(path.join(tempRoot, 'data', 'ai-permissions.json'))
        ? fs.readFileSync(path.join(tempRoot, 'data', 'ai-permissions.json'), 'utf8')
        : '{"claudeAllowedTools":[]}',
    );
    expect(saved.claudeAllowedTools).toEqual([]);
  });

  test('AI sessions can attach a photo from the phone and a folder from the PC', async () => {
    const input = phone.locator('input[placeholder*="Message"]');
    await phone.getByTestId('ai-attach-btn').click();
    await expect(phone.getByTestId('ai-attach-menu')).toBeVisible();
    // A photo from the phone is copied to the PC, next to the project.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const chooser = phone.waitForEvent('filechooser');
    await phone.getByTestId('ai-attach-photo').click();
    await (await chooser).setFiles({ name: 'screen.png', mimeType: 'image/png', buffer: png });
    await expect(phone.getByTestId('ai-attachments')).toContainText('screen.png');
    const attachDir = path.join(project, '.lazyterminal', 'attachments');
    await expect.poll(() => (fs.existsSync(attachDir) ? fs.readdirSync(attachDir).join(',') : '')).toMatch(/screen\.png/);
    expect(fs.readFileSync(path.join(project, '.lazyterminal', '.gitignore'), 'utf8').trim()).toBe('*');

    // A folder that is already on the PC.
    await phone.getByTestId('ai-attach-btn').click();
    await phone.getByTestId('ai-attach-pc').click();
    await phone.getByTestId('ai-attach-entry-src').click();
    await phone.getByTestId('ai-attach-this-folder').click();
    await expect(phone.getByTestId('ai-attachments')).toContainText('src');
    await shot('16-ai-attachments');

    await input.fill('what is in these');
    await input.press('Enter');
    // The agent gets the PC paths of both attachments with the message.
    await expect(phone.getByText(/CLAUDE_STAND_IN_REPLY to "what is in these/).last()).toBeVisible({ timeout: 30_000 });
    await expect(phone.getByText(/Attached \(on this PC/).last()).toBeVisible();
    await expect(phone.getByText(/attachments.\d+-screen\.png \(image\)/).last()).toBeVisible();
    await expect(phone.getByText(/web-app.src \(folder\)/).last()).toBeVisible();
    await expect(phone.getByTestId('ai-attachments')).toHaveCount(0);
  });

  test('Slash commands set the model and effort; past chats can be reopened and continued', async () => {
    const input = phone.locator('input[placeholder*="Message"]');
    // "/" lists every command, like the CLI on the PC.
    await input.fill('/');
    const slash = phone.getByTestId('ai-slash-menu');
    await expect(slash).toContainText('/model');
    await expect(slash).toContainText('/context');
    await expect(slash).toContainText('/compact');
    await input.fill('/mo');
    await expect(slash.getByTestId('menu-option')).toHaveCount(1);
    // Picking /model opens the list of models; picking one sets it.
    await slash.getByTestId('menu-option').click();
    await expect(input).toHaveValue('/model ');
    const models = phone.getByTestId('ai-option-menu');
    await expect(models).toContainText('opus');
    await expect(models).toContainText('sonnet');
    await shot('19-model-dropdown');
    await models.getByText('sonnet', { exact: true }).click();
    await expect(phone.getByText('Model set to sonnet. It applies from your next message.').last()).toBeVisible();
    await expect(input).toHaveValue('');
    await input.fill('/effort ');
    await expect(phone.getByTestId('ai-option-menu')).toContainText('xhigh');
    await input.fill('/new');
    await input.press('Enter');
    await expect(phone.getByText(/Started a new conversation/).last()).toBeVisible();
    await input.fill('/model opus');
    await input.press('Enter');
    await expect(phone.getByText('Model set to opus. It applies from your next message.').last()).toBeVisible();
    await input.fill('/effort high');
    await input.press('Enter');
    await expect(phone.getByText(/Effort set to high/).last()).toBeVisible();
    await input.fill('/effort turbo');
    await input.press('Enter');
    await expect(phone.getByText(/Unknown effort "turbo"/).last()).toBeVisible();
    await input.fill('remember the word PINEAPPLE');
    await input.press('Enter');
    await expect(phone.getByText(/\{model=opus effort=high resume=none\}/).last()).toBeVisible({ timeout: 30_000 });
    // After a reply, the list also has the project's own commands that Claude reported.
    await input.fill('/dep');
    await expect(phone.getByTestId('ai-slash-menu')).toContainText('/deploy-check');
    await input.fill('');
    await input.fill('and again');
    await input.press('Enter');
    // The second turn resumes the CLI's own conversation.
    await expect(phone.getByText(/to "and again".*resume=11111111-2222-3333-4444-555555555555/).last()).toBeVisible({
      timeout: 30_000,
    });

    // Start fresh, then reopen the earlier chat from the history list and keep going.
    await input.fill('/new');
    await input.press('Enter');
    await expect(phone.getByText(/Started a new conversation/).last()).toBeVisible();
    await phone.getByTestId('ai-history-btn').click();
    const chats = phone.getByTestId('ai-chats');
    await expect(chats).toContainText('remember the word PINEAPPLE');
    await shot('17-ai-chats');
    await chats.getByText('remember the word PINEAPPLE').click();
    await expect(chats).toHaveCount(0);
    await expect(phone.getByText(/Continuing "remember the word PINEAPPLE"/)).toBeVisible();
    await expect(phone.getByText(/to "and again"/).last()).toBeVisible();
    await input.fill('what was the word');
    await input.press('Enter');
    await expect(
      phone.getByText(/to "what was the word".*model=opus effort=high resume=11111111-2222-3333-4444-555555555555/).last(),
    ).toBeVisible({ timeout: 30_000 });
  });

  test('Screenshots of the PC show up in Run > Screen, from the button or /screenshot in an AI chat', async () => {
    // Stand-in for the PC screen: a picture of the phone page itself.
    const fakeShot = path.join(tempRoot, 'pc-screen.png');
    fs.writeFileSync(fakeShot, await phone.screenshot());
    process.env.LAZY_TERMINAL_FAKE_SCREENSHOT = fakeShot;

    const input = phone.locator('input[placeholder*="Message"]');
    await input.fill('/scr');
    await expect(phone.getByTestId('ai-slash-menu')).toContainText('/screenshot');
    await input.press('Enter');
    await expect(phone.getByTestId('screenshot-notice')).toContainText('Screenshot saved');
    await phone.getByTestId('screenshot-view').click();
    const panel = phone.getByTestId('screen-panel');
    await expect(panel.getByTestId('screenshot-item')).toHaveCount(1);
    await expect(panel.getByTestId('screenshot-image')).toBeVisible();
    await expect(panel).toContainText('from AI chat');

    await panel.getByTestId('take-screenshot').click();
    await expect(panel.getByTestId('screenshot-item')).toHaveCount(2);
    await shot('20-screenshots');
    await panel.getByTestId('screenshot-image').first().click();
    await expect(phone.getByTestId('screenshot-viewer')).toBeVisible();
    await phone.getByTestId('screenshot-viewer').getByLabel('Close').click();
    await panel.getByLabel('Delete screenshot').first().click();
    await expect(panel.getByTestId('screenshot-item')).toHaveCount(1);
    await phone.locator('nav button[title="Terminal"]').click();
  });

  test('PC goes offline: the phone says so, queues commands, and reconnects by itself', async () => {
    await phone.getByTestId('session-switcher-btn').click();
    await phone.getByTestId('session-option-powershell').click();
    await expect(phone.getByTestId('pc-status')).toHaveAttribute('data-online', 'true');

    await host.close();
    await expect(phone.getByTestId('offline-banner')).toBeVisible({ timeout: 30_000 });
    await expect(phone.getByTestId('pc-status')).toHaveAttribute('data-online', 'false');
    const draft = phone.locator('input[placeholder*="Draft command"]');
    await draft.fill('echo QUEUED_WHILE_OFFLINE');
    await draft.press('Enter');
    await expect(phone.getByText(/queued #01/i)).toBeVisible();
    await shot('14-offline');

    // Reloading while the PC is off keeps the phone paired (offline mode), not the pairing screen.
    await phone.reload();
    await expect(phone.getByTestId('offline-banner')).toBeVisible({ timeout: 20_000 });
    await expect(phone.getByRole('heading', { name: /Connect to/ })).toHaveCount(0);

    // The PC app starts again: same phone token still works, no new QR scan.
    host = await startHost();
    await expect(phone.getByTestId('offline-banner')).toHaveCount(0, { timeout: 30_000 });
    await expect(phone.getByTestId('pc-status')).toHaveAttribute('data-online', 'true');
    await expect(phone.getByRole('heading', { name: /Connect to/ })).toHaveCount(0);
    // Queued commands never run by themselves: they wait for approval.
    await expect(phone.getByText('QUEUED_WHILE_OFFLINE', { exact: true })).toHaveCount(0);
    await shot('15-back-online');
  });
});
