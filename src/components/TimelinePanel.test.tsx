import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TimelinePanel, REARM_MS } from './TimelinePanel';
import type { DiffEvent, PaneTimelineReply, TimelineEvent } from '../utils/diffApi';

// Sprint 0.2.21 TL: the per-pane timeline panel (rysh-cli session-persist-tl-daemon 34e46273). Fetch once on
// open, then only on timeline_changed for this pane with the last next_since (no polling), plus one re-read
// every REARM_MS so the daemon keeps watching the pane (it stops 15 min after the last read).

const api = vi.hoisted(() => ({
  paneTimeline: vi.fn(),
  listeners: new Set<(e: DiffEvent) => void>(),
}));

vi.mock('../utils/diffApi', async (orig) => {
  const real = await orig<typeof import('../utils/diffApi')>();
  return {
    ...real,
    paneTimeline: (...a: unknown[]) => api.paneTimeline(...a),
    onDiffEvent: (l: (e: DiffEvent) => void) => {
      api.listeners.add(l);
      return () => api.listeners.delete(l);
    },
  };
});

import { DiffApiError } from '../utils/diffApi';

const ev = (id: string, at: number, kind: string, more: Partial<TimelineEvent> = {}): TimelineEvent => ({
  id,
  at,
  kind,
  source: 'claude',
  agent: 'main',
  ...more,
});
const reply = (events: TimelineEvent[], next: number, more: Partial<PaneTimelineReply> = {}): PaneTimelineReply => ({
  pane_id: 'p1',
  source: 'claude',
  events,
  next_since: next,
  ...more,
});
const fire = (paneId: string) => act(() => api.listeners.forEach((l) => l({ type: 'timeline_changed', paneId })));

beforeEach(() => {
  api.paneTimeline.mockReset();
  api.listeners.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('TimelinePanel', () => {
  it('fetches once on open from 0 and shows the events as plain text', async () => {
    api.paneTimeline.mockResolvedValueOnce(
      reply(
        [
          ev('u-1', 1, 'prompt', { summary: 'fix the <img src=x onerror=alert(1)> bug' }),
          ev('u-2', 2, 'tool_call', { tool: 'Edit', call_id: 'c1', summary: 'auth/login.go' }),
          ev('u-3', 3, 'tool_result', { tool: 'Edit', call_id: 'c1', error: true }),
          ev('rysh:1', 4, 'attention', { source: 'rysh', decision: 'on', summary: 'prompt' }),
        ],
        5,
      ),
    );
    const { container } = render(<TimelinePanel paneId="p1" />);
    expect(api.paneTimeline).toHaveBeenCalledWith('p1', 0);
    await screen.findByText(/fix the <img src=x onerror=alert\(1\)> bug/);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('auth/login.go')).toBeInTheDocument();
    expect(screen.getByText(/failed/i)).toBeInTheDocument();
    expect(screen.getByText(/needs you/i)).toBeInTheDocument();
  });

  it('refetches with the last next_since only on timeline_changed for this pane, and merges', async () => {
    api.paneTimeline.mockResolvedValueOnce(reply([ev('u-1', 1, 'prompt', { summary: 'first' })], 7));
    render(<TimelinePanel paneId="p1" />);
    await screen.findByText('first');
    fire('other-pane');
    expect(api.paneTimeline).toHaveBeenCalledTimes(1);
    api.paneTimeline.mockResolvedValueOnce(reply([ev('u-1', 1, 'prompt', { summary: 'first' }), ev('u-2', 8, 'reply', { summary: 'second' })], 9));
    fire('p1');
    await screen.findByText('second');
    expect(api.paneTimeline).toHaveBeenLastCalledWith('p1', 7);
    expect(screen.getAllByText('first')).toHaveLength(1);
  });

  it('a change during a fetch gives exactly one more fetch after it', async () => {
    let answer!: (r: PaneTimelineReply) => void;
    api.paneTimeline.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    render(<TimelinePanel paneId="p1" />);
    fire('p1');
    fire('p1');
    expect(api.paneTimeline).toHaveBeenCalledTimes(1);
    api.paneTimeline.mockResolvedValueOnce(reply([], 4));
    await act(async () => answer(reply([], 3)));
    await waitFor(() => expect(api.paneTimeline).toHaveBeenCalledTimes(2));
    expect(api.paneTimeline).toHaveBeenLastCalledWith('p1', 3);
  });

  it('re-reads every REARM_MS while open so the daemon keeps watching, and stops on close', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.paneTimeline.mockResolvedValue(reply([], 2));
    const { unmount } = render(<TimelinePanel paneId="p1" />);
    await waitFor(() => expect(api.paneTimeline).toHaveBeenCalledTimes(1));
    await act(async () => vi.advanceTimersByTime(REARM_MS));
    await waitFor(() => expect(api.paneTimeline).toHaveBeenCalledTimes(2));
    unmount();
    await act(async () => vi.advanceTimersByTime(REARM_MS * 2));
    expect(api.paneTimeline).toHaveBeenCalledTimes(2);
  });

  it('shows where the events come from: source, the remote host, and the daemon note', async () => {
    api.paneTimeline.mockResolvedValueOnce(reply([], 1, { source: 'rysh', via: 'sbx-dev', note: 'no claude transcript for this pane' }));
    render(<TimelinePanel paneId="p1" />);
    await screen.findByText(/no claude transcript for this pane/);
    expect(screen.getByText(/via sbx-dev/)).toBeInTheDocument();
  });

  it('pane_gone closes the panel; another error is shown and a later change retries', async () => {
    const onClose = vi.fn();
    api.paneTimeline.mockRejectedValueOnce(new DiffApiError('pane_gone', 'gone'));
    render(<TimelinePanel paneId="p1" onClose={onClose} />);
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    api.paneTimeline.mockRejectedValueOnce(new DiffApiError('remote_unavailable', 'the sandbox is not connected'));
    render(<TimelinePanel paneId="p2" />);
    await screen.findByText(/the sandbox is not connected/);
    api.paneTimeline.mockResolvedValueOnce(reply([ev('u-1', 1, 'reply', { summary: 'back' })], 2, { pane_id: 'p2' }));
    fire('p2');
    await screen.findByText('back');
    expect(api.paneTimeline).toHaveBeenLastCalledWith('p2', 0);
  });

  it('a subagent’s events show under it, collapsed until opened', async () => {
    api.paneTimeline.mockResolvedValueOnce(
      reply(
        [
          ev('t', 1, 'tool_call', { tool: 'Task', call_id: 'c2', summary: 'Explore: find auth' }),
          ev('subagent:a1', 2, 'subagent_start', { agent: 'a1', call_id: 'c2', summary: 'Explore: find auth' }),
          ev('a1-1', 3, 'tool_call', { agent: 'a1', tool: 'Grep', call_id: 'c3', summary: 'login handler' }),
        ],
        4,
      ),
    );
    render(<TimelinePanel paneId="p1" />);
    const toggle = await screen.findByRole('button', { name: /subagent a1/i });
    expect(screen.queryByText('login handler')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('login handler')).toBeInTheDocument();
  });
});
