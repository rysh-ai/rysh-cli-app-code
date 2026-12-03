import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// W5 browser half: the "Notify me on this device" toggle shows only where the daemon has push on and the browser
// can do it; a notification click lands on /?pane=<id>, which focuses that pane and opens the reply box.
const enablePush = vi.fn(async () => undefined);
const disablePush = vi.fn(async () => undefined);
const pushEnabled = vi.fn(async () => false);
let supported = true;
vi.mock('./webPush', () => ({
  enablePush: () => enablePush(),
  disablePush: () => disablePush(),
  pushEnabled: () => pushEnabled(),
  pushSupported: () => supported,
}));
const sendCommand = vi.fn();
vi.mock('../utils/commands', () => ({ sendCommand: (...a: unknown[]) => sendCommand(...a) }));
let needsYou = true;
vi.mock('../utils/paneAttention', () => ({ paneNeedsYou: () => (needsYou ? { reason: 'approval', since: 1 } : null) }));
vi.mock('../components/ReplyBox', () => ({
  ReplyBox: ({ paneId, onClose }: { paneId: string; onClose?: () => void }) => (
    <div data-testid="reply">reply to {paneId}<button onClick={onClose}>close</button></div>
  ),
}));
import { useStore } from '../store';
import { NotifyToggle, PaneReplyFromUrl } from './PushControls';

const env = (push: boolean) => ({
  isWeb: true, platform: 'linux', sessionName: 's', control: false, workspace: { path: '', name: '' },
  capabilities: { completion: true, workspaces: true, voice: false, webPane: false, restartDaemon: false, nativeOpen: false, push },
});

beforeEach(() => {
  supported = true;
  enablePush.mockClear();
  disablePush.mockClear();
  pushEnabled.mockResolvedValue(false);
});
afterEach(() => window.history.replaceState(null, '', '/'));

describe('NotifyToggle', () => {
  it('hidden without the daemon capability or browser support', () => {
    useStore.setState({ webEnv: env(false) } as never);
    const { container, unmount } = render(<NotifyToggle />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    useStore.setState({ webEnv: env(true) } as never);
    supported = false;
    expect(render(<NotifyToggle />).container).toBeEmptyDOMElement();
  });

  it('turns notifications on, then off; an error shows its sentence', async () => {
    useStore.setState({ webEnv: env(true) } as never);
    render(<NotifyToggle />);
    fireEvent.click(await screen.findByRole('button', { name: 'Notify me on this device' }));
    await waitFor(() => expect(enablePush).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications on: turn off' }));
    await waitFor(() => expect(disablePush).toHaveBeenCalled());
    enablePush.mockRejectedValueOnce(new Error('Notifications are blocked for this site in the browser settings.'));
    fireEvent.click(await screen.findByRole('button', { name: 'Notify me on this device' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Notifications are blocked');
  });
});

describe('PaneReplyFromUrl', () => {
  const snap = { tabs: [{ lanes: [{ pane_groups: [{ panes: [{ id: 'p-7', meta: {} }] }] }] }] };
  beforeEach(() => {
    needsYou = true;
    sendCommand.mockClear();
  });

  it('?pane=<id> of a pane that needs you: focuses it (here and on the daemon) and opens the reply box', () => {
    window.history.replaceState(null, '', '/?pane=p-7');
    const focusPane = vi.fn();
    useStore.setState({ focusPane, snapshot: snap } as never);
    render(<PaneReplyFromUrl />);
    expect(focusPane).toHaveBeenCalledWith('p-7');
    expect(sendCommand).toHaveBeenCalledWith('focus_pane_by_id', { id: 'p-7' });
    expect(screen.getByTestId('reply')).toHaveTextContent('reply to p-7');
    act(() => fireEvent.click(screen.getByRole('button', { name: 'close' })));
    expect(screen.queryByTestId('reply')).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('a pane that does not need you (a crafted link): focus only, no reply box', () => {
    needsYou = false;
    window.history.replaceState(null, '', '/?pane=p-7');
    const focusPane = vi.fn();
    useStore.setState({ focusPane, snapshot: snap } as never);
    render(<PaneReplyFromUrl />);
    expect(focusPane).toHaveBeenCalledWith('p-7');
    expect(screen.queryByTestId('reply')).toBeNull();
  });

  it("an open tab gets the service worker's message instead of a reload", () => {
    const focusPane = vi.fn();
    useStore.setState({ focusPane, snapshot: snap } as never);
    const listeners: Array<(e: MessageEvent) => void> = [];
    vi.stubGlobal('navigator', { serviceWorker: { addEventListener: (_t: string, fn: (e: MessageEvent) => void) => listeners.push(fn), removeEventListener: vi.fn() } });
    render(<PaneReplyFromUrl />);
    act(() => listeners[0]({ data: { type: 'rysh-push-open', pane: 'p-7' } } as MessageEvent));
    expect(focusPane).toHaveBeenCalledWith('p-7');
    expect(screen.getByTestId('reply')).toHaveTextContent('reply to p-7');
    vi.unstubAllGlobals();
  });

  // GV (0.2.21 S2): a push for a pane whose approval this client holds opens that approval in the dialog
  // (desktop's openApproval, the one answer path), not the reply box; another pane's approval stays queued.
  const held = (id: string, pane: string) => ({
    pane_id: pane,
    request: { request_id: id, orchestrator_id: 'o', tool_call_id: 'c', type: 'bash', description: 'rm -rf build', choices: [] },
  });

  it('?pane=<id> with a held approval for that pane: opens it in the approval dialog, no reply box', () => {
    window.history.replaceState(null, '', '/?pane=p-7');
    useStore.setState({ focusPane: vi.fn(), snapshot: snap, approvalInbox: [held('r1', 'p-9'), held('r2', 'p-7')], pendingApproval: null, mode: 'normal' } as never);
    render(<PaneReplyFromUrl />);
    const st = useStore.getState() as unknown as { pendingApproval: { pane_id: string; request: { request_id: string } } | null; mode: string; approvalInbox: unknown[] };
    expect(st.pendingApproval?.pane_id).toBe('p-7');
    expect(st.pendingApproval?.request.request_id).toBe('r2');
    expect(st.mode).toBe('approval');
    expect(st.approvalInbox).toHaveLength(2);
    expect(screen.queryByTestId('reply')).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('?pane=<id> with only another pane held: the reply box as before', () => {
    window.history.replaceState(null, '', '/?pane=p-7');
    useStore.setState({ focusPane: vi.fn(), snapshot: snap, approvalInbox: [held('r1', 'p-9')], pendingApproval: null, mode: 'normal' } as never);
    render(<PaneReplyFromUrl />);
    expect((useStore.getState() as unknown as { pendingApproval: unknown }).pendingApproval).toBeNull();
    expect(screen.getByTestId('reply')).toHaveTextContent('reply to p-7');
  });

  it('ignores a value that is not a pane id', () => {
    window.history.replaceState(null, '', '/?pane=%3Cscript%3E');
    const focusPane = vi.fn();
    useStore.setState({ focusPane, snapshot: snap } as never);
    const { container } = render(<PaneReplyFromUrl />);
    expect(focusPane).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });
});

describe('mounted on both surfaces', () => {
  it('App and MobileApp render the toggle and the pane reply; the phone also loads /api/env', async () => {
    const { readFileSync } = await import('fs');
    for (const f of ['src/App.tsx', 'src/MobileApp.tsx']) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).toContain('<NotifyToggle />');
      expect(src, f).toContain('<PaneReplyFromUrl />');
    }
    expect(readFileSync('src/MobileApp.tsx', 'utf8')).toContain('useWebBridge();');
  });
});
