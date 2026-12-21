import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';
import { RouteChooser, expectedTag, type Route } from '../utils/routeChooser';
import { clearRouteSet, setRouteSet } from '../utils/routeSocket';

// REMOTE-ROUTE b ROUTE-UP (design 147): while the socket is on the relay, the chooser's watch() (on `online` and on the
// page becoming visible) may prove lan again. The socket then moves to lan at once: the relay socket is closed on
// purpose (not a failure, so no re-probe), and the next dial takes the route just proven, with no 2 s wait. Only a
// proven route of another kind moves it, and only while its choose() is still the newest.

class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  closed = 0;
  constructor(public url: string, public protocols?: string | string[]) { FakeWebSocket.all.push(this); }
  send() {}
  close() {
    this.closed++;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ code: 1000 }), 0);
  }
}

const SESSION = 'work';
const NONCE = new Uint8Array(16).fill(5);
const LAN: Route = { kind: 'lan', base: 'https://192.168.1.20:7443' };
const RELAY: Route = { kind: 'relay', base: '' };
const RELAY_WS = 'wss://relay.rysh.test/relay-api/sh-1/ws';
const LAN_WS = 'wss://192.168.1.20:7443/ws?stream=1';

function chooser(up: { lan: boolean; relay: boolean }, probes: Route['kind'][]) {
  const key = new Uint8Array(32).fill(4);
  const subtle = globalThis.crypto.subtle;
  return new RouteChooser({
    sessionName: SESSION,
    routeKey: key.slice(),
    routes: [LAN, RELAY],
    subtle,
    randomBytes: () => NONCE.slice(),
    probe: async (route) => {
      probes.push(route.kind);
      return up[route.kind] ? expectedTag(subtle, key, SESSION, NONCE) : null;
    },
  });
}

function doors() {
  let lan = 0;
  let relay = 0;
  return {
    lan: { protocols: async () => ['rysh.web.v1', `rysh.lan.device.d${++lan}`] },
    relay: { wsUrl: RELAY_WS, protocols: async () => ['rysh.share.v2', `rysh.ticket.r${++relay}`] },
  };
}

describe('ROUTE-UP: the socket moves from relay to lan when lan is proven again', () => {
  let unwatch: (() => void) | undefined;
  beforeEach(() => {
    FakeWebSocket.all = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    useStore.setState({ sidecarPort: null, ws: null });
  });
  afterEach(() => {
    unwatch?.();
    unwatch = undefined;
    clearRouteSet();
    vi.unstubAllGlobals();
  });

  it('on relay, lan proven by watch() closes the relay socket and dials lan at once, with no second probe', async () => {
    const up = { lan: false, relay: true };
    const probes: Route['kind'][] = [];
    const c = chooser(up, probes);
    setRouteSet({ chooser: c, doors: doors() });
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    const relay = FakeWebSocket.all[0];
    expect(relay.url).toBe(RELAY_WS);
    relay.onopen?.();

    unwatch = c.watch(window, document);
    up.lan = true;
    probes.length = 0;
    window.dispatchEvent(new Event('online'));
    // Well under the 2 s retry: the move does not wait for it.
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(2), { timeout: 1000 });
    expect(relay.closed).toBe(1);
    const lan = FakeWebSocket.all[1];
    expect(lan.url).toBe(LAN_WS);
    expect(lan.protocols).toEqual(['rysh.web.v1', 'rysh.lan.device.d1']);
    // The watch's own probe proved lan; the dial took it without asking again.
    expect(probes).toEqual(['lan']);
    expect(c.current?.kind).toBe('lan');

    // The deliberate close is not a failure: nothing else is dialled.
    await new Promise((r) => setTimeout(r, 300));
    expect(FakeWebSocket.all.length).toBe(2);
    expect(lan.closed).toBe(0);
    unmount();
  });

  it('a proof of the route already in use changes nothing', async () => {
    const up = { lan: true, relay: true };
    const c = chooser(up, []);
    setRouteSet({ chooser: c, doors: doors() });
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    const lan = FakeWebSocket.all[0];
    expect(lan.url).toBe(LAN_WS);
    lan.onopen?.();
    unwatch = c.watch(window, document);
    window.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 300));
    expect(FakeWebSocket.all.length).toBe(1);
    expect(lan.closed).toBe(0);
    unmount();
  });

  it('after unmount a proven lan route moves nothing', async () => {
    const up = { lan: false, relay: true };
    const c = chooser(up, []);
    setRouteSet({ chooser: c, doors: doors() });
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    FakeWebSocket.all[0].onopen?.();
    unmount();
    unwatch = c.watch(window, document);
    up.lan = true;
    window.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 300));
    expect(FakeWebSocket.all.length).toBe(1);
  });
});

describe('RouteChooser.subscribe', () => {
  it('tells each listener the route a current choose() proved, never a stale one, and nothing after forget or unsubscribe', async () => {
    const up = { lan: true, relay: true };
    const c = chooser(up, []);
    const seen: (Route['kind'] | null)[] = [];
    const off = c.subscribe((r) => seen.push(r.kind));
    await c.choose();
    expect(seen).toEqual(['lan']);

    // A newer choose() wins: the older one's proof is not told.
    up.lan = false;
    const older = c.choose();
    up.lan = true;
    await Promise.all([older, c.choose()]);
    expect(seen).toEqual(['lan', 'lan']);

    // No proven route: nothing is told.
    up.lan = false;
    up.relay = false;
    await c.choose();
    expect(seen).toEqual(['lan', 'lan']);

    off();
    up.relay = true;
    await c.choose();
    expect(seen).toEqual(['lan', 'lan']);

    const again: Route['kind'][] = [];
    c.subscribe((r) => again.push(r.kind));
    c.forget();
    await c.choose();
    expect(again).toEqual([]);
  });
});
