import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';
import { sendCommand } from '../utils/commands';
import { clearRelayMode, onRelayEnded, relayModeFromLocation } from '../utils/relayMode';

// WEB-FULL b2 (sprint 0.2.30): on the relay page the session's panes are listed and typed into.
//   - Panes: when the relay socket opens the page reads the host's GET /api/layout (framed) as its snapshot; a share
//     layout frame then refreshes only its own tab, the others stay.
//   - Typing: submit_input goes framed to the host. The server lets a write through only with the take held by the
//     page's own sign-in, so a 403 is answered once by POST /relay-api/<id>/take (the session token as Bearer) and the
//     line sent again; a refused take sends nothing more, and a 401 ends the relay session.

const SHARE = 'b4c1d2e3-0000-4000-8000-000000000001';
const CALL = `/relay-api/${SHARE}/call`;
const TAKE = `/relay-api/${SHARE}/take`;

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

const tab = (id: string, pane: string) => ({
  id,
  title: id,
  active_pane_id: pane,
  lanes: [{ id: `${id}-l`, flex: 1, active_pane_id: pane, pane_groups: [{ id: `${id}-g`, active_pane_id: pane, panes: [{ id: pane }] }] }],
});

type Reply = (url: string, body: Record<string, unknown> | null) => Response;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const hostAnswer = (status: number, body: unknown) => json(200, { id: 'x', status, body });

/** The relay page with its session token, every later fetch answered by reply. */
async function relayPage(reply: Reply) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/exchange')) return json(200, { token: 'relay-session-tok', expires_in: 600 });
    if (String(url).endsWith('/socket-ticket')) return json(200, { ticket: 'sock-1', expires_in: 60 });
    const body = typeof init?.body === 'string' && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    return reply(String(url), body);
  });
  vi.stubGlobal('fetch', fetchMock);
  window.history.replaceState(null, '', `/relay/${SHARE}#t=one-time-ticket`);
  expect(await relayModeFromLocation()).toBe(true);
  fetchMock.mockClear();
  return fetchMock;
}

const sent = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map(([url, init]) => {
    const body = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : null;
    return { url: String(url), auth: new Headers(init?.headers).get('Authorization'), body };
  });

describe('relay page panes and typing (WEB-FULL b2)', () => {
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
    clearRelayMode();
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  it('typing without the take takes control once and sends the line again', async () => {
    let calls = 0;
    const fetchMock = await relayPage((url) => {
      if (url === TAKE) return json(200, { controller: true, expires_in: 600 });
      calls++;
      return calls === 1 ? json(403, { error: 'take control first' }) : hostAnswer(200, { sent: true });
    });
    sendCommand('submit_input', { text: 'ls -la', mode: 'shell', pane_id: 'p1' });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const s = sent(fetchMock);
    expect(s.map((x) => x.url)).toEqual([CALL, TAKE, CALL]);
    for (const x of s) expect(x.auth).toBe('Bearer relay-session-tok');
    expect(s[0].body).toMatchObject({ kind: 'ws', action: 'submit_input', data: { text: 'ls -la', mode: 'shell', pane_id: 'p1' } });
    expect(s[2].body).toMatchObject({ kind: 'ws', action: 'submit_input', data: { text: 'ls -la', mode: 'shell', pane_id: 'p1' } });
    expect(s[1].body).toBeNull();
    expect(s[1].url).not.toContain('relay-session-tok');
    expect(fetchMock.mock.calls[1][1]?.method).toBe('POST');
    expect(fetchMock.mock.calls[1][1]?.credentials).toBe('omit');
  });

  it('a refused take sends nothing more; a 401 on the take ends the relay session', async () => {
    let take = 403;
    const fetchMock = await relayPage((url) => (url === TAKE ? json(take, { error: 'sign in again' }) : json(403, { error: 'take control first' })));
    const ended = vi.fn();
    onRelayEnded(ended);
    sendCommand('submit_input', { text: 'ls', mode: 'shell', pane_id: 'p1' });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(sent(fetchMock).map((x) => x.url)).toEqual([CALL, TAKE]);
    expect(ended).not.toHaveBeenCalled();

    take = 401;
    fetchMock.mockClear();
    sendCommand('submit_input', { text: 'ls', mode: 'shell', pane_id: 'p1' });
    await waitFor(() => expect(ended).toHaveBeenCalledTimes(1));
    expect(sent(fetchMock).map((x) => x.url)).toEqual([CALL, TAKE]);
  });

  it('the socket opening reads the layout; a share layout frame refreshes only its own tab', async () => {
    const fetchMock = await relayPage((url, body) =>
      url === CALL && body?.kind === 'http' && body?.path === '/api/layout'
        ? hostAnswer(200, { tabs: [tab('t1', 'p1'), tab('t2', 'p2')], active_tab_id: 't1', active_pane_id: 'p1' })
        : hostAnswer(501, null),
    );
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    const ws = FakeWebSocket.all[0];
    ws.onopen?.();
    await waitFor(() => expect(useStore.getState().snapshot?.tabs.map((t) => t.id)).toEqual(['t1', 't2']));
    expect(sent(fetchMock).find((x) => x.url === CALL)?.body).toMatchObject({ kind: 'http', method: 'GET', path: '/api/layout' });

    const fresh = { ...tab('t1', 'p1'), title: 'renamed' };
    ws.onmessage?.({ data: JSON.stringify({ type: 'output', data: JSON.stringify({ type: 'layout', share_id: SHARE, entity_type: 'session', tab: fresh }) }) });
    const snap = useStore.getState().snapshot;
    expect(snap?.tabs.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(snap?.tabs[0].title).toBe('renamed');
    unmount();
  });
});
