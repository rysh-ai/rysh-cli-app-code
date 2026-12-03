import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useWebSocket } from './useWebSocket';
import { useStore } from '../store';

// Design 120 S1 (rysh-cli docs/ws-protocol.md §2.2): webpane_frame names the
// pane's controller and watchers, and webpane_control — sent only to the
// connection that took or released the lock — says whether this client holds
// it. Both reach the store; a dropped field would leave the header blind.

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

describe('useWebSocket web pane control lock', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', Object.assign(FakeWebSocket, { OPEN: 1 }));
    useStore.setState({ sidecarPort: null, webPaneFrames: {}, webPaneControl: {} });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useStore.setState({ ws: null, webPaneFrames: {}, webPaneControl: {} });
  });

  it('keeps the frame’s controller and watchers', () => {
    const { unmount } = renderHook(() => useWebSocket());
    const ws = FakeWebSocket.last!;
    ws.onopen?.();
    ws.onmessage?.({ data: JSON.stringify({ type: 'webpane_frame', data: { pane_id: 'p1', url: 'u', title: 't', screenshot: 'AAAA', source_width: 10, source_height: 10, controller: 'user:web:3', watchers: ['web:2', 'web:3'] } }) });
    const f = useStore.getState().webPaneFrames.p1;
    expect(f.controller).toBe('user:web:3');
    expect(f.watchers).toEqual(['web:2', 'web:3']);
    unmount();
  });

  it('records the lock this client holds, and forgets it on release', () => {
    const { unmount } = renderHook(() => useWebSocket());
    const ws = FakeWebSocket.last!;
    ws.onopen?.();
    ws.onmessage?.({ data: JSON.stringify({ type: 'webpane_control', data: { pane_id: 'p1', controller: 'user:web:3', yours: true } }) });
    expect(useStore.getState().webPaneControl.p1).toBe('user:web:3');
    ws.onmessage?.({ data: JSON.stringify({ type: 'webpane_control', data: { pane_id: 'p1', controller: 'agent', yours: false } }) });
    expect(useStore.getState().webPaneControl.p1).toBeUndefined();
    unmount();
  });
});
