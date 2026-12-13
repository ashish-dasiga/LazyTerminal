import express from 'express';
import { previewProxy } from './previewProxy';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import 'dotenv/config';
import { createHostCompanion, HostCompanionContext } from './router';
import { HostConfig } from './config';
import { describeClientDevice, getLocalLanIp, refreshDefaultRouteIp } from './pairingManager';
import { renderPairLandingPage, resolvePairLanding } from './pairLandingPage';
import { mountPhoneWebApp } from './phoneWebApp';

const currentFilePath = typeof import.meta !== 'undefined' && import.meta.url ? fileURLToPath(import.meta.url) : (typeof __filename !== 'undefined' ? __filename : process.cwd());
const currentDirPath = typeof __dirname !== 'undefined' ? __dirname : path.dirname(currentFilePath);

export interface RunningHostServer {
  app: express.Express;
  server: http.Server;
  companion: HostCompanionContext;
  port: number;
  close: () => Promise<void>;
}

export async function startHostCompanionServer(
  customConfig?: Partial<HostConfig>,
  options?: {
    silentLogger?: boolean;
    /**
     * Installed Windows app: the PC only hosts the API for the Android app. The bundled UI is
     * served to this PC's own window (loopback) only; other devices get no phone web app.
     */
    pcOnly?: boolean;
    /** Keep paired phones across restarts of the PC app (the real app; tests leave it off). */
    rememberPhones?: boolean;
  }
): Promise<RunningHostServer> {
  const companion = createHostCompanion(customConfig, options);
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Permissive CORS for local/LAN/emulator clients; protected routes still require session auth
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Session-Token'
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'lazy-terminal-host-companion',
      version: '1.0.0',
      hostName: os.hostname(),
      serverStatus: companion.pairing.getServerStatus(),
      timestamp: new Date().toISOString(),
    });
  });

  // What the PC's QR code opens when scanned with any camera app: hands the address and code
  // to the phone app. Served to every device (it is not the phone web app).
  app.get('/pair', (req, res) => {
    const landing = resolvePairLanding({
      requestHost: req.headers.host,
      fallbackIp: getLocalLanIp(companion.config.hostBind),
      port: companion.config.hostPort,
      query: req.query as Record<string, unknown>,
      hostName: os.hostname(),
    });
    if (landing && companion.pairing.getServerStatus() === 'running') {
      companion.pairing.recordConnectAttempt(describeClientDevice(req.headers['user-agent']));
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).type('html').send(renderPairLandingPage(landing));
  });

  app.use('/api/v1', companion.router);

  // Explicit JSON 404 for unknown /api/* routes so SPA fallback never returns HTML to API callers
  app.all('/api/*', (req, res) => {
    res.status(404).json({
      error: {
        code: 'ENDPOINT_NOT_FOUND',
        message: `Endpoint ${req.path} not found on Windows host companion.`,
        retryable: false,
      },
    });
  });

  const candidateDistPaths = [path.resolve(currentDirPath, '../../dist'), path.resolve(currentDirPath, '../dist'), path.resolve(currentDirPath, 'dist'), path.resolve(process.cwd(), 'dist'), path.join((process as any).resourcesPath || '', 'app', 'dist')];
  const distPath = candidateDistPaths.find((p) => p && fs.existsSync(p)) || path.resolve(currentDirPath, '../../dist');
  if (fs.existsSync(distPath)) {
    // iPhone and other phones without the Android app open the phone web app at /phone/.
    mountPhoneWebApp(app, distPath);
    if (options?.pcOnly) {
      app.use((req, res, next) => {
        const ip = (req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
        if (ip === '127.0.0.1' || ip === '::1') {
          next();
          return;
        }
        res
          .status(404)
          .type('text/plain')
          .send('Lazy Terminal PC host. Use the Lazy Terminal Android app, or open /phone/ on an iPhone, to connect to this PC.');
      });
    }
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexPath = path.join(distPath, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Frontend build not found.');
      }
    });
  }

  return new Promise<RunningHostServer>((resolve, reject) => {
    const server = app.listen(
      companion.config.hostPort,
      companion.config.hostBind,
      () => {
        const addr = server.address();
        const boundPort =
          typeof addr === 'object' && addr ? addr.port : companion.config.hostPort;
        // The dashboard, QR code and connection URL must show the port actually bound
        // (port 0 / an override can differ from the configured one).
        companion.config.hostPort = boundPort;
        previewProxy.configure(companion.config.hostBind);

        // Pick the address on the real Wi-Fi/Ethernet adapter for the QR code; re-check now and
        // then because laptops change networks.
        void refreshDefaultRouteIp();
        const routeTimer = setInterval(() => void refreshDefaultRouteIp(), 30_000);
        routeTimer.unref?.();
        server.on('close', () => clearInterval(routeTimer));

        if (!options?.silentLogger) {
          const keyEnvelope = companion.pairing.getCurrentKeyEnvelope();
          console.log('============================================================');
          console.log(' Lazy Terminal — Windows PC Companion Started');
          console.log(` Listening on: http://${companion.config.hostBind}:${boundPort}`);
          console.log(` Workspace Root: ${companion.config.defaultWorkspaceRoot}`);
          console.log(
            ` Active 6-Digit Pairing Key: ${keyEnvelope.pairingKey} (TTL: ${keyEnvelope.expiresInSeconds}s)`
          );
          console.log('============================================================');
        }

        resolve({
          app,
          server,
          companion,
          port: boundPort,
          close: () =>
            new Promise<void>((resClose) => {
              companion.shutdown();
              previewProxy.closeAll();
              server.close(() => resClose());
              // Drop lingering SSE/keep-alive sockets so shutdown never hangs on connected clients
              server.closeAllConnections?.();
            }),
        });
      }
    );

    server.on('error', (err) => {
      companion.shutdown();
      reject(err);
    });
  });
}

// Run standalone when executed directly via tsx, node, or standalone binary
const isDirectRun =
  Boolean(
    (process.argv[1] &&
      (process.argv[1].endsWith('companionServer.ts') ||
        process.argv[1].endsWith('companionServer.js') ||
        process.argv[1].endsWith('companionServer.cjs') ||
        process.argv[1].toLowerCase().endsWith('.exe'))) ||
      (typeof require !== 'undefined' && require.main === module)
  );

if (isDirectRun) {
  startHostCompanionServer(undefined, { rememberPhones: process.env.LAZY_TERMINAL_REMEMBER_PHONES !== '0' }).catch((err) => {
    console.error('Failed to start Windows PC Companion:', err);
    process.exit(1);
  });
}
