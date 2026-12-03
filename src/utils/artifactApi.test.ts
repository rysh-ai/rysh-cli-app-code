import { afterEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
vi.mock('./auth', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
import { getArtifact, listArtifacts } from './artifactApi';

// E7-ART ART-7: the packaged desktop window is a file:// page, so it reads artifacts through main's IPC bridge
// (electron/artifactFetch.ts); the web build, served by the daemon, keeps apiFetch.
type Bridge = { list: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
function withBridge(b: Bridge) {
  (window as unknown as { electronAPI?: unknown }).electronAPI = { artifacts: b };
}

afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  apiFetch.mockReset();
});

describe('artifact reads on the desktop', () => {
  it('lists and reads through the bridge, never apiFetch', async () => {
    const b: Bridge = {
      list: vi.fn(async () => ({ ok: true, body: { artifacts: [{ name: 'a.html', size: 1, mtime: 'm' }, { name: 'Bad', size: 1, mtime: '' }] } })),
      get: vi.fn(async () => ({ ok: true, body: { name: 'a.html', size: 1, html: '<p>x</p>' } })),
    };
    withBridge(b);
    expect(await listArtifacts('p1')).toEqual([{ name: 'a.html', size: 1, mtime: 'm' }]);
    expect(await getArtifact('p1', 'a.html')).toEqual({ name: 'a.html', size: 1, html: '<p>x</p>' });
    expect(b.list).toHaveBeenCalledWith('p1');
    expect(b.get).toHaveBeenCalledWith('p1', 'a.html');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('throws the daemon error, and still checks the reply name', async () => {
    withBridge({
      list: vi.fn(async () => ({ ok: false, error: 'no daemon' })),
      get: vi.fn(async () => ({ ok: true, body: { name: 'other.html', size: 1, html: 'x' } })),
    });
    await expect(listArtifacts('p1')).rejects.toThrow('no daemon');
    await expect(getArtifact('p1', 'a.html')).rejects.toThrow(/different artifact name/);
  });

  it('keeps apiFetch in the browser', async () => {
    apiFetch.mockImplementation(async () => new Response(JSON.stringify({ artifacts: [] }), { status: 200 }));
    expect(await listArtifacts('p1')).toEqual([]);
    expect(apiFetch).toHaveBeenCalledWith('/api/panes/p1/artifacts');
  });
});
