import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { execFileSync } from 'child_process';
import express from 'express';
import { gitRouter, parsePorcelainZ, parseCommitFiles, friendlyGitError } from '../src/server/gitRoutes';

/**
 * The terminal's source control panel, against real git: a "GitHub" bare repository, a clone the
 * phone works in, and a second clone standing in for someone else pushing.
 */

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lt-scm-')));
const remote = path.join(tmp, 'remote.git');
const work = path.join(tmp, 'work');
const other = path.join(tmp, 'other');
const env = { ...process.env, GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();

for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) process.env[k] = env[k as keyof typeof env] as string;

let base = '';
let server: http.Server;

async function call<T = any>(method: 'GET' | 'POST', route: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${route}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as T };
}
const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();

test.before(async () => {
  git(tmp, 'init', '--bare', '-q', remote);
  git(tmp, 'clone', '-q', remote, work);
  git(work, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  fs.writeFileSync(path.join(work, 'README.md'), '# demo\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'first');
  git(work, 'push', '-q', '-u', 'origin', 'main');
  git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(tmp, 'clone', '-q', remote, other);

  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.hostConfig = { allowedRoots: [tmp], defaultWorkspaceRoot: work };
    next();
  });
  app.use('/git', gitRouter);
  server = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

test.after(() => {
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('parsers: porcelain -z with renames and spaces, commit files, friendly errors', () => {
  const out = '## main...origin/main [ahead 2, behind 1]\0R  new name.txt\0old name.txt\0 M src/a b.ts\0?? ünï.md\0';
  const p = parsePorcelainZ(out);
  assert.equal(p.branch, 'main');
  assert.equal(p.upstream, 'origin/main');
  assert.equal(p.ahead, 2);
  assert.equal(p.behind, 1);
  assert.deepEqual(p.changedFiles, [
    { path: 'new name.txt', status: 'R', staged: true, oldPath: 'old name.txt' },
    { path: 'src/a b.ts', status: 'M', staged: false },
    { path: 'ünï.md', status: 'U', staged: false },
  ]);
  assert.equal(parsePorcelainZ('## No commits yet on main\0').branch, 'main');
  assert.equal(parsePorcelainZ('## feature\0').upstream, undefined);

  const files = parseCommitFiles('M\0a.txt\0R100\0old.txt\0new.txt\0', '3\t1\ta.txt\0' + '0\t0\t\0old.txt\0new.txt\0');
  assert.deepEqual(files, [
    { status: 'M', path: 'a.txt', added: 3, removed: 1 },
    { status: 'R', oldPath: 'old.txt', path: 'new.txt', added: 0, removed: 0 },
  ]);

  assert.match(friendlyGitError(' ! [rejected] main -> main (fetch first)', 'push'), /Pull first/);
  assert.match(friendlyGitError('fatal: could not read Username for https://github.com: terminal prompts disabled', 'push'), /Connect GitHub/);
});

test('status reports upstream, remote and root-relative files from a subfolder', async () => {
  fs.mkdirSync(path.join(work, 'src'));
  fs.writeFileSync(path.join(work, 'src', 'app file.ts'), 'export const a = 1;\n');
  const { json } = await call('GET', `/git/status?${qs({ projectPath: path.join(work, 'src'), discover: 'true' })}`);
  assert.equal(json.isGitRepo, true);
  assert.equal(json.upstream, 'origin/main');
  assert.equal(json.hasRemote, true);
  assert.deepEqual(json.changedFiles, [{ path: 'src/app file.ts', status: 'U', staged: false }]);

  const d = await call('GET', `/git/file-diff?${qs({ projectPath: work, file: 'src/app file.ts', untracked: 'true' })}`);
  assert.match(d.json.diff, /^\+export const a = 1;$/m);
  const outside = await call('GET', `/git/file-diff?${qs({ projectPath: work, file: '../other/README.md', untracked: 'true' })}`);
  assert.equal(outside.status, 403);
});

test('commit, history marks it not pushed, commit detail, push', async () => {
  await call('POST', '/git/stage', { projectPath: work, files: [] });
  const c = await call('POST', '/git/commit', { projectPath: work, message: 'Add app file' });
  assert.equal(c.status, 200, JSON.stringify(c.json));

  const log = await call('GET', `/git/log?${qs({ projectPath: work })}`);
  assert.equal(log.json.commits.length, 2);
  assert.equal(log.json.commits[0].subject, 'Add app file');
  assert.equal(log.json.commits[0].unpushed, true);
  assert.equal(log.json.commits[1].unpushed, false);
  assert.ok(log.json.commits[0].refs.some((r: string) => r.includes('main')));

  const detail = await call('GET', `/git/commit?${qs({ projectPath: work, hash: log.json.commits[0].hash })}`);
  assert.deepEqual(detail.json.files, [{ status: 'A', path: 'src/app file.ts', added: 1, removed: 0 }]);
  const cd = await call('GET', `/git/commit-diff?${qs({ projectPath: path.join(work, 'src'), hash: log.json.commits[0].hash, file: 'src/app file.ts' })}`);
  assert.match(cd.json.diff, /\+export const a = 1;/);
  // An older commit (not HEAD) shows its own change.
  const old = await call('GET', `/git/commit-diff?${qs({ projectPath: work, hash: log.json.commits[1].hash, file: 'README.md' })}`);
  assert.match(old.json.diff, /^\+# demo$/m);

  const p = await call('POST', '/git/push', { projectPath: work });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  const after = await call('GET', `/git/log?${qs({ projectPath: work })}`);
  assert.equal(after.json.commits[0].unpushed, false);
});

test('a new branch is published on first push, and shows in the branch list', async () => {
  const nb = await call('POST', '/git/checkout', { projectPath: work, branchName: 'feature/login', createNew: true });
  assert.equal(nb.status, 200);
  fs.writeFileSync(path.join(work, 'login.ts'), 'login();\n');
  await call('POST', '/git/stage', { projectPath: work, files: ['login.ts'] });
  await call('POST', '/git/commit', { projectPath: work, message: 'Login' });
  const s1 = await call('GET', `/git/status?${qs({ projectPath: work })}`);
  assert.equal(s1.json.upstream, undefined);

  const pull = await call('POST', '/git/pull', { projectPath: work });
  assert.equal(pull.status, 400);
  assert.equal(pull.json.error, 'NOT_ON_REMOTE');

  const p = await call('POST', '/git/push', { projectPath: work });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.equal(p.json.published, true);
  const s2 = await call('GET', `/git/status?${qs({ projectPath: work })}`);
  assert.equal(s2.json.upstream, 'origin/feature/login');

  const list = await call('GET', `/git/branch-list?${qs({ projectPath: work })}`);
  assert.equal(list.json.current, 'feature/login');
  assert.deepEqual(list.json.local.map((b: any) => b.name).sort(), ['feature/login', 'main']);
  assert.deepEqual(list.json.remote, []);
});

test('pull brings in commits someone else pushed; a remote-only branch can be fetched and switched to', async () => {
  git(other, 'pull', '-q');
  fs.writeFileSync(path.join(other, 'NOTES.md'), 'from someone else\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'Notes');
  git(other, 'push', '-q', 'origin', 'main');
  git(other, 'checkout', '-q', '-b', 'docs');
  git(other, 'push', '-q', '-u', 'origin', 'docs');

  await call('POST', '/git/checkout', { projectPath: work, branchName: 'main' });
  const f = await call('POST', '/git/fetch', { projectPath: work });
  assert.equal(f.json.fetched, true);
  const s = await call('GET', `/git/status?${qs({ projectPath: work })}`);
  assert.equal(s.json.behind, 1);

  const list = await call('GET', `/git/branch-list?${qs({ projectPath: work })}`);
  assert.deepEqual(list.json.remote.map((b: any) => b.branch), ['docs']);

  const pull = await call('POST', '/git/pull', { projectPath: work });
  assert.equal(pull.status, 200, JSON.stringify(pull.json));
  assert.ok(fs.existsSync(path.join(work, 'NOTES.md')));

  const sw = await call('POST', '/git/checkout', { projectPath: work, branchName: 'docs' });
  assert.equal(sw.status, 200, JSON.stringify(sw.json));
  assert.equal(git(work, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/docs');
});

test('push that the remote rejects says to pull first', async () => {
  git(other, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(other, 'race.txt'), 'theirs\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'Theirs');
  git(other, 'push', '-q', 'origin', 'main');

  await call('POST', '/git/checkout', { projectPath: work, branchName: 'main' });
  fs.writeFileSync(path.join(work, 'mine.txt'), 'mine\n');
  await call('POST', '/git/stage', { projectPath: work, files: [] });
  await call('POST', '/git/commit', { projectPath: work, message: 'Mine' });
  const p = await call('POST', '/git/push', { projectPath: work });
  assert.equal(p.status, 500);
  assert.match(p.json.message, /Pull first/);

  // Pull merges (whatever pull.rebase says), then the push goes through.
  const pull = await call('POST', '/git/pull', { projectPath: work });
  assert.equal(pull.status, 200, JSON.stringify(pull.json));
  const p2 = await call('POST', '/git/push', { projectPath: work });
  assert.equal(p2.status, 200, JSON.stringify(p2.json));
});

test('undo takes back only the latest unpushed commit and keeps its changes', async () => {
  fs.writeFileSync(path.join(work, 'oops.txt'), 'oops\n');
  await call('POST', '/git/stage', { projectPath: work, files: [] });
  await call('POST', '/git/commit', { projectPath: work, message: 'Oops' });
  const log = await call('GET', `/git/log?${qs({ projectPath: work })}`);
  const [latest, previous] = log.json.commits;

  const wrong = await call('POST', '/git/undo-commit', { projectPath: work, hash: previous.hash });
  assert.equal(wrong.status, 409);

  const ok = await call('POST', '/git/undo-commit', { projectPath: work, hash: latest.hash });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(git(work, 'log', '-1', '--format=%s'), previous.subject);
  const s = await call('GET', `/git/status?${qs({ projectPath: work })}`);
  assert.deepEqual(s.json.changedFiles, [{ path: 'oops.txt', status: 'A', staged: true }]);

  const pushed = await call('POST', '/git/undo-commit', { projectPath: work, hash: previous.hash });
  assert.equal(pushed.status, 409);
  assert.equal(pushed.json.error, 'ALREADY_PUSHED');
});

test('a plain folder can start using Git; push without a remote explains what to do', async () => {
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(plain, 'a.txt'), 'a\n');
  const s = await call('GET', `/git/status?${qs({ projectPath: plain })}`);
  assert.equal(s.json.isGitRepo, false);
  const i = await call('POST', '/git/init', { projectPath: plain });
  assert.equal(i.status, 200);
  const s2 = await call('GET', `/git/status?${qs({ projectPath: plain })}`);
  assert.equal(s2.json.branch, 'main');
  assert.equal(s2.json.hasRemote, false);
  const empty = await call('GET', `/git/log?${qs({ projectPath: plain })}`);
  assert.deepEqual(empty.json.commits, []);
  await call('POST', '/git/stage', { projectPath: plain, files: [] });
  const c = await call('POST', '/git/commit', { projectPath: plain, message: 'Start' });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const p = await call('POST', '/git/push', { projectPath: plain });
  assert.equal(p.status, 400);
  assert.equal(p.json.error, 'NO_REMOTE');
  // The only commit can be undone too (no parent).
  const log = await call('GET', `/git/log?${qs({ projectPath: plain })}`);
  const u = await call('POST', '/git/undo-commit', { projectPath: plain, hash: log.json.commits[0].hash });
  assert.equal(u.status, 200, JSON.stringify(u.json));
});

test('a pick that meets a busy index (index.lock) waits and goes through', async () => {
  fs.writeFileSync(path.join(work, 'locked.txt'), 'x\n');
  const lock = path.join(work, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  setTimeout(() => fs.rmSync(lock, { force: true }), 250);
  const r = await call('POST', '/git/stage', { projectPath: work, files: ['locked.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(git(work, 'diff', '--cached', '--name-only'), /locked\.txt/);
  git(work, 'reset', '-q', 'locked.txt');
  fs.rmSync(path.join(work, 'locked.txt'));
});

test('paths outside the allowed roots are refused', async () => {
  const r = await call('GET', `/git/log?${qs({ projectPath: os.homedir() === tmp ? '/' : path.parse(tmp).root })}`);
  assert.equal(r.status, 403);
});
