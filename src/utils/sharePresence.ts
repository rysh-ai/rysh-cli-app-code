import { useSyncExternalStore } from 'react';

// SC-C4 part E: who is watching a shared pane, as the app's daemon relays it (broadcast share_presence, from the
// server-only ws.<ws>.share.<sid>.presence subject). Kept per pane id; nothing is persisted.

export interface ShareViewer {
  user_id: string;
  name: string;
  surface: string;
  following: boolean;
  controlling: boolean;
  typing: boolean;
}

export interface SharePresence {
  pane_id: string;
  share_id: string;
  viewers: ShareViewer[];
  guests: number;
  /** absent on a view-only share: no one may type */
  controller_user_id?: string;
  sharer_user_id: string;
  /** may be empty: the daemon does not know its own server user yet (part C 08ded02f) */
  me_user_id: string;
}

const byPane = new Map<string, SharePresence>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Called by the socket for every message; true when it was share_presence. */
export function handleShareMessage(msg: { type: string; data?: Record<string, unknown> }): boolean {
  if (msg.type !== 'share_presence') return false;
  const d = msg.data || {};
  // part C names every pane of the share: pane_id (the first local one) and pane_ids (mirror panes are
  // mirror:<share>:<src>); the header of any of them finds it.
  const ids = [d.pane_id, ...(Array.isArray(d.pane_ids) ? d.pane_ids : [])].filter((x): x is string => typeof x === 'string' && x !== '');
  if (ids.length === 0) return true;
  const paneId = ids[0];
  const viewers = Array.isArray(d.viewers) ? (d.viewers as ShareViewer[]).filter((v) => v && typeof v.user_id === 'string') : [];
  const entry: SharePresence = {
    pane_id: paneId,
    share_id: typeof d.share_id === 'string' ? d.share_id : '',
    viewers,
    guests: typeof d.guests === 'number' ? d.guests : 0,
    ...(typeof d.controller_user_id === 'string' && d.controller_user_id ? { controller_user_id: d.controller_user_id } : {}),
    sharer_user_id: typeof d.sharer_user_id === 'string' ? d.sharer_user_id : '',
    me_user_id: typeof d.me_user_id === 'string' ? d.me_user_id : '',
  };
  for (const id of new Set(ids)) byPane.set(id, entry);
  notify();
  return true;
}

/** Tests and a closed socket: forget every pane's presence. */
export function resetSharePresence(): void {
  byPane.clear();
  notify();
}

export function useSharePresence(paneId: string): SharePresence | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => byPane.get(paneId),
  );
}
