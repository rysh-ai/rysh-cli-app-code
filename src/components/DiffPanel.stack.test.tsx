import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { DiffPanel } from './DiffPanel';
import type { DiffEvent, DiffFilesReply, ReviewStack } from '../utils/diffApi';

// STACKED-PR (sprint 0.2.27 row, desktop): the approve form offers the open
// reviews this pane can stack on (review_stack, from the daemon's stamps).
// Choosing one sends parent_pane, and the daemon sets the PR base to that
// review's branch; the base field is then not used. The panel shows where the
// pane sits in its stack.

const api = vi.hoisted(() => ({
  diffFiles: vi.fn(),
  commentList: vi.fn(),
  reviewPlan: vi.fn(),
  reviewApprove: vi.fn(),
  reviewStack: vi.fn(),
  listeners: new Set<(e: DiffEvent) => void>(),
}));

vi.mock('../utils/diffApi', async (orig) => {
  const real = await orig<typeof import('../utils/diffApi')>();
  return {
    ...real,
    diffFiles: (...a: unknown[]) => api.diffFiles(...a),
    commentList: (...a: unknown[]) => api.commentList(...a),
    reviewPlan: (...a: unknown[]) => api.reviewPlan(...a),
    reviewApprove: (...a: unknown[]) => api.reviewApprove(...a),
    reviewStack: (...a: unknown[]) => api.reviewStack(...a),
    onDiffEvent: (l: (e: DiffEvent) => void) => {
      api.listeners.add(l);
      return () => api.listeners.delete(l);
    },
  };
});

import { DiffApiError } from '../utils/diffApi';

const FILES: DiffFilesReply = {
  repo: 'app',
  dir_source: 'agent.cwd',
  base: { ref: 'origin/dev', source: 'upstream', sha: 'abc1234' },
  head: { sha: 'def', dirty: true },
  token: 'tok-1',
  files: [{ path: 'src/a.ts', status: 'M', binary: false, additions: 1, deletions: 0 }],
  truncated: false,
};
const STACK: ReviewStack = {
  candidates: [
    { pane_id: 'pane-o', name: 'other', pr: 4, branch: 'feat-o', repo: 'acme/widgets' },
    { pane_id: 'pane-p', name: 'api', pr: 7, branch: 'feat-parent', repo: 'acme/widgets' },
  ],
  parent: { pane_id: 'pane-p', name: 'api', pr: 7, branch: 'feat-parent', repo: 'acme/widgets' },
  children: [{ pane_id: 'pane-g', name: 'grandchild', pr: 9, branch: 'feat-g', repo: 'acme/widgets' }],
  line: 'parent PR #5 merged; PR #8 re-targeted from feat-x to feat-parent',
};
const PLAN = { repo: 'acme/widgets', host: 'github.com', remote: 'origin', branch: 'feat-child', base: 'feat-parent', head: 'h1', files: 1, untracked: 0, parent_pr: 7, plan_token: 'pt-7' };

beforeEach(() => {
  api.diffFiles.mockResolvedValue(FILES);
  api.commentList.mockResolvedValue({ comments: [] });
  api.reviewStack.mockResolvedValue(STACK);
  api.reviewPlan.mockResolvedValue({ plan: PLAN, dir_source: 'agent.cwd' });
  api.reviewApprove.mockResolvedValue({ commit: 'c', committed: true, remote: 'origin', branch: 'feat-child', base: 'feat-parent', parent_pr: 7, pr: { number: 8, html_url: 'https://github.com/acme/widgets/pull/8' } });
});
afterEach(() => {
  Object.values(api).forEach((v) => (typeof v === 'function' && 'mockReset' in v ? (v as ReturnType<typeof vi.fn>).mockReset() : undefined));
  api.listeners.clear();
});

async function openApprove() {
  render(<DiffPanel paneId="pane-c" />);
  await screen.findByText('src/a.ts');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /^approve/i })));
}

describe('DiffPanel stacked PRs', () => {
  it('base list offers open reviews', async () => {
    await openApprove();
    expect(api.reviewStack).toHaveBeenCalledWith('pane-c');
    const pick = screen.getByRole('combobox', { name: /stack on/i });
    const options = within(pick).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual([expect.stringMatching(/^no stack/i), expect.stringMatching(/#4 .*feat-o.*other/), expect.stringMatching(/#7 .*feat-parent.*api/)]);

    fireEvent.change(screen.getByRole('textbox', { name: /title/i }), { target: { value: 'Child' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^base$/i }), { target: { value: 'dev' } });
    fireEvent.change(pick, { target: { value: 'pane-p' } });
    // the parent's branch is the base: the base field is not used
    expect(screen.getByRole('textbox', { name: /^base$/i })).toBeDisabled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^review approve$/i })));
    expect(api.reviewPlan).toHaveBeenCalledWith('pane-c', { title: 'Child', body: '', branch: '', pr_base: '', draft: false, parent_pane: 'pane-p' });
    const bar = screen.getByRole('alertdialog');
    expect(bar.textContent).toMatch(/pull request against feat-parent, stacked on #7/i);
    await act(async () => fireEvent.click(within(bar).getByRole('button', { name: /^confirm$/i })));
    expect(api.reviewApprove).toHaveBeenCalledWith('pane-c', { title: 'Child', body: '', branch: '', pr_base: '', draft: false, parent_pane: 'pane-p', plan_token: 'pt-7' });
  });

  it('shows where the pane sits in its stack', async () => {
    await openApprove();
    const strip = screen.getByRole('region', { name: /review stack/i });
    expect(strip.textContent).toMatch(/stacked on #7 api \(feat-parent\)/i);
    expect(strip.textContent).toMatch(/stacked on this: #9 grandchild/i);
    expect(strip.textContent).toMatch(/re-targeted from feat-x to feat-parent/);
  });

  it('a failed stack read leaves a plain approve', async () => {
    api.reviewStack.mockRejectedValue(new DiffApiError('timeout', 'no review_stack reply'));
    await openApprove();
    const pick = screen.getByRole('combobox', { name: /stack on/i });
    expect(within(pick).getAllByRole('option')).toHaveLength(1);
    expect(screen.queryByRole('region', { name: /review stack/i })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: /title/i }), { target: { value: 'Plain' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^review approve$/i })));
    expect(api.reviewPlan).toHaveBeenCalledWith('pane-c', { title: 'Plain', body: '', branch: '', pr_base: '', draft: false });
  });
});
