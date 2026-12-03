import { create } from 'zustand';
import { sendTaskCommand } from './client';

// TB: whether the connected daemon speaks task_command (rysh-cli cli-core-tb-task-board). An older
// daemon ignores the unknown action, so the board stays hidden until an answer comes: the probe's
// reply (a refusal counts) or any task_changed frame. A closed socket hides it again, since the next
// daemon may be older. rysh-sprinter 11-14: keep the board hidden until the cli half lands.

interface TaskBoardReady {
  ready: boolean;
}

export const useTaskBoardReady = create<TaskBoardReady>(() => ({ ready: false }));

export function markTaskBoardReady(): void {
  if (!useTaskBoardReady.getState().ready) useTaskBoardReady.setState({ ready: true });
}

export function resetTaskBoard(): void {
  useTaskBoardReady.setState({ ready: false });
}

/** Sends one `list` on a new connection; any answer from the daemon shows the Tasks tab. */
export async function probeTaskBoard(): Promise<void> {
  try {
    await sendTaskCommand('list', {});
    markTaskBoardReady();
  } catch (e) {
    if ((e as { fromDaemon?: boolean })?.fromDaemon) markTaskBoardReady();
  }
}
