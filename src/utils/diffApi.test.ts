import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPROVE_TIMEOUT_MS, reviewPlan, commentAdd, commentDelete, commentList, commentState, DIFF_TIMEOUT_MS, DiffApiError, diffFile, diffFiles, handleDiffMessage, onDiffEvent, reviewApprove, reviewSend } from './diffApi';

// Sprint 0.2.20 G3a panel part 1 (read-only): the renderer's side of the
// daemon's diff review API (rysh-cli g3a-diff-review-r 74ad5f6b, out/g3a-api.md,
// docs/ws-protocol.md §2.12 / §3.15). Same socket; every request carries a
// request_id, and the reply (to the asker only) echoes it. A request without
// one gets no reply at all, so the client never sends one without it.

const sendCommand = vi.fn();
vi.mock('./commands', async (orig) => ({
  ...(await orig<typeof import('./commands')>()),
  sendCommand: (...args: unknown[]) => sendCommand(...args),
}));

/** The [action, params] of the last command sent. */
const last = () => sendCommand.mock.calls[sendCommand.mock.calls.length - 1] as [string, Record<string, unknown>];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  // Answer every request still out (as timeouts) so the in-flight limit
  // starts empty for the next test.
  vi.runAllTimers();
  vi.useRealTimers();
  sendCommand.mockReset();
});

describe('diffApi requests', () => {
  it('diff_files carries a request_id and resolves on the reply that echoes it', async () => {
    const p = diffFiles('pane-1');
    const [action, params] = last();
    expect(action).toBe('diff_files');
    expect(params.pane_id).toBe('pane-1');
    expect(typeof params.request_id).toBe('string');
    expect((params.request_id as string).length).toBeGreaterThan(0);
    const data = { request_id: params.request_id, pane_id: 'pane-1', repo: 'app', token: 't1', files: [], truncated: false };
    expect(handleDiffMessage({ type: 'diff_files', data })).toBe(true);
    await expect(p).resolves.toMatchObject({ repo: 'app', token: 't1' });
  });

  it('each request gets its own request_id', () => {
    void diffFiles('pane-1').catch(() => {});
    void diffFiles('pane-1').catch(() => {});
    const [a, b] = sendCommand.mock.calls.map((c) => (c[1] as Record<string, unknown>).request_id);
    expect(a).not.toBe(b);
  });

  it('diff_file always sends the token, and the cursor when paging', () => {
    void diffFile('pane-1', 'src/a.ts', 'tok-9').catch(() => {});
    expect(last()[0]).toBe('diff_file');
    expect(last()[1]).toMatchObject({ pane_id: 'pane-1', path: 'src/a.ts', token: 'tok-9' });
    expect(last()[1]).not.toHaveProperty('cursor');
    void diffFile('pane-1', 'src/a.ts', 'tok-9', 4).catch(() => {});
    expect(last()[1]).toMatchObject({ token: 'tok-9', cursor: 4 });
  });

  it('comment_list sends the path filter only when given', () => {
    void commentList('pane-1').catch(() => {});
    expect(last()).toEqual(['comment_list', { request_id: expect.any(String), pane_id: 'pane-1' }]);
    void commentList('pane-1', 'src/a.ts').catch(() => {});
    expect(last()[1]).toMatchObject({ path: 'src/a.ts' });
  });

  it('ignores a reply for another request, or of another type', async () => {
    const p = diffFiles('pane-1');
    const id = last()[1].request_id;
    expect(handleDiffMessage({ type: 'diff_files', data: { request_id: 'someone-else' } })).toBe(false);
    expect(handleDiffMessage({ type: 'diff_file', data: { request_id: id } })).toBe(false);
    handleDiffMessage({ type: 'diff_files', data: { request_id: id, repo: 'r', token: 't', files: [] } });
    await expect(p).resolves.toMatchObject({ repo: 'r' });
  });

  it('a reply is used once: a second copy is not consumed', async () => {
    const p = diffFiles('pane-1');
    const id = last()[1].request_id;
    const data = { request_id: id, repo: 'r', token: 't', files: [] };
    expect(handleDiffMessage({ type: 'diff_files', data })).toBe(true);
    expect(handleDiffMessage({ type: 'diff_files', data })).toBe(false);
    await p;
  });

  it('an error reply rejects with the daemon code and message', async () => {
    const p = diffFile('pane-1', 'src/a.ts', 'old');
    const id = last()[1].request_id;
    handleDiffMessage({ type: 'diff_file', data: { request_id: id, pane_id: 'pane-1', path: 'src/a.ts', error: 'stale', message: 'the worktree changed' } });
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(DiffApiError);
    expect(err.code).toBe('stale');
    expect(err.message).toBe('the worktree changed');
  });

  it('no reply within the timeout rejects with code timeout, and a late reply is ignored', async () => {
    const p = diffFiles('pane-1');
    const id = last()[1].request_id;
    const caught = p.catch((e) => e);
    vi.advanceTimersByTime(DIFF_TIMEOUT_MS);
    const err = await caught;
    expect(err).toBeInstanceOf(DiffApiError);
    expect(err.code).toBe('timeout');
    expect(handleDiffMessage({ type: 'diff_files', data: { request_id: id, files: [] } })).toBe(false);
  });

  it('the timeout is 10 s', () => {
    expect(DIFF_TIMEOUT_MS).toBe(10_000);
  });
});

describe('diffApi events', () => {
  it('diff_changed and comments_changed reach listeners with the pane id', () => {
    const seen: unknown[] = [];
    const off = onDiffEvent((e) => seen.push(e));
    expect(handleDiffMessage({ type: 'diff_changed', data: { pane_id: 'pane-1' } })).toBe(true);
    expect(handleDiffMessage({ type: 'comments_changed', data: { pane_id: 'pane-2' } })).toBe(true);
    off();
    handleDiffMessage({ type: 'diff_changed', data: { pane_id: 'pane-3' } });
    expect(seen).toEqual([
      { type: 'diff_changed', paneId: 'pane-1' },
      { type: 'comments_changed', paneId: 'pane-2' },
    ]);
  });

  it('an event without a pane id is dropped', () => {
    const seen: unknown[] = [];
    const off = onDiffEvent((e) => seen.push(e));
    handleDiffMessage({ type: 'diff_changed', data: {} });
    off();
    expect(seen).toEqual([]);
  });

  it('other message types are not consumed', () => {
    expect(handleDiffMessage({ type: 'snapshot', data: {} })).toBe(false);
    expect(handleDiffMessage({ type: 'approval_request', data: { request_id: 'x' } })).toBe(false);
  });
});

// Sprint 0.2.20 G3b app half: the five web-door WRITES (rysh-cli
// g3b-review-writes d8a51500, out/g3b-api.md). Same request_id discipline.
describe('diffApi writes', () => {
  const reply = (type: string, data: Record<string, unknown>) =>
    handleDiffMessage({ type, data: { request_id: last()[1].request_id, ...data } });

  it('comment_add sends path, line, side and body (end_line only when given)', async () => {
    const p = commentAdd('pane-1', { path: 'src/a.ts', line: 4, side: 'new', body: 'why?' });
    expect(last()).toEqual(['comment_add', { request_id: expect.any(String), pane_id: 'pane-1', path: 'src/a.ts', line: 4, side: 'new', body: 'why?' }]);
    reply('comment_add', { id: 'c9', path: 'src/a.ts', line: 4, body: 'why?', state: 'open' });
    await expect(p).resolves.toMatchObject({ id: 'c9' });
    void commentAdd('pane-1', { path: 'src/a.ts', line: 4, end_line: 6, side: 'old', body: 'x' }).catch(() => {});
    expect(last()[1]).toMatchObject({ end_line: 6, side: 'old' });
  });

  it('comment_state and comment_delete name the comment', async () => {
    const s = commentState('pane-1', 'c9', 'resolved');
    expect(last()).toEqual(['comment_state', { request_id: expect.any(String), pane_id: 'pane-1', id: 'c9', state: 'resolved' }]);
    reply('comment_state', { id: 'c9', state: 'resolved' });
    await expect(s).resolves.toEqual(expect.objectContaining({ state: 'resolved' }));
    const d = commentDelete('pane-1', 'c9');
    expect(last()).toEqual(['comment_delete', { request_id: expect.any(String), pane_id: 'pane-1', id: 'c9' }]);
    reply('comment_delete', { id: 'c9', deleted: true });
    await expect(d).resolves.toMatchObject({ deleted: true });
  });

  it('review_send sends ids only when chosen', async () => {
    const p = reviewSend('pane-1');
    expect(last()).toEqual(['review_send', { request_id: expect.any(String), pane_id: 'pane-1' }]);
    reply('review_send', { sent: ['c1', 'c2'], left: [] });
    await expect(p).resolves.toEqual(expect.objectContaining({ sent: ['c1', 'c2'] }));
    void reviewSend('pane-1', ['c1']).catch(() => {});
    expect(last()[1]).toMatchObject({ ids: ['c1'] });
  });

  it('review_plan is a read that sends only the fields given', async () => {
    const p = reviewPlan('pane-1', { title: 'Fix login', branch: '', draft: true });
    expect(last()).toEqual(['review_plan', { request_id: expect.any(String), pane_id: 'pane-1', title: 'Fix login', draft: true }]);
    reply('review_plan', { plan: { repo: 'o/r', host: 'github.com', remote: 'origin', branch: 'fix', base: 'dev', head: 'h', files: 3, untracked: 1, plan_token: 'pt-1' }, dir_source: 'agent.cwd' });
    await expect(p).resolves.toMatchObject({ plan: { plan_token: 'pt-1' }, dir_source: 'agent.cwd' });
  });

  it('review_approve sends the confirmed plan_token and only the fields given, and waits up to 3 minutes, not 10 s', async () => {
    const p = reviewApprove('pane-1', { plan_token: 'pt-7', title: 'Fix login', draft: true });
    expect(last()).toEqual(['review_approve', { request_id: expect.any(String), pane_id: 'pane-1', plan_token: 'pt-7', title: 'Fix login', draft: true }]);
    const caught = p.catch((e) => e);
    vi.advanceTimersByTime(DIFF_TIMEOUT_MS + 1);
    reply('review_approve', { commit: 'abc', committed: true, remote: 'origin', branch: 'fix', base: 'dev', pr: { number: 12, html_url: 'https://github.com/o/r/pull/12' } });
    await expect(caught).resolves.toMatchObject({ pr: { number: 12 } });
    expect(APPROVE_TIMEOUT_MS).toBeGreaterThanOrEqual(180_000);
  });

  it('an approve with no answer within its timeout rejects with timeout', async () => {
    const caught = reviewApprove('pane-1', { plan_token: 'pt', title: 't' }).catch((e) => e);
    vi.advanceTimersByTime(APPROVE_TIMEOUT_MS);
    expect((await caught).code).toBe('timeout');
  });

  it('a refused write rejects with the daemon code', async () => {
    const p = commentAdd('pane-1', { path: 'x', line: 1, side: 'new', body: 'b' });
    reply('comment_add', { error: 'path_not_in_diff', message: 'not in the change list' });
    expect((await p.catch((e) => e)).code).toBe('path_not_in_diff');
  });
});

// session-persist 11-13 (g3b-review-writes 22436dd9): more than 4 of this
// client's review requests in flight answers 'busy'; the client keeps at most
// 4 in flight and sends the rest as earlier ones answer.
describe('diffApi in-flight limit', () => {
  it('sends at most 4 at a time; the 5th goes out when one answers', async () => {
    const ps = [1, 2, 3, 4, 5].map(() => diffFiles('pane-1').catch(() => {}));
    expect(sendCommand).toHaveBeenCalledTimes(4);
    const first = (sendCommand.mock.calls[0][1] as Record<string, unknown>).request_id;
    handleDiffMessage({ type: 'diff_files', data: { request_id: first, files: [] } });
    await Promise.resolve();
    expect(sendCommand).toHaveBeenCalledTimes(5);
    vi.advanceTimersByTime(DIFF_TIMEOUT_MS);
    await Promise.all(ps);
  });

  it('a timed-out request frees its place too', async () => {
    const ps = [1, 2, 3, 4, 5].map(() => diffFiles('pane-1').catch(() => {}));
    expect(sendCommand).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(DIFF_TIMEOUT_MS);
    await Promise.resolve();
    expect(sendCommand).toHaveBeenCalledTimes(5);
    vi.advanceTimersByTime(DIFF_TIMEOUT_MS);
    await Promise.all(ps);
  });
});
