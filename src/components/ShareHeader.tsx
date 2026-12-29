import { useEffect, useState } from 'react';
import { DiffApiError, shareControl, shareFollow } from '../utils/diffApi';
import { useSharePresence, type SharePresence } from '../utils/sharePresence';

// SC-C4 part E (out/surpass-c4-design.md §E; security-lead ledger 436): the header strip of a shared pane.
// - the sharer sees who is watching (names; guests as a count only) and, while holding control, Give control to…;
// - a viewer sees Follow (moves its own view only) and who is in control;
// - whoever holds control can hand it back to the sharer.
// Every control change waits for an explicit Confirm. The daemon relays the server; the server decides.
// Names are rendered as text only.

const REFUSAL: Record<string, string> = {
  forbidden: 'Only the sharer can give control, and whoever holds it can only hand it back to the sharer.',
  conflict: 'This share is view only or no longer active.',
  not_found: 'This share is no longer visible to you.',
  bad_request: 'That person cannot take control (not a viewer who may type).',
  read_only: 'This viewer is read-only (control mode is off), so nothing was changed.',
  timeout: 'The daemon did not answer in time.',
};

function refusal(e: unknown): string {
  if (e instanceof DiffApiError) return REFUSAL[e.code] ?? (e.message && e.message !== e.code ? e.message : e.code);
  return e instanceof Error ? e.message : 'The request failed.';
}

function nameOf(p: SharePresence, userId: string): string {
  return p.viewers.find((v) => v.user_id === userId)?.name || 'someone';
}

/**
 * controllingShareId is the pane's own controlling_share_id: set when this session holds control of a mirrored share.
 * While the daemon sends me_user_id empty, the role comes from the pane: a mirror pane (mirror:<share>:<src>) is a
 * viewer's, any other pane is the sharer's own.
 * togetherUntil (SHARED-PANES A3, TG-11): set while a together approval is held after the local yes, until its gate
 * times out (unix millis; utils/paneTogether).
 */
export function ShareHeader({
  paneId,
  controllingShareId,
  togetherUntil,
}: {
  paneId: string;
  controllingShareId?: string;
  togetherUntil?: number | null;
}) {
  const p = useSharePresence(paneId);
  const [confirm, setConfirm] = useState<{ text: string; to: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // the held line goes away by itself at the gate's timeout
  useEffect(() => {
    setNow(Date.now());
    if (!togetherUntil) return;
    const left = togetherUntil - Date.now();
    if (left <= 0) return;
    const t = setTimeout(() => setNow(Date.now()), left);
    return () => clearTimeout(t);
  }, [togetherUntil]);
  if (!p) return null;

  const me = p.me_user_id;
  const sharer = p.sharer_user_id;
  const controller = p.controller_user_id;
  const isSharer = me !== '' ? me === sharer : !paneId.startsWith('mirror:');
  const iControl = me !== '' ? controller === me : !isSharer && !!controllingShareId && controllingShareId === p.share_id;
  const others = p.viewers.filter((v) => v.user_id !== (me || sharer));
  const guests = p.guests > 0 ? ` + ${p.guests} guest${p.guests === 1 ? '' : 's'}` : '';
  const mine = p.viewers.find((v) => v.user_id === me);
  // TG-11: who may give the second answer: not the sharer (the asker) and not the controller (TG-7); the server decides.
  const together = !!togetherUntil && togetherUntil > now;
  const answerers = p.viewers.filter((v) => v.user_id !== sharer && v.user_id !== controller).map((v) => v.name);

  const ask = (text: string, to: string) => {
    setError('');
    setConfirm({ text, to });
  };
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await f();
    } catch (e) {
      setError(refusal(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="share-header" className="flex flex-wrap items-center gap-2 px-1 text-[10px] text-[#bcbcbc]">
      {isSharer && <span>{`watching: ${others.map((v) => v.name).join(', ') || 'no one'}${guests}`}</span>}

      {together && (
        <span data-testid="together-waiting" className="text-[#ffd7af]">
          {`waiting for a second approver: ${answerers.join(', ') || 'no one watching can answer'}`}
        </span>
      )}

      {!controller ? (
        <span className="text-[#808080]">view only</span>
      ) : isSharer ? (
        controller === sharer ? (
          <select
            aria-label="Give control to"
              value=""
              disabled={busy}
              onChange={(e) => {
                const to = e.target.value;
                if (to) ask(`Let ${nameOf(p, to)} type into this pane?`, to);
              }}
              className="bg-[#111] px-1"
            >
              <option value="">Give control to…</option>
              {p.viewers
                .filter((v) => v.user_id !== sharer)
                .map((v) => (
                  <option key={v.user_id} value={v.user_id}>
                    {v.name}
                  </option>
                ))}
          </select>
        ) : (
          <>
            <span>{`${nameOf(p, controller)} is in control`}</span>
            <button type="button" disabled={busy} onClick={() => ask(`Take back control from ${nameOf(p, controller)}?`, sharer)} className="rounded bg-[#333] px-1 hover:bg-[#444]">
              Take back control
            </button>
          </>
        )
      ) : iControl ? (
        <>
          <span>You are in control</span>
          <button type="button" disabled={busy} onClick={() => ask('Hand control back to the sharer?', sharer)} className="rounded bg-[#333] px-1 hover:bg-[#444]">
            Hand back control
          </button>
        </>
      ) : (
        <span>{controller === sharer ? 'in control: the sharer' : `in control: ${nameOf(p, controller)}`}</span>
      )}

      {!isSharer && (
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={!!mine?.following} disabled={busy} onChange={(e) => void run(() => shareFollow(paneId, e.target.checked))} />
          Follow
        </label>
      )}

      {confirm && (
        <span role="alertdialog" aria-label="Confirm" className="flex items-center gap-1 bg-[#3a1f00] px-1 text-[#ffd7af]">
          <span>{confirm.text}</span>
          <button
            type="button"
            onClick={() => {
              const to = confirm.to;
              setConfirm(null);
              void run(() => shareControl(paneId, to));
            }}
            className="rounded bg-[#875f00] px-1 text-white"
          >
            Confirm
          </button>
          <button type="button" onClick={() => setConfirm(null)} className="rounded bg-[#333] px-1">
            Cancel
          </button>
        </span>
      )}
      {error && <span className="text-[#d7875f]">{error}</span>}
    </div>
  );
}
