import { useEffect, useState } from 'react';
import { companyWrite, DiffApiError } from '../utils/diffApi';
import type { CompanyEnquiry, CompanyOrder, CompanySnapshot } from '../types';

// CC2-1 (0.2.21): change an enquiry's status and owner note, or an order's status, from the company view.
// The daemon makes the write on the connect key's EXISTING grants (company_write; rysh-cli
// internal/company/app_write.go) after reading the key's own permissions, so the server stays the judge; this
// side only disables what it already knows is not allowed and says where the owner allows it.

export const ENQUIRY_STATUSES = ['new', 'contacted', 'confirmed', 'closed', 'declined'];
export const ORDER_STATUSES = ['received', 'accepted', 'ready', 'completed', 'cancelled'];
const NOTE_MAX = 2000;

const PERMISSION = { enquiry: 'enquiry.update', order: 'order.status' } as const;
const VERB = { enquiry: 'update enquiry status and notes', order: 'change order status' } as const;

/** Whether the follower's copy of the key's grants holds name, unexpired at now. */
export function grantActive(snap: CompanySnapshot, name: string, now: number = Date.now()): boolean {
  if (!Array.isArray(snap.permissions) || !snap.permissions.includes(name)) return false;
  const raw = snap.permissions_expire_at?.[name];
  if (!raw) return true;
  const t = Date.parse(raw);
  return Number.isNaN(t) || t > now;
}

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * A tab of the company's page on its own server (rysh-server web/src/pages/aiCompany/paths.ts). https only, or
 * http on this machine (a dev server); anything else gives no link.
 */
export function companyWebUrl(snap: CompanySnapshot, tab: string): string {
  const id = snap.company?.id || '';
  if (!UUID.test(id)) return '';
  let u: URL;
  try {
    u = new URL(snap.company?.server_url || '');
  } catch {
    return '';
  }
  const local = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  if ((u.protocol !== 'https:' && !local) || u.username || u.password) return '';
  return `${u.origin}/ai-native-company/${id}/${tab}`;
}

/** The owner's Connected devices card, where a grant is ticked. */
export function allowLink(snap: CompanySnapshot): string {
  const base = companyWebUrl(snap, 'overview');
  return base && `${base}#connected-devices`;
}

type Props =
  | { snap: CompanySnapshot; kind: 'enquiry'; record: CompanyEnquiry; now?: number }
  | { snap: CompanySnapshot; kind: 'order'; record: CompanyOrder; now?: number };

export function CompanyWriteControls({ snap, kind, record, now }: Props) {
  const note0 = kind === 'enquiry' ? (record as CompanyEnquiry).owner_note || '' : '';
  const [status, setStatus] = useState(record.status);
  const [note, setNote] = useState(note0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; allow?: boolean } | null>(null);

  // A new snapshot of the record (after a save, or someone else's change) shows its values.
  useEffect(() => {
    setStatus(record.status);
    setNote(note0);
  }, [record.status, note0]);
  useEffect(() => setResult(null), [record.id]);

  const allowed = grantActive(snap, PERMISSION[kind], now);
  const link = allowLink(snap);
  const statuses = kind === 'enquiry' ? ENQUIRY_STATUSES : ORDER_STATUSES;
  const options = statuses.includes(record.status) ? statuses : [record.status, ...statuses];
  const noteChanged = kind === 'enquiry' && note !== note0;
  const changed = status !== record.status || noteChanged;

  const save = async () => {
    if (busy || !allowed || !changed) return;
    setBusy(true);
    setResult(null);
    try {
      await companyWrite(kind, record.id, status, noteChanged ? note : undefined);
      setResult({ ok: true, text: 'Saved' });
    } catch (e) {
      const code = e instanceof DiffApiError ? e.code : '';
      const text =
        code === 'timeout' || code === 'unavailable'
          ? 'No answer from rysh: the company may not be connected, or rysh is older than this app.'
          : e instanceof Error
            ? e.message
            : String(e);
      setResult({ ok: false, text, allow: code === 'permission_required' });
    } finally {
      setBusy(false);
    }
  };

  const allowText = (
    <>
      {link ? (
        <a href={link} target="_blank" rel="noreferrer" className="text-[#87afff] underline">
          Allow on the web
        </a>
      ) : (
        'The owner allows it under Connected devices, on the company Overview on the web.'
      )}
    </>
  );

  return (
    <div className="mt-3 border-t border-[#2a2a2a] pt-2 font-sans whitespace-normal" data-testid="company-write">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-[#8a8a8a]">
          Status{' '}
          <select
            aria-label="Status"
            value={status}
            disabled={!allowed || busy}
            onChange={(e) => setStatus(e.target.value)}
            className="ml-1 rounded border border-[#3a3a3a] bg-[#1a1a1a] px-1 py-0.5 text-[#d4d4d4] disabled:opacity-50"
          >
            {options.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void save()}
          disabled={!allowed || busy || !changed}
          className="rounded border border-[#3a3a3a] px-2 py-0.5 text-[11px] hover:bg-[#2a2a2a] disabled:opacity-40"
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
        {result && (
          <span className={result.ok ? 'text-[#5faf5f]' : 'text-[#ffaf87]'}>
            {result.text}
            {result.allow && <> {allowText}</>}
          </span>
        )}
      </div>
      {kind === 'enquiry' && (
        <label className="mt-2 block text-[#8a8a8a]">
          Owner note (private, never sent to the customer)
          <textarea
            aria-label="Owner note"
            value={note}
            maxLength={NOTE_MAX}
            disabled={!allowed || busy}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            className="mt-1 block w-full rounded border border-[#3a3a3a] bg-[#1a1a1a] px-2 py-1 font-mono text-[#d4d4d4] disabled:opacity-50"
          />
        </label>
      )}
      {!allowed && (
        <div className="mt-2 text-[#8a8a8a]">
          This device is not allowed to {VERB[kind]}. {allowText}
        </div>
      )}
    </div>
  );
}
