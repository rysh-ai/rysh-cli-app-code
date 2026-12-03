import { afterEach, describe, expect, it, vi } from 'vitest';
import { booksEntryWrite, booksReceiptAttach, companyWrite, handleDiffMessage } from './diffApi';

// CC2-1: company_write shares diffApi's request queue (the daemon counts it with the review requests).
const sendCommand = vi.fn();
vi.mock('./commands', async (orig) => ({
  ...(await orig<typeof import('./commands')>()),
  sendCommand: (...args: unknown[]) => sendCommand(...args),
}));
afterEach(() => sendCommand.mockReset());

describe('companyWrite', () => {
  it('sends kind, id, status (and owner_note only when given) and resolves on the echoed reply', async () => {
    const p = companyWrite('enquiry', 'e-1', 'closed', 'called back');
    const [action, params] = sendCommand.mock.calls[0] as [string, Record<string, unknown>];
    expect(action).toBe('company_write');
    expect(params).toMatchObject({ kind: 'enquiry', id: 'e-1', status: 'closed', owner_note: 'called back' });
    handleDiffMessage({ type: 'company_write', data: { request_id: params.request_id, ok: true, permission: 'enquiry.update' } });
    await expect(p).resolves.toMatchObject({ ok: true });

    void companyWrite('order', 'o-1', 'ready');
    const [, q] = sendCommand.mock.calls[1] as [string, Record<string, unknown>];
    expect('owner_note' in q).toBe(false);
    const r = companyWrite('order', 'o-1', 'ready');
    const [, r2] = sendCommand.mock.calls[2] as [string, Record<string, unknown>];
    handleDiffMessage({ type: 'company_write', data: { request_id: r2.request_id, error: 'read_only', message: 'read-only view' } });
    await expect(r).rejects.toMatchObject({ code: 'read_only' });
    handleDiffMessage({ type: 'company_write', data: { request_id: q.request_id, ok: true } });
  });
});

// CC2-3: Books writes go through the same door with their own kinds (contract out/e12-cc2-3-books-writes-contract.md).
describe('Books writes', () => {
  it('ledger_entry: a new entry has no id; an edit sends the id and only the changed fields', async () => {
    const entry = { entry_date: '2026-11-18', direction: 'out', amount_pence: 1250, category: 'office', note: '' };
    const p = booksEntryWrite(entry);
    const [action, params] = sendCommand.mock.calls[0] as [string, Record<string, unknown>];
    expect(action).toBe('company_write');
    expect(params).toMatchObject({ kind: 'ledger_entry', entry });
    expect('id' in params).toBe(false);
    handleDiffMessage({ type: 'company_write', data: { request_id: params.request_id, ok: true, permission: 'ledger.write' } });
    await expect(p).resolves.toMatchObject({ ok: true });

    const q = booksEntryWrite({ amount_pence: 1300 }, 'e-1');
    const [, qp] = sendCommand.mock.calls[1] as [string, Record<string, unknown>];
    expect(qp).toMatchObject({ kind: 'ledger_entry', id: 'e-1', entry: { amount_pence: 1300 } });
    handleDiffMessage({ type: 'company_write', data: { request_id: qp.request_id, error: 'not_manual', message: 'imported entry' } });
    await expect(q).rejects.toMatchObject({ code: 'not_manual' });
  });

  it('receipt: the entry id, the file name and the base64 bytes', async () => {
    const p = booksReceiptAttach('e-1', 'paper.pdf', 'JVBERi0=');
    const [, params] = sendCommand.mock.calls[0] as [string, Record<string, unknown>];
    expect(params).toMatchObject({ kind: 'receipt', id: 'e-1', file_name: 'paper.pdf', data_b64: 'JVBERi0=' });
    handleDiffMessage({ type: 'company_write', data: { request_id: params.request_id, ok: true, permission: 'receipt.write' } });
    await expect(p).resolves.toMatchObject({ ok: true });
  });

  it('a receipt waits 75 s, an entry 25 s, and neither is sent twice', async () => {
    vi.useFakeTimers();
    try {
      const e = booksEntryWrite({ amount_pence: 1 }, 'e-1');
      const r = booksReceiptAttach('e-1', 'a.pdf', 'JVBERi0=');
      const eDone = expect(e).rejects.toMatchObject({ code: 'timeout' });
      await vi.advanceTimersByTimeAsync(25_000);
      await eDone;
      let settled = false;
      r.catch(() => (settled = true));
      await vi.advanceTimersByTimeAsync(49_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(r).rejects.toMatchObject({ code: 'timeout' });
      expect(sendCommand).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
