import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';

const TOKEN = 'ghp_unitTestToken0123456789abcdefABCD';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-gh-'));
let server: http.Server;
const created: string[] = [];
let remotesDir = '';

function git(args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, { encoding: 'utf8', env: env || process.env });
}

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
    if (req.method === 'GET' && req.url?.startsWith('/user/repos?')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify(
          created.map((name) => ({
            full_name: `octo/${name}`,
            name,
            owner: { login: 'octo' },
            private: true,
            description: null,
            html_url: `https://github.com/octo/${name}`,
            updated_at: '2026-12-08T00:00:00Z',
          })),
        ),
      );
    }
    if (req.method === 'POST' && req.url === '/user/repos') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const { name, private: priv, auto_init } = JSON.parse(body);
        if (auto_init && remotesDir) {
          // Act like GitHub: a repository created with a README can be cloned straight away.
          const bare = path.join(remotesDir, 'octo', `${name}.git`);
          const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-gh-init-'));
          git(['init', '-q', '-b', 'main', work]);
          fs.writeFileSync(path.join(work, 'README.md'), `# ${name}\n`);
          git(['-C', work, 'add', '.']);
          git(['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init']);
          git(['clone', '-q', '--bare', work, bare]);
        }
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

test('GitHub connector: signs in with the credential helper already on the PC', async () => {
  const gh = await import('../githubConnector');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-gh-home-'));
  const saved = { ...process.env };
  try {
    // No GitHub CLI login, and a credential helper that knows the GitHub password (like GCM after a browser login).
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;
    process.env.GH_CONFIG_DIR = path.join(home, 'gh');
    process.env.HOME = home;
    process.env.GIT_CONFIG_GLOBAL = path.join(home, '.gitconfig');
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    fs.writeFileSync(
      process.env.GIT_CONFIG_GLOBAL,
      `[credential]\n\thelper = "!f() { test \\"$1\\" = get && echo username=octo && echo password=${TOKEN}; }; f"\n`,
    );
    const { user, source } = await gh.signInWithLocalGithub(false);
    assert.equal(user.login, 'octo');
    assert.equal(source, 'Git Credential Manager');
    assert.equal((await gh.getGithubStatus()).connected, true);

    // A helper with nothing stored means "not signed in yet".
    gh.disconnectGithub();
    fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[credential]\n\thelper = "!f() { :; }; f"\n');
    await assert.rejects(gh.signInWithLocalGithub(false), /No GitHub sign-in found/);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('GitHub connector: lists repositories, clones one, and create+clone is one call', async () => {
  const gh = await import('../githubConnector');
  remotesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-gh-remotes-'));
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-gh-clones-'));
  const savedHost = process.env.LAZY_TERMINAL_GITHUB_GIT_HOST;
  process.env.LAZY_TERMINAL_GITHUB_GIT_HOST = `file://${remotesDir}/`;
  try {
    await gh.connectGithub(TOKEN);

    const made = await gh.createGithubRepo({ name: 'phone-app', cloneTo: parent });
    assert.equal(made.clonedTo, path.join(parent, 'phone-app'));
    assert.ok(fs.existsSync(path.join(parent, 'phone-app', 'README.md')));

    const repos = await gh.listGithubRepos();
    assert.ok(repos.some((r) => r.fullName === 'octo/phone-app' && r.owner === 'octo'));

    // Clone by URL into another folder; a non-empty destination is refused.
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-gh-clones2-'));
    const cloned = await gh.cloneGithubRepo({ repo: 'https://github.com/octo/phone-app.git', parentDir: other });
    assert.equal(cloned.fullName, 'octo/phone-app');
    assert.match(git(['-C', cloned.path, 'log', '--oneline']), /init/);
    await assert.rejects(gh.cloneGithubRepo({ repo: 'octo/phone-app', parentDir: other }), /already exists/);
    await assert.rejects(gh.cloneGithubRepo({ repo: 'octo/missing', parentDir: other }), /Could not clone|git clone failed/);
    await assert.rejects(gh.cloneGithubRepo({ repo: '../../etc', parentDir: other }), /owner\/name/);
    fs.rmSync(other, { recursive: true, force: true });

    assert.deepEqual(gh.parseRepoRef('git@github.com:octo/x.git'), { owner: 'octo', name: 'x' });
  } finally {
    if (savedHost === undefined) delete process.env.LAZY_TERMINAL_GITHUB_GIT_HOST;
    else process.env.LAZY_TERMINAL_GITHUB_GIT_HOST = savedHost;
    gh.disconnectGithub();
    fs.rmSync(parent, { recursive: true, force: true });
    fs.rmSync(remotesDir, { recursive: true, force: true });
  }
});
