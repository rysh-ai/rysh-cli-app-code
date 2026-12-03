import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';
import { openApproval, submitApproval } from '../utils/approvals';
import type { PendingApproval } from '../types';

// Sprint 0.2.21 S2 GV: approvals queue in the inbox instead of replacing each
// other. The dialog shows one at a time; when it is answered (here or
// anywhere) the next one waiting opens.

class FakeWebSocket {
  static last: FakeWebSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  sent: string[] = [];
  constructor(public url: string) { FakeWebSocket.last = this; }
  send(s: string) { this.sent.push(s); }
  close() {}
}

const pending = (requestId: string, paneId = 'pane-1'): PendingApproval => ({
  pane_id: paneId,
  request: { request_id: requestId, orchestrator_id: 'orc-1', tool_call_id: 'call-1', type: 'bash', description: `step ${requestId}`, choices: [] },
});
const requestFrame = (p: PendingApproval) => JSON.stringify({ type: 'approval_request', data: p });
const resolvedFrame = (requestId: string, paneId = 'pane-1') =>
  JSON.stringify({ type: 'approval_resolved', data: { pane_id: paneId, request_id: requestId, decision: 'yes', reason: '' } });

const ids = () => useStore.getState().approvalInbox.map((p) => `${p.pane_id}/${p.request.request_id}`);
const openId = () => useStore.getState().pendingApproval?.request.request_id ?? null;

describe('approval inbox over the socket', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', Object.assign(FakeWebSocket, { OPEN: 1 }));
    useStore.setState({ sidecarPort: null, pendingApproval: null, approvalInbox: [], approvalError: null, mode: 'normal' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useStore.setState({ ws: null, pendingApproval: null, approvalInbox: [], approvalError: null, mode: 'normal' });
  });

  function open() {
    const hook = renderHook(() => useWebSocket());
    const ws = FakeWebSocket.last!;
    ws.onopen?.();
    useStore.setState({ ws: ws as unknown as WebSocket });
    return { ws, unmount: hook.unmount };
  }

  it('the first request opens the dialog and enters the inbox', () => {
    const { ws, unmount } = open();
    ws.onmessage?.({ data: requestFrame(pending('a')) });
    expect(openId()).toBe('a');
    expect(useStore.getState().mode).toBe('approval');
    expect(ids()).toEqual(['pane-1/a']);
    unmount();
  });

  it('a second request queues: it never replaces the dialog the user is reading', () => {
    const { ws, unmount } = open();
    ws.onmessage?.({ data: requestFrame(pending('a')) });
    ws.onmessage?.({ data: requestFrame(pending('b', 'pane-2')) });
    expect(openId()).toBe('a');
    expect(ids()).toEqual(['pane-1/a', 'pane-2/b']);
    unmount();
  });

  it('answering opens the next one waiting', () => {
    const { ws, unmount } = open();
    ws.onmessage?.({ data: requestFrame(pending('a')) });
    ws.onmessage?.({ data: requestFrame(pending('b', 'pane-2')) });

    submitApproval('yes');

    const sent = JSON.parse(ws.sent[ws.sent.length - 1]);
    expect(sent.data).toMatchObject({ action: 'approval_response', params: { pane_id: 'pane-1', request_id: 'a', decision: 'yes' } });
    expect(ids()).toEqual(['pane-2/b']);
    expect(openId()).toBe('b');
    expect(useStore.getState().mode).toBe('approval');
    unmount();
  });

  it('answering the last one closes the dialog (mode back to normal)', () => {
    const { ws, unmount } = open();
    ws.onmessage?.({ data: requestFrame(pending('a')) });
    submitApproval('no');
    expect(ids()).toEqual([]);
    expect(openId()).toBeNull();
    expect(useStore.getState().mode).toBe('normal');
    unmount();
  });

  it('a request answered elsewhere leaves the inbox; if it was open, the next one opens', () => {
    const { ws, unmount } = open();
    ws.onmessage?.({ data: requestFrame(pending('a')) });
    ws.onmessage?.({ data: requestFrame(pending('b', 'pane-2')) });

    ws.onmessage?.({ data: resolvedFrame('a') });

    expect(ids()).toEqual(['pane-2/b']);
    expect(openId()).toBe('b');
    unmount();
  });

  it('a queued request answered elsewhere just leaves the inbox', () => {
    const { ws, unmount } = open();
    ws.onmessage?.({ data: requestFrame(pending('a')) });
    ws.onmessage?.({ data: requestFrame(pending('b', 'pane-2')) });

    ws.onmessage?.({ data: resolvedFrame('b', 'pane-2') });

    expect(ids()).toEqual(['pane-1/a']);
    expect(openId()).toBe('a');
    unmount();
  });

  it('openApproval shows a chosen inbox entry; the one it replaces stays queued', () => {
    const { ws, unmount } = open();
    ws.onmessage?.({ data: requestFrame(pending('a')) });
    ws.onmessage?.({ data: requestFrame(pending('b', 'pane-2')) });

    openApproval(useStore.getState().approvalInbox[1]);

    expect(openId()).toBe('b');
    expect(useStore.getState().mode).toBe('approval');
    expect(ids()).toEqual(['pane-1/a', 'pane-2/b']);
    unmount();
  });

  it('openApproval refuses an entry that is no longer in the inbox (already answered)', () => {
    const { unmount } = open();
    openApproval(pending('gone'));
    expect(openId()).toBeNull();
    expect(useStore.getState().mode).toBe('normal');
    unmount();
  });
});
