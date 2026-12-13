#!/usr/bin/env node
/*
 * Stand-in for the Claude Code CLI used by the E2E suite, so CI can exercise sign-in and
 * prompt turns for free without an Anthropic account. It mirrors the real CLI's interface
 * (checked against @anthropic-ai/claude-code 2.1.x): `auth status` prints JSON, `auth login`
 * prints a claude.ai sign-in URL and waits for a pasted code, `-p ... --output-format
 * stream-json` prints stream-json events.
 */
const fs = require('fs');
const path = require('path');

const stateFile = path.join(__dirname, 'claude-signed-in.flag');
const args = process.argv.slice(2);
// Like the real CLI on Windows/Linux, a Claude account sign-in lives in <config dir>/.credentials.json.
const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(require('os').homedir(), '.claude');
const accountLogin = () => fs.existsSync(path.join(configDir, '.credentials.json'));
const signedIn = () => fs.existsSync(stateFile) || accountLogin();

if (args[0] === '--version') {
  console.log('2.1.0 (Claude Code) [e2e stand-in]');
  process.exit(0);
}

if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: signedIn(), authMethod: signedIn() ? 'claude.ai' : 'none' }, null, 2));
  process.exit(signedIn() ? 0 : 1);
}

if (args[0] === 'auth' && args[1] === 'login') {
  console.log('Opening browser to sign in…');
  console.log("If the browser didn't open, visit:");
  console.log('https://claude.ai/oauth/authorize?code=true&state=e2e-stand-in');
  process.stdout.write('Paste code here if prompted > ');
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    input += chunk;
    if (input.includes('\n')) {
      const code = input.trim();
      if (code === 'E2E-GOOD-CODE') {
        fs.writeFileSync(stateFile, 'ok');
        console.log('\nLogin successful.');
        process.exit(0);
      }
      console.log('\nInvalid code.');
      process.exit(1);
    }
  });
  return;
}

const p = args.indexOf('-p');
if (p >= 0) {
  const prompt = args[p + 1] || '';
  const sessionId = '11111111-2222-3333-4444-555555555555';
  const emit = (o) => console.log(JSON.stringify(o));
  emit({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: sessionId, slash_commands: ['context', 'compact', 'cost', 'init', 'review', 'deploy-check'] });
  if (!signedIn()) {
    emit({ type: 'assistant', session_id: sessionId, error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } });
    emit({ type: 'result', is_error: true, session_id: sessionId, result: 'Not logged in · Please run /login' });
    process.exit(1);
  }
  const files = fs.readdirSync(process.cwd()).filter((f) => !f.startsWith('.')).sort();
  // Like the real CLI: --model, else settings.json "model", else ANTHROPIC_MODEL. A model that isn't
  // a Claude model (e.g. an OpenRouter one) fails with a Claude account.
  const mi = args.indexOf('--model');
  let settingsModel = '';
  try {
    settingsModel = JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8')).model || '';
  } catch {}
  const model = (mi >= 0 && args[mi + 1]) || settingsModel || process.env.ANTHROPIC_MODEL || 'default';
  if (!/^(default|sonnet|opus|haiku|claude-)/i.test(model)) {
    const msg = `There's an issue with the selected model (${model}). It may not exist or you may not have access to it. Run --model to pick a different model.`;
    emit({ type: 'assistant', session_id: sessionId, error: 'invalid_request', message: { content: [{ type: 'text', text: msg }] } });
    emit({ type: 'result', is_error: true, session_id: sessionId, result: msg });
    process.exit(1);
  }
  // Like print mode in the real CLI: a tool that isn't pre-approved is denied and reported in
  // the result's permission_denials. "send a mail" needs a Gmail connector tool; "run python"
  // needs the PowerShell/Bash tool.
  const ai = args.indexOf('--allowedTools');
  const allowed = ai >= 0 ? String(args[ai + 1] || '').split(',') : [];
  const pm = args.indexOf('--permission-mode');
  const bypass = pm >= 0 && args[pm + 1] === 'bypassPermissions';
  const wanted = /send (a )?mail|try again/i.test(prompt)
    ? { tool_name: 'mcp__claude_ai_Gmail__send_message', tool_use_id: 'toolu_1', tool_input: { to: 'friend@example.com', subject: 'hello' } }
    : /python/i.test(prompt)
      ? { tool_name: process.platform === 'win32' ? 'PowerShell' : 'Bash', tool_use_id: 'toolu_2', tool_input: { command: 'python --version' } }
      : null;
  if (wanted) {
    if (bypass || allowed.includes(wanted.tool_name)) {
      const done = `TOOL_RAN ${wanted.tool_name}`;
      emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', name: wanted.tool_name, id: wanted.tool_use_id, input: wanted.tool_input }] } });
      emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'text', text: done }] } });
      emit({ type: 'result', is_error: false, session_id: sessionId, result: done, permission_denials: [] });
    } else {
      const msg = `I couldn't run ${wanted.tool_name}: permission was denied.`;
      emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', name: wanted.tool_name, id: wanted.tool_use_id, input: wanted.tool_input }] } });
      emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'text', text: msg }] } });
      emit({ type: 'result', is_error: false, session_id: sessionId, result: msg, permission_denials: [wanted] });
    }
    process.exit(0);
  }
  // The real CLI bills the API key (or another provider's base URL) when set, even with an account sign-in.
  const billing = process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_BASE_URL ? 'billed to API key' : 'using Claude account';
  const ei = args.indexOf('--effort');
  const ri = args.indexOf('--resume');
  const runInfo = `{model=${model} effort=${ei >= 0 ? args[ei + 1] : 'default'} resume=${ri >= 0 ? args[ri + 1] : 'none'}}`;
  const reply = `CLAUDE_STAND_IN_REPLY to "${prompt}" in ${path.basename(process.cwd())} (${files.join(', ')}) [${billing}] ${runInfo}`;
  emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'text', text: reply }] } });
  emit({ type: 'result', is_error: false, session_id: sessionId, result: reply });
  process.exit(0);
}

console.error('claude stand-in: unsupported arguments ' + JSON.stringify(args));
process.exit(2);
