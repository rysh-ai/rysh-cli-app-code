import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MergeSection } from './MergeSection';
import type { DiffEvent, MergePlanReply, MergeRecord, PRStatusReply, ReviewComment } from '../utils/diffApi';

// Sprint 0.2.21 SC-C2 panel (out/e12-sc-c2-panel-needs.md; daemon rysh-cli founder-tools-sc-c2, docs/ws-protocol.md
// §2.12 / §3.15): the PR and its checks, conflict help, merge-blocking todos, the policy-gated merge (plan ->
// checklist -> Confirm -> merge_approve) and the merge history. Every write waits for an explicit Confirm;
// Cancel writes nothing. The gate is the daemon's: the panel never enables Merge on a closed gate, never reads a
// missing check as a pass, and shows a policy change since the last merge before Confirm (security-lead G3-4).

const api = vi.hoisted(() => ({
  prStatus: vi.fn(),
  prConflicts: vi.fn(),
  conflictSend: vi.fn(),
  ciSend: vi.fn(),
  mergePlan: vi.fn(),
  mergeApprove: vi.fn(),
  mergeRecords: vi.fn(),
  commentList: vi.fn(),
  commentAdd: vi.fn(),
  listeners: new Set<(e: DiffEvent) => void>(),
}));

vi.mock('../utils/diffApi', async (orig) => {
  const real = await orig<typeof import('../utils/diffApi')>();
  const wrap = (k: keyof typeof api) => (...a: unknown[]) => (api[k] as ReturnType<typeof vi.fn>)(...a);
  return {
    ...real,
    prStatus: wrap('prStatus'),
    prConflicts: wrap('prConflicts'),
    conflictSend: wrap('conflictSend'),
    ciSend: wrap('ciSend'),
    mergePlan: wrap('mergePlan'),
    mergeApprove: wrap('mergeApprove'),
    mergeRecords: wrap('mergeRecords'),
    commentList: wrap('commentList'),
    commentAdd: wrap('commentAdd'),
    onDiffEvent: (l: (e: DiffEvent) => void) => {
      api.listeners.add(l);
      return () => api.listeners.delete(l);
    },
  };
});

import { DiffApiError } from '../utils/diffApi';

const STATUS: PRStatusReply = {
  pr: { number: 12, html_url: 'https://github.com/o/r/pull/12', state: 'open', draft: false, base: 'dev', head_sha: 'abcdef1234', mergeable: 'clean', behind_by: 2 },
  checks: [
    { name: 'build', state: 'success', html_url: 'https://github.com/o/r/runs/1' },
    { name: 'lint', state: 'failure' },
    { name: 'e2e', state: 'running' },
  ],
  checks_summary: { total: 3, pass: 1, fail: 1, pending: 1 },
  fetched_at: 1,
};
const OK_PLAN: MergePlanReply = {
  plan_token: 'mt-1',
  pr: { number: 12, head_sha: 'abcdef1234' },
  method: 'merge',
  gate: { ok: true, reasons: [] },
  policy: { source: 'org+project', hash: 'h1', rules: { deny: false, methods: ['merge', 'squash'], require_checks: [], allow_no_checks: false, require_up_to_date: true }, last_merge_hash: 'h1', changed_since_last_merge: false },
};
const CLOSED_PLAN: MergePlanReply = {
  ...OK_PLAN,
  gate: { ok: false, reasons: [{ code: 'checks_failing', text: 'lint failed' }, { code: 'todos_open', text: '1 open todo' }] },
};
const todo = (id: string, state: ReviewComment['state'], more: Partial<ReviewComment> = {}): ReviewComment => ({
  id, path: '', side: 'new', line: 0, body: `todo ${id}`, author: { kind: 'user', name: 'web' }, created_at: 1, state, anchor_sha: 'x', outdated: false, blocking: true, ...more,
});
const RECORD: MergeRecord = {
  id: 'r1', repo: 'app', pr: 12, head_sha: 'abcdef1234', method: 'merge', at: Date.UTC(2026, 10, 19, 12, 0), by: { door: 'app', pane: '', name: 'owner' },
  gate: { ok: true, reasons: [] }, checks_summary: { total: 3, pass: 3, fail: 0, pending: 0 }, todos_open: 0, policy: { source: 'org', hash: 'h1' }, result: 'merged', merge_sha: '9988776655',
};
const WRITES = ['conflictSend', 'ciSend', 'mergeApprove', 'commentAdd'] as const;
const noWrites = () => WRITES.forEach((w) => expect(api[w]).not.toHaveBeenCalled());

beforeEach(() => {
  api.prStatus.mockResolvedValue(STATUS);
  api.prConflicts.mockResolvedValue({ base_sha: 'b1', base_fresh: true, files: [] });
  api.conflictSend.mockResolvedValue({ sent: true, files: 2 });
  api.ciSend.mockResolvedValue({ sent: true, check: 'lint', tries: 1, max_tries: 3 });
  api.mergePlan.mockResolvedValue(OK_PLAN);
  api.mergeApprove.mockResolvedValue({ merged: true, merge_sha: '1234567890', record_id: 'r2' });
  api.mergeRecords.mockResolvedValue({ repo: 'app', records: [] });
  api.commentList.mockResolvedValue({ comments: [] });
  api.commentAdd.mockResolvedValue(todo('t9', 'open'));
});
afterEach(() => {
  Object.values(api).forEach((v) => (typeof v === 'function' && 'mockReset' in v ? (v as ReturnType<typeof vi.fn>).mockReset() : undefined));
  api.listeners.clear();
});

const emit = (e: DiffEvent) => act(() => api.listeners.forEach((l) => l(e)));
const confirmBox = () => screen.getByRole('alertdialog', { name: 'Confirm' });

describe('PR and checks', () => {
  it('shows the PR, its mergeability, how far behind, and each check with the summary', async () => {
    render(<MergeSection paneId="p1" />);
    expect(await screen.findByText(/#12/)).toBeTruthy();
    expect(api.prStatus).toHaveBeenCalledWith('p1');
    expect(screen.getByText(/open · mergeable: clean · 2 behind dev/)).toBeTruthy();
    expect(screen.getByText('1 of 3 checks passed, 1 failed, 1 pending')).toBeTruthy();
    expect(screen.getByText('build').closest('li')?.textContent).toContain('success');
    expect(screen.getByText('lint').closest('li')?.textContent).toContain('failure');
    expect((screen.getByRole('link', { name: /#12/ }) as HTMLAnchorElement).href).toBe('https://github.com/o/r/pull/12');
  });

  it('a link that is not https is shown as text, never a link', async () => {
    api.prStatus.mockResolvedValue({ ...STATUS, pr: { ...STATUS.pr!, html_url: 'javascript:alert(1)' } });
    render(<MergeSection paneId="p1" />);
    expect(await screen.findByText(/#12/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /#12/ })).toBeNull();
  });

  it('no PR yet says Approve opens one', async () => {
    api.prStatus.mockResolvedValue({ pr: null, checks: [], checks_summary: { total: 0, pass: 0, fail: 0, pending: 0 }, fetched_at: 1 });
    render(<MergeSection paneId="p1" />);
    expect(await screen.findByText(/No pull request yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Plan merge' })).toBeNull();
  });

  it('checks that could not be read are never shown as passing', async () => {
    api.prStatus.mockResolvedValue({ ...STATUS, checks: [], checks_summary: { total: 0, pass: 0, fail: 0, pending: 0 }, checks_error: 'github 502' });
    render(<MergeSection paneId="p1" />);
    expect(await screen.findByText('The checks could not be read (github 502): not a pass.')).toBeTruthy();
    expect(screen.queryByText(/checks passed/)).toBeNull();
  });

  it('no_token and github_error are said in words', async () => {
    api.prStatus.mockRejectedValueOnce(new DiffApiError('no_token', 'no_token'));
    const { unmount } = render(<MergeSection paneId="p1" />);
    expect(await screen.findByText(/No GitHub token is set in the daemon's environment/)).toBeTruthy();
    unmount();
    api.prStatus.mockRejectedValueOnce(new DiffApiError('github_error', 'GitHub 403: rate limit'));
    render(<MergeSection paneId="p1" />);
    expect(await screen.findByText(/GitHub 403: rate limit/)).toBeTruthy();
  });

  it('pr_changed for this pane reads the PR again; another pane is ignored', async () => {
    render(<MergeSection paneId="p1" />);
    await screen.findByText(/#12/);
    expect(api.prStatus).toHaveBeenCalledTimes(1);
    emit({ type: 'pr_changed', paneId: 'p2' });
    expect(api.prStatus).toHaveBeenCalledTimes(1);
    emit({ type: 'pr_changed', paneId: 'p1' });
    await waitFor(() => expect(api.prStatus).toHaveBeenCalledTimes(2));
  });
});

describe('conflicts', () => {
  it('lists the conflicting files and asks the agent to fix them only after Confirm', async () => {
    api.prConflicts.mockResolvedValue({ base_sha: 'b1', base_fresh: true, files: [{ path: 'a.go', kind: 'content' }, { path: 'b.go', kind: 'delete' }] });
    render(<MergeSection paneId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check conflicts' }));
    expect(await screen.findByText('a.go')).toBeTruthy();
    expect(screen.getByText('b.go').closest('li')?.textContent).toContain('delete');
    fireEvent.click(screen.getByRole('button', { name: 'Ask the agent to fix' }));
    expect(confirmBox().textContent).toMatch(/2 conflicting files/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    noWrites();
    fireEvent.click(screen.getByRole('button', { name: 'Ask the agent to fix' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.conflictSend).toHaveBeenCalledWith('p1'));
    expect(await screen.findByText(/Sent the agent a note naming 2 files/)).toBeTruthy();
  });

  it('no conflicts, and a base that may be old is said', async () => {
    api.prConflicts.mockResolvedValue({ base_sha: 'b1', base_fresh: false, files: [] });
    render(<MergeSection paneId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check conflicts' }));
    expect(await screen.findByText('No conflicts with the base.')).toBeTruthy();
    expect(screen.getByText(/the local base is not GitHub's; fetch it/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ask the agent to fix' })).toBeNull();
  });
});

describe('merge-blocking todos', () => {
  it('lists the open and sent todos (they block the merge); resolved ones and plain comments are not listed', async () => {
    api.commentList.mockResolvedValue({
      comments: [todo('t1', 'open'), todo('t2', 'sent', { path: 'a.ts', line: 4 }), todo('t3', 'resolved'), { ...todo('c1', 'open'), blocking: false, body: 'plain' }],
    });
    render(<MergeSection paneId="p1" />);
    expect(await screen.findByText('todo t1')).toBeTruthy();
    expect(screen.getByText('todo t2')).toBeTruthy();
    expect(screen.queryByText('todo t3')).toBeNull();
    expect(screen.queryByText('plain')).toBeNull();
    expect(screen.getByText('2 todos block the merge')).toBeTruthy();
  });

  it('adds a whole-change todo only after Confirm', async () => {
    render(<MergeSection paneId="p1" />);
    await screen.findByText(/#12/);
    fireEvent.change(screen.getByLabelText('New todo'), { target: { value: 'update the docs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add todo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    noWrites();
    fireEvent.click(screen.getByRole('button', { name: 'Add todo' }));
    expect(confirmBox().textContent).toMatch(/blocks the merge until it is resolved/);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.commentAdd).toHaveBeenCalledWith('p1', { body: 'update the docs', blocking: true }));
  });

  it('comments_changed for this pane reads the todos again', async () => {
    render(<MergeSection paneId="p1" />);
    await waitFor(() => expect(api.commentList).toHaveBeenCalledTimes(1));
    emit({ type: 'comments_changed', paneId: 'p1' });
    await waitFor(() => expect(api.commentList).toHaveBeenCalledTimes(2));
  });
});

describe('policy-gated merge', () => {
  it('plans with the chosen method, shows the policy, and merges exactly that plan on Confirm', async () => {
    render(<MergeSection paneId="p1" />);
    await screen.findByText(/#12/);
    fireEvent.change(screen.getByLabelText('Merge method'), { target: { value: 'squash' } });
    fireEvent.click(screen.getByRole('button', { name: 'Plan merge' }));
    await waitFor(() => expect(api.mergePlan).toHaveBeenCalledWith('p1', 'squash'));
    expect(await screen.findByText(/The gate is open/)).toBeTruthy();
    expect(screen.getByText(/Policy: org\+project/)).toBeTruthy();
    noWrites();
    const merge = screen.getByRole('button', { name: 'Confirm merge' }) as HTMLButtonElement;
    expect(merge.disabled).toBe(false);
    expect(screen.getByText(/Merge pull request #12 at abcdef1 by merge/)).toBeTruthy();
    fireEvent.click(merge);
    await waitFor(() => expect(api.mergeApprove).toHaveBeenCalledWith('p1', 'mt-1', 'merge'));
    expect(await screen.findByText(/Merged #12 as 1234567; record r2/)).toBeTruthy();
  });

  it('a closed gate lists every reason and Merge stays disabled', async () => {
    api.mergePlan.mockResolvedValue(CLOSED_PLAN);
    render(<MergeSection paneId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plan merge' }));
    expect(await screen.findByText('lint failed')).toBeTruthy();
    expect(screen.getByText('1 open todo')).toBeTruthy();
    expect(screen.getByText(/The gate is closed/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Confirm merge' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm merge' }));
    noWrites();
  });

  it('a policy changed since the last merge is shown before Confirm', async () => {
    api.mergePlan.mockResolvedValue({ ...OK_PLAN, policy: { ...OK_PLAN.policy, hash: 'h2', changed_since_last_merge: true } });
    render(<MergeSection paneId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plan merge' }));
    expect(await screen.findByText(/The merge policy changed since the last merge/)).toBeTruthy();
  });

  it('Cancel drops the plan and merges nothing', async () => {
    render(<MergeSection paneId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plan merge' }));
    await screen.findByRole('button', { name: 'Confirm merge' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel merge' }));
    expect(screen.queryByRole('button', { name: 'Confirm merge' })).toBeNull();
    noWrites();
  });

  it.each([
    ['owner_door_only', 'a merge is approved only from the rysh app on this machine', /only from the rysh app on this machine/],
    ['read_only', 'read_only', /read-only/],
    ['stale', 'stale', /changed since the plan; nothing was merged/],
    ['gate_closed', 'the gate is closed: checks_failing', /the gate is closed: checks_failing/],
  ])('a refused merge (%s) is said in words', async (code, message, shown) => {
    api.mergeApprove.mockRejectedValue(new DiffApiError(code, message));
    render(<MergeSection paneId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plan merge' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm merge' }));
    expect(await screen.findByText(shown)).toBeTruthy();
  });

  it('a merge whose record failed says so', async () => {
    api.mergeApprove.mockResolvedValue({ merged: true, merge_sha: '1234567890', record_id: '', record_error: 'kv down' });
    render(<MergeSection paneId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plan merge' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm merge' }));
    expect(await screen.findByText(/its record was not written \(kv down\)/)).toBeTruthy();
  });
});

describe('merge history', () => {
  it('shows each record newest first with its result, who and the gate', async () => {
    api.mergeRecords.mockResolvedValue({
      repo: 'app',
      records: [RECORD, { ...RECORD, id: 'r0', result: 'refused', merge_sha: undefined, gate: { ok: false, reasons: [{ code: 'draft', text: 'the PR is a draft' }] } }],
    });
    render(<MergeSection paneId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Merge history' }));
    const rows = await screen.findAllByTestId('merge-record');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toMatch(/merged · #12 · merge · by owner via app · 9988776/);
    expect(rows[1].textContent).toMatch(/refused · #12/);
    expect(rows[1].textContent).toContain('draft');
  });
});

// CI-LOOP (sprint 0.2.26, out/rysh-sprint-0.2.26-impl.md "CI-LOOP" step 4): a failed check run offers
// "Send to agent", which sends the tail of its job log (daemon ci_send, framed as untrusted notes) only after
// Confirm. The daemon caps tries per pane (merge.ci_max_tries, default 3); at the cap the button is disabled and
// says why. A legacy status has no check-run id, so no log and no button. Auto-send is the daemon's (policy
// merge.ci_autofix, off by default); the panel only says when it is on.
const CI_STATUS: PRStatusReply = {
  ...STATUS,
  checks: [
    { name: 'build', state: 'success', id: 101 },
    { name: 'lint', state: 'failure', id: 102 },
    { name: 'e2e', state: 'running', id: 103 },
    { name: 'legacy-ci', state: 'failure' },
  ],
  checks_summary: { total: 4, pass: 1, fail: 2, pending: 1 },
  ci_fix: { tries: 0, max_tries: 3, auto: false },
};
const sendIn = (name: string) => {
  const li = screen.getByText(name).closest('li') as HTMLElement;
  return Array.from(li.querySelectorAll('button')).find((b) => b.textContent === 'Send to agent') ?? null;
};

describe('CI fix: send a failed check to the agent', () => {
  it('red check offers Send to agent; it sends that check only after Confirm, and Cancel sends nothing', async () => {
    api.prStatus.mockResolvedValue(CI_STATUS);
    render(<MergeSection paneId="p1" />);
    await screen.findByText('lint');
    expect(sendIn('build')).toBeNull();
    expect(sendIn('e2e')).toBeNull();
    expect(screen.getByText('0 of 3 tries used')).toBeTruthy();
    fireEvent.click(sendIn('lint')!);
    expect(confirmBox().textContent).toMatch(/lint/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    noWrites();
    fireEvent.click(sendIn('lint')!);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.ciSend).toHaveBeenCalledWith('p1', 102));
    expect(api.ciSend).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Sent the agent the log of lint \(try 1 of 3\)/)).toBeTruthy();
    expect(screen.getByText('1 of 3 tries used')).toBeTruthy();
  });

  it('red check offers Send to agent, disabled at max tries', async () => {
    api.prStatus.mockResolvedValue({ ...CI_STATUS, ci_fix: { tries: 3, max_tries: 3, auto: false } });
    render(<MergeSection paneId="p1" />);
    await screen.findByText('lint');
    const b = sendIn('lint')!;
    expect(b.disabled).toBe(true);
    expect(screen.getByText('3 of 3 tries used: fix it by hand or raise merge.ci_max_tries')).toBeTruthy();
    fireEvent.click(b);
    expect(screen.queryByRole('alertdialog', { name: 'Confirm' })).toBeNull();
    noWrites();
  });

  it('a legacy status (no check-run id) has no log, so no button', async () => {
    api.prStatus.mockResolvedValue(CI_STATUS);
    render(<MergeSection paneId="p1" />);
    await screen.findByText('legacy-ci');
    expect(sendIn('legacy-ci')).toBeNull();
  });

  it('a daemon without ci_send (no ci_fix in pr_status) shows no button', async () => {
    api.prStatus.mockResolvedValue({ ...CI_STATUS, ci_fix: undefined });
    render(<MergeSection paneId="p1" />);
    await screen.findByText('lint');
    expect(sendIn('lint')).toBeNull();
    expect(screen.queryByText(/tries used/)).toBeNull();
  });

  it('the daemon refusing at the cap is said in words and disables the button', async () => {
    api.prStatus.mockResolvedValue({ ...CI_STATUS, ci_fix: { tries: 2, max_tries: 3, auto: false } });
    api.ciSend.mockRejectedValueOnce(new DiffApiError('max_tries', 'max_tries'));
    render(<MergeSection paneId="p1" />);
    await screen.findByText('lint');
    fireEvent.click(sendIn('lint')!);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('This pane reached its CI fix tries; nothing was sent.')).toBeTruthy();
    expect(sendIn('lint')!.disabled).toBe(true);
  });

  it('a check that is no longer a failed run on the head (no_check) is said and the PR is read again', async () => {
    api.prStatus.mockResolvedValue(CI_STATUS);
    api.ciSend.mockRejectedValueOnce(new DiffApiError('no_check', 'no_check'));
    render(<MergeSection paneId="p1" />);
    await screen.findByText('lint');
    expect(api.prStatus).toHaveBeenCalledTimes(1);
    fireEvent.click(sendIn('lint')!);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(/no longer a failed check run on the pull request head; nothing was sent/)).toBeTruthy();
    await waitFor(() => expect(api.prStatus).toHaveBeenCalledTimes(2));
  });

  it('auto-send under policy is said, never switched on from here', async () => {
    api.prStatus.mockResolvedValue({ ...CI_STATUS, ci_fix: { tries: 1, max_tries: 3, auto: true } });
    render(<MergeSection paneId="p1" />);
    await screen.findByText('lint');
    expect(screen.getByText(/Auto-send is on \(policy merge\.ci_autofix\)/)).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});
