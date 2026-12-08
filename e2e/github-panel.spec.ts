import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import { startHostCompanionServer, RunningHostServer } from '../src/host/companionServer';

/**
 * GitHub from the phone, end to end: the host reuses the GitHub sign-in already on the PC
 * (here a git credential helper standing in for Git Credential Manager), lists the account's
 * repositories, clones one with one button, and creates + clones a new one with one button.
 * GitHub itself is a local stand-in (REST API + bare repositories served over file://).
 */
test.describe.serial('GitHub sign-in, clone and create from the phone', () => {
  const TOKEN = 'gho_e2eTestToken0123456789abcdefABCDEF';
  let host: RunningHostServer;
  let api: http.Server;
  let baseUrl = '';
  let tmp = '';
  let workspace = '';
  let remotes = '';
  const repos: string[] = [];
  const savedEnv = { ...process.env };
  const shots = process.env.LT_SCREENSHOT_DIR;

  const git = (args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
  function makeRemote(name: string) {
    const work = fs.mkdtempSync(path.join(tmp, 'init-'));
    git(['init', '-q', '-b', 'main', work]);
    fs.writeFileSync(path.join(work, 'README.md'), `# ${name}\n`);
    git(['-C', work, 'add', '.']);
    git(['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init']);
    git(['clone', '-q', '--bare', work, path.join(remotes, 'octo', `${name}.git`)]);
    repos.push(name);
  }

  test.beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lt-gh-e2e-'));
    workspace = path.join(tmp, 'home');
    remotes = path.join(tmp, 'remotes');
    fs.mkdirSync(workspace);
    fs.mkdirSync(path.join(remotes, 'octo'), { recursive: true });
    makeRemote('hello-world');

    api = http.createServer((req, res) => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { message: 'Bad credentials' });
      if (req.method === 'GET' && req.url === '/user') {
        return json(200, { login: 'octo', name: 'Octo Cat', html_url: 'https://github.com/octo' });
      }
      if (req.method === 'GET' && req.url?.startsWith('/user/repos')) {
        return json(
          200,
          repos.map((name) => ({
            full_name: `octo/${name}`,
            name,
            owner: { login: 'octo' },
            private: false,
            description: name === 'hello-world' ? 'My first repository' : null,
            html_url: `https://github.com/octo/${name}`,
            updated_at: '2026-12-08T00:00:00Z',
          })),
        );
      }
      if (req.method === 'POST' && req.url === '/user/repos') {
        let body = '';
        req.on('data', (d) => (body += d));
        req.on('end', () => {
          const { name, private: priv, auto_init } = JSON.parse(body);
          if (auto_init) makeRemote(name);
          else repos.push(name);
          json(201, {
            full_name: `octo/${name}`,
            html_url: `https://github.com/octo/${name}`,
            clone_url: `https://github.com/octo/${name}.git`,
            private: priv,
            default_branch: 'main',
          });
        });
        return;
      }
      json(404, { message: 'Not Found' });
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));

    // The PC: signed in to GitHub through git's credential helper, no GitHub CLI login.
    const gitconfig = path.join(tmp, '.gitconfig');
    fs.writeFileSync(
      gitconfig,
      `[credential]\n\thelper = "!f() { test \\"$1\\" = get && echo username=octo && echo password=${TOKEN}; }; f"\n`,
    );
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;
    Object.assign(process.env, {
      GH_CONFIG_DIR: path.join(tmp, 'gh'),
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: '1',
      LAZY_TERMINAL_DATA_DIR: path.join(tmp, 'data'),
      LAZY_TERMINAL_GITHUB_API: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      LAZY_TERMINAL_GITHUB_GIT_HOST: `file://${remotes}/`,
    });

    host = await startHostCompanionServer(
      { hostBind: '127.0.0.1', hostPort: 0, defaultWorkspaceRoot: workspace, allowedRoots: [tmp] },
      { silentLogger: true },
    );
    baseUrl = `http://127.0.0.1:${host.port}`;
  });

  test.afterAll(async () => {
    await host?.close();
    api?.close();
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('phone signs in with the PC login, clones a repo and creates + clones a new one', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 900 } });
    const pc = await context.newPage();
    await pc.goto(`${baseUrl}/?view=laptop`);
    await expect(pc.getByTestId('pairing-code')).toHaveText(/^\d{3}-\d{3}$/);
    const code = (await pc.getByTestId('pairing-code').textContent())!.trim();

    const phone = await context.newPage();
    await phone.goto(`${baseUrl}/?view=mobile`);
    await phone.getByLabel('Host PC Address').fill(baseUrl);
    await phone.getByLabel('Pairing Code').fill(code);
    await phone.getByRole('button', { name: 'Connect to PC' }).click();
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 15_000 });

    await phone.getByRole('button', { name: 'Git' }).click();
    const panel = phone.getByTestId('github-panel');
    // No token pasted: the panel connects with the sign-in that is already on the PC.
    await expect(panel.getByTestId('github-login')).toHaveText('@octo', { timeout: 20_000 });
    await expect(panel.getByTestId('github-signin-note')).toContainText('already on your PC');
    await expect(panel.getByTestId('github-repo-list')).toContainText('octo/hello-world');

    await panel.getByTestId('github-clone-hello-world').click();
    const clonedPath = path.join(workspace, 'GitHub', 'hello-world');
    await expect(panel.getByTestId('github-cloned')).toContainText(clonedPath, { timeout: 30_000 });
    expect(fs.readFileSync(path.join(clonedPath, 'README.md'), 'utf8')).toContain('hello-world');
    await panel.scrollIntoViewIfNeeded();
    if (shots) await phone.screenshot({ path: path.join(shots, 'github-clone.png'), fullPage: true });

    // One button: create on GitHub and clone to the PC.
    await panel.getByTestId('github-repo-name').fill('phone-app');
    await expect(panel.getByTestId('github-clone-new')).toBeChecked();
    await panel.getByTestId('github-create').click();
    const created = panel.getByTestId('github-created');
    await expect(created).toContainText(path.join(workspace, 'GitHub', 'phone-app'), { timeout: 30_000 });
    expect(fs.existsSync(path.join(workspace, 'GitHub', 'phone-app', '.git'))).toBe(true);
    await expect(panel.getByTestId('github-repo-list')).toContainText('octo/phone-app');
    if (shots) await phone.screenshot({ path: path.join(shots, 'github-create-clone.png'), fullPage: true });

    // Open the new folder as the workspace.
    await created.getByTestId('github-open-created').click();
    await expect(panel.getByTestId('github-error')).toHaveCount(0);

    // After disconnecting it stays disconnected until the person taps sign in.
    await panel.getByTestId('github-disconnect').click();
    await expect(panel.getByTestId('github-signin-pc')).toBeVisible();
    await phone.reload();
    await phone.getByRole('button', { name: 'Git' }).click();
    await expect(phone.getByTestId('github-signin-pc')).toBeVisible({ timeout: 15_000 });
    if (shots) await phone.screenshot({ path: path.join(shots, 'github-signed-out.png'), fullPage: true });
    await phone.getByTestId('github-signin-pc').click();
    await expect(phone.getByTestId('github-login')).toHaveText('@octo', { timeout: 20_000 });
    await context.close();
  });
});
