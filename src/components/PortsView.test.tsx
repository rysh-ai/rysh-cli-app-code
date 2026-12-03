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

vi.mock('../utils/auth', () => ({
  apiFetch: async (path: string, init: RequestInit = {}) => {
    const c: Call = { path, method: init.method || 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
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
