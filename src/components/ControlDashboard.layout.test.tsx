import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

// CTL-LAYOUT (founder bug 2026-12-21): the control panel was a fixed 560 px with a tab row that never wrapped, so
// Devices, Ports, Issues and LAN ran past the screen edge, even in a very wide window. jsdom has no layout, so these
// tests pin the layout contract on the classes: the panel grows with the window, the tab row wraps, the header and
// tab row never shrink, and the view area scrolls inside the panel.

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

import { useStore } from '../store';
import { ControlDashboard } from './ControlDashboard';

beforeEach(() => {
  (window as any).electronAPI = { lan: {} };
  useStore.setState({ showDashboard: true, dashboardTab: 'channels', connected: false });
});

afterEach(() => {
  delete (window as any).electronAPI;
});

const classes = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

describe('ControlDashboard layout', () => {
  it('the tab row wraps, so every tab (LAN last) stays on screen at any width', () => {
    render(<ControlDashboard />);
    const row = screen.getByRole('button', { name: 'LAN' }).parentElement;
    expect(classes(row)).toContain('flex-wrap');
    for (const b of Array.from(row!.querySelectorAll('button'))) expect(classes(b)).toContain('whitespace-nowrap');
  });

  it('the panel grows with a wide window and never passes the screen edge', () => {
    const { container } = render(<ControlDashboard />);
    const panel = container.firstElementChild as HTMLElement;
    expect(panel.style.width).toBe('');
    expect(classes(panel)).toContain('w-[clamp(560px,45vw,960px)]');
    expect(classes(panel)).toContain('max-w-[100vw]');
  });

  it('the header and tab row keep their height and the view area scrolls inside the panel', () => {
    render(<ControlDashboard />);
    const header = screen.getByText('rysh control').parentElement;
    const row = screen.getByRole('button', { name: 'LAN' }).parentElement;
    const view = row!.nextElementSibling;
    expect(classes(header)).toContain('shrink-0');
    expect(classes(row)).toContain('shrink-0');
    expect(classes(view)).toEqual(expect.arrayContaining(['min-h-0', 'overflow-auto']));
  });

  it('the close button has a name', () => {
    render(<ControlDashboard />);
    expect(screen.getByRole('button', { name: 'Close control panel' })).toBeInTheDocument();
  });
});
