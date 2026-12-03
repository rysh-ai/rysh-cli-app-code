import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DiffPanel } from './DiffPanel';
import { MobileUIContext } from '../mobileUIContext';
import type { DiffEvent, DiffFileReply, DiffFilesReply } from '../utils/diffApi';

// Sprint 0.2.21 S2 G3b web half (desktop's ask, 11-14): the review panel on the phone. One column (the
// file list, then one file with Back), tap targets of at least 44px, and hunk lines that wrap, or scroll
// sideways inside the panel only. The desktop layout is unchanged.

const api = vi.hoisted(() => ({
  diffFiles: vi.fn(),
  diffFile: vi.fn(),
  commentList: vi.fn(),
  listeners: new Set<(e: DiffEvent) => void>(),
}));

vi.mock('../utils/diffApi', async (orig) => {
  const real = await orig<typeof import('../utils/diffApi')>();
  return {
    ...real,
    diffFiles: (...a: unknown[]) => api.diffFiles(...a),
    diffFile: (...a: unknown[]) => api.diffFile(...a),
    commentList: (...a: unknown[]) => api.commentList(...a),
    onDiffEvent: (l: (e: DiffEvent) => void) => {
      api.listeners.add(l);
      return () => api.listeners.delete(l);
    },
  };
});


const FILES: DiffFilesReply = {
  repo: 'rysh-cli-app',
  base: { ref: 'origin/dev', source: 'upstream', sha: 'abc1234' },
  head: { sha: 'def5678', dirty: true },
  token: 'tok-1',
  files: [
    { path: 'src/a.ts', status: 'M', binary: false, additions: 3, deletions: 1 },
    { path: 'src/new.ts', status: 'A', untracked: true, binary: false, additions: 10, deletions: 0 },
    { path: 'img/logo.png', status: 'M', binary: true, additions: 0, deletions: 0 },
    { path: 'src/b.ts', old_path: 'src/old-b.ts', status: 'R', binary: false, additions: 0, deletions: 0 },
  ],
  truncated: false,
};

const page = (lines: string[], next?: number): DiffFileReply => ({
  path: 'src/a.ts',
  binary: false,
  too_large: false,
  token: 'tok-1',
  ...(next !== undefined ? { next_cursor: next } : {}),
  hunks: [{ header: `@@ ${lines[0]} @@`, old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: lines.map((t) => ({ k: '+' as const, n: 1, t })) }],
});


const LONG = 'x'.repeat(300);

function mount(mobile: boolean) {
  return render(
    <MobileUIContext.Provider value={mobile}>
      <DiffPanel paneId="p1" />
    </MobileUIContext.Provider>,
  );
}

describe('DiffPanel on the phone', () => {
  beforeEach(() => {
    api.diffFiles.mockResolvedValue(FILES);
    api.diffFile.mockResolvedValue(page([LONG, 'short']));
    api.commentList.mockResolvedValue({ comments: [] });
  });
  afterEach(() => vi.clearAllMocks());

  it('shows the file list alone first, with tap targets of at least 44px', async () => {
    mount(true);
    const a = await screen.findByRole('button', { name: /src\/a\.ts/ });
    expect(a.className).toMatch(/min-h-\[44px\]/);
    expect(screen.getByRole('button', { name: 'Close' }).className).toMatch(/min-h-\[44px\]/);
    expect(screen.getByRole('button', { name: 'Close' }).className).toMatch(/min-w-\[44px\]/);
    expect(screen.queryByTestId('diff-line')).toBeNull();
    expect(screen.queryByRole('button', { name: /back to files/i })).toBeNull();
  });

  it('a tapped file replaces the list; Back to files returns to it', async () => {
    mount(true);
    fireEvent.click(await screen.findByRole('button', { name: /src\/a\.ts/ }));
    await screen.findAllByTestId('diff-line');
    expect(screen.queryByRole('button', { name: /src\/new\.ts/ })).toBeNull();
    const back = screen.getByRole('button', { name: /back to files/i });
    expect(back.className).toMatch(/min-h-\[44px\]/);
    fireEvent.click(back);
    expect(await screen.findByRole('button', { name: /src\/new\.ts/ })).toBeInTheDocument();
    expect(screen.queryByTestId('diff-line')).toBeNull();
  });

  it('wraps long lines by default; "Wrap lines" off scrolls sideways inside the hunks only', async () => {
    mount(true);
    fireEvent.click(await screen.findByRole('button', { name: /src\/a\.ts/ }));
    const [first] = await screen.findAllByTestId('diff-line');
    const text = first.lastElementChild as HTMLElement;
    expect(text.textContent).toBe(LONG);
    expect(text.className).toMatch(/whitespace-pre-wrap/);
    expect(text.className).toMatch(/break-all/);
    const wrap = screen.getByRole('checkbox', { name: /wrap lines/i }) as HTMLInputElement;
    expect(wrap.checked).toBe(true);
    fireEvent.click(wrap);
    const [again] = screen.getAllByTestId('diff-line');
    expect((again.lastElementChild as HTMLElement).className).toMatch(/whitespace-pre(?!-)/);
    expect(screen.getByTestId('diff-hunks').className).toMatch(/overflow-x-auto/);
    // The panel itself never grows wider than the screen.
    expect(screen.getByTestId('diff-panel').className).toMatch(/max-w-full/);
    expect(screen.getByTestId('diff-panel').className).toMatch(/overflow-hidden/);
  });

  it('desktop keeps the two-column layout, no Back, no wrap switch', async () => {
    mount(false);
    fireEvent.click(await screen.findByRole('button', { name: /src\/a\.ts/ }));
    await screen.findAllByTestId('diff-line');
    expect(screen.getByRole('button', { name: /src\/new\.ts/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /back to files/i })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /wrap lines/i })).toBeNull();
  });
});

describe('PaneBox mounts the review as a full-screen sheet on the phone', () => {
  it('fixed, full screen, labelled, above the pane; the desktop strip is unchanged', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/components/PaneBox.tsx', 'utf8');
    const at = src.indexOf('<DiffPanel');
    const block = src.slice(src.lastIndexOf('{reviewOpen && reviewable', at), at);
    expect(block).toMatch(/className=\{isMobileUI \? 'fixed inset-0 /);
    expect(block).toContain("role={isMobileUI ? 'dialog' : undefined}");
    expect(block).toContain("aria-label={isMobileUI ? 'Review' : undefined}");
    expect(block).toContain('h-[45%] min-h-[160px] shrink-0 border-b border-[#333]');
  });
});
