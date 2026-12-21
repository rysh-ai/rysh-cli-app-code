import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// Design 147 LAN-DOOR intake: the control dashboard has a LAN tab only in the desktop app (window.electronAPI.lan),
// and it opens the intake. The other tabs' views are stubbed; their own tests cover them.

vi.mock('../utils/commands', () => ({ sendCommand: vi.fn(), sendControlStatus: vi.fn() }));
vi.mock('./ChannelsView', () => ({ ChannelsView: () => null }));
vi.mock('./PairingsView', () => ({ PairingsView: () => null }));
vi.mock('./HumanoidsView', () => ({ HumanoidsView: () => null }));
vi.mock('./PackagesView', () => ({ PackagesView: () => null }));
vi.mock('./UsageHistoryView', () => ({ UsageHistoryView: () => null }));
vi.mock('./TeamInsightsView', () => ({ TeamInsightsView: () => null }));
vi.mock('./DevicesView', () => ({ DevicesView: () => null }));
vi.mock('./PortsView', () => ({ PortsView: () => null }));
vi.mock('./IssuesView', () => ({ IssuesView: () => null }));
vi.mock('../taskboard/TaskBoard', () => ({ TaskBoard: () => null }));

import { useStore } from '../store';
import { ControlDashboard } from './ControlDashboard';

const lan = {
  routes: async () => ({ ok: true, routes: [] }),
  pair: async () => ({ ok: false, code: 'failed' }),
  dial: async () => ({ ok: false, code: 'failed' }),
  send: async () => ({ ok: false, code: 'failed' }),
  close: async () => ({ ok: true }),
  forget: async () => ({ ok: true }),
  onFrame: () => () => {},
  onClosed: () => () => {},
};

beforeEach(() => {
  useStore.setState({ showDashboard: true, dashboardTab: 'channels', connected: false });
});

afterEach(() => {
  delete (window as any).electronAPI;
});

describe('ControlDashboard LAN tab', () => {
  it('shows the LAN tab in the desktop app and opens the intake', async () => {
    (window as any).electronAPI = { lan };
    render(<ControlDashboard />);
    fireEvent.click(screen.getByRole('button', { name: 'LAN' }));
    expect(useStore.getState().dashboardTab).toBe('lan');
    expect(await screen.findByLabelText('pairing link')).toBeInTheDocument();
  });

  it('has no LAN tab without the desktop lan api', () => {
    render(<ControlDashboard />);
    expect(screen.getByRole('button', { name: 'Devices' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'LAN' })).toBeNull();
  });
});
