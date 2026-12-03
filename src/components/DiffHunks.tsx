import type { DiffHunk, DiffLine } from '../utils/diffApi';

// One file's hunks, read-only (G3a part 1). The text comes from the agent's
// worktree: it is rendered as React text nodes only, never as HTML. The
// daemon has already replaced control characters other than tab (U+FFFD).

const KIND: Record<DiffLine['k'], { name: string; row: string; sign: string }> = {
  ' ': { name: 'ctx', row: 'text-[#bcbcbc]', sign: ' ' },
  '-': { name: 'del', row: 'bg-[#3a1d1d] text-[#ffafaf]', sign: '-' },
  '+': { name: 'add', row: 'bg-[#1d3a22] text-[#afffaf]', sign: '+' },
};

/** onComment (G3b): when given, each line gets a small button to comment on it.
 * wrap (the phone, G3b web half): long lines wrap; wrap false on the phone scrolls sideways inside the
 * hunks only (scrollX). Both unset is the desktop layout, as before. */
export function DiffHunks({
  hunks,
  onComment,
  wrap,
  scrollX,
}: {
  hunks: DiffHunk[];
  onComment?: (line: DiffLine) => void;
  wrap?: boolean;
  scrollX?: boolean;
}) {
  if (hunks.length === 0) {
    return <div className="px-2 py-1 text-[11px] text-[#808080]">No changes to show.</div>;
  }
  return (
    <div data-testid="diff-hunks" className={`font-mono text-[11px] leading-[1.35]${scrollX ? ' overflow-x-auto' : ''}`}>
      <div className={scrollX ? 'w-max min-w-full' : undefined}>
      {hunks.map((h, hi) => (
        <div key={`${h.header}-${hi}`}>
          <div className="bg-[#262640] px-2 text-[#8787d7] whitespace-pre overflow-hidden text-ellipsis">{h.header}</div>
          {h.lines.map((l, li) => {
            const k = KIND[l.k] ?? KIND[' '];
            return (
              <div key={li} data-testid="diff-line" data-kind={k.name} className={`flex ${k.row}`}>
                <span className="w-10 shrink-0 select-none pr-1 text-right text-[#6c6c6c]">{l.o ?? ''}</span>
                <span className="w-10 shrink-0 select-none pr-1 text-right text-[#6c6c6c]">{l.n ?? ''}</span>
                {onComment && (
                  <button
                    type="button"
                    aria-label={`Comment on ${l.n !== undefined ? 'new' : 'old'} line ${l.n ?? l.o}`}
                    onClick={() => onComment(l)}
                    className="w-4 shrink-0 select-none text-[#5f87af] opacity-40 hover:opacity-100"
                  >
                    +
                  </button>
                )}
                <span className="w-3 shrink-0 select-none">{k.sign}</span>
                <span className={wrap ? 'whitespace-pre-wrap break-all min-w-0' : 'whitespace-pre min-w-0'}>{l.t}</span>
              </div>
            );
          })}
        </div>
      ))}
      </div>
    </div>
  );
}
