import { afterEach, describe, expect, it, vi } from 'vitest';
import { commentAdd, conflictSend, handleDiffMessage, mergeApprove, mergePlan, mergeRecords, onDiffEvent, prConflicts, prStatus } from './diffApi';

// Sprint 0.2.21 SC-C2 panel, the API half. The daemon half is rysh-cli founder-tools-sc-c2
// (docs/ws-protocol.md §2.12 / §3.15, out/surpass-c2-design.md): pr_status, pr_conflicts, conflict_send,
// merge_plan, merge_approve, merge_records, each with request_id + pane_id and a reply to the asker only;
// pr_changed {pane_id} to every client; comment_add takes `blocking` (a todo; path and line optional).

const sendCommand = vi.fn();
vi.mock('./commands', async (orig) => ({
  ...(await orig<typeof import('./commands')>()),
  sendCommand: (...args: unknown[]) => sendCommand(...args),
}));

const last = () => sendCommand.mock.calls[sendCommand.mock.calls.length - 1] as [string, Record<string, unknown>];
const answer = (type: string, data: Record<string, unknown>) => handleDiffMessage({ type, data: { request_id: last()[1].request_id, pane_id: 'p1', ...data } });

afterEach(() => sendCommand.mockReset());

describe('SC-C2 requests', () => {
  it('pr_status sends request_id + pane_id and resolves with the PR and checks', async () => {
    const p = prStatus('p1');
    expect(last()[0]).toBe('pr_status');
    expect(last()[1]).toMatchObject({ pane_id: 'p1' });
    expect(typeof last()[1].request_id).toBe('string');
    expect(answer('pr_status', { pr: null, checks: [], checks_summary: { total: 0, pass: 0, fail: 0, pending: 0 }, fetched_at: 5 })).toBe(true);
    await expect(p).resolves.toMatchObject({ pr: null, fetched_at: 5 });
  });

  it('pr_conflicts and conflict_send', async () => {
    const c = prConflicts('p1');
    expect(last()[0]).toBe('pr_conflicts');
    answer('pr_conflicts', { base_sha: 'b', base_fresh: true, files: [{ path: 'a.go', kind: 'content' }] });
    await expect(c).resolves.toMatchObject({ files: [{ path: 'a.go', kind: 'content' }] });
    const s = conflictSend('p1');
    expect(last()[0]).toBe('conflict_send');
    answer('conflict_send', { sent: true, files: 1 });
    await expect(s).resolves.toEqual(expect.objectContaining({ sent: true, files: 1 }));
  });

  it('merge_plan sends the method (default merge)', async () => {
    const p = mergePlan('p1');
    expect(last()).toEqual(['merge_plan', expect.objectContaining({ pane_id: 'p1', method: 'merge' })]);
    answer('merge_plan', { plan_token: 'mt', method: 'merge', pr: { number: 3, head_sha: 'h' }, gate: { ok: true, reasons: [] } });
    await expect(p).resolves.toMatchObject({ plan_token: 'mt' });
    void mergePlan('p1', 'squash');
    expect(last()[1]).toMatchObject({ method: 'squash' });
  });

  it('merge_approve sends exactly the plan token and method; owner_door_only rejects with its code', async () => {
    const p = mergeApprove('p1', 'mt', 'rebase');
    expect(last()).toEqual(['merge_approve', expect.objectContaining({ pane_id: 'p1', plan_token: 'mt', method: 'rebase' })]);
    answer('merge_approve', { error: 'owner_door_only', message: 'a merge is approved only from the rysh app on this machine' });
    await expect(p).rejects.toMatchObject({ code: 'owner_door_only' });
  });

  it('merge_records resolves with the records', async () => {
    const p = mergeRecords('p1');
    expect(last()[0]).toBe('merge_records');
    answer('merge_records', { repo: 'app', records: [] });
    await expect(p).resolves.toMatchObject({ repo: 'app', records: [] });
  });

  it('a blocking todo for the whole change goes without path and line', () => {
    void commentAdd('p1', { body: 'update the docs', blocking: true });
    const [action, params] = last();
    expect(action).toBe('comment_add');
    expect(params).toMatchObject({ pane_id: 'p1', body: 'update the docs', blocking: true });
    expect(params).not.toHaveProperty('path');
    expect(params).not.toHaveProperty('line');
  });

  it('a line comment does not send blocking unless set', () => {
    void commentAdd('p1', { path: 'a.ts', line: 2, side: 'new', body: 'x' });
    expect(last()[1]).not.toHaveProperty('blocking');
  });

  it('pr_changed is consumed and reaches the listeners with its pane id', () => {
    const seen: string[] = [];
    const off = onDiffEvent((e) => seen.push(`${e.type}:${e.paneId}`));
    expect(handleDiffMessage({ type: 'pr_changed', data: { pane_id: 'p7' } })).toBe(true);
    off();
    expect(seen).toEqual(['pr_changed:p7']);
  });
});
