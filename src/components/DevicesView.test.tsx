import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DevicesView } from './DevicesView';

// Design 119 S1 Devices tab: the owner lists the web UI's devices, approves a
// pending one with the code it shows and chosen scopes, revokes one, or
// revokes every device. The server is the gate (admin scope, or the owner
// door as the host); this view only sends {device_id, code, scopes}.

type Call = { path: string; method: string; body?: any };
const calls: Call[] = [];
let rows: any[];

vi.mock('../utils/auth', () => ({
  apiFetch: async (path: string, init: RequestInit = {}) => {
    const c: Call = { path, method: init.method || 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    if (c.method === 'GET') return { ok: true, status: 200, json: async () => ({ devices: rows, audit_failures: 0 }) } as Response;
    if (c.path.endsWith('approve') && c.body?.code !== '482913') {
      return { ok: false, status: 400, json: async () => ({ error: 'wrong code' }) } as Response;
    }
    return { ok: true, status: 200, json: async () => ({ device: {}, revoked: rows.length }) } as Response;
  },
}));

const pending = { id: 'd-1a2b3c4d', name: 'Safari on iPhone', route: 'shared', created: '2026-11-26T22:00:00Z', code_expires: new Date(Date.now() + 600_000).toISOString() };
const approved = { id: 'd-5e6f7a8b', name: 'laptop', route: 'shared', scopes: ['view', 'control'], approved_at: '2026-11-25T10:00:00Z', last_seen: '2026-11-26T21:00:00Z' };

beforeEach(() => {
  calls.length = 0;
  rows = [pending, approved];
});

describe('DevicesView', () => {
  it('lists pending and approved devices with their state', async () => {
    render(<DevicesView />);
    await screen.findByText('Safari on iPhone');
    expect(screen.getByText(/d-1a2b3c4d/)).toBeTruthy();
    expect(screen.getByText(/pending/i)).toBeTruthy();
    expect(screen.getByText(/view, control/)).toBeTruthy();
    expect(calls[0]).toMatchObject({ method: 'GET', path: 'api/devices' });
  });

  it('approves with the code and the chosen scopes, and shows a wrong code', async () => {
    render(<DevicesView />);
    await screen.findByText('Safari on iPhone');
    const code = screen.getByLabelText(/code for d-1a2b3c4d/i);
    fireEvent.change(code, { target: { value: '000000' } });
    fireEvent.click(screen.getByLabelText(/control for d-1a2b3c4d/i));
    fireEvent.click(screen.getByRole('button', { name: /approve d-1a2b3c4d/i }));
    await screen.findByText(/wrong code/);

    fireEvent.change(code, { target: { value: '482913' } });
    fireEvent.click(screen.getByRole('button', { name: /approve d-1a2b3c4d/i }));
    await waitFor(() => expect(calls.some((c) => c.path === 'api/devices/approve' && c.body.code === '482913')).toBe(true));
    const ok = calls.filter((c) => c.path === 'api/devices/approve').pop()!;
    expect(ok.body).toEqual({ device_id: 'd-1a2b3c4d', code: '482913', scopes: ['view', 'control'] });
  });

  // Design 120 S2: a forward opens only from a device with the ports scope
  // (security-lead ledger 1296), so approval must be able to grant it.
  it('offers the ports scope at approval and sends it', async () => {
    render(<DevicesView />);
    await screen.findByText('Safari on iPhone');
    fireEvent.change(screen.getByLabelText(/code for d-1a2b3c4d/i), { target: { value: '482913' } });
    fireEvent.click(screen.getByLabelText(/ports for d-1a2b3c4d/i));
    fireEvent.click(screen.getByRole('button', { name: /approve d-1a2b3c4d/i }));
    await waitFor(() => expect(calls.some((c) => c.path === 'api/devices/approve')).toBe(true));
    expect(calls.find((c) => c.path === 'api/devices/approve')!.body.scopes).toEqual(['view', 'ports']);
  });

  // LOW-1 (security-lead-rysh-code 15256): ports is offered at approval, so
  // say what it grants, like the DOC-1 control line.
  it('says what the ports scope grants before it is granted', async () => {
    render(<DevicesView />);
    await screen.findByText('Safari on iPhone');
    const note = screen.getByText(/ports lets the device/i);
    expect(note.textContent).toMatch(/ports the panes listen on/i);
    expect(note.textContent).toMatch(/forward/i);
    expect(note.textContent).toMatch(/this machine.s dev servers/i);
  });

  // DOC-1 (security-lead ledger 1133): control types ## commands as a
  // person, so it is full use of the machine; admin is no limit above it.
  it('says control is full use of this machine before it is granted (DOC-1)', async () => {
    render(<DevicesView />);
    await screen.findByText('Safari on iPhone');
    const note = screen.getByText(/control is full use of this machine/i);
    expect(note.textContent).toMatch(/## commands/);
    expect(note.textContent).toMatch(/shell/);
    expect(note.textContent).toMatch(/approve other devices/i);
    expect(note.textContent).toMatch(/only to a device you would trust with this machine/i);
    expect(note.textContent).toMatch(/admin is not a limit above control/i);
  });

  it('revokes one device, and revoke all asks first', async () => {
    render(<DevicesView />);
    await screen.findByText('laptop');
    fireEvent.click(screen.getByRole('button', { name: /revoke d-5e6f7a8b/i }));
    await waitFor(() => expect(calls.some((c) => c.path === 'api/devices/revoke' && c.body.device_id === 'd-5e6f7a8b')).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: /revoke all/i }));
    expect(calls.some((c) => c.path === 'api/devices/revoke_all')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /yes, revoke every device/i }));
    await waitFor(() => expect(calls.some((c) => c.path === 'api/devices/revoke_all' && c.method === 'POST')).toBe(true));
  });
});
