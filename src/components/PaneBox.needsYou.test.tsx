import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PaneBox } from './PaneBox';
import { useStore } from '../store';
import type { PaneSnapshot, WorkspaceSnapshot } from '../types';

// Sprint 0.2.19 W5 / review R1: a pane whose agent needs the user (daemon
// pane meta attention=needs_you) says so in its title bar, and offers a Reply
// that sends one line to it without focusing the terminal.

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const sendCommand = vi.fn();
vi.mock('../utils/commands', async (orig) => ({
  ...(await orig<typeof import('../utils/commands')>()),
  sendCommand: (...args: unknown[]) => sendCommand(...args),
}));

function paneWith(meta?: Record<string, string>): PaneSnapshot {
  return {
    id: 'p1',
    title: 'claude',
    flex: 1,
    mode: 'shell',
    output: '',
    status: '',
    last_command: '',
    provider_name: '',
    meta,
  } as PaneSnapshot;
}

function seed(pane: PaneSnapshot) {
  const snapshot = {
    tabs: [{ id: 't', title: 't', active_pane_id: 'p1', lanes: [{ id: 'l', flex: 1, active_pane_id: 'p1', pane_groups: [{ id: 'g', active_pane_id: 'p1', panes: [pane] }] }] }],
    active_tab_id: 't',
    active_pane_id: 'p1',
  } as WorkspaceSnapshot;
  act(() => {
    useStore.setState({ snapshot, connected: true, ws: { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket });
  });
}

afterEach(() => {
  sendCommand.mockReset();
  act(() => {
    useStore.setState({ snapshot: null, connected: false, ws: null });
  });
});

describe('PaneBox needs-you', () => {
  it('shows "needs you" with the reason in the title bar', () => {
    const p = paneWith({ attention: 'needs_you', 'attention.reason': 'approval' });
    seed(p);
    render(<PaneBox pane={p} isActive={false} inputMode={'shell' as never} pipelineActive={false} />);
    expect(screen.getByText(/needs you/i)).toBeInTheDocument();
    expect(screen.getByText(/approval/i)).toBeInTheDocument();
  });

  it('Reply opens a reply box that sends one line to this pane', () => {
    const p = paneWith({ attention: 'needs_you', 'attention.reason': 'question' });
    seed(p);
    render(<PaneBox pane={p} isActive={false} inputMode={'shell' as never} pipelineActive={false} />);
    fireEvent.click(screen.getByRole('button', { name: /^reply$/i }));
    const box = screen.getByRole('textbox', { name: /reply/i });
    fireEvent.change(box, { target: { value: 'yes' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sendCommand).toHaveBeenCalledWith('raw_key_input', { pane_id: 'p1', data: btoa('yes\r') });
    // sent: the box closes
    expect(screen.queryByRole('textbox', { name: /reply/i })).not.toBeInTheDocument();
  });

  it('no badge and no Reply when the pane does not need you', () => {
    const p = paneWith({});
    seed(p);
    render(<PaneBox pane={p} isActive={false} inputMode={'shell' as never} pipelineActive={false} />);
    expect(screen.queryByText(/needs you/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^reply$/i })).not.toBeInTheDocument();
  });
});
