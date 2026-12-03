import { describe, expect, it } from 'vitest';
import {
  changedFields,
  LEDGER_CATEGORIES,
  penceToPounds,
  poundsToPence,
  RECEIPT_MAX_BYTES,
  receiptCheck,
  receiptKind,
  toBase64,
  validateEntry,
  type EntryForm,
} from './books';

// CC2-3 (0.2.21): the Books write helpers. They mirror the server's own checks (rysh-server
// internal/service/accountant_ledger.go validateLedgerInput, accountant_receipts.go) so a refusal costs no
// request; the server stays the judge. Contract: out/e12-cc2-3-books-writes-contract.md (root).

const NOW = Date.parse('2026-11-18T12:00:00Z');
const form = (f: Partial<EntryForm> = {}): EntryForm => ({
  entry_date: '2026-11-18',
  direction: 'out',
  amount: '12.50',
  category: 'office',
  note: 'printer paper',
  ...f,
});

describe('poundsToPence', () => {
  it.each([
    ['12.50', 1250],
    ['12.5', 1250],
    ['12', 1200],
    ['0.01', 1],
    ['£1,234.56', 123456],
    [' 7 ', 700],
    ['0', 0],
    ['1000000000', 100000000000],
  ])('%s -> %d', (s, p) => expect(poundsToPence(s)).toBe(p));

  it.each([[''], ['1.234'], ['-5'], ['1e3'], ['12.'], ['.5'], ['abc'], ['1,23'], ['12345678901']])('refuses %j', (s) =>
    expect(poundsToPence(s)).toBeNull()
  );

  it('never goes through a float: 0.29 and 1.13 stay exact', () => {
    expect(poundsToPence('0.29')).toBe(29);
    expect(poundsToPence('1.13')).toBe(113);
    expect(poundsToPence('4.35')).toBe(435);
  });
});

describe('penceToPounds', () => {
  it.each([
    [1250, '12.50'],
    [1, '0.01'],
    [0, '0.00'],
    [123456, '1234.56'],
  ])('%d -> %s', (p, s) => expect(penceToPounds(p)).toBe(s));
});

describe('validateEntry', () => {
  it('turns a good form into the entry the server takes', () => {
    expect(validateEntry(form(), NOW)).toEqual({
      entry: { entry_date: '2026-11-18', direction: 'out', amount_pence: 1250, category: 'office', note: 'printer paper' },
    });
  });

  it('never carries VAT: a key may not set it (amendment A9)', () => {
    const r = validateEntry(form(), NOW);
    expect('entry' in r && 'vat_pence' in r.entry).toBe(false);
  });

  it.each<[Partial<EntryForm>, string]>([
    [{ entry_date: '18/11/2026' }, 'entry_date'],
    [{ entry_date: '2026-02-30' }, 'entry_date'],
    [{ entry_date: '1999-12-31' }, 'entry_date'],
    [{ entry_date: '2027-11-20' }, 'entry_date'],
    [{ direction: 'sideways' }, 'direction'],
    [{ amount: '0' }, 'amount'],
    [{ amount: 'ten' }, 'amount'],
    [{ amount: '1000000000.01' }, 'amount'],
    [{ category: 'yachts' }, 'category'],
    [{ note: 'n'.repeat(501) }, 'note'],
  ])('refuses %j on %s', (f, field) => {
    const r = validateEntry(form(f), NOW);
    expect(r).toMatchObject({ field });
    expect('entry' in r).toBe(false);
  });

  it('counts the note in characters, not bytes', () => {
    expect(validateEntry(form({ note: '£'.repeat(500) }), NOW)).toHaveProperty('entry');
  });

  it('a year from today is the last date allowed', () => {
    expect(validateEntry(form({ entry_date: '2027-11-19' }), NOW)).toHaveProperty('entry');
  });
});

describe('changedFields', () => {
  it('keeps only what differs from the entry as read', () => {
    const was = { entry_date: '2026-11-18', direction: 'out', amount_pence: 1250, category: 'office', note: 'paper' };
    expect(changedFields(was, { ...was, amount_pence: 1300, note: 'paper, ink' })).toEqual({ amount_pence: 1300, note: 'paper, ink' });
    expect(changedFields(was, { ...was })).toEqual({});
  });
});

describe('LEDGER_CATEGORIES', () => {
  it('is the server chart, each with its usual direction', () => {
    expect(LEDGER_CATEGORIES).toHaveLength(22);
    expect(LEDGER_CATEGORIES.find((c) => c.key === 'sales')).toEqual({ key: 'sales', label: 'Sales', direction: 'in' });
    expect(LEDGER_CATEGORIES.find((c) => c.key === 'vehicle_tax_mot')?.direction).toBe('out');
  });
});

describe('receipts', () => {
  const bytes = (...b: number[]) => new Uint8Array(b);
  it('knows a PDF, a PNG and a JPEG by their first bytes, nothing else', () => {
    expect(receiptKind(new TextEncoder().encode('%PDF-1.7\n'))).toBe('pdf');
    expect(receiptKind(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe('png');
    expect(receiptKind(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('jpeg');
    expect(receiptKind(new TextEncoder().encode('<svg xmlns='))).toBeNull();
    expect(receiptKind(bytes())).toBeNull();
  });

  it('receiptCheck: empty, too big, wrong type and a bad name are refused before sending', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    expect(receiptCheck('a.pdf', pdf)).toBeNull();
    expect(receiptCheck('a.pdf', bytes())).toMatch(/empty/);
    const big = new Uint8Array(RECEIPT_MAX_BYTES + 1);
    big.set(pdf);
    expect(receiptCheck('a.pdf', big)).toMatch(/5 MB/);
    expect(receiptCheck('a.svg', new TextEncoder().encode('<svg'))).toMatch(/PDF, PNG or JPEG/);
    expect(receiptCheck('', pdf)).toMatch(/name/);
    expect(receiptCheck('x'.repeat(201), pdf)).toMatch(/name/);
    expect(receiptCheck('a/b.pdf', pdf)).toMatch(/name/);
  });

  it('a receipt of exactly 5 MiB passes and its base64 stays under the 32 MiB message limit', () => {
    // security-lead ledger 420 N-a: the app's limit is the server's (5,242,880 bytes), not one byte less.
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    const max = new Uint8Array(RECEIPT_MAX_BYTES);
    max.set(pdf);
    expect(RECEIPT_MAX_BYTES).toBe(5_242_880);
    expect(receiptCheck('a.pdf', max)).toBeNull();
    const b64 = toBase64(max);
    expect(b64).toHaveLength(Math.ceil(RECEIPT_MAX_BYTES / 3) * 4);
    expect(b64.length).toBeLessThan(32 * 1024 * 1024);
    expect(atob(b64.slice(0, 16))).toBe('%PDF-1.7\n\0\0\0');
  });

  it('toBase64 encodes bytes, also above the call-stack chunk size', () => {
    expect(toBase64(new TextEncoder().encode('%PDF-'))).toBe('JVBERi0=');
    const many = new Uint8Array(100_000).fill(65);
    expect(atob(toBase64(many))).toHaveLength(100_000);
  });
});
