import { spawn } from 'child_process';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Screenshots of the PC's screen, asked for from the phone (Run > Screen, or /screenshot in an
 * AI session). They stay on this PC, in the app's data folder, and only a paired phone can read
 * them. The newest MAX_SHOTS are kept.
 */

export interface ScreenshotInfo {
  id: string;
  takenAt: string;
  bytes: number;
  /** What asked for it: the Screen tab's button, or /screenshot during an AI task. */
  source: 'button' | 'ai';
}

const MAX_SHOTS = 30;
const ID_RE = /^\d{8}-\d{6}-\d{3}$/;

function dataDir(): string {
  if (process.env.LAZY_TERMINAL_DATA_DIR) return process.env.LAZY_TERMINAL_DATA_DIR;
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LazyTerminal');
  }
  return path.join(os.homedir(), '.config', 'lazy-terminal');
}

const shotsDir = () => path.join(dataDir(), 'screenshots');
const fileFor = (id: string) => path.join(shotsDir(), `${id}.jpg`);
const metaFile = () => path.join(shotsDir(), 'index.json');

function readIndex(): ScreenshotInfo[] {
  try {
    const list = JSON.parse(fs.readFileSync(metaFile(), 'utf8'));
    return Array.isArray(list) ? list.filter((s) => s && ID_RE.test(s.id) && fs.existsSync(fileFor(s.id))) : [];
  } catch {
    return [];
  }
}

function writeIndex(list: ScreenshotInfo[]): void {
  const tmp = `${metaFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, metaFile());
}

function newId(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/**
 * Inside the installed app (Electron) the screen is captured by Electron itself, like any screen
 * sharing app does. A PowerShell screen-grab script is not used: antivirus software (Windows
 * Defender's script scanning) rightly treats such scripts as suspicious and blocks them.
 */
async function captureWithElectron(out: string): Promise<boolean> {
  if (!process.versions.electron) return false;
  // Electron answers require('electron') from any path; createRequire works in both bundle and dev builds.
  const electron = createRequire(path.join(process.cwd(), 'noop.js'))('electron') as typeof import('electron');
  const { desktopCapturer, screen } = electron;
  if (!desktopCapturer || !screen) return false;
  const primary = screen.getPrimaryDisplay();
  const width = Math.round(primary.size.width * (primary.scaleFactor || 1));
  const height = Math.round(primary.size.height * (primary.scaleFactor || 1));
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
  const source = sources.find((s) => s.display_id === String(primary.id)) || sources[0];
  if (!source || source.thumbnail.isEmpty()) {
    throw new Error(
      process.platform === 'darwin'
        ? 'Could not capture the screen. On the Mac, allow Lazy Terminal in System Settings > Privacy & Security > Screen Recording.'
        : 'Could not capture the screen.',
    );
  }
  fs.writeFileSync(out, source.thumbnail.toJPEG(80), { mode: 0o600 });
  return true;
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 20_000): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    let stderr = '';
    let child;
    try {
      child = spawn(command, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stderr: String(err) });
      return;
    }
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stderr?.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('error', (err: Error) => {
      clearTimeout(timer);
      resolve({ code: -1, stderr: err.message });
    });
    child.on('close', (code: number | null) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stderr });
    });
  });
}

async function captureTo(out: string): Promise<void> {
  // Tests (and PCs without a screen) can point this at a ready-made image.
  const fake = process.env.LAZY_TERMINAL_FAKE_SCREENSHOT;
  if (fake) {
    fs.copyFileSync(fake, out);
    return;
  }
  if (await captureWithElectron(out)) return;
  if (process.platform === 'win32') {
    throw new Error('Screenshots need the installed Lazy Terminal app running on this PC (not the command-line host).');
  }
  if (process.platform === 'darwin') {
    const res = await run('/usr/sbin/screencapture', ['-x', '-t', 'jpg', out], process.env);
    if (res.code !== 0 || !fs.existsSync(out)) {
      throw new Error('Could not capture the screen. On the Mac, allow Lazy Terminal in System Settings > Privacy & Security > Screen Recording.');
    }
    return;
  }
  const res = await run('import', ['-window', 'root', out], process.env);
  if (res.code !== 0 || !fs.existsSync(out)) throw new Error('Screenshots need a desktop session on this PC.');
}

export async function takeScreenshot(source: ScreenshotInfo['source']): Promise<ScreenshotInfo> {
  fs.mkdirSync(shotsDir(), { recursive: true, mode: 0o700 });
  const id = newId();
  const out = fileFor(id);
  await captureTo(out);
  fs.chmodSync(out, 0o600);
  const info: ScreenshotInfo = { id, takenAt: new Date().toISOString(), bytes: fs.statSync(out).size, source };
  const list = [info, ...readIndex().filter((s) => s.id !== id)];
  for (const old of list.slice(MAX_SHOTS)) fs.rmSync(fileFor(old.id), { force: true });
  writeIndex(list.slice(0, MAX_SHOTS));
  return info;
}

export function listScreenshots(): ScreenshotInfo[] {
  return readIndex();
}

/** The image as a data URL (the phone can't send its token on a plain <img> request). */
export function readScreenshot(id: string): { info: ScreenshotInfo; dataUrl: string } | null {
  if (!ID_RE.test(id)) return null;
  const info = readIndex().find((s) => s.id === id);
  if (!info) return null;
  const bytes = fs.readFileSync(fileFor(id));
  const mime = bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png' : 'image/jpeg';
  return { info, dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
}

export function deleteScreenshot(id: string): boolean {
  if (!ID_RE.test(id)) return false;
  const list = readIndex();
  if (!list.some((s) => s.id === id)) return false;
  fs.rmSync(fileFor(id), { force: true });
  writeIndex(list.filter((s) => s.id !== id));
  return true;
}
