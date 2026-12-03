// ARCH client: the three routes, a 403 in our words (control mode), a 409 in the daemon's.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('./auth', () => ({ apiFetch }));
import { archivePane, listArchived, unarchivePane } from './archiveApi';

const res = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response;

describe('archiveApi', () => {
  beforeEach(() => apiFetch.mockReset());
  it('lists archived panes, dropping entries with no id', async () => {
    apiFetch.mockResolvedValue(res(200, { panes: [{ id: 'p1', name: 'a', tab: 't', program: 'claude', archived_at: 'x' }, { name: 'no id' }] }));
    expect((await listArchived()).map((p) => p.id)).toEqual(['p1']);
    expect(apiFetch).toHaveBeenCalledWith('/api/control/archived');
  });
  it('archive and unarchive POST the pane path, encoded', async () => {
    apiFetch.mockResolvedValue(res(200, { id: 'p/1', archived: true }));
    await archivePane('p/1');
    await unarchivePane('p/1');
    expect(apiFetch.mock.calls).toEqual([
      ['/api/control/panes/p%2F1/archive', { method: 'POST' }],
      ['/api/control/panes/p%2F1/unarchive', { method: 'POST' }],
    ]);
  });
  it('403 says control mode; 409 shows the daemon error', async () => {
    apiFetch.mockResolvedValueOnce(res(403, { error: 'forbidden' }));
    await expect(archivePane('p1')).rejects.toThrow('Archiving needs control mode on this session.');
    apiFetch.mockResolvedValueOnce(res(409, { error: 'already archived' }));
    await expect(archivePane('p1')).rejects.toThrow('already archived');
  });
});
