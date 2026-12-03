import { useSyncExternalStore } from 'react';

// CW-N1 (root out/cw-n1-design.md B.3): how many viewers' comments wait on a published artifact, from the daemon's
// artifact_comments broadcast. The broadcast carries no comment text; the text is read with ##artifact comments.

const byKey = new Map<string, number>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const key = (paneId: string, name: string) => `${paneId}\n${name}`;

/** Called by the socket for every message; true when it was artifact_comments. */
export function handleArtifactCommentsMessage(msg: { type: string; data?: Record<string, unknown> }): boolean {
  if (msg.type !== 'artifact_comments') return false;
  const d = msg.data || {};
  if (typeof d.pane_id !== 'string' || !d.pane_id || typeof d.name !== 'string' || typeof d.queued !== 'number') return true;
  byKey.set(key(d.pane_id, d.name), Math.max(0, Math.floor(d.queued)));
  notify();
  return true;
}

/** After a send or drop: nothing waits on that artifact any more. */
export function clearArtifactComments(paneId: string, name: string): void {
  if (byKey.delete(key(paneId, name))) notify();
}

export function resetArtifactComments(): void {
  byKey.clear();
  notify();
}

export function useArtifactCommentCount(paneId: string, name: string | null): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (name ? byKey.get(key(paneId, name)) ?? 0 : 0),
  );
}
