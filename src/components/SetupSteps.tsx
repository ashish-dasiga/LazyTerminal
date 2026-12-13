import React from 'react';
import { HelpCircle } from 'lucide-react';

/**
 * Short, numbered "how to" for first-time users, shown right where a setup step happens.
 * Collapsed by default (open with `defaultOpen`) so it never clutters the screen for people who know.
 */
export function SetupSteps({
  title,
  steps,
  note,
  defaultOpen = false,
  testId,
}: {
  title: string;
  steps: React.ReactNode[];
  note?: React.ReactNode;
  defaultOpen?: boolean;
  testId?: string;
}) {
  return (
    <details
      open={defaultOpen}
      data-testid={testId}
      className="rounded-lg border border-white/[0.07] bg-white/[0.02] text-left group"
    >
      <summary className="px-3 py-2 flex items-center gap-2 cursor-pointer select-none list-none text-[11px] font-medium text-zinc-300">
        <HelpCircle className="w-3.5 h-3.5 text-blue-300 shrink-0" />
        <span className="flex-1">{title}</span>
        <span className="text-zinc-500 group-open:hidden">Show</span>
        <span className="text-zinc-500 hidden group-open:inline">Hide</span>
      </summary>
      <ol className="px-3 pb-2.5 space-y-1.5 text-[11px] leading-relaxed text-zinc-400 list-none">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-2">
            <span className="w-4 h-4 mt-px shrink-0 rounded-full bg-blue-500/15 text-blue-300 text-[10px] font-semibold flex items-center justify-center">
              {i + 1}
            </span>
            <span className="min-w-0">{step}</span>
          </li>
        ))}
      </ol>
      {note && <p className="px-3 pb-2.5 -mt-1 text-[10px] leading-relaxed text-zinc-500">{note}</p>}
    </details>
  );
}
