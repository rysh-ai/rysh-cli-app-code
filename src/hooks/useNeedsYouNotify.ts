import { useEffect } from 'react';
import { useStore } from '../store';
import { sendCommand } from '../utils/commands';
import { paneNeedsYou } from '../utils/paneAttention';
import { answerApproval, isYesNoApproval } from '../utils/approvals';
import type { PendingApproval, WorkspaceSnapshot } from '../types';

// Sprint 0.2.20 S1 G1b desktop half, renderer side: tell the main process
// which panes need the user (daemon meta attention=needs_you) whenever that
// set changes; main raises the native notifications. A click on one selects
// its pane here and on the daemon. Outside the desktop app (no bridge) this
// does nothing.
//
// DESKTOP-NOTIFY (sprint 0.2.28): an approval pane carries the request id of
// the oldest plain yes/no approval this window holds for it, so main can put
// Approve/Deny on the notification; a button comes back here and is answered
// through answerApproval, the dialog's own path.

export interface NeedsYouEntry {
  id: string;
  title: string;
  reason: string;
  requestId?: string;
  /** The request's type; main shows it only through its own fixed map. */
  kind?: string;
}

export function needsYouPanes(snapshot: WorkspaceSnapshot | null, inbox: PendingApproval[] = []): NeedsYouEntry[] {
  const out: NeedsYouEntry[] = [];
  for (const tab of snapshot?.tabs || []) {
    for (const lane of tab.lanes || []) {
      for (const g of lane.pane_groups || []) {
        for (const p of g.panes || []) {
          const ny = paneNeedsYou(p);
          if (!ny) continue;
          const e: NeedsYouEntry = { id: p.id, title: p.title || '', reason: ny.reason };
          const first = ny.reason === 'approval' ? inbox.find((a) => a.pane_id === p.id) : undefined;
          if (first && isYesNoApproval(first)) {
            e.requestId = first.request.request_id;
            e.kind = first.request.type;
          }
          out.push(e);
        }
      }
    }
  }
  return out;
}

export function useNeedsYouNotify(): void {
  useEffect(() => {
    const bridge = window.electronAPI?.needsYou;
    if (!bridge) return;
    let last = '';
    const push = (snapshot: WorkspaceSnapshot | null, inbox: PendingApproval[]) => {
      const list = needsYouPanes(snapshot, inbox);
      const key = JSON.stringify(list);
      if (key === last) return;
      last = key;
      void bridge.update(list).catch(() => {});
    };
    push(useStore.getState().snapshot, useStore.getState().approvalInbox);
    const unsub = useStore.subscribe((s) => push(s.snapshot, s.approvalInbox));
    const off = bridge.onFocus((paneId) => {
      useStore.getState().focusPane(paneId);
      sendCommand('focus_pane_by_id', { id: paneId });
    });
    const offDecide = bridge.onDecide?.((d) => {
      answerApproval(d.paneId, d.requestId, d.decision);
    });
    return () => {
      unsub();
      off();
      offDecide?.();
    };
  }, []);
}
