// Builds the Mac PC host app (Electron) and its disk image.
// Output: dist-installer/LazyTerminal-Mac.dmg (universal: Apple Silicon + Intel)
//
// Runs only on macOS (hdiutil builds the .dmg). CI (.github/workflows/release.yml) runs it on a
// free GitHub macOS runner and attaches the .dmg to the GitHub Release.
// The app is ad-hoc signed, not notarized (no paid Apple Developer ID), so the first launch needs
// "Open Anyway" in System Settings > Privacy & Security, or: xattr -dr com.apple.quarantine "/Applications/Lazy Terminal.app"
// Extra arguments are passed to electron-builder, e.g. `npm run build:mac -- --dir`.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

if (process.platform !== 'darwin') {
  console.error('build:mac needs macOS (it uses hdiutil and codesign). CI builds it on a macOS runner.');
  process.exit(1);
}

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

console.log('\n[3/4] Packaging the Mac app and disk image with electron-builder...');
execSync(`npx electron-builder --mac --universal --publish never ${extraArgs}`.trim(), {
  cwd: rootDir,
  stdio: 'inherit',
  // Ad-hoc signing uses no secrets, so it is safe on pull-request builds too.
  env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false', CSC_FOR_PULL_REQUEST: 'true' },
});

console.log('\n[4/4] Checking output...');
const dmg = path.join(distInstallerDir, 'LazyTerminal-Mac.dmg');
const unpackedApp = path.join(distInstallerDir, 'mac-universal', 'Lazy Terminal.app');
if (fs.existsSync(dmg)) {
  const sizeMb = (fs.statSync(dmg).size / (1024 * 1024)).toFixed(1);
  console.log(`Disk image ready: ${dmg} (${sizeMb} MB)`);
} else if (fs.existsSync(unpackedApp)) {
  console.log(`Unpacked app ready: ${unpackedApp}`);
} else {
  throw new Error('electron-builder finished but no .dmg or unpacked app was found in dist-installer/');
}
