const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

// Apps opened from Finder or the Dock on a Mac get a bare PATH (/usr/bin:/bin:/usr/sbin:/sbin),
// so Homebrew, npm and nvm tools (git, gh, node, claude, gemini, agy...) would look "not installed".
// Ask the user's login shell for its PATH once, and add the usual tool folders as a fallback.
function loadMacShellPath() {
  if (process.platform !== 'darwin') return;
  const home = os.homedir();
  const current = (process.env.PATH || '').split(':').filter(Boolean);
  const extra = [];
  const userShell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh';
  try {
    const out = execFileSync(userShell, ['-ilc', 'printf "__LT_PATH__%s__LT_PATH__" "$PATH"'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' },
    });
    const m = /__LT_PATH__(.*?)__LT_PATH__/s.exec(out);
    if (m) extra.push(...m[1].split(':'));
  } catch (err) {
    console.warn('[LazyTerminal Desktop] Could not read PATH from the login shell:', err.message);
  }
  extra.push(
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.bun', 'bin'),
  );
  const seen = new Set(current);
  for (const dir of extra) {
    if (dir && !seen.has(dir) && fs.existsSync(dir)) {
      current.push(dir);
      seen.add(dir);
    }
  }
  process.env.PATH = current.join(':');
}
loadMacShellPath();

// 1. Single-Instance Application Lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  console.log('[LazyTerminal Desktop] Another instance is already running. Exiting redundant process.');
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let runningServer = null;

// Handle second-instance attempt: restore and focus existing window
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

let companionPort = parseInt(process.env.LAZY_TERMINAL_HOST_PORT || '9871', 10);

async function startBackend() {
  // 2. Start internal Host Companion Server
  companionPort = parseInt(process.env.LAZY_TERMINAL_HOST_PORT || '9871', 10);
  try {
    let companionServerModule;
    const candidatePaths = [
      path.join(__dirname, 'companionServer.cjs'),
      path.join(__dirname, '..', 'dist-electron', 'companionServer.cjs'),
      path.join(__dirname, '..', 'dist', 'companionServer.cjs'),
      path.join(process.resourcesPath || '', 'app', 'companionServer.cjs'),
      path.join(process.resourcesPath || '', 'companionServer.cjs'),
    ];
    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        companionServerModule = require(p);
        break;
      }
    }

    if (companionServerModule && typeof companionServerModule.startHostCompanionServer === 'function') {
      runningServer = await companionServerModule.startHostCompanionServer({
        hostBind: '0.0.0.0',
        hostPort: companionPort,
        // No defaultWorkspaceRoot: the host starts in the user's home folder, not the install folder.
      }, { pcOnly: true, rememberPhones: process.env.LAZY_TERMINAL_REMEMBER_PHONES !== '0' });
      companionPort = runningServer.port;
      console.log(`[LazyTerminal Desktop] Internal companion server started on port ${companionPort}`);
    } else {
      console.warn('[LazyTerminal Desktop] Companion server module not found, continuing with port', companionPort);
    }
  } catch (err) {
    console.error('[LazyTerminal Desktop] Failed to start companion server:', err);
  }
}

function createWindow() {
  // On a Mac the Dock uses the app bundle's icon; the .ico is for Windows.
  const iconCandidates =
    process.platform === 'darwin' ? [] : [path.join(__dirname, 'app_icon.ico'), path.join(__dirname, '..', 'icon.jpeg')];
  const resolvedIcon = iconCandidates.find((p) => fs.existsSync(p));

  // 3. Create the Main Application Window
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Lazy Terminal',
    icon: resolvedIcon,
    backgroundColor: '#07080a',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  const appUrl = `http://127.0.0.1:${companionPort}/?view=laptop`;
  console.log(`[LazyTerminal Desktop] Loading main application UI: ${appUrl}`);

  mainWindow.loadURL(appUrl);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  await startBackend();
  createWindow();
});

async function stopBackend() {
  const server = runningServer;
  runningServer = null;
  if (server && typeof server.close === 'function') {
    try {
      await server.close();
    } catch {}
  }
}

app.on('window-all-closed', async () => {
  // On a Mac, closing the window keeps the app (and the phone's connection) running in the Dock,
  // like other Mac apps. Quit with Cmd+Q. On Windows, closing the window quits.
  if (process.platform !== 'darwin') {
    await stopBackend();
    app.quit();
  }
});

app.on('before-quit', () => {
  stopBackend();
});

app.on('activate', () => {
  // Clicking the Dock icon brings the window back; the host server is still running.
  if (app.isReady() && BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
