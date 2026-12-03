import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIFF_TIMEOUT_MS, handleDiffMessage, onDiffEvent, paneTimeline, type TimelineEvent } from './diffApi';
import { buildRows, maybeProbeTimeline, MAX_EVENTS, mergeEvents, probeTimeline } from './timeline';
import { useStore } from '../store';

// Sprint 0.2.21 TL: the per-pane timeline, the app's half. The daemon half is rysh-cli
// session-persist-tl-daemon (34e46273; out/tl-daemon-spec.md, docs/ws-protocol.md §2.13 / §3.16):
// pane_timeline {request_id, pane_id, since, limit} -> pane_timeline {events, next_since, source, note?, via?}
// to the asker only; timeline_changed {pane_id} to every client. Review and timeline requests share the
// daemon's 4-in-flight limit per client, so both go through diffApi's one queue.

const sendCommand = vi.fn();
vi.mock('./commands', async (orig) => ({
  ...(await orig<typeof import('./commands')>()),
  sendCommand: (...args: unknown[]) => sendCommand(...args),
}));

const last = () => sendCommand.mock.calls[sendCommand.mock.calls.length - 1] as [string, Record<string, unknown>];
const ev = (id: string, at: number, kind: string, more: Partial<TimelineEvent> = {}): TimelineEvent => ({
  id,
  at,
  kind,
  source: 'claude',
  agent: 'main',
  ...more,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  sendCommand.mockReset();
  useStore.setState({ timelineSupported: null, wsEpoch: 0 } as never);
});

describe('paneTimeline request', () => {
  it('sends pane_timeline with a request_id, pane_id, since and limit, and resolves on the echoed reply', async () => {
    const p = paneTimeline('p1', 1700, 500);
    const [action, params] = last();
    expect(action).toBe('pane_timeline');
    expect(params).toMatchObject({ pane_id: 'p1', since: 1700, limit: 500 });
    expect(typeof params.request_id).toBe('string');
    const data = { request_id: params.request_id, pane_id: 'p1', source: 'claude', events: [ev('u-1', 1, 'prompt')], next_since: 2 };
    expect(handleDiffMessage({ type: 'pane_timeline', data })).toBe(true);
    await expect(p).resolves.toMatchObject({ source: 'claude', next_since: 2 });
  });

  it('an error reply rejects with its code', async () => {
    const p = paneTimeline('p1');
    const [, params] = last();
    handleDiffMessage({ type: 'pane_timeline', data: { request_id: params.request_id, pane_id: 'p1', error: 'pane_gone', message: 'gone' } });
    await expect(p).rejects.toMatchObject({ code: 'pane_gone' });
  });

  it('timeline_changed is consumed and reaches the listeners with its pane id', () => {
    const seen: string[] = [];
    const off = onDiffEvent((e) => seen.push(`${e.type}:${e.paneId}`));
    expect(handleDiffMessage({ type: 'timeline_changed', data: { pane_id: 'p9' } })).toBe(true);
    off();
    expect(seen).toEqual(['timeline_changed:p9']);
  });

  it('shares the review queue: a fifth request waits until one of four answers', () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) void paneTimeline('p1').catch(() => {});
    for (const c of sendCommand.mock.calls) ids.push((c[1] as Record<string, unknown>).request_id as string);
    expect(ids).toHaveLength(4);
    handleDiffMessage({ type: 'pane_timeline', data: { request_id: ids[0], pane_id: 'p1', events: [], next_since: 0, source: 'rysh' } });
    expect(sendCommand).toHaveBeenCalledTimes(5);
  });
});

describe('capability probe', () => {
  it('a pane_timeline reply (data or a known error) means the daemon has the timeline', async () => {
    const ok = probeTimeline('p1');
    handleDiffMessage({ type: 'pane_timeline', data: { request_id: last()[1].request_id, pane_id: 'p1', events: [], next_since: 0, source: 'rysh' } });
    await expect(ok).resolves.toBe(true);
    const gone = probeTimeline('p1');
    handleDiffMessage({ type: 'pane_timeline', data: { request_id: last()[1].request_id, pane_id: 'p1', error: 'pane_gone' } });
    await expect(gone).resolves.toBe(true);
  });

  it("an older daemon (no reply) or 'disabled' means no timeline", async () => {
    const silent = probeTimeline('p1');
    vi.advanceTimersByTime(DIFF_TIMEOUT_MS + 1);
    await expect(silent).resolves.toBe(false);
    const off = probeTimeline('p1');
    handleDiffMessage({ type: 'pane_timeline', data: { request_id: last()[1].request_id, pane_id: 'p1', error: 'disabled' } });
    await expect(off).resolves.toBe(false);
  });

  it('probes once per connection and drops a result from an older connection', async () => {
    useStore.setState({ timelineSupported: null, wsEpoch: 1 } as never);
    maybeProbeTimeline('p1');
    maybeProbeTimeline('p1');
    expect(sendCommand).toHaveBeenCalledTimes(1);
    const first = last()[1].request_id;
    // The socket reconnects before the answer: a new epoch, a new probe.
    useStore.setState({ timelineSupported: null, wsEpoch: 2 } as never);
    maybeProbeTimeline('p1');
    expect(sendCommand).toHaveBeenCalledTimes(2);
    handleDiffMessage({ type: 'pane_timeline', data: { request_id: first, pane_id: 'p1', error: 'disabled' } });
    await vi.waitFor(() => expect(useStore.getState().timelineSupported).toBeNull());
    handleDiffMessage({ type: 'pane_timeline', data: { request_id: last()[1].request_id, pane_id: 'p1', events: [], next_since: 0, source: 'rysh' } });
    await vi.waitFor(() => expect(useStore.getState().timelineSupported).toBe(true));
  });

  it('does not probe without a pane id or once known', () => {
    maybeProbeTimeline('');
    useStore.setState({ timelineSupported: false } as never);
    maybeProbeTimeline('p1');
    expect(sendCommand).not.toHaveBeenCalled();
  });
});

describe('mergeEvents', () => {
  it('drops ids it already has, keeps time order, and keeps only the newest MAX_EVENTS', () => {
    const a = [ev('u-1', 10, 'prompt'), ev('u-2', 20, 'reply')];
    const merged = mergeEvents(a, [ev('u-2', 20, 'reply', { summary: 'again' }), ev('u-3', 15, 'tool_call')]);
    expect(merged.map((e) => e.id)).toEqual(['u-1', 'u-3', 'u-2']);
    const many = Array.from({ length: MAX_EVENTS + 5 }, (_, i) => ev(`e${i}`, i, 'reply'));
    const capped = mergeEvents([], many);
    expect(capped).toHaveLength(MAX_EVENTS);
    expect(capped[0].id).toBe('e5');
  });
});

describe('buildRows', () => {
  it('folds a call’s approval and result into the call, and a subagent’s events under its start', () => {
    const rows = buildRows([
      ev('u-1', 1, 'prompt', { summary: 'fix the bug' }),
      ev('u-3:0', 2, 'tool_call', { tool: 'Edit', call_id: 'c1', summary: 'auth/login.go' }),
      ev('u-4:0:approval', 3, 'approval', { tool: 'Edit', call_id: 'c1', decision: 'accept', by: 'user' }),
      ev('u-4:0', 3, 'tool_result', { tool: 'Edit', call_id: 'c1' }),
      ev('u-5:0', 4, 'tool_call', { tool: 'Task', call_id: 'c2', summary: 'Explore: find auth' }),
      ev('subagent:a1', 5, 'subagent_start', { agent: 'a1', call_id: 'c2', summary: 'Explore: find auth' }),
      ev('a1-1', 6, 'tool_call', { agent: 'a1', tool: 'Grep', call_id: 'c3', summary: 'login' }),
      ev('a1-2', 7, 'tool_result', { agent: 'a1', tool: 'Grep', call_id: 'c3', error: true }),
      ev('u-6:0', 8, 'tool_result', { tool: 'Task', call_id: 'c2' }),
      ev('rysh:7', 9, 'attention', { source: 'rysh', decision: 'on', summary: 'prompt' }),
    ]);
    expect(rows.map((r) => r.ev.id)).toEqual(['u-1', 'u-3:0', 'u-5:0', 'rysh:7']);
    const edit = rows[1];
    expect(edit.result).toBe('ok');
    expect(edit.approvals.map((a) => a.decision)).toEqual(['accept']);
    const task = rows[2];
    expect(task.result).toBe('ok');
    expect(task.children.map((r) => r.ev.id)).toEqual(['subagent:a1']);
    const sub = task.children[0];
    expect(sub.children.map((r) => r.ev.id)).toEqual(['a1-1']);
    expect(sub.children[0].result).toBe('failed');
  });

  it('a call with no result yet is running; an approval or result with no call stays a row of its own', () => {
    const rows = buildRows([
      ev('x', 1, 'approval', { call_id: 'zz', decision: 'pending', by: 'user', source: 'rysh' }),
      ev('y', 2, 'tool_call', { tool: 'Bash', call_id: 'c9', summary: 'make test' }),
    ]);
    expect(rows.map((r) => r.ev.id)).toEqual(['x', 'y']);
    expect(rows[1].result).toBe('running');
  });
});
