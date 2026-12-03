import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { allowLink, CompanyWriteControls, grantActive } from './CompanyWriteControls';
import type { CompanyEnquiry, CompanyOrder, CompanySnapshot } from '../types';

// CC2-1 (0.2.21): status (and, for an enquiry, the owner's note) controls on the Enquiries and Orders
// detail, sent by the daemon on the key's EXISTING grants (company_write, rysh-cli e12-cc2-1-company-write).
// Without an active grant the controls are disabled and say where the owner allows it on the web.

const api = vi.hoisted(() => ({ companyWrite: vi.fn() }));
vi.mock('../utils/diffApi', async (orig) => ({
  ...(await orig<typeof import('../utils/diffApi')>()),
  companyWrite: (...a: unknown[]) => api.companyWrite(...a),
}));
import { DiffApiError } from '../utils/diffApi';

const CID = '11111111-1111-1111-1111-111111111111';
const NOW = Date.parse('2026-11-20T12:00:00Z');
const snap = (extra: Partial<CompanySnapshot> = {}) =>
  ({
    company: { id: CID, server_url: 'https://rysh.ai' },
    link: { connected: true, live: true, auth_failed: false, last_fetch: '' },
    ...extra,
  }) as unknown as CompanySnapshot;
const enquiry = { id: 'e-1', reference: 'E7', status: 'new', owner_note: 'first note' } as CompanyEnquiry;
const order = { id: 'o-1', reference: 'R3', status: 'received' } as CompanyOrder;

beforeEach(() => {
  api.companyWrite.mockReset();
});

describe('grantActive', () => {
  it('needs the name, and a date in the future when there is one', () => {
    expect(grantActive(snap(), 'order.status', NOW)).toBe(false);
    expect(grantActive(snap({ permissions: ['read', 'order.status'] }), 'order.status', NOW)).toBe(true);
    expect(grantActive(snap({ permissions: ['order.status'], permissions_expire_at: { 'order.status': '2026-11-20T11:00:00Z' } }), 'order.status', NOW)).toBe(false);
    expect(grantActive(snap({ permissions: ['order.status'], permissions_expire_at: { 'order.status': '2026-12-01T00:00:00Z' } }), 'order.status', NOW)).toBe(true);
  });
});

describe('allowLink', () => {
  it('the Connected devices page on the company server, https only (or a local dev server)', () => {
    expect(allowLink(snap())).toBe(`https://rysh.ai/ai-native-company/${CID}/overview#connected-devices`);
    expect(allowLink(snap({ company: { id: CID, server_url: 'http://localhost:8080/' } } as never))).toBe(
      `http://localhost:8080/ai-native-company/${CID}/overview#connected-devices`,
    );
    expect(allowLink(snap({ company: { id: CID, server_url: 'http://evil.example' } } as never))).toBe('');
    expect(allowLink(snap({ company: { id: CID, server_url: 'javascript:alert(1)' } } as never))).toBe('');
    expect(allowLink(snap({ company: { id: '../x', server_url: 'https://rysh.ai' } } as never))).toBe('');
  });
});

describe('CompanyWriteControls', () => {
  it('without the grant: disabled, with the reason and the link to allow it, and nothing is sent', () => {
    render(<CompanyWriteControls snap={snap({ permissions: ['read'] })} kind="order" record={order} now={NOW} />);
    expect(screen.getByRole('combobox', { name: /status/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /save/i })).toBeDisabled();
    expect(screen.getByText(/not allowed to change order status/i)).toBeInTheDocument();
    const a = screen.getByRole('link', { name: /allow on the web/i });
    expect(a.getAttribute('href')).toBe(`https://rysh.ai/ai-native-company/${CID}/overview#connected-devices`);
    expect(a.getAttribute('target')).toBe('_blank');
    expect(api.companyWrite).not.toHaveBeenCalled();
  });

  it('an order: pick a status and save sends one company_write and shows it saved', async () => {
    api.companyWrite.mockResolvedValueOnce({ ok: true, permission: 'order.status' });
    render(<CompanyWriteControls snap={snap({ permissions: ['order.status'] })} kind="order" record={order} now={NOW} />);
    expect(screen.getByRole('button', { name: /save/i })).toBeDisabled(); // nothing changed yet
    fireEvent.change(screen.getByRole('combobox', { name: /status/i }), { target: { value: 'ready' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(api.companyWrite).toHaveBeenCalledWith('order', 'o-1', 'ready', undefined);
    await screen.findByText(/saved/i);
    expect(screen.queryByRole('textbox')).toBeNull(); // an order has no note
  });

  it('an enquiry: status and the owner note; the note goes only when it changed', async () => {
    api.companyWrite.mockResolvedValue({ ok: true, permission: 'enquiry.update' });
    render(<CompanyWriteControls snap={snap({ permissions: ['enquiry.update'] })} kind="enquiry" record={enquiry} now={NOW} />);
    const note = screen.getByRole('textbox', { name: /note/i }) as HTMLTextAreaElement;
    expect(note.value).toBe('first note');
    fireEvent.change(screen.getByRole('combobox', { name: /status/i }), { target: { value: 'contacted' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(api.companyWrite).toHaveBeenLastCalledWith('enquiry', 'e-1', 'contacted', undefined);
    await screen.findByText(/saved/i);
    fireEvent.change(note, { target: { value: 'called back' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(api.companyWrite).toHaveBeenLastCalledWith('enquiry', 'e-1', 'contacted', 'called back');
  });

  it('a refusal is shown as the daemon put it; a timeout says the daemon may be older', async () => {
    api.companyWrite.mockRejectedValueOnce(new DiffApiError('permission_required', 'the owner has not allowed order.status for this device'));
    render(<CompanyWriteControls snap={snap({ permissions: ['order.status'] })} kind="order" record={order} now={NOW} />);
    fireEvent.change(screen.getByRole('combobox', { name: /status/i }), { target: { value: 'ready' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await screen.findByText(/has not allowed order.status/);
    expect(screen.getByRole('link', { name: /allow on the web/i })).toBeInTheDocument();

    api.companyWrite.mockRejectedValueOnce(new DiffApiError('timeout', 'no company_write reply within 25 s'));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await screen.findByText(/no answer from rysh/i);
  });

  it('one save at a time: the button is busy while a write is out', async () => {
    let answer!: (v: unknown) => void;
    api.companyWrite.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    render(<CompanyWriteControls snap={snap({ permissions: ['order.status'] })} kind="order" record={order} now={NOW} />);
    fireEvent.change(screen.getByRole('combobox', { name: /status/i }), { target: { value: 'ready' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    expect(screen.getByRole('button', { name: /saving/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /saving/i }));
    expect(api.companyWrite).toHaveBeenCalledTimes(1);
    await act(async () => answer({ ok: true }));
    await waitFor(() => expect(screen.getByText(/saved/i)).toBeInTheDocument());
  });

  it('a new snapshot for the record resets the form to its values', () => {
    const { rerender } = render(<CompanyWriteControls snap={snap({ permissions: ['order.status'] })} kind="order" record={order} now={NOW} />);
    fireEvent.change(screen.getByRole('combobox', { name: /status/i }), { target: { value: 'ready' } });
    rerender(<CompanyWriteControls snap={snap({ permissions: ['order.status'] })} kind="order" record={{ ...order, status: 'accepted' }} now={NOW} />);
    expect((screen.getByRole('combobox', { name: /status/i }) as HTMLSelectElement).value).toBe('accepted');
  });
});

describe('CompanyView: the controls sit in an order or enquiry detail', () => {
  it('opens with the record, disabled without the grant', async () => {
    const { CompanyView } = await import('./CompanyView');
    const { useStore } = await import('../store');
    const s = snap({
      orders: [{ ...order, id: '33333333-3333-3333-3333-333333333333', items: [], amount_pence: 0, currency: 'GBP', payment_status: 'paid', customer_name: 'Ada', fulfilment: 'pickup', created_at: new Date().toISOString() }],
      enquiries: [],
      permissions: ['read'],
      services: [],
      channels: [],
      activity: [],
    } as never);
    act(() => useStore.setState({ companySnapshot: s } as never));
    render(<CompanyView paneId="p1" />);
    expect(screen.getByText(/read-only · click a row/)).toBeInTheDocument();
    fireEvent.click(screen.getByTitle(/R3/));
    expect(screen.getByRole('combobox', { name: /status/i })).toBeDisabled();
    act(() => useStore.setState({ companySnapshot: { ...s, permissions: ['read', 'order.status'] } } as never));
    expect(screen.getByRole('combobox', { name: /status/i })).not.toBeDisabled();
    expect(screen.getByText(/click a row for its detail and status/)).toBeInTheDocument();
    act(() => useStore.setState({ companySnapshot: null } as never));
  });
});
