import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiBase, apiFetch, clearToken, setToken } from './auth';
import { sendCommand } from './commands';
import { clearRelayMode, getRelayMode, relayApiUrl, relayCall, relayModeFromLocation, setRelayMode } from './relayMode';
import { clearServerBase } from './serverBase';
import { useStore } from '../store';

// WEB-FULL a (on design 119 S3), R2 (security-lead-rysh-code row 15700): the bundle runs on the relay's own origin at
// /relay/<shareId>#t=<one-time ticket>. It strips the ticket from the address, trades it once at
// /relay-api/<shareId>/exchange for a session token it keeps in memory only (never storage, never the rysh.ai token),
// and sends every API call as one framed request to /relay-api/<shareId>/call with that token; the host's status
// comes back as the Response status.

const SHARE = 'b4c1d2e3-0000-4000-8000-000000000001';
const URL_ = `/relay-api/${SHARE}/call`;

function answer(status: number, body: unknown) {
  return new Response(JSON.stringify({ id: 'x', status, body }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

describe('relay mode (WEB-FULL a)', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });
  afterEach(() => {
    clearRelayMode();
    clearServerBase();
    clearToken();
    useStore.setState({ ws: null });
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  it('relay mode uses the relay API base', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => answer(200, { is_web: true }));
    vi.stubGlobal('fetch', fetchMock);
    setToken('jwt.payload.sig');
    setRelayMode({ shareId: SHARE, headers: async () => ({ Authorization: 'Bearer rysh-ai-access' }) });

    expect(relayApiUrl(SHARE)).toBe(URL_);
    const res = await apiFetch('/api/env');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(URL_);
    expect(init?.method).toBe('POST');
    const sent = JSON.parse(String(init?.body));
    expect(sent).toMatchObject({ kind: 'http', method: 'GET', path: '/api/env' });
    expect(typeof sent.id).toBe('string');
    expect(sent.id.length).toBeGreaterThan(0);
    expect(sent).not.toHaveProperty('sender');
    const h = new Headers(init?.headers);
    expect(h.get('Authorization')).toBe('Bearer rysh-ai-access');
    expect(h.get('X-Rysh-Token')).toBeNull();
    expect(JSON.stringify(init)).not.toContain('jwt.payload.sig');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ is_web: true });
    // apiBase is not the page path in relay mode: nothing is fetched relative to /relay/.
    expect(apiBase()).not.toBe(window.location.pathname);
  });

  it('the host status comes back as the Response status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer(501, undefined)));
    setRelayMode({ shareId: SHARE, headers: async () => ({}) });
    const res = await apiFetch('/api/devices');
    expect(res.status).toBe(501);
  });

  it('a socket read goes as a ws call to the relay API, never over a socket', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => answer(200, { request_id: 'r1', files: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const wsSend = vi.fn();
    useStore.setState({ ws: { readyState: 1, send: wsSend } as unknown as WebSocket });
    setRelayMode({ shareId: SHARE, headers: async () => ({}) });

    const direct = await relayCall({ kind: 'ws', action: 'diff_files', data: { request_id: 'r0', pane_id: 'p1' } });
    expect(direct.status).toBe(200);
    sendCommand('diff_files', { request_id: 'r1', pane_id: 'p1' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).toBe(URL_);
      expect(JSON.parse(String(init?.body))).toMatchObject({ kind: 'ws', action: 'diff_files', data: { pane_id: 'p1' } });
    }
    expect(wsSend).not.toHaveBeenCalled();
  });

  it('a share id that is not one path segment is refused', () => {
    for (const bad of ['', '../x', 'a/b', 'a?b', 'a#b']) {
      expect(() => setRelayMode({ shareId: bad, headers: async () => ({}) })).toThrow();
    }
  });

  it('the page trades the fragment ticket once and keeps the token in memory', async () => {
    const getItem = vi.fn((_key: string) => 'rysh-ai-access');
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem, setItem, removeItem: vi.fn() });
    vi.stubGlobal('sessionStorage', { getItem, setItem, removeItem: vi.fn() });
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      String(url).endsWith('/exchange')
        ? new Response(JSON.stringify({ token: 'relay-session-tok', expires_in: 600 }), { status: 200 })
        : answer(200, { is_web: true }),
    );
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState(null, '', `/relay/${SHARE}#t=one-time-ticket`);

    expect(await relayModeFromLocation()).toBe(true);
    // The ticket leaves the address bar (and so history and any later referrer) before it is spent.
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain('one-time-ticket');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [xurl, xinit] = fetchMock.mock.calls[0];
    expect(String(xurl)).toBe(`/relay-api/${SHARE}/exchange`);
    expect(xinit?.method).toBe('POST');
    expect(JSON.parse(String(xinit?.body))).toEqual({ ticket: 'one-time-ticket' });
    expect(new Headers(xinit?.headers).get('Authorization')).toBeNull();
    expect(xinit?.credentials).toBe('omit');

    await apiFetch('/api/env');
    const [, init] = fetchMock.mock.calls[1];
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer relay-session-tok');
    // Never the rysh.ai token, never storage.
    expect(getItem).not.toHaveBeenCalledWith('access_token');
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('rysh-ai-access');
    expect(setItem).not.toHaveBeenCalled();
  });

  it('no ticket, or a refused one, leaves relay mode off', async () => {
    const fetchMock = vi.fn(async () => new Response('{"error":"spent"}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState(null, '', `/relay/${SHARE}`);
    expect(await relayModeFromLocation()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getRelayMode()).toBeNull();

    window.history.replaceState(null, '', `/relay/${SHARE}#t=spent-ticket`);
    expect(await relayModeFromLocation()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getRelayMode()).toBeNull();
    expect(window.location.hash).toBe('');
  });
});
