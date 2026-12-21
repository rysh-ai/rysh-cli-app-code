import { afterEach, describe, expect, it } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useElectronBridge } from './useElectronBridge';
import { useStore } from '../store';

// DESKTOP-FIRST-RUN (founder 2026-12-19): the window now shows at once and the
// main process opens the workspace behind it. Until main says which workspace
// is current (get-workspace waits for the boot), the app shows "starting", not
// the welcome screen with its buttons.

function fakeApi(current: Promise<{ path: string; name: string } | null>) {
  return {
    getPort: () => Promise.resolve(0),
    voice: { getConfig: () => Promise.resolve({ enabled: false }) },
    workspace: { getCurrent: () => current, onChanged: () => {}, removeChangedListener: () => {} },
    webPane: { onStatusUpdate: () => {}, removeStatusListener: () => {} },
  };
}

afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  useStore.setState({ workspaceBooting: false, workspacePath: null, workspaceName: null });
});

describe('useElectronBridge boot state', () => {
  it('is booting until main answers get-workspace, then shows the workspace', async () => {
    let answer!: (v: { path: string; name: string } | null) => void;
    const current = new Promise<{ path: string; name: string } | null>((r) => (answer = r));
    (window as unknown as { electronAPI: unknown }).electronAPI = fakeApi(current);
    renderHook(() => useElectronBridge());
    expect(useStore.getState().workspaceBooting).toBe(true);
    answer({ path: '/w', name: 'w' });
    await waitFor(() => expect(useStore.getState().workspaceBooting).toBe(false));
    expect(useStore.getState().workspacePath).toBe('/w');
  });

  it('stops booting when there is no workspace (the welcome screen is right then)', async () => {
    (window as unknown as { electronAPI: unknown }).electronAPI = fakeApi(Promise.resolve(null));
    renderHook(() => useElectronBridge());
    await waitFor(() => expect(useStore.getState().workspaceBooting).toBe(false));
    expect(useStore.getState().workspacePath).toBeNull();
  });

  it('stops booting if get-workspace fails', async () => {
    (window as unknown as { electronAPI: unknown }).electronAPI = fakeApi(Promise.reject(new Error('x')));
    renderHook(() => useElectronBridge());
    await waitFor(() => expect(useStore.getState().workspaceBooting).toBe(false));
  });

  it('is never booting in a plain browser', () => {
    renderHook(() => useElectronBridge());
    expect(useStore.getState().workspaceBooting).toBe(false);
  });
});
