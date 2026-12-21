import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useNeedsYouNotify, needsYouPanes } from './useNeedsYouNotify';
import { answerApproval } from '../utils/approvals';
import { useStore } from '../store';
import type { PaneSnapshot, PendingApproval, WorkspaceSnapshot } from '../types';

// Sprint 0.2.20 S1 G1b desktop half, renderer side: tell the main process
// which panes need the user (daemon meta attention=needs_you) whenever that
// set changes, and select a pane when its notification is clicked.

const sendCommand = vi.fn();
vi.mock('../utils/commands', async (orig) => ({
  ...(await orig<typeof import('../utils/commands')>()),
  sendCommand: (...args: unknown[]) => sendCommand(...args),
}));

const p = (id: string, meta?: Record<string, string>, title = 'claude') => ({ id, title, meta }) as PaneSnapshot;

function snap(panes: PaneSnapshot[]): WorkspaceSnapshot {
  return {
    tabs: [{ id: 't', title: 't', active_pane_id: panes[0]?.id || '', lanes: [{ id: 'l', flex: 1, active_pane_id: '', pane_groups: [{ id: 'g', active_pane_id: '', panes }] }] }],
    active_tab_id: 't',
    active_pane_id: '',
  } as WorkspaceSnapshot;
}

function bridge() {
  const update = vi.fn().mockResolvedValue(undefined);
  let focusCb: ((id: string) => void) | null = null;
  const off = vi.fn();
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    needsYou: {
      update,
      onFocus: (cb: (id: string) => void) => {
        focusCb = cb;
        return off;
      },
    },
  };
  return { update, off, click: (id: string) => focusCb?.(id) };
}

afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  sendCommand.mockReset();
  act(() => useStore.setState({ snapshot: null }));
});

describe('needsYouPanes', () => {
  it('lists only panes whose meta says needs_you, with title and reason', () => {
    const s = snap([p('a', { attention: 'needs_you', 'attention.reason': 'approval' }), p('b', {}), p('c', { attention: 'needs-you' })]);
    expect(needsYouPanes(s)).toEqual([{ id: 'a', title: 'claude', reason: 'approval' }]);
    expect(needsYouPanes(null)).toEqual([]);
  });
});

describe('useNeedsYouNotify', () => {
  it('sends the set when it changes, not on every snapshot', () => {
    const b = bridge();
    act(() => useStore.setState({ snapshot: snap([p('a', {})]) }));
    const { unmount } = renderHook(() => useNeedsYouNotify());
    expect(b.update).toHaveBeenLastCalledWith([]);
    act(() => useStore.setState({ snapshot: snap([p('a', { attention: 'needs_you', 'attention.reason': 'question' })]) }));
    expect(b.update).toHaveBeenLastCalledWith([{ id: 'a', title: 'claude', reason: 'question' }]);
    const calls = b.update.mock.calls.length;
    act(() => useStore.setState({ snapshot: snap([p('a', { attention: 'needs_you', 'attention.reason': 'question' })]) }));
    expect(b.update.mock.calls.length).toBe(calls);
    unmount();
  });

  it('a notification click selects that pane in the window and on the daemon', () => {
    const b = bridge();
    const focus = vi.spyOn(useStore.getState(), 'focusPane');
    const { unmount } = renderHook(() => useNeedsYouNotify());
    b.click('a');
    expect(focus).toHaveBeenCalledWith('a');
    expect(sendCommand).toHaveBeenCalledWith('focus_pane_by_id', { id: 'a' });
    focus.mockRestore();
    unmount();
    expect(b.off).toHaveBeenCalled();
  });

  it('does nothing outside the desktop app (no bridge)', () => {
    act(() => useStore.setState({ snapshot: snap([p('a', { attention: 'needs_you' })]) }));
    const { unmount } = renderHook(() => useNeedsYouNotify());
    unmount();
    expect(sendCommand).not.toHaveBeenCalled();
  });
});

// Sprint 0.2.28 DESKTOP-NOTIFY (0.2.30 merged sprint): the renderer tells main
// which request a pane is waiting on (a plain yes/no approval this window
// holds), and answers a notification button through the one approval path.
describe('DESKTOP-NOTIFY renderer half', () => {
  const held = (paneId: string, requestId: string, choices: { label: string; description: string }[] = []): PendingApproval => ({
    pane_id: paneId,
    request: { request_id: requestId, orchestrator_id: 'o', tool_call_id: 'c', type: 'bash', description: 'ls', choices },
  });
  afterEach(() => act(() => useStore.setState({ approvalInbox: [], pendingApproval: null, mode: 'normal' })));

  it('an approval pane carries the request id this window holds; a multiple-choice ask does not', () => {
    const s = snap([
      p('a', { attention: 'needs_you', 'attention.reason': 'approval' }),
      p('b', { attention: 'needs_you', 'attention.reason': 'approval' }),
      p('c', { attention: 'needs_you', 'attention.reason': 'approval' }),
    ]);
    const inbox = [held('a', 'r1'), held('a', 'r2'), held('b', 'r3', [{ label: 'x', description: '' }])];
    expect(needsYouPanes(s, inbox)).toEqual([
      { id: 'a', title: 'claude', reason: 'approval', requestId: 'r1', kind: 'bash' },
      { id: 'b', title: 'claude', reason: 'approval' },
      { id: 'c', title: 'claude', reason: 'approval' },
    ]);
  });

  it("action sends the overlay's decision with the same request id", () => {
    act(() => useStore.setState({ approvalInbox: [held('a', 'r1'), held('b', 'r2')], pendingApproval: held('b', 'r2'), mode: 'approval' }));
    expect(answerApproval('a', 'r1', 'yes')).toBe(true);
    expect(sendCommand).toHaveBeenCalledWith('approval_response', { pane_id: 'a', request_id: 'r1', decision: 'yes', reason: '' });
    // the dialog still shows the other request; the answered one left the inbox
    expect(useStore.getState().approvalInbox.map((x) => x.request.request_id)).toEqual(['r2']);
    expect(useStore.getState().pendingApproval?.request.request_id).toBe('r2');
    expect(answerApproval('b', 'r2', 'no')).toBe(true);
    expect(sendCommand).toHaveBeenLastCalledWith('approval_response', { pane_id: 'b', request_id: 'r2', decision: 'no', reason: '' });
    expect(useStore.getState().pendingApproval).toBeNull();
  });

  it('stale request answered once', () => {
    act(() => useStore.setState({ approvalInbox: [held('a', 'r1'), held('c', 'r9', [{ label: 'x', description: '' }])] }));
    expect(answerApproval('a', 'r1', 'yes')).toBe(true);
    expect(answerApproval('a', 'r1', 'no')).toBe(false);
    expect(answerApproval('a', 'gone', 'yes')).toBe(false);
    // a multiple-choice ask is never answered yes/no from outside its dialog
    expect(answerApproval('c', 'r9', 'yes')).toBe(false);
    expect(sendCommand).toHaveBeenCalledTimes(1);
  });

  it('the hook sends the request id and answers a button from main', () => {
    const b = bridge();
    let decideCb: ((d: unknown) => void) | null = null;
    const offDecide = vi.fn();
    (window as unknown as { electronAPI: { needsYou: Record<string, unknown> } }).electronAPI.needsYou.onDecide = (cb: (d: unknown) => void) => {
      decideCb = cb;
      return offDecide;
    };
    act(() =>
      useStore.setState({ approvalInbox: [held('a', 'r1')], snapshot: snap([p('a', { attention: 'needs_you', 'attention.reason': 'approval' })]) }),
    );
    const { unmount } = renderHook(() => useNeedsYouNotify());
    expect(b.update).toHaveBeenLastCalledWith([{ id: 'a', title: 'claude', reason: 'approval', requestId: 'r1', kind: 'bash' }]);
    decideCb!({ paneId: 'a', requestId: 'r1', decision: 'yes' });
    decideCb!({ paneId: 'a', requestId: 'r1', decision: 'yes' });
    decideCb!({ paneId: 'a', requestId: 'r1', decision: 'yes_always' });
    expect(sendCommand.mock.calls.filter((c) => c[0] === 'approval_response')).toHaveLength(1);
    unmount();
    expect(offDecide).toHaveBeenCalled();
  });
});
