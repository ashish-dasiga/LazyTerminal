import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const TOKEN = 'ghp_unitTestToken0123456789abcdefABCD';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-gh-'));
let server: http.Server;
const created: string[] = [];

before(async () => {
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end('{"message":"Bad credentials"}');
    }
    if (req.method === 'GET' && req.url === '/user') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ login: 'octo', name: null, html_url: 'https://github.com/octo' }));
    }
    if (req.method === 'POST' && req.url === '/user/repos') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const { name, private: priv } = JSON.parse(body);
        if (created.includes(name)) {
          res.writeHead(422, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] }));
        }
        created.push(name);
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ full_name: `octo/${name}`, html_url: `https://github.com/octo/${name}`, clone_url: `https://github.com/octo/${name}.git`, private: priv, default_branch: 'main' }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.LAZY_TERMINAL_DATA_DIR = dataDir;
  process.env.LAZY_TERMINAL_GITHUB_API = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('GitHub connector: token is verified, stored privately, and exported for git', async () => {
  const gh = await import('../githubConnector');
  assert.equal((await gh.getGithubStatus()).connected, false);
  await assert.rejects(gh.connectGithub('not a token'), /does not look like a GitHub token/);
  await assert.rejects(gh.connectGithub('ghp_wrongTokenwrongTokenwrongToken00'), /rejected the token/);

  const user = await gh.connectGithub(TOKEN);
  assert.equal(user.login, 'octo');
  const stored = path.join(dataDir, 'github.json');
  assert.ok(fs.existsSync(stored));
  if (process.platform !== 'win32') assert.equal(fs.statSync(stored).mode & 0o077, 0);
  assert.equal(process.env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
  assert.match(process.env.GIT_CONFIG_VALUE_0 || '', /^AUTHORIZATION: basic /);
  assert.equal((await gh.getGithubStatus()).user?.login, 'octo');

  const repo = await gh.createGithubRepo({ name: 'from-phone' });
  assert.equal(repo.fullName, 'octo/from-phone');
  assert.equal(repo.private, true);
  await assert.rejects(gh.createGithubRepo({ name: 'from-phone' }), /already exists/);
  await assert.rejects(gh.createGithubRepo({ name: 'bad name!' }), /letters, numbers/);

  gh.disconnectGithub();
  assert.equal(fs.existsSync(stored), false);
  assert.equal(process.env.GIT_CONFIG_COUNT, undefined);
  await assert.rejects(gh.createGithubRepo({ name: 'x' }), /Connect GitHub first/);
});
