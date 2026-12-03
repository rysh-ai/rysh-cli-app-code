import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CompanyBooksTab } from './CompanyBooksTab';
import type { CompanyBooks, CompanySnapshot } from '../types';

// CC2-3 (0.2.21): Books writes from the company app on two new grants the owner ticks on the web:
// ledger.write = add a manual entry, edit a manual entry; receipt.write = attach one PDF/PNG/JPEG (5 MB).
// A key never sets VAT (A9). Delete, imported entries, VAT and receipt removal stay on the web.
// Contract: out/e12-cc2-3-books-writes-contract.md (root), daemon kinds ledger_entry + receipt.

const api = vi.hoisted(() => ({ entry: vi.fn(), receipt: vi.fn() }));
vi.mock('../utils/diffApi', async (orig) => ({
  ...(await orig<typeof import('../utils/diffApi')>()),
  booksEntryWrite: (...a: unknown[]) => api.entry(...a),
  booksReceiptAttach: (...a: unknown[]) => api.receipt(...a),
}));
import { DiffApiError } from '../utils/diffApi';

const CID = '11111111-1111-1111-1111-111111111111';
const E1 = '22222222-2222-2222-2222-222222222222';
const E2 = '33333333-3333-3333-3333-333333333333';
const NOW = Date.parse('2026-11-18T12:00:00Z');
const BOOKS: CompanyBooks = {
  enabled: true,
  ledger: {
    entries: [
      { id: E1, entry_date: '2026-11-02', direction: 'out', amount_pence: 1250, vat_pence: 208, category: 'software', note: 'domain', source: 'manual' },
      { id: E2, entry_date: '2026-10-28', direction: 'in', amount_pence: 250000, category: 'sales', note: '', source: 'xero' },
    ],
  },
};
const snap = (perms: string[] = [], extra: Partial<CompanySnapshot> = {}) =>
  ({
    company: { id: CID, server_url: 'https://rysh.ai' },
    link: { connected: true, live: true, auth_failed: false, last_fetch: '' },
    permissions: ['read', ...perms],
    books: BOOKS,
    ...extra,
  }) as unknown as CompanySnapshot;
const tab = (s: CompanySnapshot) => render(<CompanyBooksTab books={s.books} snap={s} now={NOW} />);

beforeEach(() => {
  api.entry.mockReset();
  api.receipt.mockReset();
});

describe('without the grants', () => {
  it('no write controls; says what is not allowed and links to Connected devices', () => {
    tab(snap());
    expect(screen.queryByRole('button', { name: /add entry/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /attach receipt/i })).not.toBeInTheDocument();
    expect(screen.getByText(/not allowed to add or edit book entries/i)).toBeInTheDocument();
    expect(screen.getByText(/not allowed to attach receipts/i)).toBeInTheDocument();
    const links = screen.getAllByRole('link', { name: /allow on the web/i });
    expect(links[0].getAttribute('href')).toBe(`https://rysh.ai/ai-native-company/${CID}/overview#connected-devices`);
  });

  it('a lapsed grant counts as none', () => {
    tab(snap(['ledger.write'], { permissions_expire_at: { 'ledger.write': '2026-11-18T11:00:00Z' } }));
    expect(screen.queryByRole('button', { name: /add entry/i })).not.toBeInTheDocument();
  });

  it('with no snapshot (older callers) Books stays read only, as before', () => {
    render(<CompanyBooksTab books={BOOKS} />);
    expect(screen.getByText(/read only/i)).toBeInTheDocument();
    expect(screen.queryByText(/not allowed/i)).not.toBeInTheDocument();
  });
});

describe('ledger.write', () => {
  it('Add entry sends a checked entry in pence, with no VAT, and says Added', async () => {
    api.entry.mockResolvedValue({ ok: true, permission: 'ledger.write' });
    tab(snap(['ledger.write']));
    fireEvent.click(screen.getByRole('button', { name: /add entry/i }));
    const form = screen.getByTestId('books-entry-form');
    expect(within(form).queryByLabelText(/vat/i)).not.toBeInTheDocument();
    expect(within(form).getByText(/VAT is set on the web/i)).toBeInTheDocument();
    expect((within(form).getByLabelText('Date') as HTMLInputElement).value).toBe('2026-11-18');
    fireEvent.change(within(form).getByLabelText('Category'), { target: { value: 'sales' } });
    // a category pre-selects its usual direction
    expect((within(form).getByLabelText('Direction') as HTMLSelectElement).value).toBe('in');
    fireEvent.change(within(form).getByLabelText('Category'), { target: { value: 'office' } });
    fireEvent.change(within(form).getByLabelText('Amount (£)'), { target: { value: '1,234.5' } });
    fireEvent.change(within(form).getByLabelText('Note'), { target: { value: 'paper' } });
    await act(async () => fireEvent.click(within(form).getByRole('button', { name: /^save$/i })));
    expect(api.entry).toHaveBeenCalledWith(
      { entry_date: '2026-11-18', direction: 'out', amount_pence: 123450, category: 'office', note: 'paper' },
      undefined
    );
    await waitFor(() => expect(within(form).getByText('Added')).toBeInTheDocument());
    expect((within(form).getByLabelText('Amount (£)') as HTMLInputElement).value).toBe('');
  });

  it('a bad amount is refused here and nothing is sent', async () => {
    tab(snap(['ledger.write']));
    fireEvent.click(screen.getByRole('button', { name: /add entry/i }));
    const form = screen.getByTestId('books-entry-form');
    fireEvent.change(within(form).getByLabelText('Amount (£)'), { target: { value: '12.345' } });
    await act(async () => fireEvent.click(within(form).getByRole('button', { name: /^save$/i })));
    expect(api.entry).not.toHaveBeenCalled();
    expect(within(form).getByText(/Amount:/)).toBeInTheDocument();
  });

  it('Edit only on a manual entry; it sends the id and only the changed fields', async () => {
    api.entry.mockResolvedValue({ ok: true });
    tab(snap(['ledger.write']));
    const edits = screen.getAllByRole('button', { name: /^edit/i });
    expect(edits).toHaveLength(1);
    fireEvent.click(edits[0]);
    const form = screen.getByTestId('books-entry-form');
    expect((within(form).getByLabelText('Amount (£)') as HTMLInputElement).value).toBe('12.50');
    fireEvent.change(within(form).getByLabelText('Note'), { target: { value: 'domain, 2 years' } });
    await act(async () => fireEvent.click(within(form).getByRole('button', { name: /^save$/i })));
    expect(api.entry).toHaveBeenCalledWith({ note: 'domain, 2 years' }, E1);
    await waitFor(() => expect(screen.queryByTestId('books-entry-form')).not.toBeInTheDocument());
  });

  it('an unchanged edit cannot be saved', () => {
    tab(snap(['ledger.write']));
    fireEvent.click(screen.getByRole('button', { name: /^edit/i }));
    expect(within(screen.getByTestId('books-entry-form')).getByRole('button', { name: /^save$/i })).toBeDisabled();
  });

  it('a timeout says it may have been saved, and nothing is sent again', async () => {
    api.entry.mockRejectedValue(new DiffApiError('unavailable', 'no answer'));
    tab(snap(['ledger.write']));
    fireEvent.click(screen.getByRole('button', { name: /add entry/i }));
    const form = screen.getByTestId('books-entry-form');
    fireEvent.change(within(form).getByLabelText('Amount (£)'), { target: { value: '5' } });
    await act(async () => fireEvent.click(within(form).getByRole('button', { name: /^save$/i })));
    await waitFor(() => expect(within(form).getByText(/may have been saved/i)).toBeInTheDocument());
    expect(within(form).getByText(/check the list before trying again/i)).toBeInTheDocument();
    expect(api.entry).toHaveBeenCalledTimes(1);
  });

  it('the server words come back on a refusal; permission_required links to the web', async () => {
    api.entry.mockRejectedValueOnce(new DiffApiError('permission_required', 'the owner has not allowed ledger.write'));
    tab(snap(['ledger.write']));
    fireEvent.click(screen.getByRole('button', { name: /add entry/i }));
    const form = screen.getByTestId('books-entry-form');
    fireEvent.change(within(form).getByLabelText('Amount (£)'), { target: { value: '5' } });
    await act(async () => fireEvent.click(within(form).getByRole('button', { name: /^save$/i })));
    await waitFor(() => expect(within(form).getByText(/has not allowed ledger.write/)).toBeInTheDocument());
    expect(within(form).getByRole('link', { name: /allow on the web/i })).toBeInTheDocument();
  });
});

describe('receipt.write', () => {
  const pick = (input: HTMLElement, bytes: Uint8Array, name: string, type = 'application/pdf') =>
    act(async () => {
      fireEvent.change(input, { target: { files: [new File([bytes], name, { type })] } });
    });

  it('Attach receipt on each entry; a PDF goes as base64 with its name and says Receipt attached', async () => {
    api.receipt.mockResolvedValue({ ok: true, permission: 'receipt.write' });
    tab(snap(['receipt.write']));
    expect(screen.queryByRole('button', { name: /add entry/i })).not.toBeInTheDocument();
    const attach = screen.getAllByRole('button', { name: /attach receipt/i });
    expect(attach).toHaveLength(2);
    fireEvent.click(attach[1]);
    const box = screen.getByTestId('books-receipt');
    await pick(within(box).getByLabelText('Receipt file'), new TextEncoder().encode('%PDF-1.7\n'), 'sale.pdf');
    await waitFor(() => expect(within(box).getByRole('button', { name: /^send$/i })).toBeEnabled());
    await act(async () => fireEvent.click(within(box).getByRole('button', { name: /^send$/i })));
    expect(api.receipt).toHaveBeenCalledWith(E2, 'sale.pdf', btoa('%PDF-1.7\n'));
    await waitFor(() => expect(within(box).getByText('Receipt attached')).toBeInTheDocument());
  });

  it('a file that is not a PDF, PNG or JPEG is refused here and not sent', async () => {
    tab(snap(['receipt.write']));
    fireEvent.click(screen.getAllByRole('button', { name: /attach receipt/i })[0]);
    const box = screen.getByTestId('books-receipt');
    await pick(within(box).getByLabelText('Receipt file'), new TextEncoder().encode('<svg xmlns='), 'x.pdf');
    await waitFor(() => expect(within(box).getByText(/PDF, PNG or JPEG/)).toBeInTheDocument());
    expect(within(box).getByRole('button', { name: /^send$/i })).toBeDisabled();
    expect(api.receipt).not.toHaveBeenCalled();
  });
});
