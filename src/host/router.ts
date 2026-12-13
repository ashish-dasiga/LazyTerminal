import path from 'path';
import fs from 'fs';
import { deleteScreenshot, listScreenshots, readScreenshot, takeScreenshot } from './screenCapture';
import { PROVIDER_SETTINGS, deleteConversation, getConversation, listConversations, listModels, listSlashCommands } from './aiConversations';
import express, { Request, Response, NextFunction, Router } from 'express';
import os from 'os';
import { HostConfig, loadHostConfig } from './config';
import { createHostLogger, HostLogger } from './logger';
import { PairingManager, PHONE_LIVE_WINDOW_MS, describeClientDevice } from './pairingManager';
import { TerminalSessionManager, findExecutableOnPath } from './terminalManager';
import {
  cancelAllLogins,
  cancelLogin,
  getAuthCapabilities,
  getLoginState,
  isAuthProvider,
  loadStoredApiKeys,
  saveApiKey,
  startBrowserLogin,
  submitLoginCode,
} from './aiAuth';
import {
  cloneGithubRepo,
  connectGithub,
  createGithubRepo,
  deleteGithubRepo,
  disconnectGithub,
  getGithubStatus,
  listGithubRepos,
  loadGithubToken,
  MissingDeleteScopeError,
  signInWithLocalGithub,
  startGithubDeviceLogin,
  getGithubDeviceLogin,
  cancelGithubDeviceLogin,
} from './githubConnector';
import { validateSafePath } from '../server/fsSecurity';
import { fsRouter } from '../server/fsRoutes';
import { gitRouter } from '../server/gitRoutes';
import { shreyaRouter } from '../server/shreyaRouter';
import { previewProxy } from './previewProxy';
import { localCors } from './originGuard';
import {
  DEFAULT_CLAUDE_ALLOWED_TOOLS,
  grantToolsOnce,
  readAiPermissionSettings,
  updateAiPermissionSettings,
} from './aiPermissions';
import { createWorkspaceRouter } from './workspaceRoutes';

export interface HostCompanionContext {
  config: HostConfig;
  logger: HostLogger;
  pairing: PairingManager;
  terminal: TerminalSessionManager;
  router: Router;
  shutdown: () => void;
}

export function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  return (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip === '::ffff:127.0.0.1' ||
    ip.startsWith('127.')
  );
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * True only for the PC user's own app: a loopback connection whose Host header names loopback
 * (blocks DNS rebinding) and that is not a cross-site browser request (blocks any web page open on
 * the PC from reading the pairing code or controlling the host). Same-origin pages and non-browser
 * callers (no Origin header) pass; extra dev origins can be listed in LAZY_TERMINAL_TRUSTED_ORIGINS.
 */
export function isTrustedLocalRequest(req: Request): boolean {
  if (!isLoopbackAddress(req.ip || req.socket?.remoteAddress)) return false;
  const hostHeader = String(req.headers.host || '');
  const hostname = hostHeader.startsWith('[') ? hostHeader.slice(0, hostHeader.indexOf(']') + 1) : hostHeader.split(':')[0];
  if (!LOOPBACK_HOSTNAMES.has(hostname.toLowerCase()) && !hostname.startsWith('127.')) return false;
  const origin = req.headers.origin;
  if (!origin) {
    // Browsers send Sec-Fetch-Site on every request; a cross-site one without Origin is still refused.
    const site = String(req.headers['sec-fetch-site'] || '');
    return !site || site === 'same-origin' || site === 'none';
  }
  if (origin === `http://${hostHeader}` || origin === `https://${hostHeader}`) return true;
  const extra = (process.env.LAZY_TERMINAL_TRUSTED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean);
  return extra.includes(origin);
}

export function extractSessionToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  const headerToken = req.headers['x-session-token'];
  if (typeof headerToken === 'string' && headerToken.trim().length > 0) {
    return headerToken.trim();
  }
  if (typeof req.query.sessionToken === 'string' && req.query.sessionToken.trim()) {
    return req.query.sessionToken.trim();
  }
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return undefined;
}

/** The PC app's own data folder (same place as github.json and ai-permissions.json). */
function appDataDir(): string {
  if (process.env.LAZY_TERMINAL_DATA_DIR) return process.env.LAZY_TERMINAL_DATA_DIR;
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LazyTerminal');
  }
  return path.join(os.homedir(), '.config', 'lazy-terminal');
}

export function createHostCompanion(
  customConfig?: Partial<HostConfig>,
  options?: { silentLogger?: boolean; nowFn?: () => number; rememberPhones?: boolean }
): HostCompanionContext {
  const baseConfig = loadHostConfig();
  const config: HostConfig = {
    ...baseConfig,
    ...customConfig,
    allowedRoots: customConfig?.allowedRoots
      ? [...customConfig.allowedRoots]
      : [...baseConfig.allowedRoots],
  };
  // Where one-tap GitHub clones go: <starting folder>\GitHub (the user's home on a real PC).
  // Fixed at startup so opening a project doesn't make the next clone land inside that project.
  const githubCloneHome = path.join(config.defaultWorkspaceRoot, 'GitHub');
  const logger = createHostLogger({ silent: options?.silentLogger });
  const pairing = new PairingManager(config, logger, {
    nowFn: options?.nowFn,
    // The real PC app remembers paired phones, so a PC restart or a Wi-Fi drop doesn't need a new QR scan.
    rememberedPhonesFile: options?.rememberPhones ? path.join(appDataDir(), 'paired-phones.json') : undefined,
  });
  loadStoredApiKeys();
  loadGithubToken();
  const terminal = new TerminalSessionManager(config, logger);

  const router = express.Router();
  router.use(express.json({ limit: '10mb' }));

  // Only the app and pages on this PC may call the API (see originGuard).
  router.use(localCors);

  const requireSessionAuth = (req: Request, res: Response, next: NextFunction) => {
    if (pairing.getServerStatus() !== 'running') {
      res.status(503).json({
        error: {
          code: 'PC_UNREACHABLE',
          message: 'Windows host communication service is currently stopped.',
          retryable: true,
        },
      });
      return;
    }

    const token = extractSessionToken(req);
    if (!pairing.validateSessionToken(token)) {
      logger.warn('Rejected unauthenticated request to protected endpoint', {
        method: req.method,
        path: req.path,
      });
      res.status(401).json({
        error: {
          code: 'AUTH_REQUIRED',
          message: 'Unauthorized: A valid paired session token is required.',
          retryable: false,
        },
      });
      return;
    }

    // Devices that are paired may open the PC's web previews (see previewProxy).
    previewProxy.allowAddress(req.socket.remoteAddress);
    next();
  };

  const requireLoopbackOrSessionAuth = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    const token = extractSessionToken(req);
    if (
      pairing.validateSessionToken(token) ||
      isTrustedLocalRequest(req)
    ) {
      next();
      return;
    }

    logger.warn('Rejected non-loopback unauthenticated host control request', {
      method: req.method,
      path: req.path,
      remoteIp: req.ip,
    });
    res.status(401).json({
      error: {
        code: 'AUTH_REQUIRED',
        message:
          'Host control endpoints require local loopback access or an authenticated session.',
        retryable: false,
      },
    });
  };

  // 1. Health & Diagnostics
  router.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'lazy-terminal-host-companion',
      protocolVersion: '1.0',
      hostName: os.hostname(),
      serverStatus: pairing.getServerStatus(),
      timestamp: new Date().toISOString(),
    });
  });

  // 2. Host-Local Pairing Key & Daemon Lifecycle (Laptop App UI & Python Companion UI)
  router.get(
    '/pairing/key',
    requireLoopbackOrSessionAuth,
    (_req: Request, res: Response) => {
      if (pairing.getServerStatus() !== 'running') {
        res.status(503).json({
          error: {
            code: 'PC_UNREACHABLE',
            message: 'Windows host communication service is stopped.',
            retryable: true,
          },
        });
        return;
      }
      res.status(200).json(pairing.getCurrentKeyEnvelope());
    }
  );

  router.post(
    '/pairing/generate',
    requireLoopbackOrSessionAuth,
    (_req: Request, res: Response) => {
      if (pairing.getServerStatus() !== 'running') {
        res.status(503).json({
          error: {
            code: 'PC_UNREACHABLE',
            message: 'Cannot generate pairing key while host service is stopped.',
            retryable: true,
          },
        });
        return;
      }
      const generated = pairing.rotatePairingKey('host_ui_regenerate');
      res.status(200).json(generated);
    }
  );

  router.get(
    '/host/local-status',
    requireLoopbackOrSessionAuth,
    (_req: Request, res: Response) => {
      res.status(200).json({
        ...pairing.getHostDeviceInfo({ includePairingToken: true }),
        activeWorkspaceRoot: config.defaultWorkspaceRoot,
      });
    }
  );

  router.post(
    '/host/daemon/control',
    requireLoopbackOrSessionAuth,
    (req: Request, res: Response) => {
      const action = (req.body?.status || req.body?.action) as
        | 'start'
        | 'stop'
        | 'restart'
        | undefined;
      if (action !== 'start' && action !== 'stop' && action !== 'restart') {
        res.status(400).json({
          error: {
            code: 'INVALID_REQUEST',
            message: 'status must be "start", "stop", or "restart".',
            retryable: false,
          },
        });
        return;
      }

      if (action === 'stop' || action === 'restart') {
        terminal.shutdownAll();
      }
      const statusRes = pairing.setHostServerStatus(action);
      res.status(200).json({
        ...statusRes,
        ...(action !== 'stop'
          ? { pairingKey: pairing.getCurrentKeyEnvelope().pairingKey }
          : {}),
      });
    }
  );

  // 3. Mobile Pairing & Session Handshake
  // Full PC dashboard data (pairing code, QR payload, addresses, phone state). PC only.
  router.get('/host/dashboard', (req: Request, res: Response) => {
    if (!isTrustedLocalRequest(req)) {
      res.status(403).json({
        error: { code: 'LOCAL_ONLY', message: 'The host dashboard is only available on the PC itself.', retryable: false },
      });
      return;
    }
    res.status(200).json(pairing.getDashboard());
  });

  // Disconnect one phone from the PC screen.
  router.post('/host/phones/:id/disconnect', (req: Request, res: Response) => {
    if (!isTrustedLocalRequest(req)) {
      res.status(403).json({
        error: { code: 'LOCAL_ONLY', message: 'Only the PC itself can disconnect phones.', retryable: false },
      });
      return;
    }
    // A disconnected phone must pair again before it can open previews too.
    previewProxy.revokeAll();
    res.status(200).json({ disconnected: pairing.disconnectPhoneById(String(req.params.id)) });
  });

  // A phone scanned the QR code (or tapped Connect) and is about to pair: the PC shows "Connecting".
  router.post('/pairing/announce', (req: Request, res: Response) => {
    if (pairing.getServerStatus() !== 'running') {
      res.status(503).json({
        error: { code: 'PC_UNREACHABLE', message: 'Windows host communication service is stopped.', retryable: true },
      });
      return;
    }
    pairing.recordConnectAttempt(
      describeClientDevice(req.headers['user-agent'], String(req.body?.deviceLabel || '')),
    );
    res.status(200).json({ ok: true, hostName: os.hostname(), protocolVersion: '1.1' });
  });

  // Phone heartbeat: keeps the phone marked as connected while the app is open.
  router.post('/session/heartbeat', requireSessionAuth, (_req: Request, res: Response) => {
    res.status(200).json({ ok: true, serverTime: Date.now(), heartbeatTimeoutMs: PHONE_LIVE_WINDOW_MS });
  });

  // Phone app was sent to the background or closed (sent with navigator.sendBeacon, so the
  // token may come in the query string or a text body).
  router.post('/session/away', express.text({ type: '*/*', limit: '4kb' }), (req: Request, res: Response) => {
    let token = extractSessionToken(req);
    if (!token && typeof req.body === 'string' && req.body.trim()) {
      try {
        token = String(JSON.parse(req.body).sessionToken || '');
      } catch {
        token = req.body.trim();
      }
    }
    if (!token && req.body && typeof req.body === 'object') {
      token = String((req.body as { sessionToken?: string }).sessionToken || '');
    }
    res.status(200).json({ ok: pairing.markSessionAway(token) });
  });

  router.post('/pairing/validate', (req: Request, res: Response) => {
    const pairingKey = String(req.body?.pairingKey || '');
    const result = pairing.validatePairingKey({
      pairingKey,
      mobileDeviceId: req.body?.mobileDeviceId,
    });

    if (!result.isValid) {
      const isLocked = result.errorMessage?.includes('Too many failed');
      res.status(isLocked ? 429 : 401).json(result);
      return;
    }

    res.status(200).json(result);
  });

  router.post('/tunnel/connect', (req: Request, res: Response) => {
    const pairingKey = String(req.body?.pairingKey || '');
    const result = pairing.connectToHost({
      pairingKey,
      ed25519ClientPublicKey: req.body?.ed25519ClientPublicKey,
      deviceLabel: describeClientDevice(req.headers['user-agent'], String(req.body?.deviceLabel || '')),
    });

    if (!result.success) {
      const isLocked = result.errorMessage?.includes('Too many failed');
      res.status(isLocked ? 429 : 401).json(result);
      return;
    }

    res.status(200).json({
      ...result,
      activeWorkspaceRoot: config.defaultWorkspaceRoot,
    });
  });

  router.post(
    '/tunnel/disconnect',
    requireSessionAuth,
    (req: Request, res: Response) => {
      const token = extractSessionToken(req);
      pairing.disconnectSession(token);
      res.status(200).json({ disconnected: true });
    }
  );

  router.get(
    '/host/status',
    requireSessionAuth,
    (req: Request, res: Response) => {
      const isLocal = isTrustedLocalRequest(req);
      res.status(200).json({
        ...pairing.getHostDeviceInfo({ includePairingToken: isLocal }),
        activeWorkspaceRoot: config.defaultWorkspaceRoot,
      });
    }
  );

  // 4. Authenticated Terminal & PTY Session Endpoints
  router.get(
    '/pty/sessions',
    requireSessionAuth,
    (_req: Request, res: Response) => {
      res.status(200).json(terminal.listSessions());
    }
  );

  router.get(
    '/pty/sessions/:id',
    requireSessionAuth,
    (req: Request, res: Response) => {
      const session = terminal.listSessions().find((s) => s.id === req.params.id);
      if (!session) {
        res.status(404).json({
          error: {
            code: 'SESSION_NOT_FOUND',
            message: `Terminal session "${req.params.id}" was not found.`,
            retryable: false,
          },
        });
        return;
      }
      res.status(200).json(session);
    }
  );

  router.post(
    '/pty/sessions',
    requireSessionAuth,
    (req: Request, res: Response) => {
      try {
        const session = terminal.createSession({
          title: String(req.body?.title || 'PowerShell'),
          type: req.body?.type || 'powershell',
          workingDir: req.body?.workingDir,
        });
        res.status(201).json(session);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(403).json({
          error: {
            code: 'PATH_NOT_ALLOWED',
            message,
            retryable: false,
          },
        });
      }
    }
  );

  router.post(
    '/pty/sessions/:id/resize',
    requireSessionAuth,
    (req: Request, res: Response) => {
      const cols = Math.max(20, Math.min(500, Number(req.body?.cols) || 80));
      const rows = Math.max(5, Math.min(200, Number(req.body?.rows) || 24));
      res.status(200).json({
        resized: true,
        sessionId: String(req.params.id),
        cols,
        rows,
      });
    }
  );

  router.delete(
    '/pty/sessions/:id',
    requireSessionAuth,
    (req: Request, res: Response) => {
      terminal.closeSession(String(req.params.id));
      res.status(200).json({ closed: true, sessionId: req.params.id });
    }
  );

  const handleExecuteCommand = async (req: Request, res: Response) => {
    const sessionId = String(
      req.params.id || req.body?.sessionId || 'sess-pwsh'
    );
    const command = String(req.body?.command || '');
    const workingDir = String(req.body?.workingDir || '');
    const envOverrides = req.body?.envOverrides;

    const execRes = await terminal.executeCommand({
      sessionId,
      command,
      workingDir,
      envOverrides,
    });

    pairing.incrementProcessedCount();
    res.status(200).json(execRes);
  };

  router.post(
    '/pty/sessions/:id/input',
    requireSessionAuth,
    handleExecuteCommand
  );
  router.post('/pty/execute', requireSessionAuth, handleExecuteCommand);

  // Claude Code tool approvals from the phone (see aiPermissions.ts).
  /**
   * Attachments for AI sessions: the phone uploads a photo or file (raw body), and the PC keeps it in
   * <session folder>/.lazyterminal/attachments so the agent can read it. The folder ignores itself in git.
   */
  router.post(
    '/ai/attachments',
    requireSessionAuth,
    express.raw({ type: () => true, limit: '50mb' }),
    (req: Request, res: Response) => {
      const sessionId = String(req.query.sessionId || '');
      const session = terminal.getSession(sessionId);
      const rawName = String(req.query.name || 'attachment');
      const safeName =
        path.basename(rawName).replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'attachment';
      if (!session?.workingDir) {
        res.status(404).json({ error: { code: 'SESSION_NOT_FOUND', message: 'Open an AI session first.', retryable: false } });
        return;
      }
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        res.status(400).json({ error: { code: 'EMPTY_FILE', message: 'The file was empty.', retryable: false } });
        return;
      }
      try {
        const baseDir = path.join(session.workingDir, '.lazyterminal');
        const dir = path.join(baseDir, 'attachments');
        fs.mkdirSync(dir, { recursive: true });
        const ignore = path.join(baseDir, '.gitignore');
        if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
        const target = path.join(dir, `${stamp}-${safeName}`);
        fs.writeFileSync(target, body);
        res.status(201).json({ path: target, name: safeName, size: body.length });
      } catch (err) {
        res.status(500).json({
          error: { code: 'SAVE_FAILED', message: `Could not save the file on the PC: ${(err as Error).message}`, retryable: true },
        });
      }
    },
  );

  // AI chat history (kept on this PC only): list, read, forget, and continue a conversation.
  router.get('/ai/conversations', requireSessionAuth, (req: Request, res: Response) => {
    const provider = typeof req.query.provider === 'string' ? req.query.provider : undefined;
    res.status(200).json({ conversations: listConversations(provider) });
  });
  router.get('/ai/conversations/:id', requireSessionAuth, (req: Request, res: Response) => {
    const conv = getConversation(String(req.params.id));
    if (!conv) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation not found.', retryable: false } });
      return;
    }
    res.status(200).json(conv);
  });
  router.delete('/ai/conversations/:id', requireSessionAuth, (req: Request, res: Response) => {
    res.status(200).json({ deleted: deleteConversation(String(req.params.id)) });
  });
  router.post('/pty/sessions/:id/resume', requireSessionAuth, (req: Request, res: Response) => {
    const result = terminal.resumeConversation(String(req.params.id), String(req.body?.conversationId || ''));
    if (!result.ok) {
      res.status(result.status).json({ error: { code: 'RESUME_FAILED', message: result.error, retryable: false } });
      return;
    }
    res.status(200).json(result);
  });

  // Screenshots of the PC's screen, shown on the phone in Run > Screen.
  router.get('/screen/screenshots', requireSessionAuth, (_req: Request, res: Response) => {
    res.status(200).json({ screenshots: listScreenshots() });
  });
  router.post('/screen/screenshots', requireSessionAuth, async (req: Request, res: Response) => {
    try {
      const shot = await takeScreenshot(req.body?.source === 'ai' ? 'ai' : 'button');
      logger.info('Took a screenshot for the phone', { id: shot.id });
      res.status(201).json(shot);
    } catch (err) {
      res.status(500).json({ error: { code: 'SCREENSHOT_FAILED', message: err instanceof Error ? err.message : String(err), retryable: true } });
    }
  });
  router.get('/screen/screenshots/:id', requireSessionAuth, (req: Request, res: Response) => {
    const shot = readScreenshot(String(req.params.id));
    if (!shot) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Screenshot not found.', retryable: false } });
      return;
    }
    res.status(200).json({ ...shot.info, dataUrl: shot.dataUrl });
  });
  router.delete('/screen/screenshots/:id', requireSessionAuth, (req: Request, res: Response) => {
    res.status(200).json({ deleted: deleteScreenshot(String(req.params.id)) });
  });

  // Everything the phone's "/" dropdown shows for one AI tool: commands, models and effort levels.
  router.get('/ai/commands', requireSessionAuth, async (req: Request, res: Response) => {
    const provider = String(req.query.provider || '');
    if (!Object.prototype.hasOwnProperty.call(PROVIDER_SETTINGS, provider)) {
      res.status(404).json({ error: { code: 'UNKNOWN_PROVIDER', message: `Unknown AI tool "${provider}".`, retryable: false } });
      return;
    }
    const id = provider as keyof typeof PROVIDER_SETTINGS;
    const exe = id === 'antigravity' ? findExecutableOnPath(['agy.exe', 'agy.cmd', 'agy']) : null;
    const models = await listModels(id, exe).catch(() => PROVIDER_SETTINGS[id].models);
    res.status(200).json({ provider: id, commands: listSlashCommands(id), models, efforts: PROVIDER_SETTINGS[id].efforts });
  });

  router.get('/ai/permissions', requireSessionAuth, (_req: Request, res: Response) => {
    res.status(200).json({ ...readAiPermissionSettings(), defaultAllowedTools: DEFAULT_CLAUDE_ALLOWED_TOOLS });
  });
  router.post('/ai/permissions', requireSessionAuth, (req: Request, res: Response) => {
    const tools: string[] = Array.isArray(req.body?.tools) ? req.body.tools.map(String).slice(0, 20) : [];
    const scope = req.body?.scope;
    if (scope === 'once') {
      grantToolsOnce(tools);
      res.status(200).json({ ...readAiPermissionSettings(), defaultAllowedTools: DEFAULT_CLAUDE_ALLOWED_TOOLS });
      return;
    }
    try {
      const next = updateAiPermissionSettings({
        claudeMode: req.body?.claudeMode,
        allowTools: scope === 'always' ? tools : undefined,
        removeTools: Array.isArray(req.body?.removeTools) ? req.body.removeTools.map(String) : undefined,
      });
      res.status(200).json({ ...next, defaultAllowedTools: DEFAULT_CLAUDE_ALLOWED_TOOLS });
    } catch (err) {
      res.status(500).json({
        error: { code: 'SAVE_FAILED', message: err instanceof Error ? err.message : String(err), retryable: true },
      });
    }
  });

  // Explorer and terminal share one folder: the phone moves the shell here without echoing a cd.
  router.post('/pty/sessions/:id/cwd', requireSessionAuth, (req: Request, res: Response) => {
    const result = terminal.setWorkingDir(String(req.params.id), String(req.body?.workingDir || ''));
    if (!result.ok) {
      res.status(result.status).json({
        error: { code: result.status === 409 ? 'SESSION_BUSY' : 'PATH_NOT_ALLOWED', message: result.error, retryable: false },
      });
      return;
    }
    res.status(200).json({ sessionId: req.params.id, workingDir: result.workingDir });
  });

  router.post('/pty/sessions/:id/complete', requireSessionAuth, (req: Request, res: Response) => {
    const line = String(req.body?.line ?? '');
    if (line.length > 4000) {
      res.status(400).json({ error: { code: 'LINE_TOO_LONG', message: 'Line is too long.', retryable: false } });
      return;
    }
    res.status(200).json(terminal.completeLine(String(req.params.id), line));
  });

  router.post(
    '/pty/sessions/:id/signal',
    requireSessionAuth,
    (req: Request, res: Response) => {
      const sessionId = String(
        req.params.id || req.body?.sessionId || 'sess-pwsh'
      );
      const signal = req.body?.signal as
        | 'SIGINT'
        | 'SIGTERM'
        | 'CLEAR'
        | undefined;
      if (signal !== 'SIGINT' && signal !== 'SIGTERM' && signal !== 'CLEAR') {
        res.status(400).json({
          error: {
            code: 'INVALID_SIGNAL',
            message: 'signal must be SIGINT, SIGTERM, or CLEAR.',
            retryable: false,
          },
        });
        return;
      }

      terminal.sendSignal({ sessionId, signal });
      res.status(200).json({ ok: true, sessionId, signal });
    }
  );

  // SSE Streaming endpoint for real-time terminal output
  router.get(
    '/pty/sessions/:id/stream',
    requireSessionAuth,
    (req: Request, res: Response) => {
      const sessionId = String(req.params.id);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const unsubscribe = terminal.subscribeSession(sessionId, (line) => {
        res.write(`data: ${JSON.stringify(line)}\n\n`);
      });

      // An open stream means the phone app is live: keep its session marked as seen (so the PC
      // window's "phones connected" count is accurate) and keep idle proxies from dropping it.
      const streamToken = extractSessionToken(req);
      // Only a check, not a "seen": a half-open stream from a phone that lost Wi-Fi must not
      // keep it marked as connected. The phone's own heartbeat does that.
      const heartbeat = setInterval(() => {
        if (!pairing.isSessionTokenKnown(streamToken)) {
          res.end();
          return;
        }
        res.write(': ping\n\n');
      }, 20_000);

      req.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
    }
  );

  // 4b. AI CLI sign-in from the phone (browser login on the PC, pasted code, or API key)
  const AI_BINARIES: Record<string, string[]> = {
    claude: ['claude.exe', 'claude.cmd', 'claude'],
    codex: ['codex.cmd', 'codex.exe', 'codex'],
    gemini: ['gemini.cmd', 'gemini.exe', 'gemini'],
    antigravity: ['agy.exe', 'agy.cmd', 'agy'],
  };
  const authError = (res: Response, status: number, message: string) =>
    res.status(status).json({ error: { code: 'AI_AUTH_ERROR', message, retryable: false } });

  router.get('/cli/auth/:id', requireSessionAuth, (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (!isAuthProvider(id)) return authError(res, 404, `Unknown AI tool "${id}".`);
    res.json({ ...getAuthCapabilities(id), login: getLoginState(id) });
  });

  router.post('/cli/auth/:id/login', requireSessionAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (!isAuthProvider(id)) return authError(res, 404, `Unknown AI tool "${id}".`);
    const exe = findExecutableOnPath(AI_BINARIES[id]);
    if (!exe) return authError(res, 409, `${id} is not installed on this PC.`);
    try {
      const login = await startBrowserLogin(id, exe);
      logger.info('Started AI CLI browser sign-in', { provider: id });
      res.json({ ...getAuthCapabilities(id), login });
    } catch (err) {
      authError(res, 400, err instanceof Error ? err.message : String(err));
    }
  });

  router.post('/cli/auth/:id/code', requireSessionAuth, (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (!isAuthProvider(id)) return authError(res, 404, `Unknown AI tool "${id}".`);
    try {
      res.json({ ...getAuthCapabilities(id), login: submitLoginCode(id, String(req.body?.code || '')) });
    } catch (err) {
      authError(res, 409, err instanceof Error ? err.message : String(err));
    }
  });

  router.post('/cli/auth/:id/cancel', requireSessionAuth, (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (!isAuthProvider(id)) return authError(res, 404, `Unknown AI tool "${id}".`);
    cancelLogin(id);
    res.json({ ...getAuthCapabilities(id), login: getLoginState(id) });
  });

  router.post('/cli/auth/:id/api-key', requireSessionAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (!isAuthProvider(id)) return authError(res, 404, `Unknown AI tool "${id}".`);
    try {
      const result = await saveApiKey(id, String(req.body?.apiKey || ''));
      logger.info('Updated stored AI API key', { provider: id, envName: result.envName, cleared: result.cleared });
      res.json({ ok: true, ...result });
    } catch (err) {
      authError(res, 400, err instanceof Error ? err.message : String(err));
    }
  });

  // GitHub connector (free REST API with the person's personal access token).
  const ghError = (res: Response, status: number, message: string) =>
    res.status(status).json({ error: { code: 'GITHUB_ERROR', message, retryable: false } });

  router.get('/github/status', requireSessionAuth, async (_req: Request, res: Response) => {
    res.json(await getGithubStatus());
  });

  router.post('/github/token', requireSessionAuth, async (req: Request, res: Response) => {
    try {
      const user = await connectGithub(String(req.body?.token || ''));
      logger.info('Connected GitHub account', { login: user.login });
      res.json({ connected: true, user });
    } catch (err) {
      ghError(res, 400, err instanceof Error ? err.message : String(err));
    }
  });

  router.delete('/github/token', requireSessionAuth, (_req: Request, res: Response) => {
    disconnectGithub();
    logger.info('Disconnected GitHub account');
    res.json({ connected: false, user: null });
  });

  // Reuse the GitHub sign-in already on the PC (GitHub CLI or Git Credential Manager).
  router.post('/github/signin', requireSessionAuth, async (req: Request, res: Response) => {
    try {
      const { user, source } = await signInWithLocalGithub(req.body?.interactive === true);
      logger.info('Connected GitHub account from PC sign-in', { login: user.login, source });
      res.json({ connected: true, user, source });
    } catch (err) {
      ghError(res, 404, err instanceof Error ? err.message : String(err));
    }
  });

  // Sign in (or allow deleting repositories) with a one-time GitHub code, entered on the phone.
  router.post('/github/device-login', requireSessionAuth, (req: Request, res: Response) => {
    res.json(startGithubDeviceLogin({ deleteRepos: req.body?.deleteRepos !== false }));
  });
  router.get('/github/device-login', requireSessionAuth, (_req: Request, res: Response) => {
    res.json(getGithubDeviceLogin() || { state: 'none' });
  });
  router.delete('/github/device-login', requireSessionAuth, (_req: Request, res: Response) => {
    cancelGithubDeviceLogin();
    res.json({ state: 'none' });
  });

  router.get('/github/repos', requireSessionAuth, async (_req: Request, res: Response) => {
    try {
      res.json({ repos: await listGithubRepos() });
    } catch (err) {
      ghError(res, 400, err instanceof Error ? err.message : String(err));
    }
  });

  // Permanently delete a repository on GitHub; the phone must send the typed full name.
  router.post('/github/repos/delete', requireSessionAuth, async (req: Request, res: Response) => {
    try {
      const result = await deleteGithubRepo({
        repo: String(req.body?.repo || ''),
        confirm: String(req.body?.confirm || ''),
      });
      logger.info('Deleted GitHub repository', { repo: result.deleted });
      res.json(result);
    } catch (err) {
      if (err instanceof MissingDeleteScopeError) {
        return res.status(403).json({ error: { code: err.code, message: err.message, retryable: false } });
      }
      const status = (err as { status?: number }).status;
      ghError(res, status === 404 ? 404 : status === 403 ? 403 : 400, err instanceof Error ? err.message : String(err));
    }
  });

  const githubCloneParent = (requested: unknown): { ok: true; path: string } | { ok: false; message: string } => {
    const raw = requested ? String(requested) : githubCloneHome;
    const validation = validateSafePath(raw, undefined, config.allowedRoots);
    if (!validation.isValid || !validation.resolvedPath) {
      return { ok: false, message: validation.errorMessage || 'Folder is outside the allowed roots.' };
    }
    return { ok: true, path: validation.resolvedPath };
  };

  router.post('/github/clone', requireSessionAuth, async (req: Request, res: Response) => {
    const parent = githubCloneParent(req.body?.parentDir);
    if (!parent.ok) return ghError(res, 403, parent.message);
    try {
      const cloned = await cloneGithubRepo({ repo: String(req.body?.repo || ''), parentDir: parent.path });
      logger.info('Cloned GitHub repository', { repo: cloned.fullName, path: cloned.path });
      res.json(cloned);
    } catch (err) {
      const status = (err as { status?: number }).status;
      ghError(res, status === 409 ? 409 : 400, err instanceof Error ? err.message : String(err));
    }
  });

  router.post('/github/repos', requireSessionAuth, async (req: Request, res: Response) => {
    let pushFromPath: string | undefined;
    let cloneTo: string | undefined;
    if (req.body?.clone === true && !req.body?.pushFromPath) {
      const parent = githubCloneParent(req.body?.parentDir);
      if (!parent.ok) return ghError(res, 403, parent.message);
      cloneTo = parent.path;
    }
    if (req.body?.pushFromPath) {
      const validation = validateSafePath(String(req.body.pushFromPath), undefined, config.allowedRoots);
      if (!validation.isValid) return ghError(res, 403, validation.errorMessage || 'Folder is outside the allowed roots.');
      pushFromPath = validation.resolvedPath;
    }
    try {
      const repo = await createGithubRepo({
        name: String(req.body?.name || ''),
        description: req.body?.description ? String(req.body.description) : undefined,
        private: req.body?.private !== false,
        pushFromPath,
        cloneTo,
      });
      logger.info('Created GitHub repository', { repo: repo.fullName, pushed: Boolean(repo.pushed) });
      res.json(repo);
    } catch (err) {
      const status = (err as { status?: number }).status;
      ghError(res, status === 422 ? 409 : 400, err instanceof Error ? err.message : String(err));
    }
  });

  // 5. Authenticated Workspace, Filesystem, Git, CLI, Run/Debug, and Preview Subsystems
  const workspaceRouter = createWorkspaceRouter(config, {
    persistState: !options?.silentLogger,
  });

  const attachHostConfig = (_req: Request, res: Response, next: NextFunction) => {
    res.locals.hostConfig = config;
    next();
  };

  router.use('/workspace', requireSessionAuth, attachHostConfig, workspaceRouter);
  router.use('/fs', requireSessionAuth, attachHostConfig, fsRouter);
  router.use('/git', requireSessionAuth, attachHostConfig, gitRouter);
  router.use('/', requireSessionAuth, attachHostConfig, shreyaRouter);

  return {
    config,
    logger,
    pairing,
    terminal,
    router,
    shutdown: () => {
      pairing.flushRememberedPhones();
      cancelAllLogins();
      terminal.shutdownAll();
    },
  };
}
