import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  clearObservedAuth,
  executeAiProviderTurn,
  hasClaudeAccountLoginOnPc,
  inspectProviderAuth,
  resolveNodeRuntime,
  resolveWindowsExecutableSpawn,
} from '../aiProviders';
import { PairingManager, buildPairingAppLink, buildPairingQrPayload, describeClientDevice } from '../pairingManager';
import { renderPairLandingPage, resolvePairLanding } from '../pairLandingPage';
import { loadHostConfig } from '../config';
import { createHostLogger } from '../logger';
import { parsePairingPayload } from '../../utils/pairingLink';

/**
 * Agent turns against stand-in CLIs that print what the real ones print, so the parsing,
 * session resume and error paths are checked without a paid account.
 */
describe('AI agent turns (Codex JSONL, Antigravity JSON) with stand-in CLIs', () => {
  let dir: string;

  const writeFakeCli = (name: string, body: string): string => {
    if (process.platform === 'win32') {
      // Windows can't run a shebang script: write an npm-style .cmd shim, which the host runs
      // with node directly (no cmd.exe quoting), exactly like real npm-installed CLIs.
      fs.writeFileSync(path.join(dir, `${name}.cjs`), `${body}\n`, 'utf8');
      const shim = path.join(dir, `${name}.cmd`);
      fs.writeFileSync(shim, `@ECHO off\r\nnode "%~dp0\\${name}.cjs" %*\r\n`, 'utf8');
      return shim;
    }
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!${process.execPath}\n${body}\n`, 'utf8');
    fs.chmodSync(file, 0o755);
    return file;
  };

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-agent-'));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const run = async (providerId: 'codex' | 'antigravity' | 'claude', exe: string, input: string, sessionId?: string) => {
    const lines: Array<{ type: string; content: string }> = [];
    const res = await executeAiProviderTurn({
      providerId,
      executablePath: exe,
      rawInput: input,
      workingDir: dir,
      providerSessionId: sessionId,
      augmentedPath: process.env.PATH || '',
      timeoutMs: 20_000,
      onLine: (type, content) => lines.push({ type, content }),
    });
    return { res, lines };
  };

  it('Codex: prompt reaches the CLI as argv, answer and thread id come back, next turn resumes it', async () => {
    const codex = writeFakeCli(
      'codex',
      `const a = process.argv.slice(2);
       const prompt = a[a.length - 1];
       const resumeAt = a.indexOf('resume');
       const thread = resumeAt >= 0 ? a[resumeAt + 2] : 'thread-123';
       const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
       out({ type: 'thread.started', thread_id: thread });
       out({ type: 'turn.started' });
       out({ type: 'item.started', item: { id: '1', type: 'command_execution', command: 'dir', status: 'in_progress' } });
       out({ type: 'item.completed', item: { id: '2', type: 'agent_message', text: 'ARGS=' + a.join('|') + '\\nECHO:' + prompt } });
       out({ type: 'turn.completed', usage: {} });`,
    );

    const first = await run('codex', codex, 'fix the "login" bug & add tests');
    assert.equal(first.res.exitCode, 0);
    assert.equal(first.res.nextProviderSessionId, 'thread-123');
    const answer = first.lines.filter((l) => l.type === 'output').map((l) => l.content).join('\n');
    assert.match(answer, /ECHO:fix the "login" bug & add tests/);
    assert.match(answer, /ARGS=exec\|--json\|--skip-git-repo-check\|--sandbox\|workspace-write\|--\|/);
    assert.ok(first.lines.some((l) => l.type === 'system' && l.content.includes('[Codex runs] dir')));

    const second = await run('codex', codex, 'now explain it', 'thread-123');
    assert.equal(second.res.nextProviderSessionId, 'thread-123');
    assert.match(second.lines.map((l) => l.content).join('\n'), /resume\|--\|thread-123\|now explain it/);
  });

  it('Codex: turn.failed is shown as an error and the session id is kept', async () => {
    const codex = writeFakeCli(
      'codex-fail',
      `process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'x' }) + '\\n');
       process.stdout.write(JSON.stringify({ type: 'turn.failed', error: { message: 'usage limit reached' } }) + '\\n');
       process.exit(1);`,
    );
    const { res, lines } = await run('codex', codex, 'hi', 'keep-me');
    assert.notEqual(res.exitCode, 0);
    assert.equal(res.nextProviderSessionId, 'keep-me');
    assert.ok(lines.some((l) => l.type === 'error' && l.content.includes('usage limit reached')));
  });

  it('Codex: not signed in gives a sign-in hint, not silence', async () => {
    const codex = writeFakeCli('codex-auth', `console.error('Error: Not logged in. Run codex login'); process.exit(1);`);
    const { res, lines } = await run('codex', codex, 'hi');
    assert.notEqual(res.exitCode, 0);
    assert.ok(lines.some((l) => l.type === 'error' && /not signed in/i.test(l.content)));
  });

  it('Antigravity: JSON envelope answer and conversation id, resumed with --conversation', async () => {
    const agy = writeFakeCli(
      'agy',
      `const a = process.argv.slice(2);
       const conv = a.includes('--conversation') ? a[a.indexOf('--conversation') + 1] : 'conv-9';
       process.stdout.write(JSON.stringify({ conversation_id: conv, status: 'success', response: 'agy got: ' + a.join(' ') }));`,
    );
    const first = await run('antigravity', agy, 'list files');
    assert.equal(first.res.exitCode, 0);
    assert.equal(first.res.nextProviderSessionId, 'conv-9');
    assert.match(first.lines.map((l) => l.content).join('\n'), /agy got: --output-format json -p list files/);
    const second = await run('antigravity', agy, 'and again', 'conv-9');
    assert.match(second.lines.map((l) => l.content).join('\n'), /--conversation conv-9 -p and again/);
  });

  it('Antigravity: auth error explains how to sign in', async () => {
    const agy = writeFakeCli('agy-auth', `console.error('authentication required'); process.exit(1);`);
    const { res, lines } = await run('antigravity', agy, 'hi');
    assert.notEqual(res.exitCode, 0);
    assert.ok(lines.some((l) => l.type === 'error' && /run "agy" once/.test(l.content)));
  });

  it('Antigravity: the PC sign-in is learned from prompts (ready -> signed in, or -> sign-in needed)', async () => {
    clearObservedAuth();
    const okAgy = writeFakeCli('agy-ok', `process.stdout.write(JSON.stringify({ conversation_id: 'c', response: 'hello' }));`);
    assert.equal(inspectProviderAuth('antigravity', okAgy).authStatus, 'unknown');
    await run('antigravity', okAgy, 'hi');
    assert.equal(inspectProviderAuth('antigravity', okAgy).authStatus, 'authenticated');
    const badAgy = writeFakeCli('agy-signed-out', `console.error('authentication required'); process.exit(1);`);
    await run('antigravity', badAgy, 'hi');
    assert.equal(inspectProviderAuth('antigravity', badAgy).authStatus, 'unauthenticated');
    clearObservedAuth();
  });

  it('Claude: an account sign-in on the PC counts as signed in, and wins over an API key', async () => {
    const prev = { dir: process.env.CLAUDE_CONFIG_DIR, key: process.env.ANTHROPIC_API_KEY, base: process.env.ANTHROPIC_BASE_URL };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-claude-cfg-'));
    try {
      process.env.CLAUDE_CONFIG_DIR = dir;
      process.env.ANTHROPIC_API_KEY = 'sk-ant-unit-test';
      const claude = writeFakeCli(
        'claude-env',
        `const r = 'key=' + (process.env.ANTHROPIC_API_KEY ? 'set' : 'unset') + ' base=' + (process.env.ANTHROPIC_BASE_URL || 'none') + ' args=' + process.argv.slice(2).join(' ');
         process.stdout.write(JSON.stringify({ type: 'assistant', session_id: 's', message: { content: [{ type: 'text', text: r }] } }) + '\\n');`,
      );
      // No account sign-in yet: the API key the person configured is used.
      assert.equal(hasClaudeAccountLoginOnPc(), false);
      let out = await run('claude', claude, 'hi');
      assert.match(out.lines.map((l) => l.content).join('\n'), /key=set/);

      fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'r' } }));
      assert.equal(hasClaudeAccountLoginOnPc(), true);
      const auth = inspectProviderAuth('claude', claude);
      assert.equal(auth.authStatus, 'authenticated');
      assert.match(auth.authDetail || '', /Claude account/);
      out = await run('claude', claude, 'hi');
      assert.match(out.lines.map((l) => l.content).join('\n'), /key=unset/);
      assert.doesNotMatch(out.lines.map((l) => l.content).join('\n'), /--model/);

      // Claude Code pointed at OpenRouter on the PC: phone runs still use the Claude account.
      process.env.ANTHROPIC_BASE_URL = 'https://openrouter.ai/api';
      fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ model: 'openrouter/free' }));
      out = await run('claude', claude, 'hi');
      const text = out.lines.map((l) => l.content).join('\n');
      assert.match(text, /base=none/);
      assert.match(text, /--model sonnet/);
      // A Claude model in settings is left alone.
      fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ model: 'opus' }));
      out = await run('claude', claude, 'hi');
      assert.doesNotMatch(out.lines.map((l) => l.content).join('\n'), /--model/);
    } finally {
      if (prev.dir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = prev.dir;
      if (prev.key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prev.key;
      if (prev.base === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = prev.base;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('npm .cmd shims run under real Node, never the desktop app exe (no "Another instance" exit)', () => {
    // Outside Electron, process.execPath is Node itself.
    assert.equal(resolveNodeRuntime().command, process.execPath);
    const versions = process.versions as Record<string, string | undefined>;
    const original = versions.electron;
    try {
      Object.defineProperty(process.versions, 'electron', { value: '45.0.0', configurable: true });
      const rt = resolveNodeRuntime();
      // Either a real node found on PATH, or Electron forced into plain-Node mode.
      assert.ok(/^node(\.exe)?$/i.test(path.basename(rt.command)) || rt.env?.ELECTRON_RUN_AS_NODE === '1');
    } finally {
      if (original === undefined) delete versions.electron;
      else Object.defineProperty(process.versions, 'electron', { value: original, configurable: true });
    }
    if (process.platform === 'win32') {
      const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-shim-'));
      fs.mkdirSync(path.join(shimDir, 'node_modules', 'x', 'bin'), { recursive: true });
      fs.writeFileSync(path.join(shimDir, 'node_modules', 'x', 'bin', 'x.js'), '');
      fs.writeFileSync(path.join(shimDir, 'x.cmd'), '@"%~dp0\\node_modules\\x\\bin\\x.js" %*\r\n');
      const spec = resolveWindowsExecutableSpawn(path.join(shimDir, 'x.cmd'), ['hi']);
      assert.ok(spec.resolvedViaNodeShim);
      assert.deepEqual(spec.args.slice(-1), ['hi']);
    }
  });
});

describe('Pairing QR payload and phone connection state', () => {
  const makeManager = (now: { t: number }) => {
    const config = { ...loadHostConfig(), hostPort: 9871, pairingTtlSeconds: 300 };
    return new PairingManager(config, createHostLogger({ silent: true }), { nowFn: () => now.t });
  };

  it('QR payload round-trips through the phone parser and carries address, port and code', () => {
    const payload = buildPairingQrPayload({ ip: '192.168.1.20', port: 9871, pairingKey: '123-456', hostName: 'MY-PC' });
    const parsed = parsePairingPayload(payload);
    assert.ok(parsed.ok);
    if (parsed.ok) {
      assert.equal(parsed.target.hostUrl, 'http://192.168.1.20:9871');
      assert.equal(parsed.target.code, '123456');
      assert.equal(parsed.target.hostName, 'MY-PC');
    }
  });

  it('QR payload is a plain http link to the PC (any camera app can open it)', () => {
    const payload = buildPairingQrPayload({ ip: '192.168.1.20', port: 9871, pairingKey: '123-456', hostName: 'MY-PC' });
    assert.equal(payload, 'http://192.168.1.20:9871/pair?v=1&code=123456&name=MY-PC');
    const app = buildPairingAppLink({ ip: '192.168.1.20', port: 9871, pairingKey: '123-456', hostName: 'MY-PC' });
    const parsed = parsePairingPayload(app);
    assert.ok(parsed.ok && parsed.target.hostUrl === 'http://192.168.1.20:9871' && parsed.target.code === '123456');
  });

  it('PC /pair page hands the address the phone used and the QR code to the app, and nothing else', () => {
    const base = { fallbackIp: '192.168.1.20', port: 9871, hostName: 'MY-PC' };
    const landing = resolvePairLanding({ ...base, requestHost: '10.0.0.7:9871', query: { code: '654321', name: 'Desk' } });
    assert.ok(landing);
    assert.equal(landing!.address, 'http://10.0.0.7:9871');
    assert.ok(landing!.intentLink.startsWith('intent://pair?'));
    assert.ok(landing!.intentLink.includes('host=10.0.0.7') && landing!.intentLink.includes('code=654321'));
    assert.ok(landing!.intentLink.includes(';package=com.lazyterm.app;'));
    // A public Host header is never put in the link; the PC's own LAN address is used.
    const pub = resolvePairLanding({ ...base, requestHost: 'evil.example.com', query: { code: '654321' } });
    assert.equal(pub!.address, 'http://192.168.1.20:9871');
    // No code in the link: no code on the page (the page never reveals the PC's current code).
    assert.equal(resolvePairLanding({ ...base, requestHost: '10.0.0.7', query: {} }), null);
    assert.equal(resolvePairLanding({ ...base, requestHost: '10.0.0.7', query: { code: '12' } }), null);
    const html = renderPairLandingPage(resolvePairLanding({ ...base, requestHost: '10.0.0.7', query: { code: '654321', name: '<script>x' } }));
    assert.ok(!html.includes('<script>x'));
    assert.ok(!renderPairLandingPage(null).includes('intent://'));
  });

  it('phone parser rejects foreign or malformed QR codes', () => {
    for (const bad of [
      'https://example.com',
      'lazyterminal://pair?host=8.8.8.8&port=9871&code=123456',
      'lazyterminal://pair?host=192.168.1.2&port=99999&code=123456',
      'lazyterminal://pair?host=192.168.1.2&port=9871&code=12',
      'lazyterminal://evil?host=192.168.1.2&port=9871&code=123456',
      'javascript:alert(1)',
      '',
    ]) {
      assert.equal(parsePairingPayload(bad).ok, false, bad);
    }
    assert.ok(parsePairingPayload('relay://pair?host=10.0.0.5&port=9871&key=123-456').ok);
  });

  it('state is Disconnected until a phone pairs, Connecting during an attempt, Connected only while heartbeats arrive', () => {
    const now = { t: 1_000_000 };
    const pm = makeManager(now);
    assert.equal(pm.getConnectionSnapshot().state, 'disconnected');

    pm.recordConnectAttempt('Pixel 7 (Android 14)');
    assert.equal(pm.getConnectionSnapshot().state, 'connecting');
    now.t += 25_000;
    assert.equal(pm.getConnectionSnapshot().state, 'disconnected', 'abandoned attempt expires');

    const key = pm.getCurrentKeyEnvelope().pairingKey;
    const res = pm.connectToHost({ pairingKey: key, deviceLabel: 'Pixel 7 (Android 14)' });
    assert.ok(res.success);
    assert.equal(pm.getConnectionSnapshot().state, 'connected');
    assert.equal(pm.getConnectionSnapshot().phones[0].label, 'Pixel 7 (Android 14)');
    assert.notEqual(pm.getCurrentKeyEnvelope().pairingKey, key, 'code is single use');
    assert.equal(pm.connectToHost({ pairingKey: key }).success, false);

    now.t += 10_000;
    assert.ok(pm.validateSessionToken(res.sessionToken)); // heartbeat
    now.t += 10_000;
    assert.equal(pm.getConnectionSnapshot().state, 'connected');
    now.t += 16_000; // no heartbeat for longer than the window
    assert.equal(pm.getConnectionSnapshot().state, 'disconnected');

    assert.ok(pm.validateSessionToken(res.sessionToken)); // phone comes back
    assert.equal(pm.getConnectionSnapshot().state, 'connected');
    assert.ok(pm.markSessionAway(res.sessionToken)); // app closed
    assert.equal(pm.getConnectionSnapshot().state, 'disconnected');
    assert.ok(pm.isSessionTokenKnown(res.sessionToken), 'reopening the app can resume');

    pm.setHostServerStatus('restart');
    assert.equal(pm.validateSessionToken(res.sessionToken), false, 'restart ends sessions');
    assert.equal(pm.getConnectionSnapshot().state, 'disconnected');
  });

  it('keeps a phone paired across a page reload (away beacon, then the PC screen polls)', () => {
    const now = { t: Date.now() };
    const pm = makeManager(now);
    const res = pm.connectToHost({ pairingKey: pm.getCurrentKeyEnvelope().pairingKey });
    assert.ok(res.success);
    assert.ok(pm.markSessionAway(res.sessionToken)); // page unload sends the away beacon
    now.t += 500;
    assert.ok(pm.validateSessionToken(res.sessionToken), 'late heartbeat from the closing page');
    assert.equal(pm.getConnectionSnapshot().state, 'disconnected', 'a late request does not revive it');
    now.t += 3_000;
    assert.ok(pm.validateSessionToken(res.sessionToken), 'reloaded page resumes with its token');
    assert.equal(pm.getConnectionSnapshot().state, 'connected');
  });

  it('names the phone from its browser user agent', () => {
    assert.equal(
      describeClientDevice('Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A; wv) AppleWebKit/537.36'),
      'Pixel 7 (Android 14)',
    );
    assert.equal(describeClientDevice('whatever', 'My Phone<script>'), 'My Phonescript');
  });
});
