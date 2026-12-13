import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHostCompanionServer } from '../src/host/companionServer';

/** Raw request so Host/Origin headers can be set exactly as a browser or attacker would. */
function get(port: number, urlPath: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('PC-only endpoints refuse web pages and DNS rebinding', () => {
  let host: Awaited<ReturnType<typeof startHostCompanionServer>>;
  before(async () => {
    process.env.LAZY_TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-trust-'));
    host = await startHostCompanionServer({ hostBind: '127.0.0.1', hostPort: 0, defaultWorkspaceRoot: process.cwd() }, { silentLogger: true });
  });
  after(async () => {
    await host.close();
  });

  test('the PC app itself (same origin) sees the dashboard with the pairing code', async () => {
    const r = await get(host.port, '/api/v1/host/dashboard', { Host: `127.0.0.1:${host.port}`, Origin: `http://127.0.0.1:${host.port}` });
    assert.equal(r.status, 200);
    assert.match(r.body, /pairingKey|pairingCode|code/i);
    const direct = await get(host.port, '/api/v1/host/dashboard', { Host: `localhost:${host.port}` });
    assert.equal(direct.status, 200);
  });

  test('a web page open on the PC cannot read it', async () => {
    const r = await get(host.port, '/api/v1/host/dashboard', { Host: `127.0.0.1:${host.port}`, Origin: 'https://evil.example' });
    assert.notEqual(r.status, 200);
    const noOrigin = await get(host.port, '/api/v1/host/dashboard', {
      Host: `127.0.0.1:${host.port}`,
      'Sec-Fetch-Site': 'cross-site',
    });
    assert.notEqual(noOrigin.status, 200);
    const key = await get(host.port, '/api/v1/pairing/key', { Host: `127.0.0.1:${host.port}`, Origin: 'https://evil.example' });
    assert.notEqual(key.status, 200);
  });

  test('DNS rebinding (attacker host name pointing at 127.0.0.1) is refused', async () => {
    const r = await get(host.port, '/api/v1/host/dashboard', { Host: `evil.example:${host.port}` });
    assert.notEqual(r.status, 200);
    const key = await get(host.port, '/api/v1/pairing/key', { Host: `evil.example:${host.port}` });
    assert.notEqual(key.status, 200);
  });
});
