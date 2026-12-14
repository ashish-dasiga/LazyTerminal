import React from 'react';

const MAX_LINES = 600;

/** A compact unified diff: line numbers on the left, green for added, red for removed. */
export function DiffView({ diff, binary, truncated }: { diff: string; binary?: boolean; truncated?: boolean }) {
  if (binary) {
    return <p className="px-3 py-2.5 text-[11px] text-zinc-500">Binary file: no text to show.</p>;
  }
  const lines = diff.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  const rows: Array<{ kind: 'add' | 'del' | 'ctx' | 'hunk'; text: string; a?: number; b?: number }> = [];
  let a = 0;
  let b = 0;
  let inHunk = false;
  for (const line of lines) {
    if (line.startsWith('@@')) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
      a = m ? Number(m[1]) : 0;
      b = m ? Number(m[2]) : 0;
      inHunk = true;
      rows.push({ kind: 'hunk', text: (m?.[3] || '').trim() });
      continue;
    }
    if (!inHunk) continue; // diff --git / index / --- / +++ headers
    if (line.startsWith('\\')) continue; // "\ No newline at end of file"
    if (line.startsWith('+')) rows.push({ kind: 'add', text: line.slice(1), b: b++ });
    else if (line.startsWith('-')) rows.push({ kind: 'del', text: line.slice(1), a: a++ });
    else if (line.startsWith(' ') || line === '') {
      rows.push({ kind: 'ctx', text: line.slice(1), a: a++, b: b++ });
    }
  }
  if (rows.length === 0) {
    return <p className="px-3 py-2.5 text-[11px] text-zinc-500">No line changes (only the file mode or name changed).</p>;
  }
  const shown = rows.slice(0, MAX_LINES);
  return (
    <div className="overflow-x-auto font-mono text-[11px] leading-[1.55]" data-testid="scm-diff">
      <table className="min-w-full border-collapse">
        <tbody>
          {shown.map((r, i) =>
            r.kind === 'hunk' ? (
              <tr key={i} className="bg-sky-400/[0.06] text-sky-300/70">
                <td colSpan={3} className="px-3 py-0.5 select-none">
                  ⋯ {r.text}
                </td>
              </tr>
            ) : (
              <tr
                key={i}
                className={
                  r.kind === 'add' ? 'bg-emerald-400/[0.09] text-emerald-100' : r.kind === 'del' ? 'bg-rose-400/[0.09] text-rose-100' : 'text-zinc-400'
                }
              >
                <td className="w-8 pl-2 pr-1 text-right text-zinc-600 select-none align-top">{r.kind !== 'add' ? r.a : ''}</td>
                <td className="w-8 pr-1 text-right text-zinc-600 select-none align-top">{r.kind !== 'del' ? r.b : ''}</td>
                <td className="pl-2 pr-3 whitespace-pre">
                  <span className={`select-none mr-1.5 ${r.kind === 'add' ? 'text-emerald-400' : r.kind === 'del' ? 'text-rose-400' : 'text-transparent'}`}>
                    {r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '}
                  </span>
                  {r.text || ' '}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      {(rows.length > MAX_LINES || truncated) && (
        <p className="px-3 py-2 text-[11px] text-zinc-500 font-sans">Long change: showing the first {Math.min(rows.length, MAX_LINES)} lines.</p>
      )}
    </div>
  );
}
