import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';

// DESKTOP-REMOTE c3 R-4 (plan out/desktop-remote/c3-plan.md; security-lead-rysh-code 17070): import_cookies writes
// cookies the daemon supplies into a web-pane profile. From a remote daemon that is refused by name; from the local
// sidecar it is unchanged.

const ROUTE = '0123456789abcdef0123456789abcdef';
const COOKIES = [{ name: 'SID', value: 'v', domain: '.google.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }];

class FakeWebSocket {
  static last: FakeWebSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  constructor(public url: string) { FakeWebSocket.last = this; }
  send() {}
  close() {}
}

let frameCb: ((ch: number, f: string) => void) | null;
let importCookies: ReturnType<typeof vi.fn>;

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  frameCb = null;
  importCookies = vi.fn(async () => ({ set: 1, failed: 0 }));
  vi.stubGlobal('WebSocket', Object.assign(FakeWebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }));
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    webPane: { importCookies },
    lan: {
      dial: async () => ({ ok: true, channel: 9 }),
      send: async () => ({ ok: true }),
      close: async () => ({ ok: true }),
      onFrame: (cb: (ch: number, f: string) => void) => { frameCb = cb; return () => { frameCb = null; }; },
      onClosed: () => () => {},
    },
  };
  useStore.setState({ sidecarPort: null, remoteRoute: null, ws: null, connected: false });
});
afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  useStore.setState({ sidecarPort: null, remoteRoute: null, ws: null, connected: false });
  vi.unstubAllGlobals();
});

describe('R-4: import_cookies', () => {
  it('from a remote daemon is refused: importCookies is never called', async () => {
    useStore.setState({ remoteRoute: { id: ROUTE, session: 'mini', host: '192.168.1.30' } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { unmount } = renderHook(() => useWebSocket());
    await tick();
    frameCb?.(9, JSON.stringify({ type: 'import_cookies', data: { profile: 'work', cookies: COOKIES } }));
    await tick();
    expect(importCookies).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).toMatch(/import cookies is not available on a remote session/);
    unmount();
  });

  it('from the local sidecar is unchanged', async () => {
    useStore.setState({ sidecarPort: 24242 });
    const { unmount } = renderHook(() => useWebSocket());
    await tick();
    FakeWebSocket.last?.onmessage?.({ data: JSON.stringify({ type: 'import_cookies', data: { profile: 'work', cookies: COOKIES } }) });
    await tick();
    expect(importCookies).toHaveBeenCalledWith('work', COOKIES);
    unmount();
  });
});
