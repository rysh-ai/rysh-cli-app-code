import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useElectronBridge } from './useElectronBridge';
import { useStore } from '../store';

// DESKTOP-REMOTE c4 L-7 / L-3 (plan out/desktop-remote/c4-plan.md; security-lead-rysh-code 17094): a workspace event
// of THIS Mac never tears down the remote session the window shows; main's lan:leave goes back to this Mac.

const R = { id: '0123456789abcdef0123456789abcdef', session: 'work', host: 'mini.local' };
type Info = { path: string; name: string; port: number };
let changed: ((i: Info) => void) | null;
let leave: (() => void) | null;

beforeEach(() => {
  changed = null;
  leave = null;
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    getPort: async () => 24242,
    voice: { getConfig: async () => ({ enabled: false }) },
    workspace: {
      getCurrent: async () => null,
      onChanged: (cb: (i: Info) => void) => { changed = cb; },
      removeChangedListener: () => {},
    },
    webPane: { onStatusUpdate: () => {}, removeStatusListener: () => {} },
    lan: { active: async () => ({ ok: true }), onLeave: (cb: () => void) => { leave = cb; return () => { leave = null; }; } },
  };
  useStore.setState({ remoteRoute: null, ws: null, sidecarPort: null, workspacePath: '', workspaceName: '' } as never);
});
afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  useStore.setState({ remoteRoute: null, ws: null, sidecarPort: null } as never);
});

describe('workspace-changed on a remote session (L-7)', () => {
  it('a local workspace change updates the local port and name but never closes the remote channel', async () => {
    const close = vi.fn();
    useStore.setState({ remoteRoute: R, ws: { close } as unknown as WebSocket });
    renderHook(() => useElectronBridge());
    await act(async () => {});
    act(() => changed?.({ path: '/Users/x/ws', name: 'ws', port: 31313 }));
    expect(close).not.toHaveBeenCalled();
    expect(useStore.getState().remoteRoute).toEqual(R);
    expect(useStore.getState().sidecarPort).toBe(31313);
  });
  it('a local detach (port 0) keeps the remote session', async () => {
    const close = vi.fn();
    useStore.setState({ remoteRoute: R, ws: { close } as unknown as WebSocket });
    renderHook(() => useElectronBridge());
    await act(async () => {});
    act(() => changed?.({ path: '', name: '', port: 0 }));
    expect(close).not.toHaveBeenCalled();
    expect(useStore.getState().remoteRoute).toEqual(R);
  });
  it('on a local session it is unchanged: the socket is closed to reconnect, port 0 clears the session', async () => {
    const close = vi.fn();
    useStore.setState({ ws: { close } as unknown as WebSocket });
    renderHook(() => useElectronBridge());
    await act(async () => {});
    act(() => changed?.({ path: '/Users/x/ws', name: 'ws', port: 31313 }));
    expect(close).toHaveBeenCalledTimes(1);
    useStore.setState({ ws: { close } as unknown as WebSocket });
    act(() => changed?.({ path: '', name: '', port: 0 }));
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe('lan:leave from main (L-3, L-7)', () => {
  it('goes back to this Mac', async () => {
    useStore.setState({ remoteRoute: R });
    renderHook(() => useElectronBridge());
    await act(async () => {});
    expect(leave).toBeTypeOf('function');
    act(() => leave?.());
    expect(useStore.getState().remoteRoute).toBeNull();
  });
});
