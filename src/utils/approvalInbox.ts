import type { PendingApproval, WorkspaceSnapshot } from '../types';
import { paneNeedsYou } from './paneAttention';

// Sprint 0.2.21 S2 GV (approvals inbox, desktop half): every approval waiting
// on this user, in arrival order. The renderer used to hold one pending
// approval, so a second approval_request replaced the first and that tool sat
// blocked until its timeout with nothing on screen.
//
// Two sources: the approval_request frames this client holds (answerable from
// the inbox), and the daemon's pane meta (attention=needs_you, reason
// approval), which also covers a request sent before this client connected —
// the daemon does not replay those, so such a pane is a jump to the pane.

export const INBOX_CAP = 50;

const same = (p: PendingApproval, paneId: string, requestId: string) =>
  p.pane_id === paneId && p.request.request_id === requestId;

export function addToInbox(list: PendingApproval[], item: PendingApproval): PendingApproval[] {
  if (!item?.request?.request_id) return list;
  const at = list.findIndex((p) => same(p, item.pane_id, item.request.request_id));
  if (at >= 0) {
    const next = list.slice();
    next[at] = item;
    return next;
  }
  const next = [...list, item];
  return next.length > INBOX_CAP ? next.slice(next.length - INBOX_CAP) : next;
}

export function removeFromInbox(list: PendingApproval[], paneId: string, requestId: string): PendingApproval[] {
  return list.some((p) => same(p, paneId, requestId)) ? list.filter((p) => !same(p, paneId, requestId)) : list;
}

export interface InboxRow {
  key: string;
  paneId: string;
  paneTitle: string;
  text: string;
  /** Set when this client holds the request, so it can be answered here. */
  approval?: PendingApproval;
}

const TEXT_MAX = 160;

function oneLine(s: string): string {
  const t = s.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  return t.length > TEXT_MAX ? t.slice(0, TEXT_MAX - 1) + '…' : t;
}

export function inboxRows(snapshot: WorkspaceSnapshot | null, inbox: PendingApproval[]): InboxRow[] {
  const titles = new Map<string, string>();
  const waiting: string[] = [];
  for (const tab of snapshot?.tabs || []) {
    for (const lane of tab.lanes || []) {
      for (const g of lane.pane_groups || []) {
        for (const p of g.panes || []) {
          titles.set(p.id, p.title || '');
          if (paneNeedsYou(p)?.reason === 'approval') waiting.push(p.id);
        }
      }
    }
  }
  const rows: InboxRow[] = inbox.map((a) => ({
    key: `req:${a.pane_id}/${a.request.request_id}`,
    paneId: a.pane_id,
    paneTitle: titles.get(a.pane_id) || a.pane_id,
    text: oneLine(a.request.description || 'A tool action requires your approval.'),
    approval: a,
  }));
  const held = new Set(inbox.map((a) => a.pane_id));
  for (const id of waiting) {
    if (held.has(id)) continue;
    rows.push({ key: `pane:${id}`, paneId: id, paneTitle: titles.get(id) || id, text: 'Waiting for approval in the pane' });
  }
  return rows;
}
