import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleDiffMessage, shareControl, shareFollow } from './diffApi';

// SC-C4 part E: the two share commands go over the same request queue as the review requests (request_id,
// reply to the asker only), per the contract channels accepted 11-20.

const sendCommand = vi.fn();
vi.mock('./commands', async (orig) => ({
  ...(await orig<typeof import('./commands')>()),
  sendCommand: (...args: unknown[]) => sendCommand(...args),
}));
const last = () => sendCommand.mock.calls[sendCommand.mock.calls.length - 1] as [string, Record<string, unknown>];
afterEach(() => sendCommand.mockReset());

describe('share commands', () => {
  it('share_control sends pane_id + to_user_id and resolves with the controller', async () => {
    const p = shareControl('p1', 'u-ana');
    expect(last()).toEqual(['share_control', expect.objectContaining({ pane_id: 'p1', to_user_id: 'u-ana' })]);
    handleDiffMessage({ type: 'share_control', data: { request_id: last()[1].request_id, controller_user_id: 'u-ana' } });
    await expect(p).resolves.toMatchObject({ controller_user_id: 'u-ana' });
  });

  it('share_follow sends on and resolves with following; an error rejects with its code', async () => {
    const p = shareFollow('p1', true);
    expect(last()).toEqual(['share_follow', expect.objectContaining({ pane_id: 'p1', on: true })]);
    handleDiffMessage({ type: 'share_follow', data: { request_id: last()[1].request_id, following: true } });
    await expect(p).resolves.toMatchObject({ following: true });
    const q = shareControl('p1', 'u-bo');
    handleDiffMessage({ type: 'share_control', data: { request_id: last()[1].request_id, error: 'forbidden', message: 'forbidden' } });
    await expect(q).rejects.toMatchObject({ code: 'forbidden' });
  });
});
