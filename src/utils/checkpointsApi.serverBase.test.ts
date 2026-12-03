import { afterEach, describe, expect, it, vi } from 'vitest';

// SC-E4 x FL-3: revert is a control call on the rysh you are signed in to; under rysh.ai's /fleet/ (a server base is
// set) the sandbox relay serves only its allow-list, so the revert controls stay off and no control request is sent.
const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./auth', () => ({ apiFetch }));
import { controlEnabled } from './checkpointsApi';
import { clearServerBase, setServerBase } from './serverBase';

afterEach(() => {
  clearServerBase();
  apiFetch.mockReset();
});

describe('controlEnabled under a server base', () => {
  it('is false and asks nothing when /fleet/ set a server base', async () => {
    setServerBase({ http: '/api/v1/workspaces/w/sandboxes/s/web/', wsUrl: 'wss://rysh.ai/x', protocols: async () => [] });
    apiFetch.mockResolvedValue({ ok: true, json: async () => ({ control: true }) });
    expect(await controlEnabled()).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('without a server base it asks the daemon as before', async () => {
    apiFetch.mockResolvedValue({ ok: true, json: async () => ({ control: true }) });
    expect(await controlEnabled()).toBe(true);
    expect(apiFetch).toHaveBeenCalledWith('/api/control/status');
  });
});
