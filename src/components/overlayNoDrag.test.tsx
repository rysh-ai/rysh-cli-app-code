import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// CTL-CLOSE (founder demo bug 2026-12-21): on the MacBook the control panel's X did nothing. The panel is fixed at
// top 0 and its header sits under Header.tsx's window drag strip (-webkit-app-region: drag); on macOS a drag region
// takes the click whatever the z-index. Every full-height overlay that starts at the top must be no-drag (the
// titlebar-no-drag class in index.css), and Escape closes the control panel, unless the key was typed in a pane.

vi.mock('../utils/commands', () => ({ sendCommand: vi.fn(), sendControlStatus: vi.fn() }));
vi.mock('./ChannelsView', () => ({ ChannelsView: () => null }));
vi.mock('./PairingsView', () => ({ PairingsView: () => null }));
vi.mock('./HumanoidsView', () => ({ HumanoidsView: () => null }));
vi.mock('./PackagesView', () => ({ PackagesView: () => null }));
vi.mock('./UsageHistoryView', () => ({ UsageHistoryView: () => null }));
vi.mock('./EmailThreadsView', () => ({ EmailThreadsView: () => null }));
vi.mock('./TeamInsightsView', () => ({ TeamInsightsView: () => null }));
vi.mock('./DevicesView', () => ({ DevicesView: () => null }));
vi.mock('./PortsView', () => ({ PortsView: () => null }));
vi.mock('./IssuesView', () => ({ IssuesView: () => null }));
vi.mock('./LanDoorView', () => ({ LanDoorView: () => null }));
vi.mock('../taskboard/TaskBoard', () => ({ TaskBoard: () => null }));
vi.mock('../utils/auth', () => ({ apiFetch: vi.fn(() => new Promise(() => {})) }));

import { useStore } from '../store';
import { ControlDashboard } from './ControlDashboard';
import { FileBrowser } from './FileBrowser';
import { PortsFromUrl } from './PortsFromUrl';

beforeEach(() => {
  useStore.setState({ showDashboard: true, dashboardTab: 'channels', connected: false });
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

const classes = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

describe('overlays at the top of the window take clicks on macOS (CTL-CLOSE)', () => {
  it('the control panel is out of the window drag region', () => {
    const { container } = render(<ControlDashboard />);
    expect(classes(container.firstElementChild)).toContain('titlebar-no-drag');
  });

  it('Escape closes the control panel', () => {
    render(<ControlDashboard />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(useStore.getState().showDashboard).toBe(false);
  });

  it('Escape typed in a pane outside the panel does not close it', () => {
    render(<ControlDashboard />);
    const pane = document.createElement('textarea');
    document.body.appendChild(pane);
    pane.focus();
    fireEvent.keyDown(pane, { key: 'Escape' });
    expect(useStore.getState().showDashboard).toBe(true);
    pane.remove();
  });

  it('the file browser is out of the window drag region', () => {
    render(<FileBrowser paneId="pane-1" onClose={vi.fn()} />);
    expect(classes(screen.getByTestId('file-browser'))).toContain('titlebar-no-drag');
  });

  it('the Ports sheet is out of the window drag region', () => {
    window.history.replaceState(null, '', '/#ports?preview=5173');
    render(<PortsFromUrl />);
    expect(classes(screen.getByRole('dialog', { name: 'Ports' }))).toContain('titlebar-no-drag');
  });
});
