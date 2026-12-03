import { useEffect } from 'react';
import { useStore } from '../store';
import { sendCommand } from '../utils/commands';
import { paneNeedsYou } from '../utils/paneAttention';
import type { WorkspaceSnapshot } from '../types';

// Sprint 0.2.20 S1 G1b desktop half, renderer side: tell the main process
// which panes need the user (daemon meta attention=needs_you) whenever that
// set changes; main raises the native notifications. A click on one selects
// its pane here and on the daemon. Outside the desktop app (no bridge) this
// does nothing.

export interface NeedsYouEntry {
  id: string;
  title: string;
  reason: string;
}

export function needsYouPanes(snapshot: WorkspaceSnapshot | null): NeedsYouEntry[] {
  const out: NeedsYouEntry[] = [];
  for (const tab of snapshot?.tabs || []) {
    for (const lane of tab.lanes || []) {
      for (const g of lane.pane_groups || []) {
        for (const p of g.panes || []) {
          const ny = paneNeedsYou(p);
          if (ny) out.push({ id: p.id, title: p.title || '', reason: ny.reason });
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
    const push = (snapshot: WorkspaceSnapshot | null) => {
      const list = needsYouPanes(snapshot);
      const key = JSON.stringify(list);
      if (key === last) return;
      last = key;
      void bridge.update(list).catch(() => {});
    };
    push(useStore.getState().snapshot);
    const unsub = useStore.subscribe((s) => push(s.snapshot));
    const off = bridge.onFocus((paneId) => {
      useStore.getState().focusPane(paneId);
      sendCommand('focus_pane_by_id', { id: paneId });
    });
    return () => {
      unsub();
      off();
    };
  }, []);
}
