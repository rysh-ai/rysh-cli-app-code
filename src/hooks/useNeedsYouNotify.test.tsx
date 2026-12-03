import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useNeedsYouNotify, needsYouPanes } from './useNeedsYouNotify';
import { useStore } from '../store';
import type { PaneSnapshot, WorkspaceSnapshot } from '../types';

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
