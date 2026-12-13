import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.LAZY_TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-conv-'));
const conv = await import('../src/host/aiConversations');

describe('AI chat history and slash commands', () => {
  test('/model and /effort change settings; unknown efforts are refused', () => {
    const r = conv.handleSlashCommand('claude', '/model opus', {}, { workingDir: '/w' });
    assert.ok(r.handled && r.settings?.model === 'opus');
    const e = conv.handleSlashCommand('claude', '/effort high', { model: 'opus' }, { workingDir: '/w' });
    assert.ok(e.handled && e.settings?.effort === 'high' && e.settings.model === 'opus');
    const bad = conv.handleSlashCommand('claude', '/effort turbo', {}, { workingDir: '/w' });
    assert.ok(bad.handled && !('settings' in bad && bad.settings));
    const inject = conv.handleSlashCommand('claude', '/model "x; rm -rf /"', {}, { workingDir: '/w' });
    assert.ok(inject.handled && !('settings' in inject && inject.settings));
    assert.deepEqual(conv.handleSlashCommand('claude', '/review this', {}, { workingDir: '/w' }), { handled: false });
  });

  test('settings become each CLI’s own flags', () => {
    assert.deepEqual(conv.settingsArgs('claude', { model: 'opus', effort: 'high' }), ['--model', 'opus', '--effort', 'high']);
    assert.deepEqual(conv.settingsArgs('codex', { model: 'gpt-5.5', effort: 'low' }), ['-m', 'gpt-5.5', '-c', 'model_reasoning_effort="low"']);
    assert.deepEqual(conv.settingsArgs('gemini', { model: 'gemini-2.5-pro', effort: 'high' }), ['-m', 'gemini-2.5-pro']);
  });

  test('turns are saved with a transcript and can be read back and deleted', () => {
    const id = conv.newConversationId();
    conv.recordTurn({ id, provider: 'claude', providerSessionId: 'abc', prompt: 'hello there', workingDir: '/w', lines: [{ type: 'output', content: 'hi!' }] });
    conv.recordTurn({ id, provider: 'claude', providerSessionId: 'abc', prompt: 'again', workingDir: '/w', lines: [{ type: 'output', content: 'yes' }] });
    const list = conv.listConversations('claude');
    assert.equal(list.length, 1);
    assert.equal(list[0].title, 'hello there');
    assert.equal(list[0].turns, 2);
    const full = conv.getConversation(id)!;
    assert.deepEqual(full.lines.map((l) => l.content), ['hello there', 'hi!', 'again', 'yes']);
    assert.equal(conv.getConversation('../../etc/passwd'), null);
    assert.ok(conv.deleteConversation(id));
    assert.equal(conv.listConversations().length, 0);
  });

  test('the "/" menu lists our commands plus the ones the CLI reports, safely', async () => {
    const before = conv.listSlashCommands('claude').map((c) => c.name);
    assert.ok(before.includes('model') && before.includes('context') && before.includes('compact'));
    conv.rememberSlashCommands('claude', ['/context', 'my-cmd', 'bad name; rm -rf', 'model']);
    const after = conv.listSlashCommands('claude');
    assert.deepEqual(after.filter((c) => !c.local).map((c) => c.name), ['context', 'my-cmd']);
    assert.equal(after.find((c) => c.name === 'model')?.options, 'models');
    assert.ok(!conv.listSlashCommands('gemini').some((c) => c.name === 'effort'));
    assert.deepEqual(await conv.listModels('claude'), conv.PROVIDER_SETTINGS.claude.models);
  });
});
