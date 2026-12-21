import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LanDoorView } from './LanDoorView';
import { ConnectionStatus } from './ConnectionStatus';
import { useStore } from '../store';

// Design 147 LAN-DOOR intake (security-lead-rysh-code 16198): the pairing link comes only from the user's own
// paste into the field, never read from the clipboard or the page URL; host, session and fingerprint are shown
// and nothing is paired before the user presses Pair; an address already paired is named before a re-pair
// replaces its pin; forget asks first; bridge error codes show as words.

const FP = 'ab12'.repeat(16);
const CODE = '0f'.repeat(16);
const LINK = `https://192.168.1.20:7443/#fp=${FP}&pair=${CODE}&s=work`;

type Call = { name: string; args: unknown[] };
let calls: Call[];
let routes: { id: string; session: string; host: string }[];
let pairReply: { ok: true; route: unknown } | { ok: false; code: string };

function fakeLan() {
  const rec = (name: string, reply: () => unknown) => async (...args: unknown[]) => {
    calls.push({ name, args });
    return reply();
  };
  return {
    routes: rec('routes', () => ({ ok: true, routes })),
    pair: rec('pair', () => pairReply),
    dial: rec('dial', () => ({ ok: false, code: 'failed' })),
    send: rec('send', () => ({ ok: false, code: 'failed' })),
    close: rec('close', () => ({ ok: true })),
    forget: rec('forget', () => {
      routes = [];
      return { ok: true };
    }),
    onFrame: () => () => {},
    onClosed: () => () => {},
  };
}

beforeEach(() => {
  calls = [];
  routes = [{ id: 'a'.repeat(32), session: 'home', host: '10.0.0.5' }];
  pairReply = { ok: true, route: { id: 'b'.repeat(32), session: 'work', host: '192.168.1.20' } };
  (window as any).electronAPI = { lan: fakeLan() };
});

afterEach(() => {
  delete (window as any).electronAPI;
  window.history.replaceState(null, '', '/');
});

const names = () => calls.map((c) => c.name);

describe('LanDoorView (LAN-DOOR intake)', () => {
  it('lists the paired lan doors by session and address', async () => {
    render(<LanDoorView />);
    expect(await screen.findByText(/home on/)).toBeInTheDocument();
    expect(screen.getByText('10.0.0.5')).toBeInTheDocument();
    expect(names()).toEqual(['routes']);
  });

  it('a pasted link shows host, session and fingerprint, and pairs only on Pair with that exact link', async () => {
    render(<LanDoorView />);
    await screen.findByText(/home on/);
    fireEvent.change(screen.getByLabelText('pairing link'), { target: { value: LINK } });
    expect(screen.getByText('192.168.1.20')).toBeInTheDocument();
    expect(screen.getByText('work')).toBeInTheDocument();
    expect(screen.getByTestId('lan-fp').textContent).toBe(Array(16).fill('ab12').join(' '));
    // The code is in the field the user pasted into, and nowhere else on the screen.
    const shown = document.body.cloneNode(true) as HTMLElement;
    shown.querySelectorAll('textarea').forEach((t) => t.remove());
    expect(shown.textContent).toContain('192.168.1.20');
    expect(shown.textContent).not.toContain(CODE);
    expect(names()).toEqual(['routes']);
    routes = [...routes, { id: 'b'.repeat(32), session: 'work', host: '192.168.1.20' }];
    fireEvent.click(screen.getByRole('button', { name: 'Pair with 192.168.1.20' }));
    expect(await screen.findByText('Paired with work on 192.168.1.20.')).toBeInTheDocument();
    expect(calls.filter((c) => c.name === 'pair')).toEqual([{ name: 'pair', args: [LINK] }]);
    expect(names()).toEqual(['routes', 'pair', 'routes']);
    expect((screen.getByLabelText('pairing link') as HTMLTextAreaElement).value).toBe('');
  });

  it('a link that is not from ##rysh web pair offers no Pair button and calls nothing', async () => {
    render(<LanDoorView />);
    await screen.findByText(/home on/);
    // Which links are refused is held to main's parser in electron/lanLinkAgree.test.ts; here, what the view does.
    for (const bad of [LINK.replace('https:', 'http:'), 'hello']) {
      fireEvent.change(screen.getByLabelText('pairing link'), { target: { value: bad } });
      expect(screen.getByRole('alert').textContent).toBe('this is not a pairing link from ##rysh web pair');
      expect(screen.queryByRole('button', { name: /^Pair with/ })).toBeNull();
    }
    expect(names()).toEqual(['routes']);
  });

  it('names an address that is already paired before a re-pair replaces its certificate', async () => {
    render(<LanDoorView />);
    await screen.findByText(/home on/);
    fireEvent.change(screen.getByLabelText('pairing link'), { target: { value: LINK.replace('192.168.1.20', '10.0.0.5') } });
    expect(screen.getByRole('note').textContent).toMatch(/already paired \(home\).*replaces the\s+certificate/);
    fireEvent.change(screen.getByLabelText('pairing link'), { target: { value: LINK } });
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows the bridge error code as words and keeps the link', async () => {
    pairReply = { ok: false, code: 'pair_refused' };
    render(<LanDoorView />);
    await screen.findByText(/home on/);
    fireEvent.change(screen.getByLabelText('pairing link'), { target: { value: LINK } });
    fireEvent.click(screen.getByRole('button', { name: 'Pair with 192.168.1.20' }));
    expect(await screen.findByText('the pairing code was refused (wrong, used or expired)')).toBeInTheDocument();
    expect((screen.getByLabelText('pairing link') as HTMLTextAreaElement).value).toBe(LINK);
  });

  it('never takes a link from the clipboard or the page URL (16198)', async () => {
    const readText = vi.fn(async () => LINK);
    const read = vi.fn(async () => []);
    Object.defineProperty(navigator, 'clipboard', { value: { readText, read }, configurable: true });
    window.history.replaceState(null, '', `/?pair=1#fp=${FP}&pair=${CODE}&s=work`);
    render(<LanDoorView />);
    await screen.findByText(/home on/);
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      window.dispatchEvent(new Event('focus'));
    });
    expect((screen.getByLabelText('pairing link') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByRole('button', { name: /^Pair with/ })).toBeNull();
    expect(readText).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(names()).toEqual(['routes']);
  });

  it('forget asks first, then forgets that route id and reloads', async () => {
    render(<LanDoorView />);
    await screen.findByText(/home on/);
    fireEvent.click(screen.getByRole('button', { name: `forget ${'a'.repeat(32)}` }));
    expect(names()).toEqual(['routes']);
    fireEvent.click(screen.getByRole('button', { name: `confirm forget ${'a'.repeat(32)}` }));
    await waitFor(() => expect(screen.getByText('None yet.')).toBeInTheDocument());
    expect(calls.filter((c) => c.name === 'forget')).toEqual([{ name: 'forget', args: ['a'.repeat(32)] }]);
    expect(names()).toEqual(['routes', 'forget', 'routes']);
  });

  it('outside the desktop app says so and calls nothing', () => {
    delete (window as any).electronAPI;
    render(<LanDoorView />);
    expect(screen.getByText('Lan pairing is in the desktop app only.')).toBeInTheDocument();
    expect(screen.queryByLabelText('pairing link')).toBeNull();
    expect(calls).toEqual([]);
  });
});

// Design 147 slice c1 DESKTOP-REMOTE: Open drives that paired session from this app (the store's remote route; the
// socket goes through the lan door by route id). Back to this Mac returns to the local sidecar.
describe('LanDoorView open a remote session', () => {
  afterEach(() => useStore.setState({ remoteRoute: null, sidecarPort: null, connected: false }));

  it('Open sets the remote route to that paired door, and calls nothing on the bridge itself', async () => {
    render(<LanDoorView />);
    await screen.findByText(/home on/);
    fireEvent.click(screen.getByRole('button', { name: `open ${'a'.repeat(32)}` }));
    expect(useStore.getState().remoteRoute).toEqual({ id: 'a'.repeat(32), session: 'home', host: '10.0.0.5' });
    expect(names()).toEqual(['routes']);
  });

  it('shows the open remote session and Back to this Mac clears it', async () => {
    useStore.setState({ remoteRoute: { id: 'a'.repeat(32), session: 'home', host: '10.0.0.5' } });
    render(<LanDoorView />);
    await screen.findByText(/home on/);
    expect(screen.getByRole('status', { name: 'remote session' }).textContent).toContain('home on 10.0.0.5');
    fireEvent.click(screen.getByRole('button', { name: 'back to this Mac' }));
    expect(useStore.getState().remoteRoute).toBeNull();
  });

  it('forgetting the open route also leaves it', async () => {
    useStore.setState({ remoteRoute: { id: 'a'.repeat(32), session: 'home', host: '10.0.0.5' } });
    render(<LanDoorView />);
    await screen.findByText(/home on/);
    fireEvent.click(screen.getByRole('button', { name: `forget ${'a'.repeat(32)}` }));
    fireEvent.click(screen.getByRole('button', { name: `confirm forget ${'a'.repeat(32)}` }));
    await waitFor(() => expect(useStore.getState().remoteRoute).toBeNull());
  });
});

describe('ConnectionStatus with a remote route', () => {
  afterEach(() => useStore.setState({ remoteRoute: null, sidecarPort: null, connected: false }));

  it('a dropped remote session shows reconnecting even with no local sidecar', () => {
    useStore.setState({ remoteRoute: { id: 'r', session: 's', host: 'h' }, sidecarPort: null, connected: false });
    render(<ConnectionStatus />);
    expect(screen.getByText(/reconnecting/)).toBeInTheDocument();
  });

  it('no session at all stays quiet in the desktop app', () => {
    useStore.setState({ remoteRoute: null, sidecarPort: null, connected: false });
    const { container } = render(<ConnectionStatus />);
    expect(container.textContent).toBe('');
  });
});
