#!/usr/bin/env node
/*
 * Stand-in for the GitHub CLI's device login, for the E2E suite. `auth login --web` prints a
 * one-time code like the real gh, then waits until the test "enters the code on GitHub"
 * (creates <GH_CONFIG_DIR>/approved), and stores FAKE_GH_TOKEN. `auth token` prints it.
 */
const fs = require('fs');
const path = require('path');

const dir = process.env.GH_CONFIG_DIR || path.join(require('os').tmpdir(), 'fake-gh');
fs.mkdirSync(dir, { recursive: true });
const tokenFile = path.join(dir, 'token');
const args = process.argv.slice(2);

if (args[0] === 'auth' && args[1] === 'token') {
  if (!fs.existsSync(tokenFile)) {
    console.error('no oauth token found for github.com');
    process.exit(1);
  }
  console.log(fs.readFileSync(tokenFile, 'utf8').trim());
  process.exit(0);
}

if (args[0] === 'auth' && args[1] === 'login') {
  fs.writeFileSync(path.join(dir, 'login-args.json'), JSON.stringify(args));
  console.error('! First copy your one-time code: AB12-CD34');
  console.error('Open this URL to continue in your web browser: https://github.com/login/device');
  const started = Date.now();
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(dir, 'approved'))) {
      clearInterval(timer);
      fs.writeFileSync(tokenFile, process.env.FAKE_GH_TOKEN || 'gho_fake');
      console.error('✓ Authentication complete.');
      console.error('✓ Logged in as octo');
      process.exit(0);
    }
    if (Date.now() - started > 120000) {
      clearInterval(timer);
      console.error('timed out waiting for the code');
      process.exit(1);
    }
  }, 200);
  return;
}

console.error('fake gh: unsupported ' + JSON.stringify(args));
process.exit(2);
