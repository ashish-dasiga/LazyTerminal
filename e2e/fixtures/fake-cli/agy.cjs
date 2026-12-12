#!/usr/bin/env node
/*
 * Stand-in for the Antigravity CLI (agy) used by the E2E suite. Like the real one, its Google
 * sign-in can't be checked without running a prompt (it lives in the OS keyring). Set
 * AGY_STAND_IN_SIGNED_OUT=1 to make it answer "authentication required".
 */
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('1.0.0 (Antigravity CLI) [e2e stand-in]');
  process.exit(0);
}
const p = args.indexOf('-p');
if (p >= 0) {
  if (process.env.AGY_STAND_IN_SIGNED_OUT === '1') {
    console.error('Error: authentication required. Run agy to sign in.');
    process.exit(1);
  }
  const prompt = args[p + 1] || '';
  console.log(JSON.stringify({ conversation_id: 'agy-conv-1', response: `AGY_STAND_IN_REPLY to "${prompt}"` }));
  process.exit(0);
}
console.error('agy stand-in: unsupported arguments ' + JSON.stringify(args));
process.exit(2);
