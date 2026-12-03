import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';
import { sendMeetingCommand } from '../meeting/controls';

// E17 (k2), MTG-6: the `meeting_reply` frame from the daemon reaches the
// meeting panel's waiting request — the routing hook beside meeting_token.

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

describe('useWebSocket meeting_reply', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', Object.assign(FakeWebSocket, { OPEN: 1 }));
    useStore.setState({ sidecarPort: null });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useStore.setState({ ws: null });
  });

  it('routes a meeting_reply frame to the request for that meeting and verb', async () => {
    const { unmount } = renderHook(() => useWebSocket());
    const ws = FakeWebSocket.last!;
    ws.onopen?.();
    useStore.setState({ ws: ws as unknown as WebSocket });

    const p = sendMeetingCommand('m-bbbbbb', 'pause');
    expect(JSON.parse(ws.sent[ws.sent.length - 1])).toEqual({
      type: 'command',
      data: { action: 'meeting_command', params: { id: 'm-bbbbbb', verb: 'pause' } },
    });
    ws.onmessage?.({ data: JSON.stringify({ type: 'meeting_reply', data: { id: 'm-bbbbbb', verb: 'pause', reply: { state: 'paused' } } }) });
    await expect(p).resolves.toMatchObject({ state: 'paused' });
    unmount();
  });
});

// Sprint 0.2.19: `approval_resolved` (rysh-cli ws-protocol.md §2) is pushed
// when a request is answered anywhere — another client, the TUI, or withdrawn
// by an interrupt. A client with that request's dialog open closes it, so
// nobody answers a dead request. Any other dialog stays as it is.
describe('useWebSocket approval_resolved', () => {
  const pending = (requestId: string) => ({
    pane_id: 'pane-1',
    request: {
      request_id: requestId,
      orchestrator_id: 'orc-1',
      tool_call_id: 'call-1',
      type: 'bash',
      description: 'Run: rm -rf build/',
      choices: [],
    },
  });
  const resolved = (requestId: string, paneId = 'pane-1') =>
    JSON.stringify({
      type: 'approval_resolved',
      data: { pane_id: paneId, request_id: requestId, decision: 'no', reason: 'withdrawn: interrupted' },
    });

  beforeEach(() => {
    vi.stubGlobal('WebSocket', Object.assign(FakeWebSocket, { OPEN: 1 }));
    useStore.setState({ sidecarPort: null });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useStore.setState({ ws: null, pendingApproval: null, approvalError: null, mode: 'normal' });
  });

  function open() {
    const hook = renderHook(() => useWebSocket());
    const ws = FakeWebSocket.last!;
    ws.onopen?.();
    return { ws, unmount: hook.unmount };
  }

  it('closes the open dialog for the resolved request', () => {
    const { ws, unmount } = open();
    useStore.setState({ pendingApproval: pending('req-7'), mode: 'approval' });

    ws.onmessage?.({ data: resolved('req-7') });

    expect(useStore.getState().pendingApproval).toBeNull();
    expect(useStore.getState().mode).toBe('normal');
    unmount();
  });

  it('keeps a dialog for a different request open', () => {
    const { ws, unmount } = open();
    useStore.setState({ pendingApproval: pending('req-8'), mode: 'approval' });

    ws.onmessage?.({ data: resolved('req-7') });

    expect(useStore.getState().pendingApproval?.request.request_id).toBe('req-8');
    expect(useStore.getState().mode).toBe('approval');
    unmount();
  });

  it('keeps a dialog whose pane differs, even with the same request id', () => {
    const { ws, unmount } = open();
    useStore.setState({ pendingApproval: pending('req-7'), mode: 'approval' });

    ws.onmessage?.({ data: resolved('req-7', 'pane-2') });

    expect(useStore.getState().pendingApproval?.request.request_id).toBe('req-7');
    expect(useStore.getState().mode).toBe('approval');
    unmount();
  });

  it('leaves the mode alone when no dialog is open (this client answered it)', () => {
    const { ws, unmount } = open();
    useStore.setState({ pendingApproval: null, mode: 'pane' });

    ws.onmessage?.({ data: resolved('req-7') });

    expect(useStore.getState().pendingApproval).toBeNull();
    expect(useStore.getState().mode).toBe('pane');
    unmount();
  });

  it('sends nothing back: a resolved request is never answered', () => {
    const { ws, unmount } = open();
    useStore.setState({ ws: ws as unknown as WebSocket, pendingApproval: pending('req-7'), mode: 'approval' });
    const before = ws.sent.length;

    ws.onmessage?.({ data: resolved('req-7') });

    expect(ws.sent.slice(before).map((s) => JSON.parse(s).data?.action)).not.toContain('approval_response');
    unmount();
  });
});

// Sprint 0.2.20 G3a: the socket hands diff review replies and events to diffApi.
describe('useWebSocket diff review routing', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', Object.assign(FakeWebSocket, { OPEN: 1 }));
    useStore.setState({ sidecarPort: null });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useStore.setState({ ws: null });
  });

  it('a diff_files reply resolves the request that asked for it', async () => {
    const { diffFiles } = await import('../utils/diffApi');
    const { unmount } = renderHook(() => useWebSocket());
    const ws = FakeWebSocket.last!;
    ws.onopen?.();
    useStore.setState({ ws: ws as unknown as WebSocket });
    const p = diffFiles('pane-1');
    const sentMsg = JSON.parse(ws.sent[ws.sent.length - 1]);
    expect(sentMsg.data.action).toBe('diff_files');
    const id = sentMsg.data.params.request_id;
    ws.onmessage?.({ data: JSON.stringify({ type: 'diff_files', data: { request_id: id, pane_id: 'pane-1', repo: 'app', token: 't', files: [], truncated: false } }) });
    await expect(p).resolves.toMatchObject({ repo: 'app', token: 't' });
    unmount();
  });

  it('diff_changed reaches diffApi listeners', async () => {
    const { onDiffEvent } = await import('../utils/diffApi');
    const { unmount } = renderHook(() => useWebSocket());
    const ws = FakeWebSocket.last!;
    ws.onopen?.();
    const seen: unknown[] = [];
    const off = onDiffEvent((e) => seen.push(e));
    ws.onmessage?.({ data: JSON.stringify({ type: 'diff_changed', data: { pane_id: 'pane-1' } }) });
    off();
    expect(seen).toEqual([{ type: 'diff_changed', paneId: 'pane-1' }]);
    unmount();
  });
});
