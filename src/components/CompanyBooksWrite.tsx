import { useState } from 'react';
import { booksEntryWrite, booksReceiptAttach, DiffApiError } from '../utils/diffApi';
import {
  changedFields,
  LEDGER_CATEGORIES,
  penceToPounds,
  receiptCheck,
  toBase64,
  validateEntry,
  type EntryForm,
  type LedgerEntryFields,
} from '../utils/books';

// CC2-3 (0.2.21): the Books write forms of the company app. The daemon writes on the connect key's
// ledger.write / receipt.write grants (company_write kinds ledger_entry and receipt; contract
// out/e12-cc2-3-books-writes-contract.md, root) after reading the key's own permissions, so the server stays the
// judge. A key never sets VAT (A9). A write is never re-sent: a timeout may still have saved it.

const today = (now: number) => new Date(now).toISOString().slice(0, 10);

export interface WriteOutcome {
  ok: boolean;
  text: string;
  allow?: boolean;
}

/** What a failed Books write tells the person; permission_required also offers the Allow link. */
export function booksErrorOutcome(e: unknown): WriteOutcome {
  const code = e instanceof DiffApiError ? e.code : '';
  if (code === 'timeout' || code === 'unavailable')
    return { ok: false, text: 'No answer from rysh in time: it may have been saved. Check the list before trying again.' };
  return { ok: false, text: e instanceof Error ? e.message : String(e), allow: code === 'permission_required' };
}

/** The entry as read from the snapshot, in the fields a key may write. */
export function entryFields(e: Record<string, unknown>): LedgerEntryFields {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    entry_date: s(e.entry_date),
    direction: s(e.direction),
    amount_pence: typeof e.amount_pence === 'number' ? e.amount_pence : 0,
    category: s(e.category),
    note: s(e.note),
  };
}

function Outcome({ result, allowText }: { result: WriteOutcome | null; allowText: React.ReactNode }) {
  if (!result) return null;
  return (
    <span className={result.ok ? 'text-[#5faf5f]' : 'text-[#ffaf87]'}>
      {result.text}
      {result.allow && <> {allowText}</>}
    </span>
  );
}

const input = 'rounded border border-[#3a3a3a] bg-[#1a1a1a] px-1 py-0.5 text-[#d4d4d4] disabled:opacity-50';
const button = 'rounded border border-[#3a3a3a] px-2 py-0.5 text-[11px] hover:bg-[#2a2a2a] disabled:opacity-40';

/** Add an entry (no `entry`) or edit a manual one. An edit sends only the fields that changed. */
export function BooksEntryForm({
  entry,
  allowText,
  onDone,
  now = Date.now(),
}: {
  entry?: { id: string; fields: LedgerEntryFields };
  allowText: React.ReactNode;
  onDone?: () => void;
  now?: number;
}) {
  const blank: EntryForm = { entry_date: today(now), direction: 'out', amount: '', category: 'other_expense', note: '' };
  const [form, setForm] = useState<EntryForm>(() =>
    entry ? { ...entry.fields, amount: penceToPounds(entry.fields.amount_pence) } : blank
  );
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WriteOutcome | null>(null);

  const checked = validateEntry(form, now);
  const changes = entry && 'entry' in checked ? changedFields(entry.fields, checked.entry) : null;
  const unchanged = !!entry && 'entry' in checked && Object.keys(changes || {}).length === 0;

  const set = (k: keyof EntryForm, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const setCategory = (key: string) => {
    const usual = LEDGER_CATEGORIES.find((c) => c.key === key)?.direction;
    setForm((f) => ({ ...f, category: key, ...(entry || !usual ? {} : { direction: usual }) }));
  };

  const save = async () => {
    if (busy) return;
    if (!('entry' in checked)) {
      setResult({ ok: false, text: checked.error });
      return;
    }
    if (unchanged) return;
    setBusy(true);
    setResult(null);
    try {
      await booksEntryWrite(entry ? changes! : checked.entry, entry?.id);
      if (entry) {
        onDone?.();
        return;
      }
      setForm((f) => ({ ...f, amount: '', note: '' }));
      setResult({ ok: true, text: 'Added' });
    } catch (e) {
      setResult(booksErrorOutcome(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="books-entry-form" className="my-2 space-y-2 rounded border border-[#2a2a2a] p-2 font-sans whitespace-normal">
      <div className="flex flex-wrap items-center gap-2 text-[#8a8a8a]">
        <label>
          Date{' '}
          <input aria-label="Date" type="date" value={form.entry_date} disabled={busy} onChange={(e) => set('entry_date', e.target.value)} className={input} />
        </label>
        <label>
          Category{' '}
          <select aria-label="Category" value={form.category} disabled={busy} onChange={(e) => setCategory(e.target.value)} className={input}>
            {LEDGER_CATEGORIES.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Direction{' '}
          <select aria-label="Direction" value={form.direction} disabled={busy} onChange={(e) => set('direction', e.target.value)} className={input}>
            <option value="in">money in</option>
            <option value="out">money out</option>
          </select>
        </label>
        <label>
          Amount (£){' '}
          <input
            aria-label="Amount (£)"
            inputMode="decimal"
            placeholder="12.50"
            value={form.amount}
            disabled={busy}
            onChange={(e) => set('amount', e.target.value)}
            className={`${input} w-28`}
          />
        </label>
      </div>
      <label className="block text-[#8a8a8a]">
        Note
        <input aria-label="Note" value={form.note} maxLength={500} disabled={busy} onChange={(e) => set('note', e.target.value)} className={`${input} ml-1 w-full`} />
      </label>
      <div className="text-[11px] text-[#8a8a8a]">VAT is set on the web: this device cannot set it.</div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void save()} disabled={busy || unchanged} className={button}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        {onDone && (
          <button type="button" onClick={onDone} disabled={busy} className={button}>
            Close
          </button>
        )}
        <Outcome result={result} allowText={allowText} />
      </div>
    </div>
  );
}

function readBytes(file: File): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(file);
  });
}

/** Attach one receipt file to an entry. The bytes are checked here, then sent; nothing is written to disk. */
export function BooksReceiptAttach({ entryId, allowText, onDone }: { entryId: string; allowText: React.ReactNode; onDone?: () => void }) {
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WriteOutcome | null>(null);

  const choose = async (f: File | undefined) => {
    setFile(null);
    setResult(null);
    if (!f) return;
    let bytes: Uint8Array;
    try {
      bytes = await readBytes(f);
    } catch {
      setResult({ ok: false, text: 'The file could not be read.' });
      return;
    }
    const why = receiptCheck(f.name, bytes);
    if (why) setResult({ ok: false, text: why });
    else setFile({ name: f.name, bytes });
  };

  const send = async () => {
    if (!file || busy) return;
    setBusy(true);
    setResult(null);
    try {
      await booksReceiptAttach(entryId, file.name, toBase64(file.bytes));
      setFile(null);
      setResult({ ok: true, text: 'Receipt attached' });
    } catch (e) {
      setResult(booksErrorOutcome(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="books-receipt" className="my-2 flex flex-wrap items-center gap-2 rounded border border-[#2a2a2a] p-2 font-sans whitespace-normal">
      <input
        aria-label="Receipt file"
        type="file"
        accept="application/pdf,image/png,image/jpeg"
        disabled={busy}
        onChange={(e) => void choose(e.target.files?.[0])}
        className="text-[11px] text-[#8a8a8a]"
      />
      <button type="button" onClick={() => void send()} disabled={!file || busy} className={button}>
        {busy ? 'Sending…' : 'Send'}
      </button>
      {onDone && (
        <button type="button" onClick={onDone} disabled={busy} className={button}>
          Close
        </button>
      )}
      <span className="text-[11px] text-[#8a8a8a]">PDF, PNG or JPEG, up to 5 MB</span>
      <Outcome result={result} allowText={allowText} />
    </div>
  );
}
