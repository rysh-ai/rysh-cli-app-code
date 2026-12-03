import { beforeEach, describe, expect, it, vi } from 'vitest';

// TB: the Tasks tab stays hidden until the connected daemon proves it speaks task_command (rysh-cli
// cli-core-tb-task-board, not landed yet). An older daemon ignores the unknown action, so no answer =
// no tab. Any task_reply or task_changed from the daemon shows it; a closed socket hides it again.
const send = vi.fn();
vi.mock('./client', () => ({ sendTaskCommand: (...a: unknown[]) => send(...a) }));
import { markTaskBoardReady, probeTaskBoard, resetTaskBoard, useTaskBoardReady } from './available';

describe('task board availability', () => {
  beforeEach(() => {
    send.mockReset();
    resetTaskBoard();
  });

  it('starts hidden; a daemon that answers the probe shows it', async () => {
    send.mockResolvedValue({ tasks: [] });
    expect(useTaskBoardReady.getState().ready).toBe(false);
    await probeTaskBoard();
    expect(send).toHaveBeenCalledWith('list', {});
    expect(useTaskBoardReady.getState().ready).toBe(true);
  });

  it('a daemon that does not answer keeps it hidden', async () => {
    send.mockRejectedValue(new Error('The rysh daemon did not answer the task board.'));
    await probeTaskBoard();
    expect(useTaskBoardReady.getState().ready).toBe(false);
  });

  it('a refusal is still an answer: the daemon speaks task_command', async () => {
    send.mockRejectedValue(Object.assign(new Error('some daemon error'), { fromDaemon: true }));
    await probeTaskBoard();
    expect(useTaskBoardReady.getState().ready).toBe(true);
  });

  it('a closed socket hides it again', () => {
    markTaskBoardReady();
    resetTaskBoard();
    expect(useTaskBoardReady.getState().ready).toBe(false);
  });
});
