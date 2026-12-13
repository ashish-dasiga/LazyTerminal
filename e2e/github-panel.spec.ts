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
  // Like Git Credential Manager's token: can push and create, but has no delete_repo scope.
  const TOKEN = 'gho_e2eTestToken0123456789abcdefABCDEF';
  // A token made on GitHub's token page with delete_repo ticked.
  const DELETE_TOKEN = 'ghp_e2eDeleteToken0123456789abcdefABCD';
  const SCOPES: Record<string, string> = { [TOKEN]: 'gist, repo, workflow', [DELETE_TOKEN]: 'delete_repo, repo' };
  const deleteCalls: string[] = [];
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
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      if (!SCOPES[token]) return json(401, { message: 'Bad credentials' });
      if (req.method === 'GET' && req.url === '/user') {
        // Like api.github.com: classic and OAuth tokens list their scopes in this header.
        res.setHeader('x-oauth-scopes', SCOPES[token]);
        return json(200, { id: 42, login: 'octo', name: 'Octo Cat', html_url: 'https://github.com/octo' });
      }
      const repoPath = req.url?.match(/^\/repos\/octo\/([A-Za-z0-9._-]+)$/);
      if (repoPath && req.method === 'GET') {
        if (!repos.includes(repoPath[1])) return json(404, { message: 'Not Found' });
        return json(200, { full_name: `octo/${repoPath[1]}`, permissions: { admin: true, push: true, pull: true } });
      }
      if (repoPath && req.method === 'DELETE') {
        deleteCalls.push(`${repoPath[1]} with ${SCOPES[token]}`);
        if (!SCOPES[token].includes('delete_repo')) return json(403, { message: 'Must have admin rights to Repository.' });
        const idx = repos.indexOf(repoPath[1]);
        if (idx < 0) return json(404, { message: 'Not Found' });
        repos.splice(idx, 1);
        fs.rmSync(path.join(remotes, 'octo', `${repoPath[1]}.git`), { recursive: true, force: true });
        res.writeHead(204);
        return res.end();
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
            permissions: { admin: true, push: true, pull: true },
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
      // GitHub CLI device login stand-in: prints a one-time code, then stores DELETE_TOKEN.
      LAZY_TERMINAL_GH_PATH: path.resolve(process.cwd(), 'e2e', 'fixtures', 'fake-gh.cjs'),
      FAKE_GH_TOKEN: DELETE_TOKEN,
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

    await phone.locator('nav button[title="Git"]').click();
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
    await panel.getByTestId('github-new-repo').click();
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
    await phone.locator('nav button[title="Git"]').click();
    await expect(phone.getByTestId('github-signin-pc')).toBeVisible({ timeout: 15_000 });
    if (shots) await phone.screenshot({ path: path.join(shots, 'github-signed-out.png'), fullPage: true });
    await phone.getByTestId('github-signin-pc').click();
    await expect(phone.getByTestId('github-login')).toHaveText('@octo', { timeout: 20_000 });
    await context.close();
  });
  test('phone creates a repo, changes and pushes it, then deletes it by typing its name', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 900 } });
    const phone = await context.newPage();
    await phone.goto(`${baseUrl}/?view=mobile`);
    await phone.getByLabel('Host PC Address').fill(baseUrl);
    await phone.getByLabel('Pairing Code').fill(host.companion.pairing.getCurrentKeyEnvelope().pairingKey);
    await phone.getByRole('button', { name: 'Connect to PC' }).click();
    await expect(phone.getByTestId('terminal-prompt-line')).toBeVisible({ timeout: 15_000 });

    // Create on GitHub and clone to the PC, then open it.
    await phone.locator('nav button[title="Git"]').click();
    const panel = phone.getByTestId('github-panel');
    await expect(panel.getByTestId('github-login')).toHaveText('@octo', { timeout: 20_000 });
    await panel.getByTestId('github-new-repo').click();
    await panel.getByTestId('github-repo-name').fill('delete-me');
    await panel.getByTestId('github-create').click();
    const clone = path.join(workspace, 'GitHub', 'delete-me');
    await expect(panel.getByTestId('github-created')).toContainText(clone, { timeout: 30_000 });
    await panel.getByTestId('github-open-created').click();
    await expect(phone.getByTestId('workspace-switcher')).toContainText('delete-me');

    // Make a change in the editor, commit and push it from the Git tab.
    await phone.locator('nav button[title="Explorer"]').click();
    await phone.getByTestId('explorer-new-file-btn').click();
    await phone.getByTestId('explorer-new-file-input').fill('notes.md');
    await phone.getByTestId('explorer-create-file-submit').click();
    await phone.getByTestId('explorer-edit-toggle-btn').click();
    await phone.getByTestId('explorer-editor-textarea').fill('# Written on my phone\n');
    await phone.getByTestId('explorer-save-btn').click();
    await expect.poll(() => fs.existsSync(path.join(clone, 'notes.md')) && fs.readFileSync(path.join(clone, 'notes.md'), 'utf8')).toBe('# Written on my phone\n');

    await phone.locator('nav button[title="Git"]').click();
    await phone.getByPlaceholder(/Commit message/).fill('docs: notes from my phone');
    await phone.getByRole('button', { name: /Stage All & Commit/ }).click();
    await expect.poll(() => git(['-C', clone, 'log', '-1', '--pretty=%s']).trim()).toBe('docs: notes from my phone');
    // This PC never set git user.name/email (only signed in to GitHub): the commit uses the
    // GitHub account with its noreply email, and the phone says so.
    expect(git(['-C', clone, 'log', '-1', '--pretty=%an <%ae>']).trim()).toBe('Octo Cat <42+octo@users.noreply.github.com>');
    await expect(phone.getByTestId('git-notice')).toContainText('your GitHub account');
    await phone.locator('button[title="Git push to origin"]').click();
    const bare = path.join(remotes, 'octo', 'delete-me.git');
    await expect.poll(() => git(['--git-dir', bare, 'log', '-1', '--pretty=%s', 'main']).trim(), { timeout: 30_000 }).toBe(
      'docs: notes from my phone',
    );

    // Delete: the button stays disabled until the full name is typed, like on GitHub.
    await expect(panel.getByTestId('github-repo-list')).toContainText('octo/delete-me');
    await panel.getByTestId('github-delete-delete-me').click();
    const dialog = panel.getByTestId('github-delete-dialog');
    await expect(dialog).toContainText('permanently deletes');
    const confirmBtn = dialog.getByTestId('github-delete-confirm');
    await expect(confirmBtn).toBeDisabled();
    await dialog.getByTestId('github-delete-confirm-input').fill('delete-me');
    await expect(confirmBtn).toBeDisabled();
    await dialog.getByTestId('github-delete-confirm-input').fill('octo/delete-me');
    await expect(confirmBtn).toBeEnabled();
    await dialog.scrollIntoViewIfNeeded();
    if (shots) await phone.screenshot({ path: path.join(shots, 'github-delete-confirm.png') });

    // The host checks the typed name too, not only the phone's button.
    const sessionToken = await phone.evaluate(() => localStorage.getItem('lazy_terminal_session_token'));
    const wrong = await fetch(`${baseUrl}/api/v1/github/repos/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ repo: 'octo/delete-me', confirm: 'delete-me' }),
    });
    expect(wrong.status).toBe(400);
    expect(deleteCalls).toEqual([]);

    // The PC's Git Credential Manager sign-in can't delete repos: say how to allow it, delete nothing.
    await confirmBtn.click();
    await expect(dialog.getByTestId('github-delete-scope-help')).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByTestId('github-delete-error')).toContainText('delete_repo');
    expect(deleteCalls).toEqual([]);
    expect(fs.existsSync(bare)).toBe(true);
    if (shots) await phone.screenshot({ path: path.join(shots, 'github-delete-needs-permission.png') });

    // "Allow deleting": the PC runs GitHub's device login and the phone shows the one-time code
    // to enter at github.com/login/device. Once entered, the new sign-in can delete.
    await dialog.getByTestId('github-code-login-start').click();
    await expect(dialog.getByTestId('github-device-code')).toContainText('AB12-CD34', { timeout: 20_000 });
    if (shots) await phone.screenshot({ path: path.join(shots, 'github-delete-code.png') });
    const loginArgs = JSON.parse(fs.readFileSync(path.join(tmp, 'gh', 'login-args.json'), 'utf8'));
    expect(loginArgs.join(' ')).toContain('--scopes delete_repo');
    fs.writeFileSync(path.join(tmp, 'gh', 'approved'), 'yes');
    await expect(dialog.getByTestId('github-delete-scope-help')).toHaveCount(0, { timeout: 20_000 });
    await expect(panel.getByTestId('github-signin-note')).toContainText('Deleting repositories is allowed');
    await confirmBtn.click();
    await expect(panel.getByTestId('github-deleted')).toContainText('Deleted octo/delete-me', { timeout: 15_000 });
    expect(deleteCalls).toEqual(['delete-me with delete_repo, repo']);
    expect(fs.existsSync(bare)).toBe(false);
    await expect(panel.getByTestId('github-repo-list')).not.toContainText('octo/delete-me');
    // The clone on the PC is kept.
    expect(fs.existsSync(path.join(clone, 'notes.md'))).toBe(true);
    if (shots) await phone.screenshot({ path: path.join(shots, 'github-deleted.png') });
    await context.close();
  });
});
