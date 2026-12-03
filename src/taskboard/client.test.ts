import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TB: the board's request/reply over the daemon's existing command channel (proposed to cli-core 11-13, like
// board_get/board_result): → {type:'command', action:'task_command', params:{request_id, verb, ...}}
// ← {type:'task_reply', data:{request_id, tasks?, task?, error?}}. A reply is matched by request_id only.

const sent: unknown[] = [];
const ws = { readyState: 1, send: (s: string) => sent.push(JSON.parse(s)) };
vi.mock('../store', () => ({ useStore: { getState: () => ({ ws }) } }));
import { resolveTaskReply, sendTaskCommand, TASK_COMMAND_ACTION } from './client';

describe('sendTaskCommand', () => {
  beforeEach(() => {
    sent.length = 0;
    (globalThis as { WebSocket?: unknown }).WebSocket ??= { OPEN: 1 };
  });
  afterEach(() => vi.useRealTimers());

  it('sends a task_command with a fresh request_id and resolves with the matching reply', async () => {
    const p = sendTaskCommand('claim', { id: 't-1' });
    const frame = sent[0] as { type: string; data: { action: string; params: Record<string, string> } };
    expect(frame.type).toBe('command');
    expect(frame.data.action).toBe(TASK_COMMAND_ACTION);
    expect(frame.data.params).toMatchObject({ verb: 'claim', id: 't-1' });
    resolveTaskReply({ request_id: 'other', task: { id: 'x' } as never });
    resolveTaskReply({ request_id: frame.data.params.request_id, task: { id: 't-1', state: 'claimed' } as never });
    await expect(p).resolves.toMatchObject({ task: { id: 't-1', state: 'claimed' } as never });
  });

  it("rejects with the daemon's own words on an error reply", async () => {
    const p = sendTaskCommand('claim', { id: 't-1' });
    const id = (sent[0] as { data: { params: { request_id: string } } }).data.params.request_id;
    resolveTaskReply({ request_id: id, error: 'already claimed by pane:abc' });
    await expect(p).rejects.toThrow('already claimed by pane:abc');
    // A refusal is an answer: it tells the board the daemon speaks task_command.
    await expect(p).rejects.toMatchObject({ fromDaemon: true });
  });

  it('times out when the daemon does not answer (an older daemon without task_command)', async () => {
    vi.useFakeTimers();
    const p = sendTaskCommand('list', {});
    vi.advanceTimersByTime(30001);
    await expect(p).rejects.toThrow('The rysh daemon did not answer');
  });

  it('withdraw is a board verb (cli-core cbca4b4e)', () => {
    void sendTaskCommand('withdraw', { id: 't-1' }).catch(() => {});
    expect((sent[0] as { data: { params: Record<string, string> } }).data.params).toMatchObject({ verb: 'withdraw', id: 't-1' });
  });

  it('a noop reply (already yours) resolves with noop set', async () => {
    const p = sendTaskCommand('claim', { id: 't-1' });
    const id = (sent[0] as { data: { params: { request_id: string } } }).data.params.request_id;
    resolveTaskReply({ request_id: id, task: { id: 't-1' } as never, noop: true });
    await expect(p).resolves.toMatchObject({ noop: true });
  });

  it('refuses an unknown verb without sending', async () => {
    await expect(sendTaskCommand('delete' as never, {})).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });
});
