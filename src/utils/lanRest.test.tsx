import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';

// DESKTOP-REMOTE c2 (design 147 slice c2; security-lead-rysh-code 17030 DR-1..DR-7, T2 3486 C2-1..C2-6): on a
// remote session the renderer reads the remote daemon through main (electronAPI.lan.fetch, by route id and an
// operation), and never the LOCAL daemon. DR-5 lists every local-daemon reach of the renderer; each is either
// routed (artifacts, usage history, archive), closed on a remote session (apiFetch for any other path, tab
// completion, the meeting report opener, remote setup), left to c3 (web panes) / c4 (lifecycle), or local by
// design (voice, FaceTime, needs-you notifications, reload): see out/desktop-remote/c2-dr5-list.md.

const apiFetch = vi.fn();
vi.mock('./auth', async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, apiFetch: (...a: unknown[]) => apiFetch(...a) };
});

import { useStore } from '../store';
import { listArtifacts, getArtifact } from './artifactApi';
import { archivePane, listArchived, unarchivePane } from './archiveApi';
import { loadUsageHistory } from './usageHistory';
import { remoteFetchBlocked, remoteOp } from './lanRest';
import { completionAvailable, getCompletions } from './completion';
import { canOpenMeetingReport } from '../meeting/paneMeta';
import { ArtifactPanel } from '../components/ArtifactPanel';
import { RemoteSetupView } from '../components/RemoteSetupView';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const ROUTE = { id: 'a'.repeat(32), session: 'work', host: '192.168.1.20' };
type Api = Record<string, unknown> & { lan: { fetch: ReturnType<typeof vi.fn> } };
let api: Api;
const local = {
  artifacts: { list: vi.fn(), get: vi.fn() },
  usageHistory: { load: vi.fn() },
  completion: { get: vi.fn() },
  remoteSetup: { steps: vi.fn(), bindings: vi.fn(), apply: vi.fn(), verify: vi.fn(), hold: vi.fn(), cancel: vi.fn() },
  openMeetingReport: vi.fn(),
};
/** What a LOCAL reach answers here: plain LOCAL data, so a test that reaches it fails on its own expect. */
function localAnswers() {
  local.artifacts.list.mockResolvedValue({ ok: true, body: { artifacts: [{ name: 'local.html', size: 1, mtime: 'LOCAL' }] } });
  local.artifacts.get.mockResolvedValue({ ok: true, body: { name: 'r.html', size: 1, html: 'LOCAL' } });
  local.usageHistory.load.mockResolvedValue({ version: 1, ok: false, error: 'LOCAL' });
  local.completion.get.mockResolvedValue({ candidates: [{ value: 'LOCAL' }] });
  for (const f of Object.values(local.remoteSetup)) f.mockResolvedValue({ ok: false, error: 'LOCAL' });
  local.openMeetingReport.mockResolvedValue({ success: false });
  apiFetch.mockImplementation(async () => new Response(JSON.stringify({ panes: [{ id: 'LOCAL' }] }), { status: 200 }));
}

function answer(fn: (op: string, args: Record<string, unknown>) => { status: number; json: unknown } | { ok: false; code: string }) {
  api.lan.fetch.mockImplementation(async (_id: string, op: string, args: Record<string, unknown>) => {
    const r = fn(op, args);
    return 'code' in r ? r : { ok: true, ...r };
  });
}

beforeEach(() => {
  localAnswers();
  api = { ...local, lan: { fetch: vi.fn() } } as Api;
  (window as unknown as { electronAPI?: unknown }).electronAPI = api;
  act(() => useStore.setState({ remoteRoute: ROUTE } as never));
});
afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  act(() => useStore.setState({ remoteRoute: null, snapshot: null } as never));
  apiFetch.mockReset();
  for (const g of Object.values(local)) for (const f of Object.values(typeof g === 'function' ? { g } : g)) (f as ReturnType<typeof vi.fn>).mockReset();
  // Re-armed: the testing-library cleanup unmounts after this hook, and an unmount may still call a local reach.
  localAnswers();
});

const noLocal = () => {
  expect(apiFetch).not.toHaveBeenCalled();
  expect(local.artifacts.list).not.toHaveBeenCalled();
  expect(local.artifacts.get).not.toHaveBeenCalled();
  expect(local.usageHistory.load).not.toHaveBeenCalled();
};

describe('remoteOp', () => {
  it('names the route id and the operation; a failure throws its readable code', async () => {
    answer(() => ({ status: 200, json: { panes: [] } }));
    expect(await remoteOp('archived', {})).toEqual({ status: 200, json: { panes: [] } });
    expect(api.lan.fetch).toHaveBeenCalledWith(ROUTE.id, 'archived', {});
    answer(() => ({ ok: false, code: 'certificate_changed' }));
    await expect(remoteOp('archived', {})).rejects.toThrow(/another certificate/);
  });
});

describe('routed: artifacts, archive, usage go to the remote daemon, never the local one', () => {
  it('artifacts list + read', async () => {
    answer((op) =>
      op === 'artifacts'
        ? { status: 200, json: { artifacts: [{ name: 'r.html', size: 2, mtime: 'm' }] } }
        : { status: 200, json: { name: 'r.html', size: 2, html: '<p>remote</p>' } },
    );
    expect(await listArtifacts('p1')).toEqual([{ name: 'r.html', size: 2, mtime: 'm' }]);
    expect(await getArtifact('p1', 'r.html')).toEqual({ name: 'r.html', size: 2, html: '<p>remote</p>' });
    expect(api.lan.fetch.mock.calls.map((c) => c.slice(1))).toEqual([
      ['artifacts', { pane: 'p1' }],
      ['artifact', { pane: 'p1', name: 'r.html' }],
    ]);
    noLocal();
  });

  it('archive list, archive, unarchive; C2-5: a failed archive is not retried', async () => {
    answer((op) => (op === 'archived' ? { status: 200, json: { panes: [{ id: 'p9' }] } } : { status: 200, json: { ok: true } }));
    expect((await listArchived()).map((p) => p.id)).toEqual(['p9']);
    await archivePane('p1');
    await unarchivePane('p1');
    expect(api.lan.fetch.mock.calls.map((c) => c.slice(1))).toEqual([
      ['archived', {}],
      ['archive', { pane: 'p1' }],
      ['unarchive', { pane: 'p1' }],
    ]);
    api.lan.fetch.mockClear();
    answer(() => ({ ok: false, code: 'connect_failed' }));
    await expect(archivePane('p1')).rejects.toThrow();
    expect(api.lan.fetch).toHaveBeenCalledTimes(1);
    noLocal();
  });

  it('DR-7: a 401/403 shows as a status error, once', async () => {
    for (const status of [401, 403]) {
      api.lan.fetch.mockClear();
      answer(() => ({ status, json: { error: 'no' } }));
      await expect(listArchived()).rejects.toThrow();
      expect(api.lan.fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('usage history', async () => {
    answer(() => ({ status: 200, json: { ok: false, error: 'nothing yet' } }));
    expect(await loadUsageHistory('24h')).toMatchObject({ ok: false, error: 'nothing yet' });
    expect(await loadUsageHistory(30)).toMatchObject({ ok: false });
    expect(api.lan.fetch.mock.calls.map((c) => c.slice(1))).toEqual([
      ['usage', { span: '24h' }],
      ['usage', { span: 30 }],
    ]);
    noLocal();
  });

  it('DR-3: a reply with __proto__ / constructor keys pollutes nothing, for every operation', async () => {
    const hostile = () =>
      JSON.parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"panes":[],"artifacts":[],"name":"r.html","html":"x","ok":false}');
    answer(() => ({ status: 200, json: hostile() }));
    await listArchived();
    await archivePane('p1');
    await unarchivePane('p1');
    await listArtifacts('p1');
    await getArtifact('p1', 'r.html');
    await loadUsageHistory('24h');
    expect(api.lan.fetch).toHaveBeenCalledTimes(6);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    expect((useStore.getState() as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('on the local session (no remote route) the local bridges stay as they were', async () => {
    act(() => useStore.setState({ remoteRoute: null } as never));
    local.artifacts.list.mockResolvedValue({ ok: true, body: { artifacts: [] } });
    local.usageHistory.load.mockResolvedValue({ version: 1, ok: false, error: 'x' });
    await listArtifacts('p1');
    await loadUsageHistory('24h');
    expect(local.artifacts.list).toHaveBeenCalledWith('p1');
    expect(local.usageHistory.load).toHaveBeenCalledWith('24h');
    expect(api.lan.fetch).not.toHaveBeenCalled();
  });
});

describe('DR-4 / C2-3: a remote artifact renders in the same sandboxed frame as a local one', () => {
  it('sandbox="" exactly, srcdoc with CSP, no-referrer; the html is never in the app document', async () => {
    answer((op) =>
      op === 'artifacts'
        ? { status: 200, json: { artifacts: [{ name: 'r.html', size: 2, mtime: 'm' }] } }
        : { status: 200, json: { name: 'r.html', size: 2, html: '<p id="remote-marker">remote</p><script>parent.x=1</script>' } },
    );
    render(<ArtifactPanel paneId="p1" name="r.html" />);
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    const f = document.querySelector('iframe')!;
    expect(f.getAttribute('sandbox')).toBe('');
    expect(f.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(f.getAttribute('src')).toBeNull();
    expect(f.getAttribute('srcdoc') ?? '').toContain('Content-Security-Policy');
    expect(f.getAttribute('srcdoc') ?? '').toContain('remote-marker');
    expect(document.getElementById('remote-marker')).toBeNull();
    noLocal();
  });
});

describe('DR-5: closed on a remote session', () => {
  it('apiFetch for any other path fails closed: not available on a remote session, nothing fetched', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('LOCAL', { status: 200 }));
    const { apiFetch: realApiFetch } = (await vi.importActual('./auth')) as typeof import('./auth');
    for (const p of ['/api/env', '/api/devices', 'api/ports', '/api/control/status', '/api/control/archived']) {
      const res = await realApiFetch(p);
      expect(res.ok, p).toBe(false);
      expect(await res.text(), p).toMatch(/not available on a remote session/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(remoteFetchBlocked()).toBe(true);
    fetchSpy.mockRestore();
  });

  it('tab completion does not ask this Mac (its shell pid is a remote one)', async () => {
    expect(completionAvailable()).toBe(false);
    expect(await getCompletions({ shellPid: 42, token: 'gi', isFirstToken: true } as never)).toEqual([]);
    expect(local.completion.get).not.toHaveBeenCalled();
  });

  it('the meeting report opener is off (the report path is on the remote machine)', () => {
    expect(canOpenMeetingReport()).toBe(false);
  });

  it('remote setup (this Mac) says it is not available and calls nothing', () => {
    render(<RemoteSetupView onClose={() => {}} />);
    expect(screen.getByText(/not available on a remote session/i)).toBeInTheDocument();
    for (const f of Object.values(local.remoteSetup)) expect(f).not.toHaveBeenCalled();
  });
});
