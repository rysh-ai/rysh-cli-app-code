import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';
import { clearRelayMode, onRelayEnded, relayModeFromLocation } from '../utils/relayMode';

// WEB-FULL b1 (sprint 0.2.30): the relay page's live pane output. On the relay origin the page opens
// GET /relay-api/<shareId>/ws, and the server streams the share's typed frames: {"type":"output","data":
// "<the host's share frame as JSON text>"}. The share's layout frame becomes the page's snapshot and a per-mode
// output frame lands in its pane; nothing else on that socket reaches the store. A 4401 close is the session's end
// (token expiry, sign-out): the page says so and does not reconnect.
// REMOTE-ROUTE b (16147 condition 3): each connect first asks POST /relay-api/<shareId>/socket-ticket with the session
// token and opens the socket on that one-time ticket only (rysh.ticket.<ticket> next to rysh.share.v2); the session
// token never rides on the socket.

const SHARE = 'b4c1d2e3-0000-4000-8000-000000000001';

class FakeWebSocket {
  static all: FakeWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  sent: string[] = [];
  constructor(public url: string, public protocols?: string | string[]) { FakeWebSocket.all.push(this); }
  send(data: string) { this.sent.push(data); }
  close() {}
}

const share = (frame: unknown) => ({ data: JSON.stringify({ type: 'output', data: JSON.stringify(frame) }) });

const TAB = {
  id: 't1',
  title: 'main',
  active_pane_id: 'p1',
  lanes: [{ id: 'l1', flex: 1, active_pane_id: 'p1', pane_groups: [{ id: 'g1', active_pane_id: 'p1', panes: [{ id: 'p1', alias: 'shell' }] }] }],
};

let tickets = 0;

async function relayPage() {
  tickets = 0;
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
    String(url).endsWith('/socket-ticket')
      ? new Response(JSON.stringify({ ticket: `sock-${++tickets}`, expires_in: 60 }), { status: 200 })
      : new Response(JSON.stringify({ token: 'relay-session-tok', expires_in: 600 }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  window.history.replaceState(null, '', `/relay/${SHARE}#t=one-time-ticket`);
  expect(await relayModeFromLocation()).toBe(true);
  return fetchMock;
}

/** Lets the socket ticket's fetch settle under the fake timers. */
async function settle() {
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
}

describe('useWebSocket on the relay page (WEB-FULL b1)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    FakeWebSocket.all = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    useStore.setState({ paneContent: {}, snapshot: null, sidecarPort: null, ws: null });
  });
  afterEach(() => {
    clearRelayMode();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    window.history.replaceState(null, '', '/');
  });

  it('opens the relay socket on a one-time socket ticket, never the session token', async () => {
    const fetchMock = await relayPage();
    const { unmount } = renderHook(() => useWebSocket());
    await settle();
    expect(FakeWebSocket.all.length).toBe(1);
    const ws = FakeWebSocket.all[0];
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    expect(ws.url).toBe(`${proto}//${window.location.host}/relay-api/${SHARE}/ws`);
    expect(ws.protocols).toEqual(['rysh.share.v2', 'rysh.ticket.sock-1']);
    expect(ws.url + JSON.stringify(ws.protocols)).not.toContain('relay-session-tok');
    expect(ws.url).not.toContain('one-time-ticket');
    const ask = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/socket-ticket'));
    expect(ask?.[0]).toBe(`/relay-api/${SHARE}/socket-ticket`);
    expect((ask?.[1] as RequestInit).method).toBe('POST');
    expect((ask?.[1] as RequestInit).credentials).toBe('omit');
    expect(new Headers((ask?.[1] as RequestInit).headers).get('Authorization')).toBe('Bearer relay-session-tok');
    unmount();
  });

  it('the layout frame becomes the snapshot and a per-mode frame lands in its pane; nothing else does', async () => {
    await relayPage();
    const { unmount } = renderHook(() => useWebSocket());
    await settle();
    const ws = FakeWebSocket.all[0];
    ws.onopen?.();
    ws.onmessage?.(share({ type: 'layout', share_id: SHARE, entity_type: 'session', alias: 'mine', tab: TAB }));
    const snap = useStore.getState().snapshot;
    expect(snap?.tabs.map((t) => t.id)).toEqual(['t1']);
    expect(snap?.active_tab_id).toBe('t1');
    expect(snap?.active_pane_id).toBe('p1');

    ws.onmessage?.(share({ type: 'text', mode: 'shell', share_id: SHARE, pane_id: 'p1', pane_alias: 'shell', text: 'hello\n' }));
    // The merged frame repeats the per-mode one: taken once, not twice.
    ws.onmessage?.(share({ type: 'text', share_id: SHARE, pane_id: 'p1', pane_alias: 'shell', text: 'hello\n' }));
    // A daemon message sent straight down this socket is not a share frame: dropped.
    ws.onmessage?.({ data: JSON.stringify({ type: 'pane_output', data: { pane_id: 'p1', mode: 'shell', text: 'NOT-A-SHARE-FRAME' } }) });
    ws.onmessage?.({ data: JSON.stringify({ type: 'snapshot', data: { tabs: [], active_tab_id: '', active_pane_id: '' } }) });
    // Frames this page does not render yet, and junk: dropped.
    ws.onmessage?.(share({ type: 'raw', share_id: SHARE, pane_id: 'p1', data: 'aGk=' }));
    ws.onmessage?.(share({ type: 'text', mode: 'shell', pane_id: '', text: 'no pane' }));
    ws.onmessage?.(share({ type: 'text', mode: 'shell', pane_id: 'p1', text: 7 }));
    ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: '{not json' }) });
    ws.onmessage?.({ data: JSON.stringify({ type: 'presence', viewers: 1 }) });
    ws.onmessage?.({ data: 'garbage' });
    vi.advanceTimersByTime(600);

    expect(useStore.getState().paneContent.p1?.output).toBe('hello\n');
    expect(useStore.getState().snapshot?.tabs.map((t) => t.id)).toEqual(['t1']);
    unmount();
  });

  it('a 4401 close ends the relay session and does not reconnect; another close reconnects', async () => {
    await relayPage();
    const ended = vi.fn();
    onRelayEnded(ended);
    const { unmount } = renderHook(() => useWebSocket());
    await settle();
    FakeWebSocket.all[0].onopen?.();
    FakeWebSocket.all[0].onclose?.({ code: 1006 });
    vi.advanceTimersByTime(2500);
    await settle();
    expect(FakeWebSocket.all.length).toBe(2);
    // Each connect spends its own ticket.
    expect(FakeWebSocket.all[1].protocols).toEqual(['rysh.share.v2', 'rysh.ticket.sock-2']);
    expect(ended).not.toHaveBeenCalled();

    FakeWebSocket.all[1].onclose?.({ code: 4401 });
    vi.advanceTimersByTime(10_000);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.all.length).toBe(2);
    unmount();
  });
});
