import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DiffPanel } from './DiffPanel';
import type { DiffFileReply, DiffFilesReply } from '../utils/diffApi';

// Sprint 0.2.21 SC-C2: the review panel opens the PR / merge section on demand (no GitHub reads until then: the
// daemon watches a PR only while a panel reads it), and a line comment can be marked as a merge-blocking todo.

const api = vi.hoisted(() => ({ diffFiles: vi.fn(), diffFile: vi.fn(), commentList: vi.fn(), commentAdd: vi.fn() }));

vi.mock('../utils/diffApi', async (orig) => ({
  ...(await orig<typeof import('../utils/diffApi')>()),
  diffFiles: (...a: unknown[]) => api.diffFiles(...a),
  diffFile: (...a: unknown[]) => api.diffFile(...a),
  commentList: (...a: unknown[]) => api.commentList(...a),
  commentAdd: (...a: unknown[]) => api.commentAdd(...a),
  onDiffEvent: () => () => undefined,
}));
vi.mock('./MergeSection', () => ({ MergeSection: ({ paneId }: { paneId: string }) => <div data-testid="merge-section">{paneId}</div> }));

const FILES: DiffFilesReply = {
  repo: 'app',
  base: { ref: 'origin/dev', source: 'upstream', sha: 'abc1234' },
  head: { sha: 'def', dirty: true },
  token: 'tok-1',
  files: [{ path: 'src/a.ts', status: 'M', binary: false, additions: 1, deletions: 0 }],
  truncated: false,
};
const PAGE: DiffFileReply = {
  path: 'src/a.ts',
  binary: false,
  too_large: false,
  token: 'tok-1',
  hunks: [{ header: '@@ -1 +1,2 @@', old_start: 1, old_lines: 1, new_start: 1, new_lines: 2, lines: [{ k: ' ', o: 1, n: 1, t: 'keep' }, { k: '+', n: 2, t: 'added' }] }],
};

beforeEach(() => {
  api.diffFiles.mockResolvedValue(FILES);
  api.diffFile.mockResolvedValue(PAGE);
  api.commentList.mockResolvedValue({ comments: [] });
  api.commentAdd.mockResolvedValue({});
});
afterEach(() => Object.values(api).forEach((v) => v.mockReset()));

describe('DiffPanel SC-C2', () => {
  it('the PR and merge section opens only on demand', async () => {
    render(<DiffPanel paneId="p1" />);
    await screen.findByText('src/a.ts');
    expect(screen.queryByTestId('merge-section')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pull request & merge' }));
    expect(screen.getByTestId('merge-section').textContent).toBe('p1');
    fireEvent.click(screen.getByRole('button', { name: 'Pull request & merge' }));
    expect(screen.queryByTestId('merge-section')).toBeNull();
  });

  it('a line comment marked "Blocks merge" is added as a todo', async () => {
    render(<DiffPanel paneId="p1" />);
    fireEvent.click(await screen.findByText('src/a.ts'));
    fireEvent.click(await screen.findByRole('button', { name: 'Comment on new line 2' }));
    const box = screen.getByLabelText('Comment');
    fireEvent.change(box, { target: { value: 'fix before merge' } });
    fireEvent.click(screen.getByLabelText('Blocks merge'));
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
    expect(screen.getByRole('alertdialog', { name: 'Confirm' }).textContent).toMatch(/todo that blocks the merge/);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.commentAdd).toHaveBeenCalledWith('p1', { path: 'src/a.ts', line: 2, side: 'new', body: 'fix before merge', blocking: true }));
  });
});
