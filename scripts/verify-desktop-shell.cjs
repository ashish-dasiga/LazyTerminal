// Smoke test for the packaged desktop shell: launches Electron on dist-electron/main.cjs, then
//  1. checks the window shows the PC host dashboard (QR code, address with port, pairing code,
//     real phone state) and never the phone UI or fake window controls;
//  2. pairs like a phone would and sends a prompt to a stand-in "codex" CLI installed the way npm
//     installs it (codex.cmd + codex.js on Windows). Inside Electron this used to start a second
//     copy of the app ("Another instance is already running. Exiting redundant process.") instead
//     of Codex, so the prompt never reached it.
// Run after `npm run build:exe` (or after the build steps 1-2 of it).
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');

function makeFakeCodex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-fake-codex-'));
  const pkgDir = path.join(dir, 'node_modules', '@openai', 'codex', 'bin');
  fs.mkdirSync(pkgDir, { recursive: true });
  const js = path.join(pkgDir, 'codex.js');
  fs.writeFileSync(
    js,
    [
      "const a = process.argv.slice(2);",
      "if (a[0] === '--version') { console.log('codex-cli 0.0.0-fake'); process.exit(0); }",
      "if (a[0] === 'login' && a[1] === 'status') { console.log('Logged in using ChatGPT'); process.exit(0); }",
      "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
      "out({ type: 'thread.started', thread_id: 'fake-thread-1' });",
      "out({ type: 'item.completed', item: { id: '1', type: 'agent_message', text: 'FAKE_CODEX_OK: ' + a[a.length - 1] + ' | electron=' + Boolean(process.versions.electron) } });",
      "out({ type: 'turn.completed', usage: {} });",
    ].join('\n'),
  );
  if (process.platform === 'win32') {
    // Same shape as the shim npm writes for global packages.
    fs.writeFileSync(
      path.join(dir, 'codex.cmd'),
      [
        '@ECHO off',
        'GOTO start',
        ':find_dp0',
        'SET dp0=%~dp0',
        'EXIT /b',
        ':start',
        'SETLOCAL',
        'CALL :find_dp0',
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ') ELSE (',
        '  SET "_prog=node"',
        '  SET PATHEXT=%PATHEXT:;.JS;=;%',
        ')',
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
        '',
      ].join('\r\n'),
    );
  } else {
    const sh = path.join(dir, 'codex');
    fs.writeFileSync(sh, `#!/bin/sh\nexec node "${js}" "$@"\n`);
    fs.chmodSync(sh, 0o755);
  }
  return dir;
}

async function api(base, p, opts = {}) {
  const res = await fetch(`${base}${p}`, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  if (!res.ok) throw new Error(`${p} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  return json;
}

(async () => {
  const main = path.join(__dirname, '..', 'dist-electron', 'main.cjs');
  assert.ok(fs.existsSync(main), 'dist-electron/main.cjs is missing; build first');
  const args = [main];
  if (process.platform === 'linux') args.unshift('--no-sandbox');
  const port = process.env.LAZY_TERMINAL_HOST_PORT || '9871';
  const fakeDir = makeFakeCodex();
  const app = await electron.launch({
    args,
    env: {
      ...process.env,
      LAZY_TERMINAL_HOST_PORT: port,
      PATH: `${fakeDir}${path.delimiter}${process.env.PATH || ''}`,
    },
  });
  try {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.waitForSelector('[data-testid="pairing-qr"] svg', { timeout: 20000 });
    console.log('Window URL:', win.url());

    // Everything to connect a phone is on the main screen.
    const url = (await win.getByTestId('connection-url').textContent()).trim();
    assert.match(url, new RegExp(`^http://[\\d.]+:${port}$`), `connection URL must include the port: ${url}`);
    const code = (await win.getByTestId('pairing-code').textContent()).trim();
    assert.match(code, /^\d{3}-\d{3}$/, `pairing code shown: ${code}`);
    const qr = await win.locator('[data-testid="pairing-qr"] svg').getAttribute('data-qr-value');
    assert.ok(qr.startsWith('lazyterminal://pair?') && qr.includes(`port=${port}`) && qr.includes(`code=${code.replace('-', '')}`), `QR payload: ${qr}`);
    assert.strictEqual(await win.getByTestId('phone-connection').getAttribute('data-state'), 'disconnected');

    // No phone UI, no "connect to phone" mode, no fake window buttons.
    for (const text of ['Switch to Mobile App', 'Pair Local Session', 'Connect to Phone', '✕']) {
      assert.strictEqual(await win.getByText(text, { exact: true }).count(), 0, `"${text}" must not be shown`);
    }

    // Even a forced attempt to open the phone view must land back on the PC host view.
    await win.goto(win.url().replace('view=laptop', 'view=mobile'));
    await win.waitForSelector('[data-testid="pairing-qr"] svg', { timeout: 20000 });

    const shot = process.env.LAZY_TERMINAL_SCREENSHOT_DIR;
    if (shot) {
      fs.mkdirSync(shot, { recursive: true });
      await win.screenshot({ path: path.join(shot, 'desktop_shell.png') });
    }

    // Pair like a phone and send a prompt to (stand-in) Codex through the packaged app.
    const base = `http://127.0.0.1:${port}`;
    const pair = await api(base, '/api/v1/tunnel/connect', { method: 'POST', body: { pairingKey: code } });
    assert.ok(pair.success && pair.sessionToken, 'pairing failed');
    await win.waitForFunction(
      () => document.querySelector('[data-testid="phone-connection"]')?.getAttribute('data-state') === 'connected',
      null,
      { timeout: 10000 },
    );
    const session = await api(base, '/api/v1/pty/sessions', {
      method: 'POST',
      token: pair.sessionToken,
      body: { title: 'Codex CLI', type: 'codex' },
    });
    const turn = await api(base, `/api/v1/pty/sessions/${encodeURIComponent(session.id)}/input`, {
      method: 'POST',
      token: pair.sessionToken,
      body: { command: 'say hello & quote "this"', workingDir: '' },
    });
    const all = turn.lines.map((l) => `${l.type}: ${l.content}`).join('\n');
    console.log(all);
    assert.ok(!/Another instance is already running/i.test(all), 'Codex launch started a second app instance');
    assert.ok(all.includes('FAKE_CODEX_OK: say hello & quote "this"'), 'prompt did not reach codex');
    assert.ok(all.includes('electron=false'), 'codex.js must run under real Node, not the Electron app');
    assert.strictEqual(turn.exitCode, 0);

    // The default shell works: PowerShell on Windows, the user's zsh/bash on a Mac.
    const sessions = await api(base, '/api/v1/pty/sessions', { token: pair.sessionToken });
    const list = Array.isArray(sessions) ? sessions : sessions.sessions || [];
    const shellSession = list.find((s) => s.id === 'sess-pwsh');
    console.log('Default shell session:', shellSession && shellSession.title);
    if (process.platform === 'darwin') {
      assert.ok(shellSession && /^Terminal \((zsh|bash)\)$/.test(shellSession.title), `Mac shell title: ${shellSession && shellSession.title}`);
      assert.ok(!list.some((s) => s.type === 'cmd'), 'A Mac must not offer Command Prompt');
    }
    const shellTurn = await api(base, '/api/v1/pty/sessions/sess-pwsh/input', {
      method: 'POST',
      token: pair.sessionToken,
      body: { command: 'echo LT_SHELL_OK', workingDir: '' },
    });
    const shellOut = shellTurn.lines.map((l) => `${l.type}: ${l.content}`).join('\n');
    console.log(shellOut);
    assert.ok(shellOut.includes('LT_SHELL_OK'), 'default shell did not run the command');

    await api(base, '/api/v1/tunnel/disconnect', { method: 'POST', token: pair.sessionToken });
    console.log('PASS: desktop shell shows only the PC host dashboard, and Codex prompts reach the CLI');
  } finally {
    await app.close();
    fs.rmSync(fakeDir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
