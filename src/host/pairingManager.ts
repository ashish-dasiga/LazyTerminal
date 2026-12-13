import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dgram from 'dgram';
import os from 'os';
import {
  ConnectHostRequest,
  ConnectHostResponse,
  GenerateKeyResponse,
  HostDashboardResponse,
  HostServerStatusResponse,
  ValidateKeyRequest,
  ValidateKeyResponse,
} from '../services/contracts';
import { DeviceInfo } from '../types/relay';
import { HostConfig } from './config';
import { HostLogger } from './logger';

export interface ActiveSessionRecord {
  sessionToken: string;
  mobileDeviceId: string;
  /** Human-readable phone name the app sent when pairing (e.g. "Android 14 · Pixel 7"). */
  deviceLabel: string;
  clientPublicKey?: string;
  createdAt: number;
  lastSeenAt: number;
  /** Last time the phone used the token. Kept when the phone goes away, so a reload stays paired. */
  lastUsedAt?: number;
  /** When the phone said it was going away (page closed or app backgrounded). */
  awayAt?: number;
}

/**
 * Requests the phone had already sent can land just after its "away" beacon (a heartbeat in
 * flight when the app closed). Those must not bring it back as Connected on the PC screen.
 */
const AWAY_GRACE_MS = 2_000;

/** A phone counts as connected only while it keeps talking to the host (heartbeat every ~5s). */
export const PHONE_LIVE_WINDOW_MS = Number(process.env.LAZY_TERMINAL_PHONE_TIMEOUT_MS) || 15_000;
/** How long a QR scan / pairing attempt shows as "Connecting" on the PC if nothing follows. */
export const CONNECT_ATTEMPT_WINDOW_MS = 20_000;
/** Paired tokens that have not been used for this long are forgotten. */
const SESSION_IDLE_EXPIRY_MS = 12 * 60 * 60 * 1000;
/** A remembered phone stays paired this long without being used. */
const REMEMBERED_PHONE_MS = 30 * 24 * 60 * 60 * 1000;

export type PhoneConnectionState = 'disconnected' | 'connecting' | 'connected';

export interface PhoneConnectionSnapshot {
  state: PhoneConnectionState;
  phones: Array<{ id: string; label: string; connectedAt: number; lastSeenAt: number }>;
  connectingLabel?: string;
}

export interface LanAddress {
  address: string;
  interfaceName: string;
}

const VIRTUAL_ADAPTER_RE =
  /vEthernet|WSL|Hyper-?V|VirtualBox|VMware|vbox|docker|^br-|virbr|Loopback|Bluetooth|Tailscale|ZeroTier|VPN|^tun|^tap|^utun|Npcap/i;
const PHYSICAL_ADAPTER_RE = /Wi-?Fi|WLAN|Wireless|Ethernet|^eth|^en\d|^wl/i;

/**
 * IPv4 addresses a phone on the same Wi-Fi could reach, best first. Virtual adapters (WSL,
 * Hyper-V, VirtualBox, VPNs) are listed last so the QR code does not point at an address
 * the phone can never reach. LAZY_TERMINAL_HOST_IP forces a specific address.
 */
let defaultRouteIp = '';

/**
 * Learns which local address the OS routes outside traffic from. A UDP "connect" only picks a
 * route: no packet is sent, and nothing needs internet access (it fails quietly when offline).
 */
export function refreshDefaultRouteIp(): Promise<string> {
  return new Promise((resolve) => {
    let socket: dgram.Socket;
    try {
      socket = dgram.createSocket('udp4');
    } catch {
      resolve(defaultRouteIp);
      return;
    }
    const done = () => {
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(defaultRouteIp);
    };
    socket.on('error', done);
    try {
      socket.connect(53, '192.0.2.1', () => {
        try {
          const addr = socket.address().address;
          if (addr && addr !== '0.0.0.0' && !addr.startsWith('127.')) defaultRouteIp = addr;
        } catch {
          // no route
        }
        done();
      });
    } catch {
      done();
    }
  });
}

export function listLanAddresses(): LanAddress[] {
  const forced = (process.env.LAZY_TERMINAL_HOST_IP || '').trim();
  const scored: Array<LanAddress & { score: number }> = [];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      const family = net.family as string | number;
      if ((family !== 'IPv4' && family !== 4) || net.internal) continue;
      if (net.address.startsWith('169.254.')) continue; // link-local: no DHCP lease
      let score = 0;
      if (VIRTUAL_ADAPTER_RE.test(name)) score -= 50;
      if (PHYSICAL_ADAPTER_RE.test(name)) score += 10;
      if (net.address.startsWith('192.168.')) score += 5;
      else if (net.address.startsWith('10.')) score += 3;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(net.address)) score += 1;
      // The address the OS would use to reach the internet sits on the real Wi-Fi/Ethernet
      // adapter (not a VM switch or VPN), so it is the one a phone on the same Wi-Fi can reach.
      if (defaultRouteIp && net.address === defaultRouteIp && !VIRTUAL_ADAPTER_RE.test(name)) score += 30;
      if (forced && net.address === forced) score += 1000;
      scored.push({ address: net.address, interfaceName: name, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const list = scored.map(({ address, interfaceName }) => ({ address, interfaceName }));
  if (forced && !list.some((a) => a.address === forced)) {
    list.unshift({ address: forced, interfaceName: 'LAZY_TERMINAL_HOST_IP' });
  }
  return list;
}

export function getLocalLanIp(fallbackBind: string): string {
  const best = listLanAddresses()[0];
  if (best) return best.address;
  return fallbackBind === '0.0.0.0' ? '127.0.0.1' : fallbackBind;
}

/**
 * The QR code the PC shows. It carries what the phone needs to pair (protocol, LAN address,
 * port, the short-lived pairing code) and nothing long-lived: the code expires, is rate-limited,
 * and is replaced as soon as a phone pairs with it.
 */
export function buildPairingQrPayload(opts: {
  ip: string;
  port: number;
  pairingKey: string;
  hostName: string;
}): string {
  // A plain http link to this PC, so any camera app can open it (custom app schemes are
  // ignored by many stock camera apps). The PC's /pair page then opens the phone app with
  // the address and code filled in, and the app's own scanner reads the same link directly.
  const params = new URLSearchParams({
    v: '1',
    code: opts.pairingKey.replace(/\D/g, ''),
    name: opts.hostName.slice(0, 40),
  });
  return `http://${opts.ip}:${opts.port}/pair?${params.toString()}`;
}

/** The link that opens the phone app straight into pairing (what the /pair page hands over). */
export function buildPairingAppLink(opts: {
  ip: string;
  port: number;
  pairingKey: string;
  hostName: string;
}): string {
  const params = new URLSearchParams({
    v: '1',
    proto: 'http',
    host: opts.ip,
    port: String(opts.port),
    code: opts.pairingKey.replace(/\D/g, ''),
    name: opts.hostName.slice(0, 40),
  });
  return `lazyterminal://pair?${params.toString()}`;
}

/** Turns a browser user agent into a short phone name for the PC screen. */
export function describeClientDevice(userAgent: string | undefined, provided?: string): string {
  const clean = (provided || '').replace(/[^\w .,()+\-·]/g, '').trim().slice(0, 48);
  if (clean) return clean;
  const ua = userAgent || '';
  const android = ua.match(/Android\s+([\d.]+);\s*([^;)]+)/i);
  if (android) {
    const model = android[2].replace(/\s*Build\/.*$/i, '').trim();
    return model && model.toLowerCase() !== 'k' ? `${model} (Android ${android[1]})` : `Android ${android[1]} phone`;
  }
  if (/iPhone|iPad/i.test(ua)) return 'iPhone';
  if (/Windows/i.test(ua)) return 'Windows browser';
  return 'Phone';
}

function generateEd25519Fingerprint(): string {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const hash = crypto.createHash('sha256').update(der).digest('hex');
  return `SHA256:${hash.slice(0, 12)}...${hash.slice(-4)}`;
}

export class PairingManager {
  private readonly config: HostConfig;
  private readonly logger: HostLogger;
  private readonly nowFn: () => number;

  private activePairingKey: string = '';
  private keyCreatedAt: number = 0;
  private keyExpiresAt: number = 0;

  private failedAttemptTimestamps: number[] = [];
  private lockedUntil: number = 0;

  private activeSessions = new Map<string, ActiveSessionRecord>();
  private lastConnectAttempt: { at: number; label: string } | null = null;
  private serverStatus: 'running' | 'stopped' | 'starting' = 'running';
  private pairedAtDisplay: string = 'Unpaired';
  private totalIntentsProcessed: number = 0;
  private readonly ed25519Fingerprint: string;

  private readonly rememberedPhonesFile?: string;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    config: HostConfig,
    logger: HostLogger,
    options?: { nowFn?: () => number; rememberedPhonesFile?: string }
  ) {
    this.config = config;
    this.logger = logger;
    this.nowFn = options?.nowFn || (() => Date.now());
    this.ed25519Fingerprint = generateEd25519Fingerprint();
    this.rememberedPhonesFile = options?.rememberedPhonesFile;
    this.loadRememberedPhones();

    // Generate a fresh cryptographically secure secret on service startup
    this.rotatePairingKey('service_startup');
  }

  /**
   * Paired phones survive a restart of the PC app (or of the PC): the phone keeps its token and
   * reconnects by itself when the PC is back. Stored in the user's own app-data folder; a phone
   * that isn't used for REMEMBERED_PHONE_DAYS, or is disconnected on the PC, is forgotten.
   */
  private loadRememberedPhones(): void {
    if (!this.rememberedPhonesFile) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.rememberedPhonesFile, 'utf8'));
      const now = this.nowFn();
      for (const rec of Array.isArray(raw?.phones) ? raw.phones : []) {
        if (typeof rec?.sessionToken !== 'string' || !/^lt_sess_[0-9a-f]{64}$/.test(rec.sessionToken)) continue;
        const lastUsed = Number(rec.lastUsedAt || rec.createdAt || 0);
        if (now - lastUsed > REMEMBERED_PHONE_MS) continue;
        this.activeSessions.set(rec.sessionToken, {
          sessionToken: rec.sessionToken,
          mobileDeviceId: 'android-client',
          deviceLabel: String(rec.deviceLabel || 'Phone').slice(0, 80),
          createdAt: Number(rec.createdAt) || now,
          lastSeenAt: 0,
          lastUsedAt: lastUsed,
        });
      }
    } catch {
      // no remembered phones yet
    }
  }

  /** Write the remembered phones now (on shutdown, so a quick quit doesn't lose a new pairing). */
  public flushRememberedPhones(): void {
    if (!this.rememberedPhonesFile) return;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.writeRememberedPhones();
  }

  private persistRememberedPhones(): void {
    if (!this.rememberedPhonesFile || this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.writeRememberedPhones();
    }, 1000);
    this.persistTimer.unref?.();
  }

  private writeRememberedPhones(): void {
    {
      const file = this.rememberedPhonesFile as string;
      const phones = Array.from(this.activeSessions.values()).map((s) => ({
        sessionToken: s.sessionToken,
        deviceLabel: s.deviceLabel,
        createdAt: s.createdAt,
        lastUsedAt: Math.max(s.lastSeenAt, s.lastUsedAt ?? 0, s.createdAt),
      }));
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ phones }, null, 2), { encoding: 'utf8', mode: 0o600 });
      } catch (err) {
        this.logger.warn('Could not save paired phones', { error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  private createRandomSixDigitKey(): string {
    const part1 = crypto.randomInt(100, 1000);
    const part2 = crypto.randomInt(100, 1000);
    return `${part1}-${part2}`;
  }

  public rotatePairingKey(reason: string = 'manual_regenerate'): GenerateKeyResponse {
    let nextKey = this.createRandomSixDigitKey();
    // Ensure rotation always changes the secret even on astronomical collision
    while (nextKey === this.activePairingKey) {
      nextKey = this.createRandomSixDigitKey();
    }

    const now = this.nowFn();
    this.activePairingKey = nextKey;
    this.keyCreatedAt = now;
    this.keyExpiresAt = now + this.config.pairingTtlSeconds * 1000;
    this.failedAttemptTimestamps = [];
    this.lockedUntil = 0;

    this.logger.info('Generated fresh host pairing secret', {
      reason,
      expiresInSeconds: this.config.pairingTtlSeconds,
    });

    return this.getCurrentKeyEnvelope();
  }

  public getCurrentKeyEnvelope(): GenerateKeyResponse {
    // The PC window keeps showing whatever this returns, so an expired code would sit on screen
    // and every phone attempt would be rejected. Issue a fresh code once the old one expires.
    if (this.keyExpiresAt <= this.nowFn() && this.getServerStatus() === 'running') {
      return this.rotatePairingKey('expired_auto_rotate');
    }
    const now = this.nowFn();
    const remainingSeconds = Math.max(0, Math.ceil((this.keyExpiresAt - now) / 1000));
    const ip = getLocalLanIp(this.config.hostBind);
    return {
      pairingKey: this.activePairingKey,
      expiresInSeconds: remainingSeconds,
      qrPayload: this.activePairingKey
        ? buildPairingQrPayload({
            ip,
            port: this.config.hostPort,
            pairingKey: this.activePairingKey,
            hostName: os.hostname(),
          })
        : '',
      // Only phones that are sending heartbeats right now; old tokens from closed apps don't count.
      connectedClients: this.getConnectionSnapshot().phones.length,
    };
  }

  /** A phone scanned the QR code or submitted a code and is about to pair. */
  public recordConnectAttempt(label: string): void {
    if (this.serverStatus !== 'running') return;
    this.lastConnectAttempt = { at: this.nowFn(), label };
  }

  /**
   * The real phone connection state for the PC screen. A running server or a fresh pairing
   * code is never "connected": only phones that paired and keep sending heartbeats are.
   */
  public getConnectionSnapshot(): PhoneConnectionSnapshot {
    const now = this.nowFn();
    if (this.serverStatus !== 'running') {
      return { state: 'disconnected', phones: [] };
    }
    for (const [token, sess] of this.activeSessions) {
      const lastUsed = Math.max(sess.lastSeenAt, sess.lastUsedAt ?? sess.createdAt);
      const expiry = this.rememberedPhonesFile ? REMEMBERED_PHONE_MS : SESSION_IDLE_EXPIRY_MS;
      if (now - lastUsed > expiry) {
        this.activeSessions.delete(token);
        this.persistRememberedPhones();
      }
    }
    const phones = Array.from(this.activeSessions.values())
      .filter((sess) => sess.lastSeenAt > 0 && now - sess.lastSeenAt <= PHONE_LIVE_WINDOW_MS)
      .map((sess) => ({
        id: crypto.createHash('sha256').update(sess.sessionToken).digest('hex').slice(0, 12),
        label: sess.deviceLabel,
        connectedAt: sess.createdAt,
        lastSeenAt: sess.lastSeenAt,
      }));
    if (phones.length > 0) return { state: 'connected', phones };
    if (this.lastConnectAttempt && now - this.lastConnectAttempt.at <= CONNECT_ATTEMPT_WINDOW_MS) {
      return { state: 'connecting', phones, connectingLabel: this.lastConnectAttempt.label };
    }
    return { state: 'disconnected', phones };
  }

  /** The phone app went to the background or was closed: stop counting it as connected. */
  public markSessionAway(token: string | undefined): boolean {
    const clean = (token || '').replace(/^Bearer\s+/i, '').trim();
    const session = this.activeSessions.get(clean);
    if (!session) return false;
    // Away only hides the phone from the PC's "connected" list. The token stays valid so a
    // page reload or an app coming back from the background resumes without re-pairing.
    session.lastUsedAt = Math.max(session.lastUsedAt ?? 0, session.lastSeenAt);
    session.lastSeenAt = 0;
    session.awayAt = this.nowFn();
    this.persistRememberedPhones();
    return true;
  }

  /** Disconnect one phone from the PC screen, by the short id from getConnectionSnapshot. */
  public disconnectPhoneById(id: string): boolean {
    for (const [token] of this.activeSessions) {
      if (crypto.createHash('sha256').update(token).digest('hex').slice(0, 12) === id) {
        this.activeSessions.delete(token);
        this.persistRememberedPhones();
        this.logger.info('Disconnected mobile session from the PC screen', {
          remainingSessions: this.activeSessions.size,
        });
        return true;
      }
    }
    return false;
  }

  /** Session token check that does not count as the phone being seen (used by idle streams). */
  public isSessionTokenKnown(token: string | undefined): boolean {
    if (this.serverStatus !== 'running' || !token) return false;
    return this.activeSessions.has(token.replace(/^Bearer\s+/i, '').trim());
  }

  private normalizeDigits(key: string): string {
    return (key || '').replace(/[\s-]/g, '').trim();
  }

  private isKeyMatchConstantTime(candidateRaw: string): boolean {
    const candidate = this.normalizeDigits(candidateRaw);
    const target = this.normalizeDigits(this.activePairingKey);

    if (!/^\d{6}$/.test(candidate) || !/^\d{6}$/.test(target)) {
      return false;
    }

    const bufA = Buffer.from(candidate, 'utf8');
    const bufB = Buffer.from(target, 'utf8');
    if (bufA.length !== bufB.length) {
      return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
  }

  private pruneFailedAttempts(now: number): void {
    const windowStart = now - this.config.pairingLockoutMs;
    this.failedAttemptTimestamps = this.failedAttemptTimestamps.filter(
      (ts) => ts > windowStart
    );
  }

  public validatePairingKey(req: ValidateKeyRequest): ValidateKeyResponse {
    const now = this.nowFn();

    if (this.serverStatus !== 'running') {
      return {
        isValid: false,
        errorMessage: 'Windows host communication service is currently stopped.',
      };
    }

    if (this.lockedUntil > now) {
      const waitSec = Math.ceil((this.lockedUntil - now) / 1000);
      this.logger.warn('Rejected pairing attempt during rate-limit lockout', {
        waitSeconds: waitSec,
      });
      return {
        isValid: false,
        errorMessage: `Too many failed pairing attempts. Please wait ${waitSec}s or regenerate the key on your Windows PC.`,
      };
    }

    if (!this.activePairingKey || now > this.keyExpiresAt) {
      this.logger.warn('Rejected expired pairing secret');
      return {
        isValid: false,
        errorMessage: 'Pairing key has expired on the Windows host. Please generate a new key on your PC.',
      };
    }

    const matched = this.isKeyMatchConstantTime(req.pairingKey || '');
    if (!matched) {
      this.pruneFailedAttempts(now);
      this.failedAttemptTimestamps.push(now);

      if (this.failedAttemptTimestamps.length >= this.config.pairingMaxAttempts) {
        this.lockedUntil = now + this.config.pairingLockoutMs;
        this.logger.warn('Pairing rate-limit threshold exceeded; locking pairing attempts', {
          attempts: this.failedAttemptTimestamps.length,
        });
        return {
          isValid: false,
          errorMessage: `Too many failed pairing attempts (${this.config.pairingMaxAttempts}). Pairing locked for ${Math.ceil(this.config.pairingLockoutMs / 1000)}s.`,
        };
      }

      this.logger.warn('Rejected invalid pairing key attempt', {
        failedAttemptsInWindow: this.failedAttemptTimestamps.length,
      });
      return {
        isValid: false,
        errorMessage: 'Pairing key rejected by Windows host. Please check the 6-digit key displayed on your PC.',
      };
    }

    // Valid match: clear failed attempts
    this.failedAttemptTimestamps = [];
    return {
      isValid: true,
      targetDeviceName: os.hostname(),
    };
  }

  public connectToHost(req: ConnectHostRequest): ConnectHostResponse {
    const validation = this.validatePairingKey({
      pairingKey: req.pairingKey,
    });

    if (!validation.isValid) {
      return {
        success: false,
        device: {
          ...this.getHostDeviceInfo({ includePairingToken: false }),
          isOnline: this.serverStatus === 'running',
        },
        sessionToken: '',
        errorMessage: validation.errorMessage,
      };
    }

    const now = this.nowFn();
    const sessionToken = `lt_sess_${crypto.randomBytes(32).toString('hex')}`;
    const record: ActiveSessionRecord = {
      sessionToken,
      mobileDeviceId: 'android-client',
      deviceLabel: req.deviceLabel || 'Phone',
      clientPublicKey: req.ed25519ClientPublicKey,
      createdAt: now,
      lastSeenAt: now,
    };

    this.activeSessions.set(sessionToken, record);
    this.persistRememberedPhones();
    this.pairedAtDisplay = new Date(now).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    this.lastConnectAttempt = null;
    this.logger.info('Authenticated mobile client session established', {
      activeSessionsCount: this.activeSessions.size,
    });
    // Single use: once a phone has paired, the code (and the QR code carrying it) is replaced,
    // so a photo of the PC screen cannot be used to pair another device later.
    this.rotatePairingKey('paired_single_use');

    return {
      success: true,
      device: this.getHostDeviceInfo({ includePairingToken: false }),
      sessionToken,
    };
  }

  public validateSessionToken(token: string | undefined): boolean {
    if (this.serverStatus !== 'running') {
      return false;
    }
    if (!token || typeof token !== 'string') {
      return false;
    }
    const clean = token.replace(/^Bearer\s+/i, '').trim();
    const session = this.activeSessions.get(clean);
    if (!session) {
      return false;
    }
    const now = this.nowFn();
    if (session.awayAt && now - session.awayAt < AWAY_GRACE_MS) {
      // Still a valid token, but a late request from a closing app doesn't count as "seen".
      session.lastUsedAt = now;
      return true;
    }
    session.awayAt = undefined;
    session.lastSeenAt = now;
    return true;
  }

  public disconnectSession(token?: string): void {
    if (token) {
      const clean = token.replace(/^Bearer\s+/i, '').trim();
      this.activeSessions.delete(clean);
    } else {
      this.activeSessions.clear();
    }
    this.persistRememberedPhones();
    this.logger.info('Disconnected mobile session', {
      remainingSessions: this.activeSessions.size,
    });
  }

  public setHostServerStatus(action: 'start' | 'stop' | 'restart'): HostServerStatusResponse {
    this.lastConnectAttempt = null;
    if (action === 'stop') {
      this.serverStatus = 'stopped';
      this.activeSessions.clear();
      this.activePairingKey = '';
      this.keyExpiresAt = 0;
      this.persistRememberedPhones();
      this.logger.info('Windows host communication service stopped; invalidated active secrets and sessions');
    } else {
      this.serverStatus = 'running';
      this.activeSessions.clear();
      // Requirement FR-02: Every time the PC communication service starts, generate a fresh random secret
      this.rotatePairingKey(action === 'restart' ? 'service_restart' : 'service_start');
    }

    const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    return {
      status: this.serverStatus,
      activePortBindings: this.serverStatus === 'running' ? [this.config.hostPort, 3000] : [],
      cpuUsagePercent: this.serverStatus === 'running' ? 2.4 : 0.1,
      memoryUsageMb: memMb,
    };
  }

  public incrementProcessedCount(): void {
    this.totalIntentsProcessed += 1;
  }

  public getServerStatus(): 'running' | 'stopped' | 'starting' {
    return this.serverStatus;
  }

  /** Data for the PC dashboard: address, port, code, QR payload and the real phone state. */
  public getDashboard(): HostDashboardResponse {
    const running = this.serverStatus === 'running';
    const envelope = running
      ? this.getCurrentKeyEnvelope()
      : { pairingKey: '', expiresInSeconds: 0, qrPayload: '' };
    const port = this.config.hostPort;
    const addresses = listLanAddresses().map((a) => ({
      ...a,
      url: `http://${a.address}:${port}`,
    }));
    const primaryIp = addresses[0]?.address || getLocalLanIp(this.config.hostBind);
    return {
      hostName: os.hostname() || 'Windows PC',
      serverStatus: this.serverStatus,
      protocol: 'http',
      port,
      primaryIp,
      addresses,
      connectionUrl: `http://${primaryIp}:${port}`,
      pairingKey: envelope.pairingKey,
      expiresInSeconds: envelope.expiresInSeconds,
      qrPayload: envelope.qrPayload,
      phoneConnection: this.getConnectionSnapshot(),
      heartbeatTimeoutMs: PHONE_LIVE_WINDOW_MS,
    };
  }

  public getHostDeviceInfo(options: { includePairingToken?: boolean } = {}): DeviceInfo {
    const isRunning = this.serverStatus === 'running';
    const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    const ip = getLocalLanIp(this.config.hostBind);

    return {
      isOnline: isRunning,
      deviceName: os.hostname() || 'WINDOWS-PC-HOST',
      os: `${os.type()} ${os.release()} (${os.arch()})`,
      ip,
      port: this.config.hostPort,
      daemonVersion: 'v1.4.0 (Windows Host Companion)',
      pingMs: isRunning ? 4 : 0,
      pairedAt: this.pairedAtDisplay,
      ed25519Fingerprint: this.ed25519Fingerprint,
      pairingToken: options.includePairingToken ? this.activePairingKey : 'REDACTED',
      sqliteDbSizeKb: 142,
      backendServerStatus: this.serverStatus,
      tunnelStatus: isRunning && this.getConnectionSnapshot().phones.length > 0 ? 'active' : 'idle',
      totalIntentsProcessed: this.totalIntentsProcessed,
      cpuUsagePercent: isRunning ? 2.4 : 0.1,
      memoryUsageMb: memMb,
      activePortBindings: isRunning ? [this.config.hostPort, 3000] : [],
    };
  }
}
