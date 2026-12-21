import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { WebPaneView } from './WebPaneView';
import { useStore } from '../store';

// DESKTOP-REMOTE c3 (plan out/desktop-remote/c3-plan.md; security-lead-rysh-code 17070): on a remote session the
// desktop asks main for a REMOTE web pane, naming the route id, so main applies R-1 and the per-route partition (R-3).
// A local session asks exactly as before.

const ROUTE = '0123456789abcdef0123456789abcdef';

function fakeWebPane() {
  const fn = () => vi.fn(async (..._args: unknown[]) => ({ ok: true }));
  return {
    create: fn(), navigate: fn(), detach: fn(), destroy: fn(), syncAlive: fn(), goBack: fn(), goForward: fn(),
    reload: fn(), setBounds: fn(), toggleDevTools: fn(), getPageContent: fn(), captureScreenshot: fn(),
    executeAction: fn(), clearSession: fn(), importCookies: fn(), setSuppressed: fn(), hideAll: fn(), showAll: fn(),
    showOnly: fn(), setTopMost: fn(), onStatusUpdate: vi.fn(() => () => {}),
  };
}

let webPane: ReturnType<typeof fakeWebPane>;

beforeEach(() => {
  webPane = fakeWebPane();
  (window as unknown as { electronAPI: unknown }).electronAPI = { webPane };
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useStore.setState({ webBindings: { p1: { profile: 'work', url: 'https://example.com' } }, remoteRoute: null });
});
afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  useStore.setState({ webBindings: {}, remoteRoute: null });
  vi.unstubAllGlobals();
});

describe('WebPaneView on a remote session', () => {
  it('creates the pane as remote, naming the route id', () => {
    useStore.setState({ remoteRoute: { id: ROUTE, session: 'mini', host: '192.168.1.30' } });
    render(<WebPaneView paneId="p1" />);
    expect(webPane.create).toHaveBeenCalledTimes(1);
    expect(webPane.create.mock.calls[0]).toEqual(['p1', 'https://example.com', 'work', undefined, { remote: ROUTE }]);
  });

  it('a remote meeting pane is remote too', () => {
    useStore.setState({ remoteRoute: { id: ROUTE, session: 'mini', host: '192.168.1.30' } });
    render(<WebPaneView paneId="m1" meeting={{ url: 'https://meet.google.com/abc-defg-hij', profile: 'work' } as never} />);
    expect(webPane.create.mock.calls[0]).toEqual(['m1', 'https://meet.google.com/abc-defg-hij', 'work', undefined, { meeting: true, remote: ROUTE }]);
  });

  it('a local session creates the pane exactly as before', () => {
    render(<WebPaneView paneId="p1" />);
    expect(webPane.create.mock.calls[0]).toEqual(['p1', 'https://example.com', 'work']);
  });

  it('switching to a remote route re-creates the pane (never navigates the local one)', () => {
    const { rerender } = render(<WebPaneView paneId="p1" />);
    act(() => useStore.setState({ remoteRoute: { id: ROUTE, session: 'mini', host: '192.168.1.30' } }));
    rerender(<WebPaneView paneId="p1" />);
    expect(webPane.create).toHaveBeenCalledTimes(2);
    expect(webPane.create.mock.calls[1][4]).toEqual({ remote: ROUTE });
    expect(webPane.navigate).not.toHaveBeenCalled();
  });
});
