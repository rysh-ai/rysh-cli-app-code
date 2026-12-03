import { DiffApiError, paneTimeline, type TimelineEvent } from './diffApi';
import { useStore } from '../store';
import type { WorkspaceSnapshot } from '../types';

// TL: the per-pane timeline's pure helpers and the capability probe (daemon half: rysh-cli
// session-persist-tl-daemon, out/tl-daemon-spec.md). The panel is components/TimelinePanel.tsx.

/** Events kept per open panel (the daemon's own maximum per reply). */
export const MAX_EVENTS = 2000;

/** Adds `incoming` to `prev`: an id already held is replaced, never doubled; time order; the newest MAX_EVENTS. */
export function mergeEvents(prev: TimelineEvent[], incoming: TimelineEvent[]): TimelineEvent[] {
  const byId = new Map<string, TimelineEvent>();
  for (const e of prev) byId.set(e.id, e);
  for (const e of incoming) byId.set(e.id, e);
  // A stable sort on time keeps the daemon's order for events at the same millisecond.
  const all = [...byId.values()].sort((a, b) => a.at - b.at);
  return all.length > MAX_EVENTS ? all.slice(all.length - MAX_EVENTS) : all;
}

export interface TimelineRow {
  ev: TimelineEvent;
  /** tool_call only: 'running' until its tool_result arrives. */
  result?: 'running' | 'ok' | 'failed';
  /** the approvals decided on this call (tool_call only) */
  approvals: TimelineEvent[];
  /** a call's subagent, or a subagent's own events */
  children: TimelineRow[];
}

/**
 * Folds the flat events into what a person reads: each tool call carries its approvals and its result; a subagent
 * sits under the call that started it (same call_id) and holds the events whose agent is its id. An approval or a
 * result with no call seen (outside the window, or the daemon's own held approval) stays a row of its own.
 */
export function buildRows(events: TimelineEvent[]): TimelineRow[] {
  const top: TimelineRow[] = [];
  const calls = new Map<string, TimelineRow>();
  const subagents = new Map<string, TimelineRow>();
  for (const ev of events) {
    const call = ev.call_id ? calls.get(ev.call_id) : undefined;
    if (call && ev.kind === 'tool_result') {
      call.result = ev.error ? 'failed' : 'ok';
      continue;
    }
    if (call && ev.kind === 'approval') {
      call.approvals.push(ev);
      continue;
    }
    const row: TimelineRow = { ev, approvals: [], children: [] };
    if (ev.kind === 'tool_call' && ev.call_id) {
      row.result = 'running';
      calls.set(ev.call_id, row);
    }
    if (ev.kind === 'subagent_start') {
      subagents.set(ev.agent, row);
      if (call) {
        call.children.push(row);
        continue;
      }
    } else if (ev.agent !== 'main' && subagents.has(ev.agent)) {
      subagents.get(ev.agent)!.children.push(row);
      continue;
    }
    top.push(row);
  }
  return top;
}

/**
 * Whether this daemon has the timeline: any pane_timeline reply, data or a known error, means yes; 'disabled'
 * means no; an older daemon ignores the action, so no reply within the timeout means no.
 */
export async function probeTimeline(paneId: string): Promise<boolean> {
  try {
    await paneTimeline(paneId, 0, 1);
    return true;
  } catch (e) {
    if (e instanceof DiffApiError) return e.code !== 'disabled' && e.code !== 'timeout';
    return false;
  }
}

/** A pane to probe with: the active one, else the first in the layout; '' when the snapshot has none. */
export function firstPaneId(snap: WorkspaceSnapshot | null): string {
  if (!snap) return '';
  if (snap.active_pane_id) return snap.active_pane_id;
  for (const tab of snap.tabs || [])
    for (const lane of tab.lanes || [])
      for (const group of lane.pane_groups || [])
        for (const pane of group.panes || []) if (pane.id) return pane.id;
  return '';
}

let probedEpoch = -1;

/**
 * Probes once per connection (store.wsEpoch), on the first snapshot that names a pane. A result that arrives after
 * the socket reconnected belongs to the old daemon and is dropped.
 */
export function maybeProbeTimeline(paneId: string): void {
  const { timelineSupported, wsEpoch } = useStore.getState();
  if (!paneId || timelineSupported !== null || probedEpoch === wsEpoch) return;
  probedEpoch = wsEpoch;
  void probeTimeline(paneId).then((ok) => {
    if (useStore.getState().wsEpoch === wsEpoch) useStore.getState().setTimelineSupported(ok);
  });
}
