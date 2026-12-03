import { markTaskBoardReady } from './available';
import type { TaskChangedFrame } from './model';

// TB: task_changed frames (rysh-cli docs/ws-protocol.md §2.12) fan out from useWebSocket to every open
// board view. Kept out of the global store: only a mounted board cares, and it holds its own state.
type Listener = (frame: TaskChangedFrame) => void;
const listeners = new Set<Listener>();

export function onTaskChanged(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function dispatchTaskChanged(frame: TaskChangedFrame | undefined): void {
  if (!frame) return;
  markTaskBoardReady();
  for (const fn of listeners) fn(frame);
}
