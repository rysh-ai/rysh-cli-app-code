import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ApprovalsInbox } from './ApprovalsInbox';
import { useStore } from '../store';
import type { PendingApproval, WorkspaceSnapshot } from '../types';

// Sprint 0.2.21 S2 GV (approvals inbox, desktop + phone UI): one place that
// lists every approval waiting on this user. A held request is answered from
// here (it opens the approval dialog for that one); a pane the daemon marks as
// waiting, whose request reached this client before it connected, is a jump
// to that pane.

const sendCommand = vi.fn();
vi.mock('../utils/commands', () => ({ sendCommand: (...a: unknown[]) => sendCommand(...a) }));

const req = (id: string, pane: string, description: string): PendingApproval => ({
  pane_id: pane,
  request: { request_id: id, orchestrator_id: 'o', tool_call_id: 'c', type: 'bash', description, choices: [] },
});

function seed(inbox: PendingApproval[], panes: { id: string; title: string; meta?: Record<string, string> }[] = []) {
  act(() =>
    useStore.setState({
      approvalInbox: inbox,
      pendingApproval: null,
      mode: 'normal',
      snapshot: {
        tabs: [{ id: 't', title: 't', active_pane_id: '', lanes: [{ id: 'l', pane_groups: [{ id: 'g', panes }] }] }],
        active_tab_id: 't',
        active_pane_id: '',
      } as unknown as WorkspaceSnapshot,
    }),
  );
}

afterEach(() => {
  sendCommand.mockReset();
  act(() => useStore.setState({ approvalInbox: [], pendingApproval: null, mode: 'normal', snapshot: null }));
});

describe('ApprovalsInbox', () => {
  it('shows nothing when no approval is waiting', () => {
    seed([]);
    const { container } = render(<ApprovalsInbox />);
    expect(container.textContent).toBe('');
  });

  it('shows how many approvals wait, and lists them when opened', () => {
    seed([req('a', 'p1', 'Run: make deploy')], [
      { id: 'p1', title: 'builder' },
      { id: 'p2', title: 'deployer', meta: { attention: 'needs_you', 'attention.reason': 'approval' } },
    ]);
    render(<ApprovalsInbox />);
    const button = screen.getByRole('button', { name: /2 approvals waiting/i });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(button);

    const list = screen.getByRole('dialog', { name: /approvals waiting/i });
    expect(list.textContent).toContain('builder');
    expect(list.textContent).toContain('Run: make deploy');
    expect(list.textContent).toContain('deployer');
    expect(list.textContent).toContain('Waiting for approval in the pane');
  });

  it('says "1 approval" in the singular', () => {
    seed([req('a', 'p1', 'x')], [{ id: 'p1', title: 'builder' }]);
    render(<ApprovalsInbox />);
    expect(screen.getByRole('button', { name: /^1 approval waiting/i })).toBeTruthy();
  });

  it('Answer opens the approval dialog for that request and closes the list; nothing is sent yet', () => {
    seed([req('a', 'p1', 'first'), req('b', 'p2', 'second')], [{ id: 'p1', title: 'one' }, { id: 'p2', title: 'two' }]);
    render(<ApprovalsInbox />);
    fireEvent.click(screen.getByRole('button', { name: /approvals waiting/i }));

    fireEvent.click(screen.getAllByRole('button', { name: /^answer/i })[1]);

    expect(useStore.getState().pendingApproval?.request.request_id).toBe('b');
    expect(useStore.getState().mode).toBe('approval');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('Go to pane selects that pane on the daemon', () => {
    seed([], [{ id: 'p2', title: 'deployer', meta: { attention: 'needs_you', 'attention.reason': 'approval' } }]);
    render(<ApprovalsInbox />);
    fireEvent.click(screen.getByRole('button', { name: /approval waiting/i }));

    fireEvent.click(screen.getByRole('button', { name: /go to pane/i }));

    expect(sendCommand).toHaveBeenCalledWith('focus_pane_by_id', { id: 'p2' });
  });

  it('renders descriptions as text, never as markup', () => {
    seed([req('a', 'p1', '<img src=x onerror=alert(1)>')], [{ id: 'p1', title: '<b>pane</b>' }]);
    const { container } = render(<ApprovalsInbox />);
    fireEvent.click(screen.getByRole('button', { name: /approval waiting/i }));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('Escape closes the list', () => {
    seed([req('a', 'p1', 'x')], [{ id: 'p1', title: 'builder' }]);
    render(<ApprovalsInbox />);
    fireEvent.click(screen.getByRole('button', { name: /approval waiting/i }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

// The inbox is on both surfaces: the desktop window and the phone / browser UI.
describe('ApprovalsInbox is mounted', () => {
  it('in the desktop App and the MobileApp', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    for (const f of ['App.tsx', 'MobileApp.tsx']) {
      const src = readFileSync(join(__dirname, '..', f), 'utf8');
      expect(src, f).toMatch(/<ApprovalsInbox \/>/);
    }
  });
});
