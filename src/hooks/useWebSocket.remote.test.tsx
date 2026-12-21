import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';

// Design 147 slice c1 DESKTOP-REMOTE: in the desktop app, a remote route opened from the LAN tab drives the session
// through the main-process lan door (a numbered channel, route id only), not ws://127.0.0.1:<sidecarPort>. With no
// remote route the local sidecar path is unchanged.

class FakeWebSocket {
  static urls: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 0;
  constructor(public url: string) { FakeWebSocket.urls.push(url); }
  send() {}
  close() {}
}

let dials: string[];
let closes: number[];
let frameCb: ((ch: number, f: string) => void) | null;

function fakeLan() {
  return {
    routes: async () => ({ ok: true, routes: [] }),
    pair: async () => ({ ok: false, code: 'failed' }),
    dial: async (id: string) => { dials.push(id); return { ok: true, channel: 9 }; },
    send: async () => ({ ok: true }),
    close: async (ch: number) => { closes.push(ch); return { ok: true }; },
    forget: async () => ({ ok: true }),
    onFrame: (cb: (ch: number, f: string) => void) => { frameCb = cb; return () => { frameCb = null; }; },
    onClosed: () => () => {},
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('useWebSocket remote route (desktop)', () => {
  beforeEach(() => {
    FakeWebSocket.urls = [];
    dials = [];
    closes = [];
    frameCb = null;
    vi.stubGlobal('WebSocket', Object.assign(FakeWebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }));
    (window as unknown as { electronAPI: unknown }).electronAPI = { lan: fakeLan() };
    useStore.setState({ sidecarPort: null, remoteRoute: null, ws: null, connected: false });
  });
  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    useStore.setState({ sidecarPort: null, remoteRoute: null, ws: null, connected: false });
    vi.unstubAllGlobals();
  });

  it('dials the remote route through the lan door and opens no local socket', async () => {
    useStore.setState({ sidecarPort: 24242, remoteRoute: { id: 'r1', session: 'work', host: '192.168.1.20' } });
    const { unmount } = renderHook(() => useWebSocket());
    await tick();
    expect(dials).toEqual(['r1']);
    expect(FakeWebSocket.urls).toEqual([]);
    expect(useStore.getState().connected).toBe(true);
    frameCb?.(9, JSON.stringify({ type: 'pane_vt', data: { pane_id: 'p1', rows: 1 } }));
    expect(useStore.getState().paneVT['p1']).toBeTruthy();
    unmount();
    expect(closes).toEqual([9]);
  });

  it('with no remote route keeps the local sidecar socket', async () => {
    useStore.setState({ sidecarPort: 24242 });
    const { unmount } = renderHook(() => useWebSocket());
    await tick();
    expect(dials).toEqual([]);
    expect(FakeWebSocket.urls).toEqual(['ws://127.0.0.1:24242/ws?stream=1']);
    unmount();
  });

  it('connects to a remote route even when no local sidecar runs', async () => {
    useStore.setState({ remoteRoute: { id: 'r2', session: 'mini', host: '192.168.1.30' } });
    const { unmount } = renderHook(() => useWebSocket());
    await tick();
    await new Promise((r) => setTimeout(r, 250));
    expect(dials).toEqual(['r2']);
    unmount();
  });
});

describe('store remote route', () => {
  afterEach(() => useStore.setState({ remoteRoute: null, ws: null, snapshot: null }));

  it('opening a remote route closes the current socket and clears the old session view', () => {
    const close = vi.fn();
    useStore.setState({ ws: { close } as unknown as WebSocket, snapshot: { tabs: [] } as never, connected: true });
    useStore.getState().openRemoteRoute({ id: 'r1', session: 'work', host: '192.168.1.20' });
    const s = useStore.getState();
    expect(close).toHaveBeenCalledTimes(1);
    expect(s.remoteRoute).toEqual({ id: 'r1', session: 'work', host: '192.168.1.20' });
    expect(s.snapshot).toBeNull();
    expect(s.ws).toBeNull();
    expect(s.connected).toBe(false);
  });

  it('back to this Mac clears the remote route and its view', () => {
    const close = vi.fn();
    useStore.setState({ remoteRoute: { id: 'r1', session: 'w', host: 'h' }, ws: { close } as unknown as WebSocket });
    useStore.getState().openRemoteRoute(null);
    expect(close).toHaveBeenCalledTimes(1);
    expect(useStore.getState().remoteRoute).toBeNull();
  });

  it('clearSession (detach) also drops the remote route', () => {
    useStore.setState({ remoteRoute: { id: 'r1', session: 'w', host: 'h' } });
    useStore.getState().clearSession();
    expect(useStore.getState().remoteRoute).toBeNull();
  });
});
