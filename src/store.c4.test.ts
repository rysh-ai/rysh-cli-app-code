import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from './store';

// DESKTOP-REMOTE c4 L-1 (plan out/desktop-remote/c4-plan.md; security-lead-rysh-code 17094): the renderer tells
// main which route it now shows, by id only, so main can refuse Restart / company connect and title the window.

const R = { id: '0123456789abcdef0123456789abcdef', session: 'work', host: 'mini.local' };
let active: ReturnType<typeof vi.fn>;

beforeEach(() => {
  active = vi.fn(async () => ({ ok: true }));
  (window as unknown as { electronAPI: unknown }).electronAPI = { lan: { active } };
  useStore.setState({ remoteRoute: null, ws: null });
});
afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  useStore.setState({ remoteRoute: null, ws: null });
});

describe('store remote route tells main (L-1)', () => {
  it('opening a route names its id only', () => {
    useStore.getState().openRemoteRoute(R);
    expect(active).toHaveBeenCalledTimes(1);
    expect(active).toHaveBeenCalledWith(R.id);
  });
  it('back to this Mac says null', () => {
    useStore.setState({ remoteRoute: R });
    useStore.getState().openRemoteRoute(null);
    expect(active).toHaveBeenCalledWith(null);
  });
  it('clearSession on a remote session says null too', () => {
    useStore.setState({ remoteRoute: R });
    useStore.getState().clearSession();
    expect(active).toHaveBeenCalledWith(null);
  });
  it('the browser build (no electronAPI) is unchanged', () => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    expect(() => useStore.getState().openRemoteRoute(R)).not.toThrow();
    expect(useStore.getState().remoteRoute).toEqual(R);
  });
});
