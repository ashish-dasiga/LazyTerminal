import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const GOOD_KEY = 'AIzaSyUnitTestKey0123456789abcdefABCDE';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-ai-keys-'));
let server: http.Server;
const saved = { GEMINI_API_KEY: process.env.GEMINI_API_KEY, GEMINI_MODEL: process.env.GEMINI_MODEL };

before(async () => {
  // Stand-in for Google's model list endpoint.
  server = http.createServer((req, res) => {
    if (req.url?.startsWith('/v1beta/models') && req.headers['x-goog-api-key'] === GOOD_KEY) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3-flash-preview', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3-flash-image', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
          ],
        }),
      );
    }
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end('{"error":{"message":"API key not valid"}}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.LAZY_TERMINAL_DATA_DIR = dataDir;
  process.env.LAZY_TERMINAL_GEMINI_API = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_MODEL;
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test('AI Studio key: checked with Google, saved to the PC .env with a free Flash model, and cleared', async () => {
  const auth = await import('../aiAuth');
  const envFile = path.join(dataDir, '.env');

  await assert.rejects(auth.saveApiKey('gemini', 'AIzaSyWrongKeyWrongKeyWrongKey000000'), /Google rejected this key/);
  assert.equal(fs.existsSync(envFile), false);

  // Keep a line the person wrote themselves.
  fs.writeFileSync(envFile, '# mine\nOTHER_SETTING=1\n');
  const result = await auth.saveApiKey('gemini', GOOD_KEY);
  assert.equal(result.envFile, envFile);
  assert.equal(result.model, 'gemini-3-flash');
  const parsed = auth.parseEnvText(fs.readFileSync(envFile, 'utf8'));
  assert.equal(parsed.GEMINI_API_KEY, GOOD_KEY);
  assert.equal(parsed.GEMINI_MODEL, 'gemini-3-flash');
  assert.equal(parsed.OTHER_SETTING, '1');
  if (process.platform !== 'win32') assert.equal(fs.statSync(envFile).mode & 0o077, 0);

  // A fresh start of the host loads the key from .env.
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_MODEL;
  auth.loadStoredApiKeys();
  assert.equal(process.env.GEMINI_API_KEY, GOOD_KEY);
  assert.equal(process.env.GEMINI_MODEL, 'gemini-3-flash');

  const cleared = await auth.saveApiKey('gemini', '');
  assert.equal(cleared.cleared, true);
  const after = auth.parseEnvText(fs.readFileSync(envFile, 'utf8'));
  assert.equal(after.GEMINI_API_KEY, undefined);
  assert.equal(after.GEMINI_MODEL, undefined);
  assert.equal(after.OTHER_SETTING, '1');
  assert.equal(process.env.GEMINI_API_KEY, undefined);
});

test('.env parser handles quotes, export and comments', async () => {
  const { parseEnvText } = await import('../aiAuth');
  assert.deepEqual(parseEnvText('# c\nexport A="x y"\nB=\'z\'\nC=plain # note\n\nbad line'), {
    A: 'x y',
    B: 'z',
    C: 'plain',
  });
});
