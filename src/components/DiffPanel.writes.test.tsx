import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { DiffPanel } from './DiffPanel';
import type { CommentListReply, DiffEvent, DiffFileReply, DiffFilesReply } from '../utils/diffApi';

// Sprint 0.2.20 G3b app half: the review panel's WRITES (rysh-cli
// g3b-review-writes d8a51500, out/g3b-api.md): add / resolve / reopen /
// delete a comment, send the open comments into the agent, and Approve
// (commit + push + open a PR with the daemon's token). EVERY write waits for
// an explicit Confirm that says what will happen; Cancel writes nothing.

const api = vi.hoisted(() => ({
  diffFiles: vi.fn(),
  diffFile: vi.fn(),
  commentList: vi.fn(),
  commentAdd: vi.fn(),
  commentState: vi.fn(),
  commentDelete: vi.fn(),
  reviewSend: vi.fn(),
  reviewApprove: vi.fn(),
  reviewPlan: vi.fn(),
  reviewStack: vi.fn(),
  listeners: new Set<(e: DiffEvent) => void>(),
}));

vi.mock('../utils/diffApi', async (orig) => {
  const real = await orig<typeof import('../utils/diffApi')>();
  return {
    ...real,
    diffFiles: (...a: unknown[]) => api.diffFiles(...a),
    diffFile: (...a: unknown[]) => api.diffFile(...a),
    commentList: (...a: unknown[]) => api.commentList(...a),
    commentAdd: (...a: unknown[]) => api.commentAdd(...a),
    commentState: (...a: unknown[]) => api.commentState(...a),
    commentDelete: (...a: unknown[]) => api.commentDelete(...a),
    reviewSend: (...a: unknown[]) => api.reviewSend(...a),
    reviewApprove: (...a: unknown[]) => api.reviewApprove(...a),
    reviewPlan: (...a: unknown[]) => api.reviewPlan(...a),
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
const PAGE: DiffFileReply = {
  path: 'src/a.ts',
  binary: false,
  too_large: false,
  token: 'tok-1',
  hunks: [{ header: '@@ -1 +1,2 @@', old_start: 1, old_lines: 1, new_start: 1, new_lines: 2, lines: [{ k: ' ', o: 1, n: 1, t: 'keep' }, { k: '+', n: 2, t: 'added' }] }],
};
const COMMENTS: CommentListReply = {
  comments: [
    { id: 'c1', path: 'src/a.ts', side: 'new', line: 2, body: 'first', author: { kind: 'user', name: 'web' }, created_at: 1, state: 'open', anchor_sha: 'x', outdated: false },
    { id: 'c2', path: 'src/a.ts', side: 'new', line: 1, body: 'second', author: { kind: 'user', name: 'web' }, created_at: 2, state: 'open', anchor_sha: 'x', outdated: false },
    { id: 'c3', path: 'src/a.ts', side: 'new', line: 1, body: 'done one', author: { kind: 'user', name: 'web' }, created_at: 3, state: 'resolved', anchor_sha: 'x', outdated: false },
  ],
};

const PLAN = { repo: 'rysh-ai/app', host: 'github.com', remote: 'origin', branch: 'fix-login', base: 'dev', head: 'h1', files: 2, untracked: 1, plan_token: 'pt-1' };
const WRITES = ['commentAdd', 'commentState', 'commentDelete', 'reviewSend', 'reviewApprove'] as const;
const noWrites = () => WRITES.forEach((w) => expect(api[w]).not.toHaveBeenCalled());

beforeEach(() => {
  api.diffFiles.mockResolvedValue(FILES);
  api.diffFile.mockResolvedValue(PAGE);
  api.commentList.mockResolvedValue(COMMENTS);
  api.commentAdd.mockResolvedValue({ ...COMMENTS.comments[0], id: 'c9' });
  api.commentState.mockResolvedValue({ id: 'c1', state: 'resolved' });
  api.commentDelete.mockResolvedValue({ id: 'c1', deleted: true });
  api.reviewSend.mockResolvedValue({ sent: ['c1', 'c2'], left: [] });
  api.reviewPlan.mockResolvedValue({ plan: PLAN, dir_source: 'agent.cwd' });
  api.reviewStack.mockResolvedValue({ candidates: [], children: [] });
  api.reviewApprove.mockResolvedValue({ commit: 'abc1234def', committed: true, remote: 'origin', branch: 'fix-login', base: 'dev', pr: { number: 12, html_url: 'https://github.com/o/r/pull/12' } });
});
afterEach(() => {
  Object.values(api).forEach((v) => (typeof v === 'function' && 'mockReset' in v ? (v as ReturnType<typeof vi.fn>).mockReset() : undefined));
  api.listeners.clear();
});

async function openFile() {
  render(<DiffPanel paneId="pane-1" />);
  fireEvent.click(await screen.findByText('src/a.ts'));
  await screen.findByText('added');
  await screen.findByText('first');
}

const confirmBar = () => screen.getByRole('alertdialog');

describe('DiffPanel writes', () => {
  it('adding a comment on a line waits for Confirm, then sends path, line, side and body', async () => {
    await openFile();
    fireEvent.click(screen.getByRole('button', { name: 'Comment on new line 2' }));
    fireEvent.change(screen.getByRole('textbox', { name: /comment/i }), { target: { value: 'why this?' } });
    fireEvent.click(screen.getByRole('button', { name: /^add comment$/i }));
    noWrites();
    expect(within(confirmBar()).getByText(/add this comment to src\/a\.ts:2/i)).toBeInTheDocument();
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(api.commentAdd).toHaveBeenCalledWith('pane-1', { path: 'src/a.ts', line: 2, side: 'new', body: 'why this?' });
  });

  it('Cancel writes nothing', async () => {
    await openFile();
    fireEvent.click(screen.getAllByRole('button', { name: /^resolve$/i })[0]);
    fireEvent.click(within(confirmBar()).getByRole('button', { name: /^cancel$/i }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    noWrites();
  });

  it('resolve, reopen and delete each confirm first', async () => {
    await openFile();
    fireEvent.click(screen.getAllByRole('button', { name: /^resolve$/i })[0]);
    noWrites();
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(api.commentState).toHaveBeenCalledWith('pane-1', 'c1', 'resolved');

    fireEvent.click(screen.getByRole('button', { name: /^reopen$/i }));
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(api.commentState).toHaveBeenLastCalledWith('pane-1', 'c3', 'open');

    fireEvent.click(screen.getAllByRole('button', { name: /^delete$/i })[0]);
    expect(within(confirmBar()).getByText(/delete this comment/i)).toBeInTheDocument();
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(api.commentDelete).toHaveBeenCalledWith('pane-1', 'c1');
  });

  it('send names how many open comments go into the agent, then reports the result', async () => {
    await openFile();
    fireEvent.click(screen.getByRole('button', { name: /send 2 open comments to the agent/i }));
    noWrites();
    expect(within(confirmBar()).getByText(/into the agent in this pane/i)).toBeInTheDocument();
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(api.reviewSend).toHaveBeenCalledWith('pane-1');
    expect(await screen.findByText(/sent 2 comments/i)).toBeInTheDocument();
  });

  it('send reports comments left over the size cap', async () => {
    api.reviewSend.mockResolvedValueOnce({ sent: ['c1'], left: ['c2'] });
    await openFile();
    fireEvent.click(screen.getByRole('button', { name: /send 2 open comments/i }));
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(await screen.findByText(/1 left open \(over the size limit\)/i)).toBeInTheDocument();
  });

  it('no Send button when nothing is open', async () => {
    api.commentList.mockResolvedValue({ comments: [COMMENTS.comments[2]] });
    render(<DiffPanel paneId="pane-1" />);
    await screen.findByText('done one');
    expect(screen.queryByRole('button', { name: /send .* to the agent/i })).not.toBeInTheDocument();
  });

  it('Approve needs a title, says it commits, pushes and opens a PR, then shows the PR', async () => {
    await openFile();
    fireEvent.click(screen.getByRole('button', { name: /^approve/i }));
    const review = screen.getByRole('button', { name: /^review approve$/i });
    expect(review).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: /title/i }), { target: { value: 'Fix login' } });
    fireEvent.change(screen.getByRole('textbox', { name: /branch/i }), { target: { value: 'fix-login' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /draft/i }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^review approve$/i })));
    // the plan is a read; nothing is written before Confirm
    expect(api.reviewPlan).toHaveBeenCalledWith('pane-1', { title: 'Fix login', body: '', branch: 'fix-login', pr_base: '', draft: true });
    noWrites();
    const bar = confirmBar();
    // the confirm is the daemon's plan (G3b second read): repo + directory source,
    // every changed file incl. untracked, push target, PR base, credentials split
    expect(bar.textContent).toMatch(/commit this worktree \(rysh-ai\/app, directory from agent\.cwd\)/i);
    expect(bar.textContent).toMatch(/2 changed files, including 1 untracked/i);
    expect(bar.textContent).toMatch(/push fix-login to origin \(github\.com\)/i);
    expect(bar.textContent).toMatch(/open a draft pull request against dev\b/i);
    expect(bar.textContent).toMatch(/push uses this machine's git credentials/i);
    expect(bar.textContent).toMatch(/pull request uses the daemon's github token/i);
    await act(async () => fireEvent.click(within(bar).getByRole('button', { name: /^confirm$/i })));
    expect(api.reviewApprove).toHaveBeenCalledWith('pane-1', { plan_token: 'pt-1', title: 'Fix login', body: '', branch: 'fix-login', pr_base: '', draft: true });
    const link = await screen.findByRole('link', { name: /pull request #12/i });
    expect(link.getAttribute('href')).toBe('https://github.com/o/r/pull/12');
  });

  it('a refused write is shown with its reason and the confirm bar closes', async () => {
    api.commentDelete.mockRejectedValueOnce(new DiffApiError('error', 'comment not found'));
    await openFile();
    fireEvent.click(screen.getAllByRole('button', { name: /^delete$/i })[0]);
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(await screen.findByText(/comment not found/i)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  // security-lead G3B-1 (ledger 375; rysh-cli 432aaf92, ws-protocol §3.15): with control mode off the daemon
  // answers every review write with error "read_only" and changes nothing.
  it('a read-only daemon refusal shows the daemon message', async () => {
    api.commentDelete.mockRejectedValueOnce(new DiffApiError('read_only', 'this viewer is read-only: control mode is off'));
    await openFile();
    fireEvent.click(screen.getAllByRole('button', { name: /^delete$/i })[0]);
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(await screen.findByText(/control mode is off/i)).toBeInTheDocument();
  });

  it('a read-only refusal without a message is explained, never shown as the bare code', async () => {
    api.commentDelete.mockRejectedValueOnce(new DiffApiError('read_only', 'read_only'));
    await openFile();
    fireEvent.click(screen.getAllByRole('button', { name: /^delete$/i })[0]);
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(await screen.findByText(/read-only/i)).toBeInTheDocument();
    expect(screen.queryByText(/^read_only$/)).not.toBeInTheDocument();
  });

  it('a PR link that is not https is shown as text, never as a link', async () => {
    api.reviewApprove.mockResolvedValueOnce({ commit: 'a', committed: true, remote: 'o', branch: 'b', base: 'd', pr: { number: 3, html_url: 'javascript:alert(1)' } });
    await openFile();
    fireEvent.click(screen.getByRole('button', { name: /^approve/i }));
    fireEvent.change(screen.getByRole('textbox', { name: /title/i }), { target: { value: 't' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^review approve$/i })));
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(await screen.findByText(/pull request #3/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /pull request #3/i })).not.toBeInTheDocument();
  });
});

// session-persist 11-13: review_approve answers once, at the end. If the panel
// stops waiting (200 s), the daemon keeps going: never retry (a retry is
// refused while running, and would hit "pull request already exists" after).
// The pane's live meta carries review.approve.state (running|done|failed),
// review.approve.detail and review.pr_url; the panel reads them instead.
import { useStore } from '../store';
import type { WorkspaceSnapshot } from '../types';

function seedMeta(meta: Record<string, string>) {
  const snapshot = {
    tabs: [{ id: 't', title: 't', active_pane_id: 'pane-1', lanes: [{ id: 'l', flex: 1, active_pane_id: 'pane-1', pane_groups: [{ id: 'g', active_pane_id: 'pane-1', panes: [{ id: 'pane-1', title: 'claude', meta }] }] }] }],
    active_tab_id: 't',
    active_pane_id: 'pane-1',
  } as unknown as WorkspaceSnapshot;
  act(() => useStore.setState({ snapshot }));
}

describe('DiffPanel approve status from the pane meta', () => {
  afterEach(() => act(() => useStore.setState({ snapshot: null })));

  async function approveOnce() {
    fireEvent.click(screen.getByRole('button', { name: /^approve/i }));
    fireEvent.change(screen.getByRole('textbox', { name: /title/i }), { target: { value: 'Fix' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^review approve$/i })));
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
  }

  it('a client timeout is not a failure and is never retried: the meta tells the outcome', async () => {
    api.reviewApprove.mockRejectedValueOnce(new DiffApiError('timeout', 'no review_approve reply within 200 s'));
    seedMeta({});
    await openFile();
    await approveOnce();
    expect(await screen.findByText(/still working on it/i)).toBeInTheDocument();
    expect(api.reviewApprove).toHaveBeenCalledTimes(1);
    seedMeta({ 'review.approve.state': 'done', 'review.approve.detail': 'PR #7', 'review.pr_url': 'https://github.com/o/r/pull/7' });
    const link = await screen.findByRole('link', { name: /pull request/i });
    expect(link.getAttribute('href')).toBe('https://github.com/o/r/pull/7');
    expect(api.reviewApprove).toHaveBeenCalledTimes(1);
  });


  it('a failed approve in the meta shows its detail', async () => {
    seedMeta({ 'review.approve.state': 'failed', 'review.approve.detail': 'push rejected: non-fast-forward' });
    await openFile();
    expect(screen.getByText(/push rejected: non-fast-forward/i)).toBeInTheDocument();
  });
});

describe('DiffPanel approve is bound to the reviewed diff', () => {
  it('a stale approve says nothing was committed and offers Refresh', async () => {
    api.reviewApprove.mockRejectedValueOnce(new DiffApiError('stale', 'the worktree changed'));
    await openFile();
    fireEvent.click(screen.getByRole('button', { name: /^approve/i }));
    fireEvent.change(screen.getByRole('textbox', { name: /title/i }), { target: { value: 't' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^review approve$/i })));
    await act(async () => fireEvent.click(within(confirmBar()).getByRole('button', { name: /^confirm$/i })));
    expect(await screen.findByText(/nothing was committed/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /refresh/i })).toBeInTheDocument();
  });

  it('comments show how they were made (via)', async () => {
    api.commentList.mockResolvedValue({ comments: [{ ...COMMENTS.comments[0], via: '##review from pane p9' }] });
    render(<DiffPanel paneId="pane-1" />);
    expect(await screen.findByText(/via ##review from pane p9/)).toBeInTheDocument();
  });
});

// channels' G3b second read (4) and (5).
describe('DiffPanel approve: what the confirm shows, and agent-settable meta', () => {
  async function openApprove() {
    await openFile();
    fireEvent.click(screen.getByRole('button', { name: /^approve/i }));
    fireEvent.change(screen.getByRole('textbox', { name: /title/i }), { target: { value: 't' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^review approve$/i })));
    return confirmBar();
  }

  it('a plan the daemon refuses shows its reason and asks nothing', async () => {
    api.reviewPlan.mockRejectedValueOnce(new DiffApiError('error', 'the repository sets push config: remote.origin.pushurl'));
    await openApprove().catch(() => undefined);
    expect(await screen.findByText(/remote\.origin\.pushurl/)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    noWrites();
  });

  it('a stale plan at approve says nothing was committed', async () => {
    api.reviewApprove.mockRejectedValueOnce(new DiffApiError('stale', 'changed'));
    const bar = await openApprove();
    await act(async () => fireEvent.click(within(bar).getByRole('button', { name: /^confirm$/i })));
    expect(await screen.findByText(/nothing was committed/i)).toBeInTheDocument();
  });

  it('a PR link from the pane meta is a link only on the GitHub host', async () => {
    seedMeta({ 'review.approve.state': 'done', 'review.approve.detail': 'PR #7', 'review.pr_url': 'https://evil.example/o/r/pull/7' });
    await openFile();
    expect(screen.queryByRole('link', { name: /pull request/i })).not.toBeInTheDocument();
    expect(screen.getByText(/https:\/\/evil\.example\/o\/r\/pull\/7/)).toBeInTheDocument();
    seedMeta({ 'review.approve.state': 'done', 'review.approve.detail': 'PR #7', 'review.pr_url': 'https://github.com/o/r/pull/7' });
    expect(await screen.findByRole('link', { name: /pull request/i })).toBeInTheDocument();
  });

  it('a "running" in the meta never locks Approve: the daemon refuses a second run itself', async () => {
    seedMeta({ 'review.approve.state': 'running' });
    await openFile();
    expect(screen.getByText(/approve is running/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^approve/i })).not.toBeDisabled();
  });
});
