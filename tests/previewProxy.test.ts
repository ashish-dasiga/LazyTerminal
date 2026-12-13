import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { previewProxy } from '../src/host/previewProxy';
import { claudePermissionArgs, grantToolsOnce, updateAiPermissionSettings } from '../src/host/aiPermissions';

describe('Preview proxy and AI permissions', () => {
  test('proxy forwards to a localhost-only app with a localhost Host header', async () => {
    const app = http.createServer((req, res) => {
      res.end(`host=${req.headers.host}`);
    });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', () => r()));
    const port = (app.address() as AddressInfo).port;
    previewProxy.configure('127.0.0.1');
    const proxyPort = await previewProxy.ensureProxy(port);
    assert.notEqual(proxyPort, port);
    const body = await (await fetch(`http://127.0.0.1:${proxyPort}/`)).text();
    assert.equal(body, `host=localhost:${port}`);
    previewProxy.closeProxy(port);
    app.close();
  });

  test('only the PC itself and paired phones may open previews', () => {
    assert.equal(previewProxy.isAllowed('127.0.0.1'), true);
    assert.equal(previewProxy.isAllowed('::ffff:192.168.1.50'), false);
    previewProxy.allowAddress('::ffff:192.168.1.50');
    assert.equal(previewProxy.isAllowed('192.168.1.50'), true);
    previewProxy.revokeAll();
    assert.equal(previewProxy.isAllowed('192.168.1.50'), false);
  });

  test('Claude from the phone may run commands; "once" grants are used up; allow-all bypasses', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-perm-'));
    const saved = process.env.LAZY_TERMINAL_DATA_DIR;
    process.env.LAZY_TERMINAL_DATA_DIR = dir;
    try {
      const args = claudePermissionArgs();
      const allowed = args[args.indexOf('--allowedTools') + 1].split(',');
      assert.ok(allowed.includes('Bash') && allowed.includes('PowerShell'));
      assert.equal(args[args.indexOf('--permission-mode') + 1], 'acceptEdits');

      grantToolsOnce(['mcp__claude_ai_Gmail__send_message']);
      assert.ok(claudePermissionArgs().join(' ').includes('mcp__claude_ai_Gmail__send_message'));
      assert.ok(!claudePermissionArgs().join(' ').includes('mcp__claude_ai_Gmail__send_message'));

      updateAiPermissionSettings({ allowTools: ['mcp__claude_ai_Gmail__search_threads'] });
      assert.ok(claudePermissionArgs().join(' ').includes('mcp__claude_ai_Gmail__search_threads'));

      updateAiPermissionSettings({ claudeMode: 'allow_all' });
      assert.deepEqual(claudePermissionArgs(), ['--permission-mode', 'bypassPermissions']);
    } finally {
      if (saved === undefined) delete process.env.LAZY_TERMINAL_DATA_DIR;
      else process.env.LAZY_TERMINAL_DATA_DIR = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
