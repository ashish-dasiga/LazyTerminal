# Lazy Terminal

> **Mobile-first, local-first Android + Windows PC development companion.**  
> Control real filesystems, persistent PowerShell terminal sessions, Git operations, and AI coding agents (Claude Code, Gemini CLI, Codex, Antigravity) running natively on your Windows PC directly from your phone.

---

## Architecture Overview

```
 ┌─────────────────────────────────────────────────────────┐
 │               Android Phone / Mobile App                │
 │  • Standalone Native Release APK (LazyTerminal.apk)     │
 │  • Mobile Web Client (?view=mobile)                     │
 └────────────────────────────┬────────────────────────────┘
                              │
               Local Wi-Fi LAN / 10.0.2.2 Loopback
              HTTP/SSE with 6-Digit Key Exchange
                              │
 ┌────────────────────────────▼────────────────────────────┐
 │         Lazy Terminal Windows Desktop Companion         │
 │  • Standalone NSIS Executable (Electron + Node engine)  │
 │  • Single-Instance Process Mutex Lock                   │
 │  • Port 9871 (0.0.0.0) • Dynamic Workspace Roots        │
 ├─────────────────────────────────────────────────────────┤
 │ • Terminal: Real Persistent PowerShell 5.1/7 Sessions   │
 │ • Filesystem: Real Disk CRUD & UTF-8 / Unicode Viewer   │
 │ • Source Control: Real Host Git Operations & Diffing    │
 │ • AI CLIs: Real Claude Code, Gemini CLI, Codex, Agy     │
 │ • Offline Engine: IndexedDB Queue + Explicit Review     │
 └─────────────────────────────────────────────────────────┘
```

---

## Key Features & Product Invariants

1. **Native Windows Desktop Companion**: Packaged as a standard Windows application (`.exe` NSIS installer). Double-click to install with a standard wizard, Start Menu shortcuts, desktop shortcut, and clean uninstaller. No Node.js, Python, or command prompts required by the end user.
2. **Single-Instance Application Window**: Enforced via Electron `requestSingleInstanceLock()`. Launching the application multiple times restores and focuses the existing window rather than spawning duplicate processes or opening infinite windows.
3. **Session-Stable Pairing Key**: Generates a cryptographically secure 6-digit pairing code on companion startup. The key remains stable across window reloads/focus events and is only regenerated upon explicit user request.
4. **Authentic Frontend & Branding**: Embedded React + TypeScript interface utilizing the official Lazy Terminal glassmorphic design system and branding assets.
5. **₹0 MVP & Local-First Invariant**: 100% free and open-source for local Wi-Fi pairing. No mandatory cloud accounts, relay servers, or subscription gates.
6. **Offline Reconciliation Safety**: If connection drops, drafted intents are queued in local IndexedDB. Reconnection **never** auto-executes buffered commands; explicit user review and approval is required before execution.

---

## Windows Application Installation & Deliverables

### End-User Installation (Windows PC)
1. Download **`LazyTerminal-Windows-Setup.exe`** from the download site (GitHub Pages) or the [latest GitHub Release](https://github.com/ashish-dasiga/LazyTerminal/releases/latest). The installer is not code-signed yet, so Windows SmartScreen may ask you to choose **More info &rarr; Run anyway**.
2. Double-click the installer executable to start the NSIS Setup Wizard:
   - **Welcome Screen**: Application details and version notices.
   - **License Agreement**: View and accept the MIT open-source license.
   - **Installation Directory**: Choose install directory (defaults to `%LOCALAPPDATA%\Programs\Lazy Terminal`).
   - **Shortcuts**: Automatically creates Start Menu and optional Desktop shortcuts.
   - **Finish**: Check "Launch Lazy Terminal" to run immediately.
3. The companion starts in the background and opens the PC host window. Its one screen shows the PC name, local IP, full address with port, the pairing code, a QR code for the phone, the host server state and the real phone connection state. The Windows app is the PC host only; the phone UI is not part of it.
4. To uninstall, use **Windows Settings &rarr; Apps &rarr; Installed Apps &rarr; Lazy Terminal &rarr; Uninstall**.

### End-User Installation (Mac)
1. Download **`LazyTerminal-Mac.dmg`** from the download site or the [latest GitHub Release](https://github.com/ashish-dasiga/LazyTerminal/releases/latest). It is one universal app for Apple silicon and Intel Macs, macOS 12 or newer.
2. Open the .dmg and drag **Lazy Terminal** into **Applications**.
3. The app is free and not notarized by Apple (that needs a paid Apple Developer ID), so the first launch is blocked. Open it once, click **Done**, then go to **System Settings &rarr; Privacy & Security** and click **Open Anyway** (on macOS 14 and older, right-click the app and choose **Open** instead). Or run once in Terminal:
   ```bash
   xattr -dr com.apple.quarantine "/Applications/Lazy Terminal.app"
   ```
4. The window shows the same PC host screen as on Windows (pairing code, QR, address). If macOS asks whether Lazy Terminal may accept incoming network connections, choose **Allow** so the phone can reach it.
5. On a Mac the phone's terminal runs your own shell (zsh by default), starts in your home folder and can browse from `/`. Tools installed with Homebrew or npm (git, gh, node, claude, gemini, agy) are found through your login shell's PATH. Closing the window keeps the host running in the Dock; quit with Cmd+Q.

### Mobile App Installation (Android Phone)
1. Download **`LazyTerminal.apk`** on your phone from the download site or the [latest GitHub Release](https://github.com/ashish-dasiga/LazyTerminal/releases/latest). Allow your browser to install unknown apps when Android asks.
2. Open the `.apk` on your Android device (Android 7.0 / API 21 through Android 15 supported).
3. Ensure phone and PC are connected to the same Wi-Fi network.
4. Tap **Scan QR Code** and point the camera at the QR code in the Lazy Terminal window on your PC (Android asks for camera permission the first time). Scanning the QR code with the phone's own camera app also opens Lazy Terminal and pairs.
5. No camera? Type the address shown on the PC (for example `http://192.168.1.20:9871`) and the 6-digit pairing code instead.

Pairing codes expire after 5 minutes and work once: after a phone pairs, the PC shows a new code and QR code. The PC shows a phone as **Connected** only while the app is open and sending heartbeats (every 5 seconds); it drops to **Disconnected** when the app is closed, loses Wi-Fi (after about 15 seconds), or the PC app restarts.

### iPhone and iPad (no App Store, free)
A native iOS app would need a paid Apple developer account, so the PC app serves the phone app itself at `http://<pc-ip>:9871/phone/`.
1. Put the iPhone on the same Wi-Fi as the PC and open the **Camera** app. Point it at the QR code in the Lazy Terminal window and tap the link.
2. Safari opens Lazy Terminal from the PC and pairs by itself.
3. Tap **Share > Add to Home Screen** for an icon that opens full screen. The Home Screen app keeps its own storage, so type the 6-digit code from the PC there once.

Safari can't open the camera inside a plain-http page, so the iPhone app points to the Camera app instead of an in-app scanner. The installed PC app still shows its own window only on the PC; other devices get only `/phone/` and the API.

### AI agents (all optional, all run on the PC with their own sign-in)
| Agent | What Lazy Terminal runs | Sign-in | Cost |
|---|---|---|---|
| Antigravity CLI (`agy`) | `agy --output-format json -p <prompt>`, resumed with `--conversation <id>` | Run `agy` once on the PC and sign in with Google | Free with a personal Google account (weekly limit) |
| Gemini CLI | `gemini -p <prompt> -o stream-json --resume <id>` | Free Google AI Studio API key (Google ended free personal-account access to Gemini CLI on 18 June 2026) | Free tier: Flash models, about 250 requests a day |
| Codex CLI | `codex exec --json --sandbox workspace-write`, resumed with `codex exec resume <id>` | `codex login` with your ChatGPT account | Needs a ChatGPT plan that includes Codex |
| Claude Code | `claude -p <prompt> --output-format stream-json --resume <id>` | `claude auth login` | Needs a paid Claude plan |

Each agent session is its own process and its own conversation; switching agents never sends a prompt to another one. Only the Antigravity CLI counts as Antigravity: having the Antigravity IDE installed is not enough. Settings: `LAZY_TERMINAL_AI_TIMEOUT_MS` (default 10 minutes per prompt), `LAZY_TERMINAL_CODEX_SANDBOX` (`read-only`, `workspace-write`, `danger-full-access`), `LAZY_TERMINAL_HOST_IP` (force the address in the QR code).

**Free Gemini key, step by step:** open [aistudio.google.com/apikey](https://aistudio.google.com/apikey), sign in with your Google account, tap **Create API key**, and paste it in the phone app under Gemini CLI. Lazy Terminal checks the key with Google, picks a free Flash model, and saves both in `%APPDATA%\LazyTerminal\.env` on the PC (`GEMINI_API_KEY=…`, `GEMINI_MODEL=…`). That file is never in a repository; you can edit it by hand. It stays free as long as you **don't add a billing account** to the key's Google Cloud project.

### GitHub (free)
In the phone app's **Git** tab, the GitHub card connects with the GitHub login already on your PC: the GitHub CLI (`gh auth login`) or Git Credential Manager, which comes with Git for Windows. If neither is signed in yet, tap **Sign in with GitHub on this PC** and finish GitHub's sign-in window on the PC. Pasting a personal access token still works as a fallback. Once connected you can:
- see your repositories and **Clone** any of them with one tap (into `<home>\GitHub\<name>`), then open the folder;
- clone by `owner/name` or URL;
- **Create a repository** and clone it to the PC in one tap, or push the open folder to it.

---

## Developer Quick Start

### 1. Prerequisites
- **Node.js**: v18.0.0 or higher (`node -v`)
- **Git**: Installed and available on Windows `PATH` (`git --version`)
- **PowerShell**: Windows PowerShell 5.1 or PowerShell 7 (`pwsh`)

### 2. Setup & Development
```powershell
# Clone the repository
git clone https://github.com/ashish-dasiga/LazyTerminal.git
cd LazyTerminal

# Install dependencies
npm install

# Start development companion & frontend
npm run dev
```

### 3. Packaging the installers
Installers are **not committed to git**. GitHub Actions builds them ([`.github/workflows/release.yml`](.github/workflows/release.yml)) and attaches them to a GitHub Release; the download site links to `releases/latest/download/<file>`.

To publish a release, push a version tag (or use **Actions &rarr; Build installers and publish release &rarr; Run workflow**):
```bash
git tag v1.0.1 && git push origin v1.0.1
```
The workflow builds `LazyTerminal-Windows-Setup.exe` on a Windows runner (and test-installs and uninstalls it silently), builds the universal `LazyTerminal-Mac.dmg` on a macOS runner (ad-hoc signed, checked with `codesign` and launched once), builds `LazyTerminal.apk` on Linux, and publishes all three.

**Android signing key (recommended once):** Android only installs an update over an older version when both are signed with the same key. Create one key and store it as repository secrets, or every release is signed with a throwaway key and users must uninstall first:
```bash
keytool -genkeypair -v -keystore release.jks -alias lazyterminal -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 release.jks   # paste into secret ANDROID_KEYSTORE_BASE64
```
Also set `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`lazyterminal`), and `ANDROID_KEY_PASSWORD`. Keep `release.jks` somewhere safe and out of git.

Local builds:
```powershell
npm run build:exe   # Windows only: dist-installer/LazyTerminal-Windows-Setup.exe
npm run build:mac   # macOS only: dist-installer/LazyTerminal-Mac.dmg
npm run build && npm run build:apk   # needs JDK 17 + Android SDK (build-tools 34): dist-apk/LazyTerminal.apk
```

---

## Security Architecture Review: Random Token vs RSA / Public-Key Cryptography

### 1. Evaluation of Current Token Mechanism
- **Entropy & Generation**: Pairing codes are generated via Node.js `crypto.randomInt(100000, 1000000)`, yielding high entropy across a 6-digit space (900,000 combinations) with uniform distribution.
- **Session Tokens**: Upon successful pairing, the host issues an ephemeral HMAC-SHA256 session token (`crypto.randomBytes(32).toString('hex')`). Subsequent API requests must supply `Authorization: Bearer <token>`.
- **Brute-Force & Rate-Limiting**: The host enforces strict sliding-window rate limiting (5 failed attempts within 60 seconds triggers a temporary IP ban), rendering brute-force attacks infeasible.
- **Log Redaction & Transport**: Secrets, session tokens, and passwords are redacted from companion console logs and error payloads via `redactSecrets()`.

### 2. Asymmetric Cryptography (RSA vs ECC vs Token-Based)
| Dimension | 6-Digit CSPRNG Token + HMAC Session | RSA (2048/4096-bit) | Modern ECC (Ed25519 / X25519) |
| :--- | :--- | :--- | :--- |
| **User Experience** | Seamless: User copies/types 6 digits from monitor to phone. | Complex: Requires certificate exchange, QR code scanning, or fingerprint verification. | Streamlined if QR-based; manual input infeasible. |
| **MITM Protection on Local LAN** | High: Attacker must intercept the visual display or compromise the local Wi-Fi within pairing TTL. | High, provided public key is authenticated out-of-band (otherwise vulnerable to MITM). | High, provided public key is authenticated out-of-band. |
| **Computational Overhead** | Negligible: Constant-time integer generation and SHA-256 HMAC. | Moderate to High: Asymmetric keygen, modular exponentiation, and padding overhead. | Very Low: Fast elliptic curve scalar multiplication. |
| **Replay & Revocation** | Ephemeral: In-memory session table; immediate invalidation on key refresh or disconnect. | Requires Certificate Revocation Lists (CRL) or session token revocation anyway. | Requires session token revocation or ephemeral session keys. |

### 3. Recommended Cryptographic Design
1. **Local Wi-Fi Pairing (MVP - Implemented)**: The 6-digit CSPRNG token functions as an out-of-band Short Authentication String (SAS). It authenticates the client session and generates a cryptographically random session bearer token.
2. **Future Wide-Area / Remote Access**: If remote relay or public internet access is introduced in future releases, a hybrid approach using **Noise Protocol Framework (Noise_XX with Curve25519)** or standard **mTLS** should be adopted. RSA is not recommended due to legacy padding pitfalls (PKCS#1 v1.5 vulnerabilities), excessive key sizes, and computational overhead on mobile devices.

---

## Issues Discovered in Ashish's Implementation & Resolutions

| # | Discovered Issue | Root Cause | Engineering Resolution |
|---|---|---|---|
| **1** | Node.js installer instead of Windows app | Packaging script bundled Node SEA / Python Tkinter launcher that required external runtimes. | Implemented Electron desktop shell with `electron-builder` and NSIS wizard generating standalone `.exe`. |
| **2** | Infinite application windows & tokens | App lacked single-instance mutex; opening app or hot-reloading spawned recursive windows and refreshed tokens. | Added `app.requestSingleInstanceLock()` and decoupled pairing key generation from window rendering. |
| **3** | Hardcoded user paths across tests | Scripts had hardcoded `C:\Users\Ashish Dasiga\...` paths for artifacts and SDK tools. | Updated all test suites and build scripts to use dynamic paths (`process.env.USERPROFILE`, `LAZY_TERMINAL_SCREENSHOT_DIR`). |
| **4** | Hardcoded machine hostname in tests | `tests/appsVerification.test.ts` asserted `DESKTOP-WIN11-PRO`. | Replaced hostname check with stable UI selector `text=Relay Desktop Host`. |
| **5** | Mobile connection button disabled in tests | E2E tests only filled pairing input without setting host IP; and submit button text changed to "Authenticate". | Updated Playwright helper to fill `#host-ip-input` and match submit button selector. |
| **6** | Git root boundary traversal | `git rev-parse --show-toplevel` traversed up into parent directories when examining non-git folders. | Set `GIT_CEILING_DIRECTORIES` in `src/host/workspaceRoutes.ts` and `src/server/gitRoutes.ts`. |
| **7** | Portal selector mismatch | `tests/e2ePlaywright.test.ts` looked for obsolete "Mobile App (Android)" tab text. | Updated navigation flow to support both direct `?view=mobile` query and portal direct-link buttons. |

---

## Verification & Test Results Matrix

| Test Suite / Requirement | Result | Verified Capabilities & Evidence |
|---|---|---|
| **Windows Installer Build** | **PASS** | `LazyTerminal-Windows-Setup.exe` (198.9 MB) generated with NSIS wizard, shortcuts, and uninstaller. |
| **Standalone Application Launch** | **PASS** | `dist-installer/win-unpacked/Lazy Terminal.exe` launches with embedded frontend and app icon. |
| **Single-Window Mutex** | **PASS** | `app.requestSingleInstanceLock()` prevents secondary instances and focuses active window. |
| **Token Session Stability** | **PASS** | Session pairing key remains constant; explicit regenerate invalidates old token. |
| **Real Terminal Execution** | **PASS** | Real PowerShell 5.1/7 commands executed (`whoami`, `Get-Location`, exit codes captured). |
| **Working Directory & Paths** | **PASS** | Dynamic workspace selection, paths with spaces handled, directory traversal blocked (403). |
| **Filesystem CRUD & Conflicts** | **PASS** | Real disk read/write, SHA-256 conflict detection (409 on stale write), atomic UTF-8 writes. |
| **Host Git Operations** | **PASS** | Real git status, staging, unstaging, branch listing, and diffs on active branch. |
| **AI Agent CLIs** | **PASS** | Honest detection for Claude Code, Gemini CLI, Codex, and Antigravity with secret redaction. |
| **Playwright E2E Suite** | **PASS** | Full flow: mobile connection, Explorer browsing, file edit, and Git branch verified. |
| **Sync Flow & Token Standby** | **PASS** | Token standby view, token copy, token regenerate, and sync manager state transitions verified. |
| **Offline Mode & Reconciliation** | **PASS** | Intents safely buffered in IndexedDB; never auto-executed on reconnect without user review. |
| **Android APK Package** | **PASS** | Universal APK `LazyTerminal.apk` (189.5 KB) compiled and dual-signed (v1+v2+v3). |
| **Android Emulator** | **BLOCKED** | Hardware virtualization (WHPX / nested KVM) is unavailable in current CI/agent environment. Documented in known limitations. |

---

## Running the Verification Suite

Run all verification suites locally:
```powershell
# 1. Host companion and persistent terminal sessions
npm run test:host

# 2. Filesystem security, git operations, and offline queue
npm test

# 3. CLI detector, dev server preview, and run/debug
npm run test:shreya

# 4. Playwright End-to-End browser verification
node --import tsx tests/e2ePlaywright.test.ts

# 5. QR pairing and phone connection state (real host, fake phone camera)
CHROMIUM_PATH=/opt/pw-browsers/chromium npx playwright test e2e/qr-pairing.spec.ts

# 6. Playwright Apps token, directory, and auth verification
npm run test:apps

# 7. Simplified download portal verification
npm run test:portal
```

---

## Known Limitations

1. **Android Hardware Emulator**: Running the Android emulator requires Windows Hypervisor Platform (WHPX) or Intel HAXM. When running in containerized or headless environments where nested virtualization is disabled, tests must rely on physical device testing or browser mobile emulation (`?view=mobile`).
2. **AI CLI Cloud Access**: Claude Code and Gemini CLI require valid local credentials or environment API keys (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`). When credentials are not configured on the host machine, the companion honestly reports the tools as unauthenticated rather than returning mock responses.

---

## License

MIT © 2026 Lazy Terminal Contributors.
