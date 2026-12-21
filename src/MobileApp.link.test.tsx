import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import MobileApp from './MobileApp';
import { useStore } from './store';
import type { WorkspaceSnapshot } from './types';

// PHONE-REVIEW (rysh-mobile design out/rysh-mobile-phone-review-design.md R2): a "ready to review" push opens
// /mobile?pane=<id>&review=1 in the phone app. The page opens that pane with its Review strip once, then drops the query
// so a reload does not reopen it. A pane that is not in the snapshot leaves the normal view.
vi.mock('./hooks/useWebSocket', () => ({ useWebSocket: () => undefined }));
vi.mock('./utils/archiveApi', () => ({ archivePane: vi.fn(), unarchivePane: vi.fn(), listArchived: vi.fn(async () => []) }));
vi.mock('./components/MergeSection', () => ({ MergeSection: () => null }));
vi.mock('./components/DiffPanel', () => ({ DiffPanel: ({ paneId }: { paneId: string }) => <div data-testid="diff">{paneId}</div> }));

const pane = (id: string) => ({ id, title: id, flex: 1, mode: 'prompt', output: '', status: 'idle', last_command: '', provider_name: '', meta: { 'review.dir': '/w' } });
const SNAPSHOT = {
  tabs: [
    { id: 't1', title: 'build', active_pane_id: 'pane-1', lanes: [{ id: 'l1', flex: 1, active_pane_id: 'pane-1', pane_groups: [{ id: 'g1', active_pane_id: 'pane-1', panes: [pane('pane-1')] }] }] },
    { id: 't2', title: 'docs', active_pane_id: 'pane-2', lanes: [{ id: 'l2', flex: 1, active_pane_id: 'pane-2', pane_groups: [{ id: 'g2', active_pane_id: 'pane-2', panes: [pane('pane-2')] }] }] },
  ],
  active_tab_id: 't1',
  active_pane_id: 'pane-1',
} as unknown as WorkspaceSnapshot;

function at(url: string) {
  window.history.replaceState(null, '', url);
  act(() => {
    useStore.setState({ snapshot: SNAPSHOT, connected: true, ws: { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket });
  });
  render(<MobileApp />);
}

// The pane screen mounts PaneBox, which watches its size; jsdom has no ResizeObserver (as MobileApp.test.tsx W2).
beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  window.history.replaceState(null, '', '/mobile');
  act(() => useStore.setState({ snapshot: null, connected: false, ws: null }));
});

describe('MobileApp — a link from the phone app', () => {
  it('?pane=<id>&review=1 opens that pane with its Review strip, then drops the query', async () => {
    at('/mobile?pane=pane-2&review=1');
    expect(await screen.findByTestId('diff')).toHaveTextContent('pane-2');
    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe('/mobile');
  });

  it('?pane=<id> opens that pane without the Review strip', async () => {
    at('/mobile?pane=pane-2');
    expect(screen.queryByTestId('diff')).toBeNull();
    expect(screen.queryByText('build')).toBeNull(); // not on the tab list: the pane view of tab docs is open
    expect(screen.getByText('docs')).toBeTruthy(); // its TopBar subtitle
    expect(window.location.search).toBe('');
  });

  it('a pane that is not in the snapshot leaves the tab list', () => {
    at('/mobile?pane=pane-9&review=1');
    expect(screen.getByText('docs')).toBeTruthy();
    expect(screen.queryByTestId('diff')).toBeNull();
  });
});
