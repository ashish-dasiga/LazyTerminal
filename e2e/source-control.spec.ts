import { test, expect, Page, BrowserContext } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { startHostCompanionServer, RunningHostServer } from '../src/host/companionServer';

/**
 * The terminal's source control panel against a real host and real git: the branch button at the
 * top right of the terminal, picking files, a diff, Commit & push to a "GitHub" (a bare repository),
 * history with an expanded commit, undo, starting / switching branches, and pulling someone else's work.
 * Screenshots go to test-results/e2e-screens/scm-*.png.
 */

const SHOTS = path.resolve(process.cwd(), 'test-results', 'e2e-screens');
const AUTHOR = { GIT_AUTHOR_NAME: 'Ashish', GIT_AUTHOR_EMAIL: 'ashish@example.com', GIT_COMMITTER_NAME: 'Ashish', GIT_COMMITTER_EMAIL: 'ashish@example.com' };

test.describe.serial('Source control panel', () => {
  let host: RunningHostServer;
  let tempRoot = '';
  let project = '';
  let remote = '';
  let other = '';
  let context: BrowserContext;
  let phone: Page;
  const saved: Record<string, string | undefined> = {};
  const shot = (name: string) => phone.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const git = (cwd: string, args: string[], env: Record<string, string> = {}) =>
    execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, ...AUTHOR, ...env } }).trim();

  test.beforeAll(async ({ browser }) => {
    fs.mkdirSync(SHOTS, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lt-scm-'));
    remote = path.join(tempRoot, 'github', 'weather-app.git');
    project = path.join(tempRoot, 'weather-app');
    other = path.join(tempRoot, 'teammate');
    fs.mkdirSync(path.dirname(remote), { recursive: true });
    git(tempRoot, ['init', '--bare', '-q', remote]);
    git(remote, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    git(tempRoot, ['clone', '-q', remote, project]);
    git(project, ['symbolic-ref', 'HEAD', 'refs/heads/main']);

    // A small project with a few days of history.
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    const commit = (files: Record<string, string>, msg: string, daysAgo: number) => {
      for (const [f, c] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true });
        fs.writeFileSync(path.join(project, f), c);
      }
      git(project, ['add', '-A']);
      git(project, ['commit', '-q', '-m', msg], { GIT_AUTHOR_DATE: day(daysAgo), GIT_COMMITTER_DATE: day(daysAgo) });
    };
    commit({ 'README.md': '# Weather app\n', 'package.json': '{ "name": "weather-app" }\n' }, 'Start the weather app', 4);
    commit({ 'src/api.ts': 'export async function forecast(city: string) {\n  return fetch(`/api/${city}`);\n}\n' }, 'Fetch the forecast for a city', 3);
    commit({ 'src/App.tsx': 'export function App() {\n  return <h1>Weather</h1>;\n}\n' }, 'Show the app title', 1);
    git(project, ['push', '-q', '-u', 'origin', 'main']);
    commit({ 'src/theme.ts': 'export const accent = "#a78bfa";\n' }, 'Add a theme colour', 0);

    // Uncommitted work: an edit, a new file and a deleted file.
    fs.writeFileSync(
      path.join(project, 'src', 'App.tsx'),
      'import { forecast } from "./api";\n\nexport function App() {\n  const today = forecast("Bengaluru");\n  return <h1>Weather in Bengaluru</h1>;\n}\n',
    );
    fs.writeFileSync(path.join(project, 'src', 'CityPicker.tsx'), 'export function CityPicker() {\n  return <select />;\n}\n');
    fs.rmSync(path.join(project, 'package.json'));

    for (const k of ['LAZY_TERMINAL_DATA_DIR', ...Object.keys(AUTHOR)]) saved[k] = process.env[k];
    Object.assign(process.env, AUTHOR);
    process.env.LAZY_TERMINAL_DATA_DIR = path.join(tempRoot, 'data');

    host = await startHostCompanionServer(
      { hostBind: '127.0.0.1', hostPort: 0, defaultWorkspaceRoot: project },
      { silentLogger: true },
    );
    const baseUrl = `http://127.0.0.1:${host.port}`;
    context = await browser.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    phone = await context.newPage();
    await phone.goto(`${baseUrl}/?view=mobile`);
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
    await host?.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  const panel = () => phone.getByTestId('scm-panel');
  const file = (p: string) => panel().locator(`[data-testid="scm-file"][data-path="${p}"]`);

  test('the terminal shows the branch at the top right and opens what changed', async () => {
    const button = phone.getByTestId('scm-open');
    await expect(button).toContainText('main');
    await expect(phone.getByTestId('scm-open-badge')).toHaveText('3');
    await shot('scm-01-terminal-button');

    await button.click();
    await expect(panel()).toBeVisible();
    await expect(panel().getByTestId('scm-sync-text')).toHaveText('1 commit ready to push');
    await expect(panel().getByTestId('scm-file')).toHaveCount(3);
    await expect(panel().getByTestId('scm-commit-scope')).toHaveText('Commits all 3 files');
    await shot('scm-02-changes');
  });

  test('pick files, see a diff, and Commit & push', async () => {
    // Look at the edit.
    await file('src/App.tsx').getByTestId('scm-file-open').click();
    await expect(file('src/App.tsx').getByTestId('scm-diff')).toContainText('Weather in Bengaluru');
    await shot('scm-03-diff');
    await file('src/App.tsx').getByTestId('scm-file-open').click();

    // Commit only the app change and the new picker.
    await file('src/App.tsx').getByTestId('scm-file-pick').click();
    await file('src/CityPicker.tsx').getByTestId('scm-file-pick').click();
    await expect(panel().getByTestId('scm-commit-scope')).toHaveText('Commits 2 of 3 files');
    await expect(file('src/CityPicker.tsx').getByTestId('scm-file-pick')).toHaveAttribute('aria-pressed', 'true');
    await expect(panel().getByTestId('scm-suggestion')).toContainText('CityPicker.tsx');
    await panel().getByTestId('scm-message').fill('Show the weather for Bengaluru with a city picker');
    await shot('scm-04-picked');
    await panel().getByTestId('scm-commit-push').click();
    await expect(panel().getByTestId('scm-toast')).toContainText('pushed', { timeout: 30_000 });
    await expect(panel().getByTestId('scm-sync-text')).toContainText('Up to date');
    expect(git(remote, ['log', '-1', '--format=%s', 'main'])).toBe('Show the weather for Bengaluru with a city picker');
    // The deleted file was not picked, so it is still waiting.
    await expect(panel().getByTestId('scm-file')).toHaveCount(1);
    await expect(file('package.json')).toContainText('Deleted');
  });

  test('history shows the timeline; a commit opens with its files and changes', async () => {
    await panel().getByTestId('scm-tab-history').click();
    const rows = panel().getByTestId('scm-commit-row');
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toContainText('Show the weather for Bengaluru');
    await expect(panel().getByText('Yesterday')).toBeVisible();
    await rows.nth(1).getByTestId('scm-commit-open').click();
    const detail = panel().getByTestId('scm-commit-detail');
    await expect(detail).toContainText('theme.ts');
    await detail.getByTestId('scm-commit-file').first().click();
    await expect(detail.getByTestId('scm-diff')).toContainText('accent');
    await shot('scm-05-history');
  });

  test('undo takes back a commit that is not pushed yet', async () => {
    await panel().getByTestId('scm-tab-changes').click();
    await panel().getByTestId('scm-message').fill('Remove package.json');
    await panel().getByTestId('scm-commit').click();
    await expect(panel().getByTestId('scm-clean')).toBeVisible();
    await panel().getByTestId('scm-tab-history').click();
    const first = panel().getByTestId('scm-commit-row').first();
    await expect(first).toContainText('not pushed');
    await first.getByTestId('scm-commit-open').click();
    await panel().getByTestId('scm-undo').click();
    await panel().getByTestId('scm-undo-confirm').click();
    await expect(panel().getByTestId('scm-toast')).toContainText('Undid');
    expect(git(project, ['log', '-1', '--format=%s'])).toBe('Show the weather for Bengaluru with a city picker');
    await panel().getByTestId('scm-tab-changes').click();
    await expect(file('package.json')).toBeVisible();
  });

  test('start a branch, publish it, switch back, and get a teammate\'s branch', async () => {
    // A teammate pushes a branch and a commit on main.
    git(tempRoot, ['clone', '-q', remote, other]);
    git(other, ['checkout', '-q', '-b', 'dark-mode']);
    fs.writeFileSync(path.join(other, 'dark.css'), 'body { background: #000; }\n');
    git(other, ['add', '-A']);
    git(other, ['commit', '-q', '-m', 'Dark mode styles']);
    git(other, ['push', '-q', '-u', 'origin', 'dark-mode']);
    git(other, ['checkout', '-q', 'main']);
    fs.writeFileSync(path.join(other, 'CHANGELOG.md'), '# Changes\n');
    git(other, ['add', '-A']);
    git(other, ['commit', '-q', '-m', 'Add a changelog']);
    git(other, ['push', '-q', 'origin', 'main']);

    await panel().getByTestId('scm-tab-branches').click();
    await panel().getByTestId('scm-new-branch').fill('city search');
    await panel().getByTestId('scm-create-branch').click();
    await expect(panel().getByTestId('scm-toast')).toContainText('Started city-search');
    await expect(panel().getByTestId('scm-branch-chip')).toHaveText('city-search');
    await expect(panel().getByTestId('scm-push')).toHaveText(/Publish/);
    await panel().getByTestId('scm-push').click();
    await expect(panel().getByTestId('scm-toast')).toContainText('Published city-search', { timeout: 30_000 });
    expect(git(remote, ['branch', '--list', 'city-search'])).toContain('city-search');

    // Check the remote: the teammate's branch shows up.
    await panel().locator('button[title="Refresh"]').click();
    await panel().getByTestId('scm-branch-chip').click();
    await phone.waitForTimeout(300);
    const branchRow = (name: string) => panel().locator(`[data-testid="scm-branch"][data-branch="${name}"]`);
    await branchRow('main').getByTestId('scm-switch').click();
    await expect(panel().getByTestId('scm-branch-chip')).toHaveText('main');
    // The deleted package.json came along to main (uncommitted changes move with you).
    await expect(panel().getByTestId('scm-tab-changes')).toContainText('1');

    await panel().getByTestId('scm-tab-history').click();
    await panel().getByTestId('scm-tab-branches').click();
    // Fetch happens when the panel opens; reopen it to see the teammate's work.
    await panel().getByTestId('scm-close').click();
    await phone.getByTestId('scm-open').click();
    await expect(panel().getByTestId('scm-sync-text')).toHaveText('1 new commit to pull', { timeout: 15_000 });
    await panel().getByTestId('scm-tab-branches').click();
    await expect(panel().getByTestId('scm-remote-branch')).toContainText('dark-mode');
    await shot('scm-06-branches');

    // Both sides have something: commit locally, then one Sync pulls the teammate's work and pushes ours.
    await panel().getByTestId('scm-tab-changes').click();
    await panel().getByTestId('scm-message').fill('Remove package.json');
    await panel().getByTestId('scm-commit').click();
    await expect(panel().getByTestId('scm-sync-text')).toHaveText('1 to pull, 1 to push. ⟳ Sync does both.');
    await expect(panel().getByTestId('scm-pull')).toBeEnabled();
    await expect(panel().getByTestId('scm-push')).toBeEnabled();
    await phone.waitForTimeout(400);
    await expect(panel().getByTestId('scm-sync-btn')).toBeEnabled();
    await shot('scm-08-sync');
    await panel().getByTestId('scm-sync-btn').click();
    await expect(panel().getByTestId('scm-toast')).toContainText('Synced: pulled the latest and pushed', { timeout: 30_000 });
    expect(fs.existsSync(path.join(project, 'CHANGELOG.md'))).toBe(true);
    expect(git(remote, ['log', '--format=%s', 'main'])).toContain('Remove package.json');
    await expect(panel().getByTestId('scm-sync-text')).toContainText('Up to date');
  });

  test('a folder without Git offers to start tracking it', async () => {
    const plain = path.join(tempRoot, 'notes');
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(plain, 'todo.txt'), 'buy milk\n');
    await panel().getByTestId('scm-close').click();
    const input = phone.locator('input[placeholder*="Run command on"]');
    await input.fill(`cd "${plain}"`);
    await input.press('Enter');
    await expect(phone.getByTestId('terminal-prompt-line')).toContainText('notes', { timeout: 15_000 });
    await expect(phone.getByTestId('scm-open')).toHaveText(/Git/, { timeout: 15_000 });
    await phone.getByTestId('scm-open').click();
    await expect(panel().getByTestId('scm-not-repo')).toBeVisible();
    await shot('scm-07-not-a-repo');
    await panel().getByTestId('scm-init').click();
    await expect(panel().getByTestId('scm-file')).toHaveCount(1);
    await expect(panel().getByTestId('scm-sync-text')).toContainText('Only on this PC');
    expect(fs.existsSync(path.join(plain, '.git'))).toBe(true);
  });
});
