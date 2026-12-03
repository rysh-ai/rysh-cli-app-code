import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';
import { apiBase, apiFetch, setToken, clearToken } from '../utils/auth';
import { clearServerBase, setServerBase } from '../utils/serverBase';

// FL-3 (rr-order-211; boat-web out/boat-web-fl3-design.md; security-lead ledger 426): rysh.ai's /fleet page mounts this
// bundle for a sandbox's rysh session. It sets a server base before mounting: HTTP calls go to the relay's
// /api/v1/workspaces/:ws/sandboxes/:id/web/ and the socket dials .../web/ws with a fresh one-time ticket on every
// connect (a reconnect asks for a new ticket, which re-checks the owner). No JWT from storage is offered there.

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

const BASE = '/api/v1/workspaces/ws-1/sandboxes/sb-1/web/';

describe('useWebSocket + apiFetch with a server base (FL-3 /fleet)', () => {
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
  });
  afterEach(() => {
    clearServerBase();
    clearToken();
    vi.unstubAllGlobals();
  });

  it('dials the relay WS with a fresh ticket per connect, never a stored JWT', async () => {
    setToken('jwt.payload.sig');
    let n = 0;
    setServerBase({ http: BASE, wsUrl: 'wss://rysh.ai' + BASE + 'ws', protocols: async () => ['rysh.web.v1', `rysh.web.ticket.t${++n}`] });
    const { unmount } = renderHook(() => useWebSocket());
    await waitFor(() => expect(FakeWebSocket.all.length).toBe(1));
    const ws = FakeWebSocket.all[0];
    expect(ws.url).toBe('wss://rysh.ai' + BASE + 'ws');
    expect(ws.protocols).toEqual(['rysh.web.v1', 'rysh.web.ticket.t1']);
    expect(JSON.stringify(ws.protocols)).not.toContain('jwt.payload.sig');
    unmount();
  });

  it('apiFetch sends HTTP calls under the relay base', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    setServerBase({ http: BASE, wsUrl: 'wss://rysh.ai' + BASE + 'ws', protocols: async () => [] });
    expect(apiBase()).toBe(BASE);
    await apiFetch('/api/env');
    await apiFetch('fs/list?path=.');
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual([BASE + 'api/env', BASE + 'fs/list?path=.']);
  });

  it('under the base, apiFetch sends the page headers (rysh.ai session) and never the stored in-sandbox JWT', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    setToken('jwt.payload.sig');
    setServerBase({ http: BASE, wsUrl: 'wss://rysh.ai' + BASE + 'ws', protocols: async () => [], httpHeaders: async () => ({ Authorization: 'Bearer rysh-ai-access' }) });
    await apiFetch('/api/env');
    const h = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(h.get('Authorization')).toBe('Bearer rysh-ai-access');
    expect(h.get('X-Rysh-Token')).toBeNull();
  });

  it('without a base, apiFetch keeps the stored JWT header as before', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    setToken('jwt.payload.sig');
    await apiFetch('/api/env');
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('X-Rysh-Token')).toBe('jwt.payload.sig');
  });

  it('a base that does not end with / is refused', () => {
    expect(() => setServerBase({ http: '/api/v1/x', wsUrl: 'wss://rysh.ai/x', protocols: async () => [] })).toThrow();
  });

  it('without a server base nothing changes: page origin /ws', () => {
    const { unmount } = renderHook(() => useWebSocket());
    expect(FakeWebSocket.all[0].url).toMatch(/\/ws\?stream=1$/);
    unmount();
  });
});

describe('serverBaseFromWindow (the /fleet page hands the base to the bundle)', () => {
  afterEach(() => {
    clearServerBase();
    delete (window as { __RYSH_SERVER_BASE__?: unknown }).__RYSH_SERVER_BASE__;
  });

  it('takes a base the page set on window before the bundle loads, and the entry reads it before rendering', async () => {
    const { serverBaseFromWindow, getServerBase } = await import('../utils/serverBase');
    (window as { __RYSH_SERVER_BASE__?: unknown }).__RYSH_SERVER_BASE__ = { http: BASE, wsUrl: 'wss://rysh.ai' + BASE + 'ws', protocols: async () => [] };
    serverBaseFromWindow();
    expect(getServerBase()?.http).toBe(BASE);
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const main = readFileSync(resolve(__dirname, '../main.tsx'), 'utf8');
    expect(main.indexOf('serverBaseFromWindow()')).toBeGreaterThan(-1);
    expect(main.indexOf('serverBaseFromWindow()')).toBeLessThan(main.indexOf('createRoot('));
  });

  it('nothing on window: no base', async () => {
    const { serverBaseFromWindow, getServerBase } = await import('../utils/serverBase');
    serverBaseFromWindow();
    expect(getServerBase()).toBeNull();
  });
});
