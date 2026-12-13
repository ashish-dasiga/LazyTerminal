import os from 'os';
import net from 'net';
import fs from 'fs';
import path from 'path';
import { spawn, ChildProcess, execFile } from 'child_process';
import { promisify } from 'util';
import { DevServer } from '../types/relay';
import { PythonPreviewResponse, DesktopAppStreamInfo } from './contracts';

const execFileAsync = promisify(execFile);

export interface ActiveServerEntry {
  server: DevServer;
  process?: ChildProcess;
  startedAt: string;
}

/** Ports web dev servers usually use; checked on the PC so servers started from the terminal show up too. */
export const COMMON_DEV_PORTS = [3000, 3001, 4173, 4200, 5000, 5173, 5174, 5500, 8000, 8008, 8080, 8081, 8888, 9000];

function frameworkFor(command: string, port: number): string {
  const c = command.toLowerCase();
  if (c.includes('vite') || port === 5173 || port === 5174 || port === 4173) return 'Vite';
  if (c.includes('next')) return 'Next.js';
  if (c.includes('ng ') || port === 4200) return 'Angular';
  if (c.includes('http.server') || c.includes('python')) return 'Python';
  if (c.includes('flask') || port === 5000) return 'Flask / web server';
  if (port === 5500) return 'Live Server';
  return 'Web server';
}

/**
 * The real Python on this PC. On Windows, "python" may be the Microsoft Store placeholder in
 * WindowsApps, which opens the Store instead of running anything, so skip it and prefer the
 * py launcher.
 */
/** Real python.exe and py.exe on PATH, skipping the Microsoft Store placeholder (Windows). */
export function findWindowsPython(): { pythonExe: string | null; py: string | null } {
  const pathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const find = (names: string[]) => {
    for (const dir of pathDirs) {
      if (/\\WindowsApps\\?$/i.test(dir)) continue;
      for (const n of names) {
        const full = path.join(dir, n);
        try {
          if (fs.statSync(full).isFile()) return full;
        } catch {
          // not here
        }
      }
    }
    return null;
  };
  return { pythonExe: find(['python.exe', 'python3.exe']), py: find(['py.exe']) };
}

export function resolvePythonCommand(): { command: string; prefixArgs: string[] } | null {
  const pathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const find = (names: string[]) => {
    for (const dir of pathDirs) {
      if (process.platform === 'win32' && /\\WindowsApps\\?$/i.test(dir)) continue;
      for (const n of names) {
        const full = path.join(dir, n);
        try {
          if (fs.statSync(full).isFile()) return full;
        } catch {
          // not here
        }
      }
    }
    return null;
  };
  if (process.platform === 'win32') {
    const py = find(['py.exe']);
    if (py) return { command: py, prefixArgs: ['-3'] };
    const python = find(['python.exe', 'python3.exe']);
    return python ? { command: python, prefixArgs: [] } : null;
  }
  const python = find(['python3', 'python']);
  return python ? { command: python, prefixArgs: [] } : null;
}

/**
 * Splits a command string into executable + arguments while preserving quoted strings
 * so `shell: true` is never needed (preventing DEP0190 and command injection).
 */
export function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quoteChar: '"' | "'" | null = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quoteChar) {
      if (ch === quoteChar) {
        quoteChar = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quoteChar = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

class PreviewManager {
  private activeServers: Map<string, ActiveServerEntry> = new Map();

  /**
   * Discovers primary local IPv4 address of the Windows PC host for LAN access.
   */
  public getHostLanIp(): string {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      const netList = interfaces[name];
      if (!netList) continue;
      for (const iface of netList) {
        // Skip over non-IPv4 and internal (i.e. 127.0.0.1) addresses
        if (iface.family === 'IPv4' && !iface.internal) {
          return iface.address;
        }
      }
    }
    return '127.0.0.1';
  }

  /**
   * Checks whether a port is currently open / in use on localhost.
   */
  public async isPortInUse(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', (err: any) => {
        if (err.code === 'EADDRINUSE') {
          resolve(true);
        } else {
          resolve(false);
        }
      });
      server.once('listening', () => {
        server.close();
        resolve(false);
      });
      server.listen(port, '127.0.0.1');
    });
  }

  /**
   * Lists all tracked dev servers.
   */
  public listDevServers(): DevServer[] {
    return Array.from(this.activeServers.values()).map((entry) => entry.server);
  }

  /**
   * Servers started here plus any web server already listening on a common dev port on the PC
   * (for example `npm run dev` typed in the terminal). Status reflects whether the port answers.
   */
  public async scanDevServers(): Promise<DevServer[]> {
    const { probeLocalPort } = await import('../host/previewProxy');
    const tracked = Array.from(this.activeServers.values());
    await Promise.all(
      tracked.map(async (entry) => {
        if (entry.server.status === 'idle' && !entry.process) return;
        const up = await probeLocalPort(entry.server.port);
        if (up) entry.server.status = 'active';
        else if (entry.server.status === 'active' && entry.server.detected) entry.server.status = 'idle';
      }),
    );
    // Detected servers that went away disappear from the list.
    for (const entry of tracked) {
      if (entry.server.detected && entry.server.status === 'idle') this.activeServers.delete(entry.server.id);
    }
    const trackedPorts = new Set(Array.from(this.activeServers.values()).map((e) => e.server.port));
    const probes = await Promise.all(
      COMMON_DEV_PORTS.filter((p) => !trackedPorts.has(p)).map(async (port) => ({ port, up: await probeLocalPort(port, 250) })),
    );
    const hostPort = Number(process.env.LAZY_TERMINAL_PORT || 9871);
    for (const { port, up } of probes) {
      if (!up || port === hostPort) continue;
      const id = `srv-${port}`;
      this.activeServers.set(id, {
        server: {
          id,
          port,
          url: `http://localhost:${port}`,
          name: `localhost:${port}`,
          framework: frameworkFor('', port),
          status: 'active',
          tunnelLatencyMs: 0,
          route: '/',
          detected: true,
        },
        startedAt: new Date().toISOString(),
      });
    }
    return this.listDevServers().sort((a, b) => a.port - b.port);
  }

  /** Wait until something answers on the port (dev servers take a few seconds to start). */
  private async waitForPort(serverId: string, port: number, timeoutMs: number): Promise<void> {
    const { probeLocalPort } = await import('../host/previewProxy');
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const entry = this.activeServers.get(serverId);
      if (!entry || entry.server.status === 'idle') return;
      if (await probeLocalPort(port)) {
        entry.server.status = 'active';
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  /**
   * Starts or registers a development HTTP server safely without shell:true deprecation warnings.
   */
  public async startDevServer(
    command: string,
    port: number,
    workingDir: string = process.cwd()
  ): Promise<DevServer> {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error(`Invalid preview port '${port}'. Must be an integer between 1024 and 65535.`);
    }

    const resolvedDir = path.resolve(workingDir);
    if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
      throw new Error(`Working directory '${resolvedDir}' does not exist.`);
    }

    const tokens = tokenizeCommand(command.trim());
    if (tokens.length === 0) {
      throw new Error('Preview start command cannot be empty.');
    }

    const serverId = `srv-${port}`;
    const lanIp = this.getHostLanIp();

    // Check if port is already running our server
    const existing = this.activeServers.get(serverId);
    if (existing && existing.server.status === 'active') {
      return existing.server;
    }

    // Check if port is in use by another external service
    const portOccupied = await this.isPortInUse(port);

    const devServer: DevServer = {
      id: serverId,
      port,
      url: `http://${lanIp}:${port}`,
      name: `localhost:${port}`,
      framework: frameworkFor(command, port),
      status: portOccupied ? 'active' : 'restarting',
      tunnelLatencyMs: 0,
      route: '/',
      command: command.trim(),
      logs: [],
    };

    if (portOccupied) {
      this.activeServers.set(serverId, {
        server: devServer,
        startedAt: new Date().toISOString(),
      });
      return devServer;
    }

    const mainCmd = tokens[0];
    const args = tokens.slice(1);
    const isWindows = process.platform === 'win32';
    const cmdLower = mainCmd.toLowerCase();
    const isBatchCmd =
      isWindows &&
      (['npm', 'npx', 'pnpm', 'yarn', 'bun'].includes(cmdLower) || cmdLower.endsWith('.cmd') || cmdLower.endsWith('.bat'));

    // python/python3 on Windows: use the real interpreter, never the Microsoft Store placeholder.
    let spawnBin = isBatchCmd ? 'cmd.exe' : mainCmd;
    let spawnArgs = isBatchCmd ? ['/d', '/s', '/c', mainCmd, ...args] : args;
    if (/^python3?(\.exe)?$/i.test(mainCmd) || /^py(\.exe)?$/i.test(mainCmd)) {
      const py = resolvePythonCommand();
      if (!py) {
        throw new Error('Python is not installed on the PC. Install it from python.org (free), then try again.');
      }
      spawnBin = py.command;
      spawnArgs = /^py(\.exe)?$/i.test(mainCmd) ? args : [...py.prefixArgs, ...args];
      // http.server listens on every network by default, which makes Windows Firewall ask for
      // permission. The phone goes through the PC app's preview proxy, so localhost is enough.
      if (args.includes('http.server') && !args.includes('--bind') && !args.includes('-b')) {
        spawnArgs = [...spawnArgs, '--bind', '127.0.0.1'];
      }
    }

    const pushLog = (chunk: Buffer | string) => {
      const lines = String(chunk)
        .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter((l) => l.trim());
      devServer.logs = [...(devServer.logs || []), ...lines].slice(-40);
    };

    try {
      const proc = spawn(spawnBin, spawnArgs, {
        cwd: resolvedDir,
        shell: false,
        // HOST/BROWSER: keep the server on localhost (no firewall prompt) and don't open a browser on the PC.
        env: { ...process.env, PORT: port.toString(), BROWSER: 'none', FORCE_COLOR: '0' },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      proc.stdout?.on('data', pushLog);
      proc.stderr?.on('data', pushLog);

      proc.on('close', (code) => {
        const item = this.activeServers.get(serverId);
        if (item) {
          item.server.status = 'idle';
          item.process = undefined;
          pushLog(`[exited with code ${code ?? '?'}]`);
        }
      });

      proc.on('error', (err) => {
        const item = this.activeServers.get(serverId);
        if (item) {
          item.server.status = 'idle';
          item.process = undefined;
          pushLog(`[could not start: ${err.message}]`);
        }
      });

      devServer.status = 'restarting';
      this.activeServers.set(serverId, {
        server: devServer,
        process: proc,
        startedAt: new Date().toISOString(),
      });
      void this.waitForPort(serverId, port, 90_000);

      return devServer;
    } catch (err) {
      devServer.status = 'idle';
      pushLog(`[could not start: ${err instanceof Error ? err.message : String(err)}]`);
      this.activeServers.set(serverId, {
        server: devServer,
        startedAt: new Date().toISOString(),
      });
      return devServer;
    }
  }

  /**
   * Stops an active dev server and kills its process tree.
   */
  public async stopDevServer(serverId: string): Promise<void> {
    const entry = this.activeServers.get(serverId);
    if (!entry) return;

    if (entry.process && entry.process.pid) {
      const pid = entry.process.pid;
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', pid.toString(), '/T', '/F'], { windowsHide: true });
      } else {
        entry.process.kill('SIGTERM');
      }
    }

    entry.server.status = 'idle';
    this.activeServers.delete(serverId);
  }

  /**
   * Executes a Python preview script and collects output metrics.
   */
  public async runPythonPreview(scriptPath: string): Promise<PythonPreviewResponse> {
    const startTime = Date.now();
    try {
      let args = [scriptPath];
      if (scriptPath.startsWith('-c ')) {
        args = ['-c', scriptPath.slice(3).replace(/^["']|["']$/g, '')];
      }
      const py = resolvePythonCommand();
      if (!py) {
        return {
          scriptPath,
          exitCode: 127,
          stdout: '',
          stderr: 'Python is not installed on the PC. Install it from https://www.python.org/downloads/ (free), then run again.',
          executionTimeMs: Date.now() - startTime,
        };
      }
      const scriptDir = args[0] !== '-c' && fs.existsSync(scriptPath) ? path.dirname(scriptPath) : undefined;
      const { stdout, stderr } = await execFileAsync(py.command, [...py.prefixArgs, ...args], {
        cwd: scriptDir,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        timeout: 30000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      });
      return {
        scriptPath,
        exitCode: 0,
        stdout: stdout || '(No stdout produced)',
        stderr: stderr || '',
        executionTimeMs: Date.now() - startTime,
      };
    } catch (err: any) {
      return {
        scriptPath,
        exitCode: typeof err.code === 'number' ? err.code : 1,
        stdout: err.stdout || '',
        stderr: err.stderr || err.message,
        executionTimeMs: Date.now() - startTime,
      };
    }
  }

  /**
   * Returns metadata and unsupported indicator for files that cannot be web-previewed.
   */
  public inspectFilePreviewCapability(fileName: string): {
    supported: boolean;
    category: 'web' | 'python' | 'desktop' | 'unsupported';
    reason?: string;
  } {
    const ext = fileName.split('.').pop()?.toLowerCase();
    if (['html', 'htm', 'js', 'jsx', 'ts', 'tsx', 'css'].includes(ext || '')) {
      return { supported: true, category: 'web' };
    }
    if (['py'].includes(ext || '')) {
      return { supported: true, category: 'python' };
    }
    if (['exe', 'app'].includes(ext || '')) {
      return {
        supported: false,
        category: 'desktop',
        reason: `${fileName} is a native desktop executable. Native GUI window streaming (WebRTC/Win32 capture) is unsupported in the local-first MVP; use Web Dev Server preview instead.`,
      };
    }
    return {
      supported: false,
      category: 'unsupported',
      reason: `${fileName} is a compiled or binary asset that cannot be rendered as a Web preview or Python console.`,
    };
  }

  /**
   * Reports honest unsupported status for native desktop GUI streaming in MVP (Phase S5).
   */
  public getDesktopAppStream(appId: string): DesktopAppStreamInfo {
    return {
      appId,
      appName: 'Native Windows GUI Stream (Unsupported in MVP)',
      windowTitle: 'Native Desktop Window Capture Unavailable',
      isStreamActive: false,
      fps: 0,
      resolution: 'Unsupported in MVP (Web preview only; native Win32/WebRTC capture not enabled)',
      streamUrl: '',
    };
  }
}

export const previewManager = new PreviewManager();
