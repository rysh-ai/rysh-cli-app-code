import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PortsView } from './PortsView';

// Design 120 S2 Ports tab: the web UI lists the TCP listeners the panes own
// and their forwards. Since security-lead ledger 1296 a forward opens ONLY
// from the web UI (POST /api/ports/forward) on a device with the ports scope;
// its one-time link comes back only in that reply, so this view shows it once
// and never asks for it again. The server is the gate; this view only sends
// {port} and {id}.

type Call = { path: string; method: string; body?: any };
const calls: Call[] = [];
let listing: any;
let forwardReply: { status: number; body: any };
let qrReply: { status: number; body: any };

vi.mock('../utils/auth', () => ({
  apiFetch: async (path: string, init: RequestInit = {}) => {
    const c: Call = { path, method: init.method || 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    if (c.method === 'GET' && c.path.startsWith('api/ports/preview-qr')) {
      return { ok: qrReply.status < 300, status: qrReply.status, json: async () => qrReply.body } as Response;
    }
    if (c.method === 'GET') return { ok: true, status: 200, json: async () => listing } as Response;
    if (c.path === 'api/ports/forward') {
      return { ok: forwardReply.status < 300, status: forwardReply.status, json: async () => forwardReply.body } as Response;
    }
    return { ok: true, status: 200, json: async () => ({ closed: c.body?.id }) } as Response;
  },
}));

const vite = { port: 5173, addr: '127.0.0.1', pane: 'pane-1', pid: 4242, command: 'node', url: 'http://localhost:5173', forwardable: true };
const lan = { port: 8080, addr: '192.168.1.5', pane: 'pane-2', pid: 4343, command: 'python3', url: 'http://localhost:8080', forwardable: false };
const open = { id: 'ab12cd34', port: 3000, listen_port: 51000, pane: 'pane-1', device: 'd-5e6f7a8b', created: '2026-11-30T19:00:00Z' };

beforeEach(() => {
  calls.length = 0;
  qrReply = { status: 200, body: { url: 'https://192.168.1.20:8443/#ports?preview=5173', png: 'data:image/png;base64,iVBORw0KGgo=' } };
  listing = { ports: [vite, lan], forwards: [open], forward_allowed: true };
  forwardReply = {
    status: 200,
    body: { forward: { id: 'ef56ab78', port: 5173, listen_port: 52000, pane: 'pane-1', url: 'http://mac.local:52000/.rysh-forward/T1ck3t' } },
  };
});

describe('PortsView', () => {
  it('lists pane ports and open forwards', async () => {
    render(<PortsView />);
    await screen.findByText('5173');
    expect(calls[0]).toMatchObject({ method: 'GET', path: 'api/ports' });
    expect(screen.getByText('http://localhost:5173')).toBeTruthy();
    expect(screen.getByText(/node/)).toBeTruthy();
    expect(screen.getByText(/not on loopback/i)).toBeTruthy();
    expect(screen.getByText(/ab12cd34/)).toBeTruthy();
    expect(screen.getByText(/:51000/)).toBeTruthy();
  });

  it('offers Forward only for a forwardable port', async () => {
    render(<PortsView />);
    await screen.findByText('5173');
    expect(screen.getByRole('button', { name: /forward port 5173/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /forward port 8080/i })).toBeNull();
  });

  it('says forwarding is off and offers no Forward when the policy is off', async () => {
    listing = { ports: [vite], forwards: [], forward_allowed: false };
    render(<PortsView />);
    await screen.findByText('5173');
    expect(screen.getByText(/browser\.port_forward/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /forward port/i })).toBeNull();
  });

  it('opens a forward with only the port and shows its one-time link once', async () => {
    render(<PortsView />);
    fireEvent.click(await screen.findByRole('button', { name: /forward port 5173/i }));
    const link = (await screen.findByRole('link', { name: /open forward ef56ab78/i })) as HTMLAnchorElement;
    expect(calls.find((c) => c.method === 'POST')).toEqual({ path: 'api/ports/forward', method: 'POST', body: { port: 5173 } });
    expect(link.getAttribute('href')).toBe('http://mac.local:52000/.rysh-forward/T1ck3t');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toMatch(/noopener/);
    expect(link.getAttribute('rel')).toMatch(/noreferrer/);
    expect(screen.getByText(/works once/i)).toBeTruthy();
  });

  it('never renders a forward link that is not http or https', async () => {
    forwardReply = { status: 200, body: { forward: { id: 'ef56ab78', port: 5173, url: 'javascript:alert(1)' } } };
    render(<PortsView />);
    fireEvent.click(await screen.findByRole('button', { name: /forward port 5173/i }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    await screen.findByText(/no usable link/i);
    expect(screen.queryByRole('link', { name: /open forward/i })).toBeNull();
  });

  it('shows the server refusal, e.g. no ports scope', async () => {
    forwardReply = { status: 403, body: { error: 'a forward opens only from the web UI on a device with the ports scope' } };
    render(<PortsView />);
    fireEvent.click(await screen.findByRole('button', { name: /forward port 5173/i }));
    await screen.findByText(/device with the ports scope/i);
    expect(screen.queryByRole('link', { name: /open forward/i })).toBeNull();
  });

  it('closes a forward by id', async () => {
    render(<PortsView />);
    fireEvent.click(await screen.findByRole('button', { name: /close forward ab12cd34/i }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toEqual({ path: 'api/ports/close', method: 'POST', body: { id: 'ab12cd34' } }),
    );
  });
});

// Sprint 0.2.26 PREVIEW a phone leg (security-lead-rysh-code 15452): the phone reaches the Ports view by a
// token-free #ports?preview=<port>. That only pre-selects the row; the forward still opens on the phone's own click.
describe('PortsView preview pre-select', () => {
  it('marks the pre-selected port and opens no forward by itself', async () => {
    render(<PortsView preselect={5173} />);
    await screen.findByText('5173');
    expect(screen.getByTestId('port-row-5173').getAttribute('aria-current')).toBe('true');
    expect(screen.getByTestId('port-row-8080').getAttribute('aria-current')).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

describe('previewPortFromHash', () => {
  it.each([
    ['#ports?preview=5173', 5173],
    ['#ports?preview=1', 1],
    ['#ports?preview=65535', 65535],
  ])('%s -> %s', async (hash, want) => {
    const { previewPortFromHash } = await import('../utils/ports');
    expect(previewPortFromHash(hash)).toBe(want);
  });

  it.each([
    '', '#ports', '#ports?preview=', '#ports?preview=0', '#ports?preview=65536', '#ports?preview=-1',
    '#ports?preview=51.5', '#ports?preview=0x50', '#ports?preview=1e3', '#ports?preview= 80', '#ports?preview=80abc',
    '#ports?preview=http://evil', '#other?preview=80', '#ports?preview=80&url=http://x',
  ])('%j is ignored', async (hash) => {
    const { previewPortFromHash } = await import('../utils/ports');
    expect(previewPortFromHash(hash)).toBeNull();
  });
});

// PREVIEW a open on phone (15452; endpoint agreed with t3-gap-lead 12-04): the QR comes from the daemon's
// GET api/ports/preview-qr?port=N and names only <lan door>/#ports?preview=N. No link, token or cookie: the phone
// opens its own forward. A reply that is not exactly that shape shows nothing; an older daemon or no lan door (404)
// shows a plain line.
describe('PortsView open on phone', () => {
  it('asks for the QR of one port and shows the image and the token-free address', async () => {
    render(<PortsView />);
    fireEvent.click(await screen.findByRole('button', { name: /open port 5173 on phone/i }));
    const img = (await screen.findByRole('img', { name: /qr for port 5173/i })) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(screen.getByText('https://192.168.1.20:8443/#ports?preview=5173')).toBeTruthy();
    expect(calls.filter((c) => c.path.startsWith('api/ports/preview-qr'))).toEqual([
      { path: 'api/ports/preview-qr?port=5173', method: 'GET', body: undefined },
    ]);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it.each([
    ['another port', { url: 'https://192.168.1.20:8443/#ports?preview=80', png: 'data:image/png;base64,iVBORw0KGgo=' }],
    ['plain http', { url: 'http://192.168.1.20:8443/#ports?preview=5173', png: 'data:image/png;base64,iVBORw0KGgo=' }],
    ['a token in it', { url: 'https://192.168.1.20:8443/#ports?preview=5173&pair=abc', png: 'data:image/png;base64,iVBORw0KGgo=' }],
    ['a path', { url: 'https://192.168.1.20:8443/x/#ports?preview=5173', png: 'data:image/png;base64,iVBORw0KGgo=' }],
    ['an svg image', { url: 'https://192.168.1.20:8443/#ports?preview=5173', png: 'data:image/svg+xml;base64,PHN2Zz4=' }],
    ['a remote image', { url: 'https://192.168.1.20:8443/#ports?preview=5173', png: 'https://evil/x.png' }],
  ])('a reply with %s shows no QR', async (_name, body) => {
    qrReply = { status: 200, body };
    render(<PortsView />);
    fireEvent.click(await screen.findByRole('button', { name: /open port 5173 on phone/i }));
    await screen.findByText(/no usable phone address/i);
    expect(screen.queryByRole('img', { name: /qr for port/i })).toBeNull();
  });

  it('a 404 with the daemon reason shows that reason (the port left the pane list)', async () => {
    qrReply = { status: 404, body: { error: 'port 5173 is not a pane listener' } };
    render(<PortsView />);
    fireEvent.click(await screen.findByRole('button', { name: /open port 5173 on phone/i }));
    await screen.findByText(/port 5173 is not a pane listener/);
    expect(screen.queryByText(/##rysh web lan start/)).toBeNull();
    expect(screen.queryByRole('img', { name: /qr for port/i })).toBeNull();
  });

  it('no lan door (404) says how to open one', async () => {
    qrReply = { status: 404, body: {} };
    render(<PortsView />);
    fireEvent.click(await screen.findByRole('button', { name: /open port 5173 on phone/i }));
    await screen.findByText(/##rysh web lan start/);
    expect(screen.queryByRole('img', { name: /qr for port/i })).toBeNull();
  });

  it('a port that is not forwardable has no phone button', async () => {
    render(<PortsView />);
    await screen.findByText('8080');
    expect(screen.queryByRole('button', { name: /open port 8080 on phone/i })).toBeNull();
  });
});
