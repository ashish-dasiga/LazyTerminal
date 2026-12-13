import { spawn } from 'child_process';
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

// All monitors, at real pixel size (DPI-aware), saved as a JPEG. The output path comes in through
// an environment variable, so nothing is pasted into the script text.
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class LtDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[LtDpi]::SetProcessDPIAware() | Out-Null
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters 1
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]80)
$bmp.Save($env:LT_SHOT_OUT, $codec, $ep)
$g.Dispose(); $bmp.Dispose()
`;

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
  if (process.platform === 'win32') {
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const res = await run(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_SCRIPT], {
      ...process.env,
      LT_SHOT_OUT: out,
    });
    if (res.code !== 0 || !fs.existsSync(out)) throw new Error(`Could not capture the screen. ${res.stderr.trim().split('\n').pop() || ''}`.trim());
    return;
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
