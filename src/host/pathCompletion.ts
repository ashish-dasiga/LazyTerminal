import fs from 'fs';
import path from 'path';

/**
 * Tab completion for the phone terminal: works like Tab in PowerShell or bash.
 * Takes the whole input line, completes the last word as a path relative to the
 * shell's folder, and returns every full line the user can cycle through.
 */
export interface CompletionResult {
  /** The full input lines to cycle through, in order. */
  lines: string[];
  /** The bare names that matched (for display). */
  matches: string[];
  /** The folder that was listed. */
  searchDir?: string;
}

const DIR_ONLY_COMMANDS = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'rmdir', 'rd']);

/** Splits off the last word, honouring a leading quote ("my fo or 'my fo). */
export function splitLastWord(line: string): { head: string; word: string; quote: '' | '"' | "'" } {
  let inQuote: '' | '"' | "'" = '';
  let start = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuote) {
      if (ch === inQuote) inQuote = '';
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
      start = i;
    } else if (ch === ' ') {
      start = i + 1;
    }
  }
  let word = line.slice(start);
  let quote: '' | '"' | "'" = '';
  if (word.startsWith('"') || word.startsWith("'")) {
    quote = word[0] as '"' | "'";
    word = word.slice(1);
    if (word.endsWith(quote)) word = word.slice(0, -1);
  }
  return { head: line.slice(0, start), word, quote };
}

export function completePathLine(
  line: string,
  workingDir: string,
  opts: { platform?: NodeJS.Platform; home?: string; limit?: number } = {},
): CompletionResult {
  const platform = opts.platform || process.platform;
  const isWin = platform === 'win32';
  const limit = opts.limit ?? 200;
  const { head, word, quote } = splitLastWord(line);
  const command = head.trim().split(/\s+/)[0]?.toLowerCase() || '';
  const dirsOnly = head.trim().length > 0 && DIR_ONLY_COMMANDS.has(command);

  // Separate the folder part of the word from the partial name being typed.
  const lastSep = Math.max(word.lastIndexOf('/'), isWin ? word.lastIndexOf('\\') : -1);
  const typedDir = lastSep >= 0 ? word.slice(0, lastSep + 1) : '';
  const partial = lastSep >= 0 ? word.slice(lastSep + 1) : word;

  let base = typedDir;
  if (base.startsWith('~') && opts.home !== undefined) base = opts.home + base.slice(1);
  else if (base.startsWith('~')) base = (process.env.USERPROFILE || process.env.HOME || '') + base.slice(1);
  // Resolve with the real OS rules: the folder is on this PC.
  const searchDir = base ? path.resolve(workingDir, base) : workingDir;

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(searchDir, { withFileTypes: true });
  } catch {
    return { lines: [], matches: [] };
  }

  const wantHidden = partial.startsWith('.');
  const lowerPartial = partial.toLowerCase();
  const sep = typedDir.includes('/') || !isWin ? '/' : '\\';
  const found = entries
    .filter((entry) => {
      if (!wantHidden && entry.name.startsWith('.')) return false;
      const isDir = entry.isDirectory() || (entry.isSymbolicLink() && isDirSafe(path.join(searchDir, entry.name)));
      if (dirsOnly && !isDir) return false;
      return isWin || lowerPartial !== partial
        ? entry.name.toLowerCase().startsWith(lowerPartial)
        : entry.name.startsWith(partial);
    })
    .map((entry) => ({
      name: entry.name,
      isDir: entry.isDirectory() || (entry.isSymbolicLink() && isDirSafe(path.join(searchDir, entry.name))),
    }))
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
    .slice(0, limit);

  const lines = found.map(({ name, isDir }) => {
    const completed = `${typedDir}${name}${isDir ? sep : ''}`;
    const needsQuote = quote || /[\s'"&()]/.test(completed);
    const q = quote || '"';
    return needsQuote ? `${head}${q}${completed}${q}` : `${head}${completed}`;
  });
  return { lines, matches: found.map((f) => f.name + (f.isDir ? sep : '')), searchDir };
}

function isDirSafe(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
