// CC2-3 (0.2.21): the Books write helpers for the company app. They mirror the server's checks (rysh-server
// internal/service/accountant_ledger.go validateLedgerInput, accountant_receipts.go) so a refusal costs no
// request; the server stays the judge and its words come back on a refusal. Contract (with cli-core's and
// company-infra's amendments): out/e12-cc2-3-books-writes-contract.md (root). A connect key never sets VAT
// (amendment A9, security-lead U-27 Q6 R1): a key's write carries no vat_pence, and VAT is set on the web.

export interface LedgerCategory {
  key: string;
  label: string;
  /** the usual direction: it pre-selects the form and constrains nothing */
  direction: 'in' | 'out';
}

/** The picker's copy of the server chart. A stale copy shows the server's refusal; it never writes a wrong value. */
export const LEDGER_CATEGORIES: LedgerCategory[] = [
  { key: 'sales', label: 'Sales', direction: 'in' },
  { key: 'other_income', label: 'Other income', direction: 'in' },
  { key: 'capital_introduced', label: 'Money put in by owners', direction: 'in' },
  { key: 'cost_of_sales', label: 'Cost of sales', direction: 'out' },
  { key: 'rent_rates', label: 'Rent and rates', direction: 'out' },
  { key: 'utilities', label: 'Utilities', direction: 'out' },
  { key: 'staff_costs', label: 'Staff costs', direction: 'out' },
  { key: 'travel', label: 'Travel', direction: 'out' },
  { key: 'motor', label: 'Motor expenses', direction: 'out' },
  { key: 'office', label: 'Office costs and stationery', direction: 'out' },
  { key: 'phone_internet', label: 'Phone and internet', direction: 'out' },
  { key: 'software', label: 'Software and subscriptions', direction: 'out' },
  { key: 'marketing', label: 'Advertising and marketing', direction: 'out' },
  { key: 'professional_fees', label: 'Accountancy, legal and professional fees', direction: 'out' },
  { key: 'bank_charges', label: 'Bank charges', direction: 'out' },
  { key: 'insurance', label: 'Insurance', direction: 'out' },
  { key: 'equipment', label: 'Equipment', direction: 'out' },
  { key: 'tax_payments', label: 'Tax payments', direction: 'out' },
  { key: 'drawings', label: 'Money taken out by owners', direction: 'out' },
  { key: 'business_rates', label: 'Business rates', direction: 'out' },
  { key: 'vehicle_tax_mot', label: 'Vehicle tax and MOT', direction: 'out' },
  { key: 'other_expense', label: 'Other expense', direction: 'out' },
];

/** The server's ceiling: £1,000,000,000 in pence. */
export const MAX_AMOUNT_PENCE = 100_000_000_000;
export const NOTE_MAX_CHARS = 500;
export const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;
const RECEIPT_NAME_MAX_BYTES = 200;

/** What the form holds: amounts as typed, in pounds. */
export interface EntryForm {
  entry_date: string;
  direction: string;
  amount: string;
  category: string;
  note: string;
}

/** The entry as a key may write it (amounts in integer pence; never VAT). */
export interface LedgerEntryFields {
  entry_date: string;
  direction: string;
  amount_pence: number;
  category: string;
  note: string;
}

const POUNDS = /^(\d{1,3}(?:,\d{3})+|\d{1,10})(?:\.(\d{1,2}))?$/;

/** Pounds as typed ("£1,234.5") to integer pence, by splitting the string: no float is ever involved. */
export function poundsToPence(s: string): number | null {
  const m = POUNDS.exec(s.trim().replace(/^£/, ''));
  if (!m) return null;
  const whole = m[1].replace(/,/g, '');
  if (whole.length > 10) return null;
  return Number(whole) * 100 + Number((m[2] || '').padEnd(2, '0'));
}

/** Integer pence to the pounds the form shows ("12.50"). */
export function penceToPounds(p: number): string {
  const abs = Math.abs(Math.trunc(p));
  return `${p < 0 ? '-' : ''}${Math.floor(abs / 100)}.${(abs % 100).toString().padStart(2, '0')}`;
}

const DAY_MS = 86_400_000;

function parseDay(s: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  // Date.parse rolls 02-30 over to March; a real day reads back as itself.
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s ? null : t;
}

export type EntryCheck = { entry: LedgerEntryFields } | { field: keyof EntryForm; error: string };

/** The server's rules for one whole entry, at now. */
export function validateEntry(f: EntryForm, now: number = Date.now()): EntryCheck {
  const day = parseDay(f.entry_date);
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  if (day === null || day < Date.UTC(2000, 0, 1) || day > today + 366 * DAY_MS)
    return { field: 'entry_date', error: 'Date: a real day between 2000-01-01 and a year from today.' };
  if (f.direction !== 'in' && f.direction !== 'out') return { field: 'direction', error: 'Choose money in or money out.' };
  const amount = poundsToPence(f.amount);
  if (amount === null || amount <= 0 || amount > MAX_AMOUNT_PENCE)
    return { field: 'amount', error: 'Amount: above £0 and up to £1,000,000,000, like 12.50.' };
  if (!LEDGER_CATEGORIES.some((c) => c.key === f.category)) return { field: 'category', error: 'Choose one of the listed categories.' };
  if ([...f.note].length > NOTE_MAX_CHARS) return { field: 'note', error: `Note: keep it to ${NOTE_MAX_CHARS} characters.` };
  return { entry: { entry_date: f.entry_date, direction: f.direction, amount_pence: amount, category: f.category, note: f.note } };
}

/** For an edit: only the fields that differ from the entry as read. */
export function changedFields(was: LedgerEntryFields, now: LedgerEntryFields): Partial<LedgerEntryFields> {
  const out: Partial<LedgerEntryFields> = {};
  for (const k of Object.keys(now) as Array<keyof LedgerEntryFields>) {
    if (now[k] !== was[k]) (out as Record<string, unknown>)[k] = now[k];
  }
  return out;
}

/** The receipt types the server takes, known by their first bytes (the server sniffs again). */
export function receiptKind(b: Uint8Array): 'pdf' | 'png' | 'jpeg' | null {
  const starts = (...sig: number[]) => b.length >= sig.length && sig.every((v, i) => b[i] === v);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'pdf';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpeg';
  return null;
}

/** Why a file cannot be sent as a receipt, or null when it can. */
export function receiptCheck(name: string, b: Uint8Array): string | null {
  const nameBytes = new TextEncoder().encode(name).length;
  if (nameBytes === 0 || nameBytes > RECEIPT_NAME_MAX_BYTES || /[/\\]/.test(name))
    return 'The file name cannot be used: rename the file (up to 200 characters) and try again.';
  if (b.length === 0) return 'The file is empty.';
  if (b.length > RECEIPT_MAX_BYTES) return 'The file is larger than 5 MB.';
  if (!receiptKind(b)) return 'A receipt must be a PDF, PNG or JPEG file.';
  return null;
}

/** Bytes to base64, in chunks so a 5 MB file never overflows the call stack. */
export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
