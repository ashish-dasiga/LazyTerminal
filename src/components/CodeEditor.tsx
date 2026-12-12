import React, { useMemo, useRef } from 'react';

/**
 * A small VS Code-style code view and editor for phones: line numbers, Dark+ syntax colours,
 * no wrapping while editing (like VS Code), Tab inserts spaces. No dependencies: a single-pass
 * tokenizer covers the common languages well enough for reading and quick edits.
 */

type Tok = { text: string; cls: string };

const C_LIKE = new Set(['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'kt', 'swift', 'dart', 'php', 'css', 'scss', 'json', 'jsonc']);
const HASH = new Set(['py', 'sh', 'bash', 'zsh', 'ps1', 'psm1', 'yml', 'yaml', 'toml', 'rb', 'r', 'env', 'ini', 'conf', 'dockerfile', 'makefile', 'gitignore']);
const MARKUP = new Set(['html', 'htm', 'xml', 'svg', 'vue']);

const KEYWORDS = new Set(
  (
    'abstract as async await break case catch class const continue debugger def default del delete do elif else enum export extends ' +
    'false final finally fn for foreach from func function get global if impl implements import in instanceof interface is lambda let ' +
    'match mod module mut namespace new nil none None not null of or and override package pass private protected pub public raise readonly ' +
    'return self Self set static struct super switch this throw throws true True False try type typeof use using var void while with yield ' +
    'param begin end process then fi done esac echo'
  ).split(' '),
);

const CLS = {
  plain: 'text-[#d4d4d4]',
  keyword: 'text-[#569cd6]',
  control: 'text-[#c586c0]',
  string: 'text-[#ce9178]',
  number: 'text-[#b5cea8]',
  comment: 'text-[#6a9955] italic',
  func: 'text-[#dcdcaa]',
  type: 'text-[#4ec9b0]',
  tag: 'text-[#569cd6]',
  attr: 'text-[#9cdcfe]',
  heading: 'text-[#569cd6] font-semibold',
  variable: 'text-[#9cdcfe]',
};

const CONTROL = new Set(['if', 'else', 'elif', 'for', 'foreach', 'while', 'do', 'return', 'break', 'continue', 'switch', 'case', 'try', 'catch', 'finally', 'throw', 'import', 'export', 'from', 'await', 'yield', 'match', 'raise', 'with', 'then', 'fi', 'done', 'esac']);

export function languageOf(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile') return lower;
  if (lower.startsWith('.env')) return 'env';
  if (lower === '.gitignore') return 'gitignore';
  const dot = lower.lastIndexOf('.');
  return dot >= 0 ? lower.slice(dot + 1) : '';
}

const LANGUAGE_NAMES: Record<string, string> = {
  ts: 'TypeScript', tsx: 'TypeScript JSX', js: 'JavaScript', jsx: 'JavaScript JSX', mjs: 'JavaScript', cjs: 'JavaScript',
  json: 'JSON', md: 'Markdown', py: 'Python', ps1: 'PowerShell', sh: 'Shell', css: 'CSS', scss: 'SCSS', html: 'HTML',
  yml: 'YAML', yaml: 'YAML', toml: 'TOML', rs: 'Rust', go: 'Go', java: 'Java', cs: 'C#', c: 'C', cpp: 'C++', txt: 'Plain Text',
};

export function languageName(fileName: string): string {
  return LANGUAGE_NAMES[languageOf(fileName)] || 'Plain Text';
}

export function tokenize(text: string, lang: string): Tok[] {
  if (lang === 'md' || lang === 'markdown') return tokenizeMarkdown(text);
  if (!C_LIKE.has(lang) && !HASH.has(lang) && !MARKUP.has(lang)) return [{ text, cls: CLS.plain }];

  const out: Tok[] = [];
  const push = (t: string, cls: string) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.cls === cls) last.text += t;
    else out.push({ text: t, cls });
  };
  const hash = HASH.has(lang);
  const markup = MARKUP.has(lang);
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    const rest2 = text.slice(i, i + 2);
    if (markup && text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      const stop = end < 0 ? n : end + 3;
      push(text.slice(i, stop), CLS.comment);
      i = stop;
      continue;
    }
    if (markup && ch === '<' && /[A-Za-z/!]/.test(text[i + 1] || '')) {
      const m = /^<\/?[A-Za-z0-9-:!]+/.exec(text.slice(i));
      if (m) {
        push(m[0], CLS.tag);
        i += m[0].length;
        continue;
      }
    }
    if (!hash && !markup && rest2 === '//' && lang !== 'css') {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? n : end;
      push(text.slice(i, stop), CLS.comment);
      i = stop;
      continue;
    }
    if (!hash && !markup && rest2 === '/*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      push(text.slice(i, stop), CLS.comment);
      i = stop;
      continue;
    }
    if (hash && ch === '#') {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? n : end;
      push(text.slice(i, stop), CLS.comment);
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < n && text[j] !== ch) {
        if (text[j] === '\\') j += 1;
        else if (text[j] === '\n' && ch !== '`') break;
        j += 1;
      }
      const stop = Math.min(n, j + 1);
      // A JSON key reads better in the attribute colour, like VS Code.
      const isKey = lang.startsWith('json') && /^\s*:/.test(text.slice(stop, stop + 3));
      push(text.slice(i, stop), isKey ? CLS.attr : CLS.string);
      i = stop;
      continue;
    }
    if (/[0-9]/.test(ch) && !/[A-Za-z_$]/.test(text[i - 1] || '')) {
      const m = /^(0x[0-9a-fA-F]+|\d[\d_]*(\.\d+)?([eE][+-]?\d+)?)/.exec(text.slice(i));
      if (m) {
        push(m[0], CLS.number);
        i += m[0].length;
        continue;
      }
    }
    if ((ch === '$' && (hash || lang === 'php')) && /[A-Za-z_{]/.test(text[i + 1] || '')) {
      const m = /^\$\{?[A-Za-z_][A-Za-z0-9_:]*\}?/.exec(text.slice(i));
      if (m) {
        push(m[0], CLS.variable);
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$@]/.test(ch)) {
      const m = /^[A-Za-z_$@][A-Za-z0-9_$-]*/.exec(text.slice(i));
      const word = m ? m[0].replace(/-+$/, '') : ch;
      const after = text.slice(i + word.length).match(/^\s*\(/);
      let cls = CLS.plain;
      if (CONTROL.has(word)) cls = CLS.control;
      else if (KEYWORDS.has(word)) cls = CLS.keyword;
      else if (after) cls = CLS.func;
      else if (/^[A-Z][a-z0-9]/.test(word)) cls = CLS.type;
      else if (markup && /^\s*=/.test(text.slice(i + word.length))) cls = CLS.attr;
      push(word, cls);
      i += word.length;
      continue;
    }
    push(ch, CLS.plain);
    i += 1;
  }
  return out;
}

function tokenizeMarkdown(text: string): Tok[] {
  const out: Tok[] = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (out.length) out.push({ text: '\n', cls: CLS.plain });
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      out.push({ text: line, cls: CLS.comment });
    } else if (inFence) out.push({ text: line, cls: CLS.string });
    else if (/^#{1,6}\s/.test(line)) out.push({ text: line, cls: CLS.heading });
    else if (/^\s*([-*+]|\d+\.)\s/.test(line)) {
      const m = /^(\s*([-*+]|\d+\.)\s)(.*)$/.exec(line)!;
      out.push({ text: m[1], cls: CLS.keyword }, { text: m[3], cls: CLS.plain });
    } else out.push({ text: line, cls: CLS.plain });
  }
  return out;
}

/** Splits tokens into lines, for the line-numbered view. */
function toLines(tokens: Tok[]): Tok[][] {
  const lines: Tok[][] = [[]];
  for (const t of tokens) {
    const parts = t.text.split('\n');
    parts.forEach((p, idx) => {
      if (idx > 0) lines.push([]);
      if (p) lines[lines.length - 1].push({ text: p, cls: t.cls });
    });
  }
  return lines;
}

const FONT = 'font-mono text-[12.5px] leading-[20px]';

interface CodeViewProps {
  content: string;
  fileName: string;
  testId?: string;
}

/** Read-only, line-numbered, wrapped view for reading on a phone. */
export function CodeView({ content, fileName, testId }: CodeViewProps) {
  const lines = useMemo(() => toLines(tokenize(content, languageOf(fileName))), [content, fileName]);
  const gutter = String(lines.length).length;
  return (
    <div data-testid={testId} className={`${FONT} py-2`} role="region" aria-label={`${fileName} contents`}>
      {lines.map((line, idx) => (
        <div key={idx} className="flex">
          <span
            className="sticky left-0 shrink-0 select-none text-right pr-3 pl-2 text-[#6e7681] bg-[#111318]"
            style={{ width: `${gutter + 3}ch` }}
            aria-hidden="true"
          >
            {idx + 1}
          </span>
          <span className="whitespace-pre-wrap break-words min-w-0 flex-1 pr-3">
            {line.length === 0 ? '​' : line.map((t, k) => <span key={k} className={t.cls}>{t.text}</span>)}
          </span>
        </div>
      ))}
    </div>
  );
}

interface CodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  fileName: string;
  testId?: string;
  onSave?: () => void;
}

/** Editable code: a transparent textarea over the highlighted text, sized by its content. */
export function CodeEditor({ value, onChange, fileName, testId, onSave }: CodeEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const tokens = useMemo(() => tokenize(value, languageOf(fileName)), [value, fileName]);
  const lineCount = value.split('\n').length;
  const gutter = String(lineCount).length;

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      onSave?.();
      return;
    }
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart: s, selectionEnd: end } = el;
      const next = `${value.slice(0, s)}  ${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        if (ref.current) ref.current.selectionStart = ref.current.selectionEnd = s + 2;
      });
    }
  };

  return (
    <div className="flex min-h-full w-max min-w-full">
      <div
        className={`${FONT} sticky left-0 z-10 shrink-0 select-none text-right pr-3 pl-2 py-2 text-[#6e7681] bg-[#111318] border-r border-[#1f232b]`}
        style={{ width: `${gutter + 3}ch` }}
        aria-hidden="true"
      >
        {Array.from({ length: lineCount }, (_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <div className="relative flex-1 min-w-0">
        <pre className={`${FONT} m-0 py-2 pl-3 pr-6 whitespace-pre`} aria-hidden="true">
          {tokens.map((t, k) => (
            <span key={k} className={t.cls}>{t.text}</span>
          ))}
          {'\n'}
        </pre>
        <textarea
          ref={ref}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          data-testid={testId}
          aria-label={`Edit ${fileName}`}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          wrap="off"
          className={`${FONT} absolute inset-0 w-full h-full m-0 py-2 pl-3 pr-6 bg-transparent text-transparent caret-[#aeafad] outline-none resize-none overflow-hidden whitespace-pre selection:bg-[#264f78]`}
        />
      </div>
    </div>
  );
}
