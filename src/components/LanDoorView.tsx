import React, { useCallback, useEffect, useState } from 'react';
import { fpGroups, lanSay, previewPairingLink } from '../utils/lanLink';
import { useStore } from '../store';

/**
 * LAN tab (design 147 LAN-DOOR intake; security-lead-rysh-code 16198): pair this app with another machine's
 * lan door. The link comes only from the user's own paste or typing into the field: nothing here reads the
 * clipboard, the page URL or a link handler. The pasted link's host, session and certificate fingerprint are
 * shown and nothing is paired until the user presses Pair; an address that is already paired is named first,
 * because a new pairing replaces its pin. The main process parses the link again and does the pairing; the
 * renderer only ever names a route by id afterwards, and never sees a token.
 */

interface RouteRow {
  id: string;
  session: string;
  host: string;
}

export const LanDoorView = React.memo(function LanDoorView() {
  const lan = window.electronAPI?.lan;
  const [routes, setRoutes] = useState<RouteRow[]>([]);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [forgetting, setForgetting] = useState('');
  const remoteRoute = useStore((s) => s.remoteRoute);
  const openRemoteRoute = useStore((s) => s.openRemoteRoute);

  const load = useCallback(async () => {
    if (!lan) return;
    const r = await lan.routes();
    if (r.ok) setRoutes(Array.isArray(r.routes) ? (r.routes as RouteRow[]) : []);
    else setError(lanSay(r.code));
  }, [lan]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!lan) {
    return <div className="text-[#8a8a8a] text-[12px]">Lan pairing is in the desktop app only.</div>;
  }

  const preview = previewPairingLink(link);
  const known = preview ? routes.filter((r) => r.host === preview.host) : [];

  const pair = async () => {
    if (!preview || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await lan.pair(link);
      if (r.ok) {
        setLink('');
        setNotice(`Paired with ${preview.session} on ${preview.host}.`);
        await load();
      } else {
        setError(lanSay(r.code));
      }
    } finally {
      setBusy(false);
    }
  };

  const forget = async (id: string) => {
    setForgetting('');
    setError('');
    setNotice('');
    // DESKTOP-REMOTE: a forgotten door has no pin or sign-in left, so the session behind it is left first.
    if (useStore.getState().remoteRoute?.id === id) openRemoteRoute(null);
    const r = await lan.forget(id);
    if (!r.ok) setError(lanSay(r.code));
    await load();
  };

  return (
    <div className="flex flex-col gap-3 text-[12px] text-[#d0d0d0]">
      <label className="flex flex-col gap-1">
        <span>Pairing link from ##rysh web pair on the other machine</span>
        <textarea
          aria-label="pairing link"
          value={link}
          onChange={(e) => {
            setLink(e.target.value);
            setError('');
            setNotice('');
          }}
          rows={2}
          spellCheck={false}
          autoComplete="off"
          className="bg-[#1c1c1c] border border-[#444] rounded px-2 py-1 font-mono text-[11px]"
        />
      </label>

      {link.trim() !== '' && !preview && <div role="alert">{lanSay('not_a_pairing_link')}</div>}

      {preview && (
        <div className="flex flex-col gap-1 border border-[#444] rounded p-2">
          <div>
            Host: <span className="font-mono">{preview.host}</span>
          </div>
          <div>
            Session: <span className="font-mono">{preview.session}</span>
          </div>
          <div>
            Certificate: <span className="font-mono" data-testid="lan-fp">{fpGroups(preview.fp)}</span>
          </div>
          <div className="text-[#8a8a8a]">Pair only if these match what the other machine shows.</div>
          {known.length > 0 && (
            <div role="note" className="text-[#ffaf5f]">
              This address is already paired ({known.map((r) => r.session).join(', ')}). Pairing again replaces the
              certificate it was paired with.
            </div>
          )}
          <div className="flex gap-2">
            <button onClick={() => void pair()} disabled={busy} className="px-3 py-1 rounded bg-[#005f5f] text-[#ffffaf]">
              Pair with {preview.host}
            </button>
            <button onClick={() => setLink('')} disabled={busy} className="px-3 py-1 rounded text-[#8a8a8a]">
              Cancel
            </button>
          </div>
        </div>
      )}

      {error !== '' && <div role="alert">{error}</div>}
      {notice !== '' && <div role="status">{notice}</div>}

      {remoteRoute && (
        <div role="status" aria-label="remote session" className="flex items-center gap-2 border border-[#005f5f] rounded p-2">
          <span className="flex-1">
            Showing {remoteRoute.session} on <span className="font-mono">{remoteRoute.host}</span>. Its agents keep running
            there.
          </span>
          <button aria-label="back to this Mac" onClick={() => openRemoteRoute(null)} className="px-2 rounded text-[#ffffaf]">
            Back to this Mac
          </button>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <div className="text-[#8a8a8a]">Paired lan doors</div>
        {routes.length === 0 && <div className="text-[#8a8a8a]">None yet.</div>}
        {routes.map((r) => (
          <div key={r.id} className="flex items-center gap-2">
            <span className="flex-1">
              {r.session} on <span className="font-mono">{r.host}</span>
            </span>
            {remoteRoute?.id !== r.id && forgetting !== r.id && (
              <button
                aria-label={`open ${r.id}`}
                onClick={() => openRemoteRoute({ id: r.id, session: r.session, host: r.host })}
                className="px-2 rounded bg-[#005f5f] text-[#ffffaf]"
              >
                Open
              </button>
            )}
            {forgetting === r.id ? (
              <>
                <span>Remove its pin and sign-in?</span>
                <button aria-label={`confirm forget ${r.id}`} onClick={() => void forget(r.id)} className="px-2 rounded text-[#ff8787]">
                  Forget
                </button>
                <button onClick={() => setForgetting('')} className="px-2 rounded text-[#8a8a8a]">
                  Keep
                </button>
              </>
            ) : (
              <button aria-label={`forget ${r.id}`} onClick={() => setForgetting(r.id)} className="px-2 rounded text-[#8a8a8a]">
                Forget
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
});
