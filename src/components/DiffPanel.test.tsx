import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DiffPanel } from './DiffPanel';
import type { CommentListReply, DiffEvent, DiffFileReply, DiffFilesReply } from '../utils/diffApi';

// Sprint 0.2.20 G3a panel part 1: a read-only review of a pane's worktree
// diff (rysh-cli g3a-diff-review-r 74ad5f6b). The G3b writes are tested in
// DiffPanel.writes.test.tsx.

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

import { DiffApiError } from '../utils/diffApi';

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

const COMMENTS: CommentListReply = {
  comments: [
    { id: 'c1', path: 'src/a.ts', side: 'new', line: 2, body: 'why this?', author: { kind: 'user', name: 'web' }, created_at: 1, state: 'open', anchor_sha: 'x', outdated: false },
    { id: 'c2', path: 'src/a.ts', side: 'new', line: 9, body: 'old note', author: { kind: 'agent', name: 'claude' }, created_at: 2, state: 'resolved', anchor_sha: 'y', outdated: true },
  ],
};

const emit = (e: DiffEvent) => act(() => api.listeners.forEach((l) => l(e)));

beforeEach(() => {
  api.diffFiles.mockResolvedValue(FILES);
  api.commentList.mockResolvedValue(COMMENTS);
  api.diffFile.mockResolvedValue(page(['first']));
});
afterEach(() => {
  api.diffFiles.mockReset();
  api.diffFile.mockReset();
  api.commentList.mockReset();
  api.listeners.clear();
});

async function openPanel() {
  render(<DiffPanel paneId="pane-1" />);
  await screen.findByText('src/a.ts');
}

describe('DiffPanel', () => {
  it('lists the changed files with status, counts and tags, and names the base', async () => {
    await openPanel();
    expect(api.diffFiles).toHaveBeenCalledWith('pane-1');
    expect(screen.getByText('rysh-cli-app')).toBeInTheDocument();
    expect(screen.getByText(/origin\/dev/)).toBeInTheDocument();
    expect(screen.getByText('+3')).toBeInTheDocument();
    expect(screen.getByText('−1')).toBeInTheDocument();
    expect(screen.getByText(/untracked/i)).toBeInTheDocument();
    expect(screen.getByText(/src\/old-b\.ts/)).toBeInTheDocument();
  });

  it('opening a file reads its first page with the list token', async () => {
    await openPanel();
    fireEvent.click(screen.getByText('src/a.ts'));
    await screen.findByText('first');
    expect(api.diffFile).toHaveBeenCalledWith('pane-1', 'src/a.ts', 'tok-1', undefined);
  });

  it('Load more appends the next page; no button once next_cursor is absent', async () => {
    api.diffFile.mockResolvedValueOnce(page(['first'], 1)).mockResolvedValueOnce(page(['second']));
    await openPanel();
    fireEvent.click(screen.getByText('src/a.ts'));
    await screen.findByText('first');
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    await screen.findByText('second');
    expect(screen.getByText('first')).toBeInTheDocument();
    expect(api.diffFile).toHaveBeenLastCalledWith('pane-1', 'src/a.ts', 'tok-1', 1);
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument();
  });

  it('a binary file and a file over 1 MiB say why they are not shown', async () => {
    api.diffFile.mockResolvedValueOnce({ path: 'img/logo.png', binary: true, too_large: false, token: 'tok-1', hunks: [] });
    await openPanel();
    fireEvent.click(screen.getByText('img/logo.png'));
    await screen.findByText(/binary file: not shown/i);
    api.diffFile.mockResolvedValueOnce({ path: 'src/a.ts', binary: false, too_large: true, token: 'tok-1', hunks: [] });
    fireEvent.click(screen.getByText('src/a.ts'));
    await screen.findByText(/over 1 MiB: not shown/i);
  });

  it('a stale page shows the Refresh bar; Refresh reads the list again and reopens the file', async () => {
    api.diffFile.mockRejectedValueOnce(new DiffApiError('stale', 'changed'));
    await openPanel();
    fireEvent.click(screen.getByText('src/a.ts'));
    await screen.findByText(/the worktree changed/i);
    api.diffFiles.mockResolvedValueOnce({ ...FILES, token: 'tok-2' });
    api.diffFile.mockResolvedValueOnce(page(['fresh']));
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    await screen.findByText('fresh');
    expect(api.diffFiles).toHaveBeenCalledTimes(2);
    expect(api.diffFile).toHaveBeenLastCalledWith('pane-1', 'src/a.ts', 'tok-2', undefined);
    expect(screen.queryByText(/the worktree changed/i)).not.toBeInTheDocument();
  });

  it('diff_changed for this pane shows the Refresh bar; for another pane it is ignored', async () => {
    await openPanel();
    emit({ type: 'diff_changed', paneId: 'pane-2' });
    expect(screen.queryByText(/the worktree changed/i)).not.toBeInTheDocument();
    emit({ type: 'diff_changed', paneId: 'pane-1' });
    expect(screen.getByText(/the worktree changed/i)).toBeInTheDocument();
  });

  // G3b adds write controls, each behind a Confirm (DiffPanel.writes.test.tsx
  // pins that nothing is written before it); part 1's "no write control"
  // check is replaced by that.
  it('comments are listed, with outdated ones in their own group', async () => {
    await openPanel();
    expect(await screen.findByText('why this?')).toBeInTheDocument();
    expect(screen.getByText(/outdated/i)).toBeInTheDocument();
    expect(screen.getByText('old note')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('comments_changed for this pane reads the comments again', async () => {
    await openPanel();
    await screen.findByText('why this?');
    emit({ type: 'comments_changed', paneId: 'pane-9' });
    expect(api.commentList).toHaveBeenCalledTimes(1);
    emit({ type: 'comments_changed', paneId: 'pane-1' });
    await waitFor(() => expect(api.commentList).toHaveBeenCalledTimes(2));
  });

  it.each([
    ['not_a_repo', /not in a git repository/i],
    ['no_worktree', /no worktree/i],
    ['pane_gone', /pane is closed/i],
    ['disabled', /review is not available/i],
    ['bad_base', /base .*not found/i],
    ['timeout', /did not answer/i],
    ['error', /could not read the diff/i],
  ])('a %s answer is shown as a plain state', async (code, text) => {
    api.diffFiles.mockReset();
    api.diffFiles.mockRejectedValue(new DiffApiError(code, 'x'));
    render(<DiffPanel paneId="pane-1" />);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('says so when the list was cut at 500 files', async () => {
    api.diffFiles.mockResolvedValueOnce({ ...FILES, truncated: true, omitted: 42 });
    await openPanel();
    expect(screen.getByText(/42 more files not shown/i)).toBeInTheDocument();
  });

  it('the close button calls onClose', async () => {
    const onClose = vi.fn();
    render(<DiffPanel paneId="pane-1" onClose={onClose} />);
    await screen.findByText('src/a.ts');
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onClose).toHaveBeenCalled();
  });
});

// channels' G3b second read (3): window focus must not silently move the
// review to a newer worktree state (approve is bound to the token the user
// reviewed). Focus only CHECKS: a different token marks the panel stale; the
// list and token change only on an explicit Refresh.
describe('DiffPanel focus re-check', () => {
  it('focus with a changed worktree marks stale and keeps what the user is reviewing', async () => {
    await openPanel();
    api.diffFiles.mockResolvedValueOnce({ ...FILES, token: 'tok-2', files: [FILES.files[1]] });
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(await screen.findByText(/the worktree changed/i)).toBeInTheDocument();
    // still the reviewed list
    expect(screen.getByText('src/a.ts')).toBeInTheDocument();
    // a file opened now still reads with the REVIEWED token
    fireEvent.click(screen.getByText('src/a.ts'));
    await waitFor(() => expect(api.diffFile).toHaveBeenLastCalledWith('pane-1', 'src/a.ts', 'tok-1', undefined));
  });

  it('focus with the same token changes nothing', async () => {
    await openPanel();
    api.diffFiles.mockResolvedValueOnce({ ...FILES });
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(screen.queryByText(/the worktree changed/i)).not.toBeInTheDocument();
  });
});
