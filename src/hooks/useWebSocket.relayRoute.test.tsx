// @vitest-environment-options {"url":"https://relay.rysh.test/"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';
import { expectedTag } from '../utils/routeChooser';
import { clearRouteSet, getRouteSet } from '../utils/routeSocket';
import { clearRelayMode, onRelayEnded, relayModeFromLocation, startRelayRoutes } from '../utils/relayMode';

// REMOTE-ROUTE b RELAY-WS (design 147, 16147 condition 3): the relay page keeps a route set like any client. With
// its session token (Authorization only) it reads its share's route key (GET /relay-api/<id>/route) and proves the
// relay route with the host's tag for its own nonce (GET /relay-api/<id>/probe?n=); then each connect asks a one-time
// socket ticket (POST /relay-api/<id>/socket-ticket) and opens wss://<relay origin>/relay-api/<id>/ws on it. The relay
// route's frames are the share's (relayShareMessage); the key stays in memory and is wiped when the session ends.

const SHARE = 'b4c1d2e3-0000-4000-8000-000000000002';
const ROOT = `/relay-api/${SHARE}`;
const KEY = new Uint8Array(32).fill(9);
const SESSION = 'laptop';

class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  constructor(public url: string, public protocols?: string | string[]) { FakeWebSocket.all.push(this); }
  send() {}
  close() {}
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const TAB = {
  id: 't1',
  title: 'main',
  active_pane_id: 'p1',
  lanes: [{ id: 'l1', flex: 1, active_pane_id: 'p1', pane_groups: [{ id: 'g1', active_pane_id: 'p1', panes: [{ id: 'p1' }] }] }],
};

interface Host {
  route: number;
  tagFor: (nonce: string) => Promise<string>;
}

/** The relay page signed in with its session token; the host's answers come from host. */
async function relayPage(host: Host) {
  let tickets = 0;
  const fetchMock = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.endsWith('/exchange')) return json(200, { token: 'relay-session-tok', expires_in: 600 });
    if (u === `${ROOT}/route`) {
      return host.route === 200 ? json(200, { share_id: SHARE, session_name: SESSION, route_key: b64url(KEY) }) : json(host.route, { error: 'no' });
    }
    if (u.startsWith(`${ROOT}/probe?n=`)) return json(200, { tag: await host.tagFor(u.slice(`${ROOT}/probe?n=`.length)) });
    if (u === `${ROOT}/socket-ticket`) return json(200, { ticket: `sock-${++tickets}`, expires_in: 60 });
    if (u === `${ROOT}/call`) return json(200, { id: 'x', status: 200, body: { tabs: [TAB], active_tab_id: 't1', active_pane_id: 'p1' } });
    return json(404, { error: 'unexpected' });
  });
  vi.stubGlobal('fetch', fetchMock);
  window.history.replaceState(null, '', `/relay/${SHARE}#t=one-time-ticket`);
  expect(await relayModeFromLocation()).toBe(true);
  return fetchMock;
}

const goodTag = (nonce: string) => expectedTag(globalThis.crypto.subtle, KEY, SESSION, unb64url(nonce));

const asked = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: (init as RequestInit | undefined)?.method ?? 'GET',
    auth: new Headers((init as RequestInit | undefined)?.headers).get('Authorization'),
    credentials: (init as RequestInit | undefined)?.credentials,
  }));

describe('the relay page on a route set (REMOTE-ROUTE b RELAY-WS)', () => {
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
    useStore.setState({ paneContent: {}, snapshot: null, sidecarPort: null, ws: null });
  });
  afterEach(() => {
    unwatch?.();
    unwatch = undefined;
    clearRouteSet();
    clearRelayMode();
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  it('proves the relay route with its session, then dials its share socket on a fresh one-time ticket each connect', async () => {
    const fetchMock = await relayPage({ route: 200, tagFor: goodTag });
    fetchMock.mockClear();
    unwatch = await startRelayRoutes();
    expect(getRouteSet()).not.toBeNull();
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    const ws = FakeWebSocket.all[0];
    expect(ws.url).toBe(`wss://relay.rysh.test${ROOT}/ws`);
    expect(ws.protocols).toEqual(['rysh.share.v2', 'rysh.ticket.sock-1']);
    expect(ws.url + JSON.stringify(ws.protocols)).not.toContain('relay-session-tok');

    const calls = asked(fetchMock);
    expect(calls.map((c) => `${c.method} ${c.url.replace(/n=.*/, 'n=')}`)).toEqual([
      `GET ${ROOT}/route`,
      `GET ${ROOT}/probe?n=`,
      `POST ${ROOT}/socket-ticket`,
    ]);
    for (const c of calls) {
      expect(c.auth).toBe('Bearer relay-session-tok');
      expect(c.credentials).toBe('omit');
      expect(c.url).not.toContain('relay-session-tok');
    }

    // The relay route's frames are the share's.
    ws.onopen?.();
    ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: JSON.stringify({ type: 'text', mode: 'shell', pane_id: 'p1', text: 'via relay\n' }) }) });
    ws.onmessage?.({ data: JSON.stringify({ type: 'pane_output', data: { pane_id: 'p1', mode: 'shell', text: 'NOT-A-SHARE-FRAME' } }) });
    await waitFor(() => expect(useStore.getState().paneContent.p1?.output).toBe('via relay\n'));

    ws.onclose?.({ code: 1006 });
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(2), { timeout: 4000 });
    expect(FakeWebSocket.all[1].protocols).toEqual(['rysh.share.v2', 'rysh.ticket.sock-2']);
    expect(useStore.getState().paneContent.p1?.output).not.toContain('NOT-A-SHARE-FRAME');
    unmount();
  }, 10000);

  it('a relay route whose tag does not match is not dialled and asks no ticket', async () => {
    const fetchMock = await relayPage({ route: 200, tagFor: async () => 'a-wrong-tag' });
    fetchMock.mockClear();
    unwatch = await startRelayRoutes();
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(asked(fetchMock).some((c) => c.url.includes('/probe?n='))).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    expect(FakeWebSocket.all.length).toBe(0);
    expect(asked(fetchMock).some((c) => c.url.endsWith('/socket-ticket'))).toBe(false);
    unmount();
  });

  it('with no route key the page keeps its plain relay socket, on a ticket too', async () => {
    await relayPage({ route: 504, tagFor: goodTag });
    unwatch = await startRelayRoutes();
    expect(getRouteSet()).toBeNull();
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    expect(FakeWebSocket.all[0].url).toBe(`wss://relay.rysh.test${ROOT}/ws`);
    expect(FakeWebSocket.all[0].protocols).toEqual(['rysh.share.v2', 'rysh.ticket.sock-1']);
    unmount();
  });

  it('a 4401 on the relay route ends the relay session: no reconnect, and the route set and its key are gone', async () => {
    await relayPage({ route: 200, tagFor: goodTag });
    const ended = vi.fn();
    onRelayEnded(ended);
    unwatch = await startRelayRoutes();
    const chooser = getRouteSet()?.chooser;
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    FakeWebSocket.all[0].onopen?.();
    FakeWebSocket.all[0].onclose?.({ code: 4401 });
    await new Promise((r) => setTimeout(r, 2500));
    expect(ended).toHaveBeenCalled();
    expect(FakeWebSocket.all.length).toBe(1);
    expect(getRouteSet()).toBeNull();
    expect(chooser?.current).toBeNull();
    unmount();
  }, 8000);
});
