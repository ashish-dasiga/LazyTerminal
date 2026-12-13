import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { completePathLine, splitLastWord } from '../src/host/pathCompletion';

describe('Terminal Tab completion', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-complete-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'My Folder'));
  fs.writeFileSync(path.join(root, 'setup.txt'), '');
  fs.writeFileSync(path.join(root, 'src', 'main.ts'), '');
  fs.mkdirSync(path.join(root, '.git'));

  test('cycles through matching folders and files, folders first', () => {
    const r = completePathLine('cat s', root, { platform: 'linux' });
    assert.deepEqual(r.lines, ['cat scripts/', 'cat src/', 'cat setup.txt']);
  });

  test('cd only offers folders', () => {
    const r = completePathLine('cd s', root, { platform: 'linux' });
    assert.deepEqual(r.lines, ['cd scripts/', 'cd src/']);
  });

  test('completes inside a typed folder', () => {
    const r = completePathLine('code src/m', root, { platform: 'linux' });
    assert.deepEqual(r.lines, ['code src/main.ts']);
  });

  test('quotes names with spaces and is case-insensitive on Windows', () => {
    const r = completePathLine('cd my', root, { platform: 'win32' });
    assert.deepEqual(r.lines, ['cd "My Folder\\"']);
  });

  test('hides dot folders unless asked', () => {
    assert.equal(completePathLine('cd ', root, { platform: 'linux' }).lines.some((l) => l.includes('.git')), false);
    assert.deepEqual(completePathLine('cd .g', root, { platform: 'linux' }).lines, ['cd .git/']);
  });

  test('splits the last word honouring quotes', () => {
    assert.deepEqual(splitLastWord('cd "My Fo'), { head: 'cd ', word: 'My Fo', quote: '"' });
    assert.deepEqual(splitLastWord('ls'), { head: '', word: 'ls', quote: '' });
  });
});
