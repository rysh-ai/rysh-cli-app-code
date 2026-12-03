import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ReplyBox } from './ReplyBox';
import { useStore } from '../store';
import type { PaneSnapshot, WorkspaceSnapshot } from '../types';

// Sprint 0.2.19 W5 (W-G1, desktop half): when an agent needs the user, the user
// replies from a one-line box without first focusing the terminal. The reply
// goes to the pane exactly as typed keys would: the text and a carriage return
// as ONE raw input, so an agent prompt receives a whole line. A remote
// interactive pane takes the same bytes through the upstream forward, like
// PaneBox's own key handler.

function snapshotWith(pane: Partial<PaneSnapshot>): WorkspaceSnapshot {
  const p = {
    id: 'pane-1',
    title: 'claude',
    flex: 1,
    mode: 'prompt',
    output: '',
    status: 'waiting',
    last_command: '',
    provider_name: '',
    ...pane,
  } as PaneSnapshot;
  return {
    tabs: [
      {
        id: 't1',
        title: 'build',
        active_pane_id: p.id,
        lanes: [{ id: 'l1', flex: 1, active_pane_id: p.id, pane_groups: [{ id: 'g1', active_pane_id: p.id, panes: [p] }] }],
      },
    ],
    active_tab_id: 't1',
    active_pane_id: p.id,
  } as WorkspaceSnapshot;
}

function connect(pane: Partial<PaneSnapshot> = {}, open = true) {
  const send = vi.fn();
  act(() => {
    useStore.setState({
      snapshot: snapshotWith(pane),
      connected: open,
      ws: { readyState: open ? WebSocket.OPEN : WebSocket.CLOSED, send } as unknown as WebSocket,
    });
  });
  return send;
}

/** Every command sent, decoded: [action, params] with raw bytes as text. */
function sent(send: ReturnType<typeof vi.fn>) {
  return send.mock.calls.map((c) => {
    const m = JSON.parse(c[0] as string);
    const params = { ...m.data.params };
    for (const k of ['data', 'payload']) {
      if (typeof params[k] === 'string') {
        const bin = atob(params[k]);
        params[k] = new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
      }
    }
    return [m.data.action, params];
  });
}

function type(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: /reply/i }), { target: { value: text } });
}

afterEach(() => {
  act(() => {
    useStore.setState({ snapshot: null, connected: false, ws: null });
  });
});

describe('ReplyBox', () => {
  it('sends the text and Enter as one raw input to the pane', () => {
    const send = connect();
    render(<ReplyBox paneId="pane-1" />);
    type('yes, go ahead');
    fireEvent.keyDown(screen.getByRole('textbox', { name: /reply/i }), { key: 'Enter' });
    expect(sent(send)).toEqual([['raw_key_input', { pane_id: 'pane-1', data: 'yes, go ahead\r' }]]);
  });

  it('the Send button does the same', () => {
    const send = connect();
    render(<ReplyBox paneId="pane-1" />);
    type('ok');
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    expect(sent(send)).toEqual([['raw_key_input', { pane_id: 'pane-1', data: 'ok\r' }]]);
  });

  it('keeps non-ASCII text intact (UTF-8)', () => {
    const send = connect();
    render(<ReplyBox paneId="pane-1" />);
    type('evet, devam et — çok iyi ✓');
    fireEvent.keyDown(screen.getByRole('textbox', { name: /reply/i }), { key: 'Enter' });
    expect(sent(send)).toEqual([['raw_key_input', { pane_id: 'pane-1', data: 'evet, devam et — çok iyi ✓\r' }]]);
  });

  it('turns pasted newlines into spaces: one reply is one line', () => {
    const send = connect();
    render(<ReplyBox paneId="pane-1" />);
    // An <input> drops line breaks from a value set on it, so a multi-line
    // reply only arrives by paste; the paste must keep the words apart.
    const box = screen.getByRole('textbox', { name: /reply/i });
    fireEvent.paste(box, { clipboardData: { getData: () => 'first\nsecond\r\nthird' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sent(send)).toEqual([['raw_key_input', { pane_id: 'pane-1', data: 'first second third\r' }]]);
  });

  it('never sends an empty or blank reply', () => {
    const send = connect();
    render(<ReplyBox paneId="pane-1" />);
    fireEvent.keyDown(screen.getByRole('textbox', { name: /reply/i }), { key: 'Enter' });
    type('   ');
    fireEvent.keyDown(screen.getByRole('textbox', { name: /reply/i }), { key: 'Enter' });
    expect(send).not.toHaveBeenCalled();
  });

  it('Shift+Enter and IME composition do not send', () => {
    const send = connect();
    render(<ReplyBox paneId="pane-1" />);
    type('half');
    const box = screen.getByRole('textbox', { name: /reply/i });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 });
    expect(send).not.toHaveBeenCalled();
  });

  it('clears the box and calls onSent after sending', () => {
    connect();
    const onSent = vi.fn();
    render(<ReplyBox paneId="pane-1" onSent={onSent} />);
    type('done');
    fireEvent.keyDown(screen.getByRole('textbox', { name: /reply/i }), { key: 'Enter' });
    expect((screen.getByRole('textbox', { name: /reply/i }) as HTMLInputElement).value).toBe('');
    expect(onSent).toHaveBeenCalledWith('done');
  });

  it('a remote interactive pane gets the bytes through the upstream forward', () => {
    const send = connect({ remote_interactive: true, controlling_share_id: 'share-1' } as Partial<PaneSnapshot>);
    render(<ReplyBox paneId="pane-1" />);
    type('yes');
    fireEvent.keyDown(screen.getByRole('textbox', { name: /reply/i }), { key: 'Enter' });
    expect(sent(send)).toEqual([['remote_forward_command', { command_type: 'raw_keystroke', payload: 'yes\r' }]]);
  });

  it('is disabled and says so when not connected', () => {
    const send = connect({}, false);
    render(<ReplyBox paneId="pane-1" />);
    expect(screen.getByRole('textbox', { name: /reply/i })).toBeDisabled();
    expect(screen.getByText(/not connected/i)).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it('is disabled and says so when the pane is gone', () => {
    connect();
    render(<ReplyBox paneId="pane-gone" />);
    expect(screen.getByRole('textbox', { name: /reply/i })).toBeDisabled();
    expect(screen.getByText(/pane is closed/i)).toBeInTheDocument();
  });

  it('Escape and the close button call onClose', () => {
    connect();
    const onClose = vi.fn();
    render(<ReplyBox paneId="pane-1" onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('textbox', { name: /reply/i }), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('names the pane it replies to', () => {
    connect();
    render(<ReplyBox paneId="pane-1" paneName="claude · build" />);
    expect(screen.getByText(/claude · build/)).toBeInTheDocument();
  });
});
