// Builds the Windows PC host app (Electron) and its setup wizard (NSIS).
// Output: dist-installer/LazyTerminal-Windows-Setup.exe
//
// Binaries are not committed to git. CI (.github/workflows/release.yml) runs this
// on a Windows runner and attaches the installer to a GitHub Release.
// Extra arguments are passed to electron-builder, e.g. `npm run build:exe -- --dir`.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const distElectronDir = path.join(rootDir, 'dist-electron');
const distInstallerDir = path.join(rootDir, 'dist-installer');
const extraArgs = process.argv.slice(2).join(' ');

fs.mkdirSync(distElectronDir, { recursive: true });

console.log('[1/4] Building the React UI with Vite...');
execSync('npm run build', { cwd: rootDir, stdio: 'inherit' });

console.log('\n[2/4] Bundling the host companion server with esbuild...');
execSync(
  'npx esbuild src/host/companionServer.ts --bundle --platform=node --format=cjs --outfile=dist-electron/companionServer.cjs --external:electron',
  { cwd: rootDir, stdio: 'inherit' }
);
for (const f of ['main.cjs', 'preload.cjs']) {
  fs.copyFileSync(path.join(rootDir, 'src', 'desktop', f), path.join(distElectronDir, f));
}
fs.copyFileSync(path.join(rootDir, 'installer', 'icon.ico'), path.join(distElectronDir, 'app_icon.ico'));

console.log('\n[3/4] Packaging the desktop app and setup wizard with electron-builder...');
execSync(`npx electron-builder --win --x64 --publish never ${extraArgs}`.trim(), {
  cwd: rootDir,
  stdio: 'inherit',
});

console.log('\n[4/4] Checking output...');
const installer = path.join(distInstallerDir, 'LazyTerminal-Windows-Setup.exe');
const unpackedExe = path.join(distInstallerDir, 'win-unpacked', 'Lazy Terminal.exe');
if (fs.existsSync(installer)) {
  const sizeMb = (fs.statSync(installer).size / (1024 * 1024)).toFixed(1);
  console.log(`Installer ready: ${installer} (${sizeMb} MB)`);
} else if (fs.existsSync(unpackedExe)) {
  console.log(`Unpacked app ready: ${unpackedExe}`);
} else {
  throw new Error('electron-builder finished but no installer or unpacked app was found in dist-installer/');
}
