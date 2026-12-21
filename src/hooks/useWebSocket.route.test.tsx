import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';
import { setToken, clearToken } from '../utils/auth';
import { RouteChooser, expectedTag, type Route } from '../utils/routeChooser';
import { clearRouteSet, routeWsUrl, setRouteSet } from '../utils/routeSocket';

// REMOTE-ROUTE (T3-REST gap G7, design 147): with a route set, the socket dials the route the chooser proved
// (lan first, then relay), each route with its own credential, and a closed socket re-probes, so the next dial
// takes the route that works now. The pane stays in the store across the switch and the re-seed refills it.

class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  constructor(public url: string, public protocols?: string | string[]) { FakeWebSocket.all.push(this); }
  send() {}
  close() {}
}

const SESSION = 'work';
const NONCE = new Uint8Array(16).fill(7);
const LAN: Route = { kind: 'lan', base: 'https://192.168.1.20:7443' };
const RELAY: Route = { kind: 'relay', base: '' };
const RELAY_WS = 'wss://rysh.ai/api/me/sessions/sh-1/ws';

function chooser(up: { lan: boolean; relay: boolean }) {
  const key = new Uint8Array(32).fill(3);
  const subtle = globalThis.crypto.subtle;
  return new RouteChooser({
    sessionName: SESSION,
    routeKey: key.slice(),
    routes: [LAN, RELAY],
    subtle,
    randomBytes: () => NONCE.slice(),
    probe: async (route) => (up[route.kind] ? expectedTag(subtle, key, SESSION, NONCE) : null),
  });
}

function doors() {
  let lan = 0;
  let relay = 0;
  return {
    lan: { protocols: async () => ['rysh.web.v1', `rysh.lan.device.d${++lan}`] },
    relay: { wsUrl: RELAY_WS, protocols: async () => ['rysh.web.v1', `rysh.web.ticket.r${++relay}`] },
  };
}

describe('useWebSocket with a route set (REMOTE-ROUTE)', () => {
  beforeEach(() => {
    FakeWebSocket.all = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    useStore.setState({ sidecarPort: null });
    setToken('jwt.payload.sig');
  });
  afterEach(() => {
    clearRouteSet();
    clearToken();
    vi.unstubAllGlobals();
  });

  it('dials the proven lan route with the lan credential, never the stored JWT', async () => {
    setRouteSet({ chooser: chooser({ lan: true, relay: true }), doors: doors() });
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    const ws = FakeWebSocket.all[0];
    expect(ws.url).toBe('wss://192.168.1.20:7443/ws?stream=1');
    expect(ws.protocols).toEqual(['rysh.web.v1', 'rysh.lan.device.d1']);
    expect(JSON.stringify(ws.protocols)).not.toContain('jwt.payload.sig');
    unmount();
  });

  it('a closed socket probes again: lan fails over to relay with the relay credential, the pane stays, and lan comes back with a fresh lan credential', async () => {
    const up = { lan: true, relay: true };
    const c = chooser(up);
    setRouteSet({ chooser: c, doors: doors() });
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    const lan = FakeWebSocket.all[0];
    lan.onopen?.();
    useStore.setState({ paneContent: { p1: { output: 'still here' } as never } });
    up.lan = false;
    lan.onclose?.();
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(2), { timeout: 4000 });
    const relay = FakeWebSocket.all[1];
    expect(relay.url).toBe(RELAY_WS);
    expect(relay.protocols).toEqual(['rysh.web.v1', 'rysh.web.ticket.r1']);
    expect(c.current?.kind).toBe('relay');
    expect((useStore.getState().paneContent.p1 as unknown as { output: string }).output).toBe('still here');
    up.lan = true;
    relay.onclose?.();
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(3), { timeout: 4000 });
    expect(FakeWebSocket.all[2].url).toBe('wss://192.168.1.20:7443/ws?stream=1');
    expect(FakeWebSocket.all[2].protocols).toEqual(['rysh.web.v1', 'rysh.lan.device.d2']);
    unmount();
  }, 12000);

  it('no route answers: no socket is opened', async () => {
    const c = chooser({ lan: false, relay: false });
    const choose = vi.spyOn(c, 'choose');
    setRouteSet({ chooser: c, doors: doors() });
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(choose).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(FakeWebSocket.all.length).toBe(0);
    unmount();
  });

  it('a route with no door is not dialled', async () => {
    const d = doors();
    setRouteSet({ chooser: chooser({ lan: true, relay: false }), doors: { relay: d.relay } });
    const { unmount } = renderHook(() => useWebSocket());
    await new Promise((r) => setTimeout(r, 100));
    expect(FakeWebSocket.all.length).toBe(0);
    unmount();
  });
});

describe('route set checks', () => {
  afterEach(() => clearRouteSet());

  it('refuses a relay door that is not wss://', () => {
    const c = chooser({ lan: true, relay: true });
    expect(() => setRouteSet({ chooser: c, doors: { relay: { wsUrl: 'ws://rysh.ai/x', protocols: async () => [] } } })).toThrow();
    expect(() => setRouteSet({ chooser: c, doors: { relay: { wsUrl: 'https://rysh.ai/x', protocols: async () => [] } } })).toThrow();
  });

  it('a lan socket URL comes from the proven https origin only', () => {
    expect(routeWsUrl(LAN)).toBe('wss://192.168.1.20:7443/ws?stream=1');
    expect(routeWsUrl({ kind: 'lan', base: 'https://host.local:7443/some/path?q=1' })).toBe('wss://host.local:7443/ws?stream=1');
    expect(routeWsUrl({ kind: 'lan', base: 'http://192.168.1.20:7443' })).toBeNull();
    expect(routeWsUrl({ kind: 'lan', base: 'https://user:pw@192.168.1.20' })).toBeNull();
    expect(routeWsUrl({ kind: 'lan', base: 'not a url' })).toBeNull();
    expect(routeWsUrl(RELAY)).toBeNull();
  });
});
