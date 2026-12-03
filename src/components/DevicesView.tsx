import React, { useCallback, useEffect, useState } from 'react';
import {
  approveDevice,
  DEVICE_SCOPES,
  deviceState,
  listDevices,
  revokeAllDevices,
  revokeDevice,
  type DeviceRow,
} from '../utils/devices';

/**
 * Devices tab (design 119 S1): every browser or phone signed in to the web
 * UI. A pending device is approved with the 6-digit code its screen shows and
 * the scopes chosen here (view is always included); an approved one can be
 * revoked, and Revoke all also rotates the signing key. The server is the
 * gate (the admin scope, or the desktop app's own door as the host). Names
 * come from the devices and are rendered as text only.
 */
export const DevicesView = React.memo(function DevicesView() {
  const [rows, setRows] = useState<DeviceRow[] | null>(null);
  const [auditFailures, setAuditFailures] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [scopes, setScopes] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState('');
  const [confirmAll, setConfirmAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const out = await listDevices();
      setRows(out.devices);
      setAuditFailures(out.auditFailures);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const run = useCallback(
    async (key: string, what: () => Promise<unknown>, done: string) => {
      setBusy(key);
      setError('');
      setNotice('');
      try {
        await what();
        setNotice(done);
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy('');
      }
    },
    [load],
  );

  const toggleScope = (id: string, scope: string) =>
    setScopes((s) => {
      const cur = s[id] || ['view'];
      return { ...s, [id]: cur.includes(scope) ? cur.filter((x) => x !== scope) : [...cur, scope] };
    });

  const now = Date.now();
  return (
    <div className="text-[12px] text-[#d4d4d4]">
      <div className="text-[#8a8a8a] mb-3">
        Browsers and phones signed in to this session&apos;s web UI. A new one waits here until you approve it
        with the code its screen shows.
      </div>
      {auditFailures > 0 && (
        <div className="mb-2 text-[#ffaf5f]">{auditFailures} audit write(s) failed — check .rysh/audit/</div>
      )}
      {error && <div className="mb-2 text-[#f48771]">{error}</div>}
      {notice && <div className="mb-2 text-[#87ff87]">{notice}</div>}
      {rows === null && !error && <div className="text-[#808080]">Loading…</div>}
      {rows !== null && rows.length === 0 && <div className="text-[#808080]">No devices yet.</div>}

      {rows?.map((d) => {
        const st = deviceState(d, now);
        const chosen = scopes[d.id] || ['view'];
        return (
          <div key={d.id} className="mb-2 p-2 rounded border border-[#333] bg-[#2a2a2a]">
            <div className="flex items-center gap-2">
              <span className="font-bold">{d.name}</span>
              <span className="font-mono text-[#8a8a8a]">{d.id}</span>
              <span className="flex-1" />
              <span
                className={
                  st === 'pending' ? 'text-[#ffffaf]' : st === 'approved' ? 'text-[#87ff87]' : 'text-[#808080]'
                }
              >
                {st === 'expired' ? 'code expired' : st}
              </span>
            </div>
            {st === 'approved' && (
              <div className="mt-1 flex items-center gap-2 text-[#8a8a8a]">
                <span>{(d.scopes || ['view']).join(', ')}</span>
                {d.last_seen && <span>· last seen {new Date(d.last_seen).toLocaleString()}</span>}
                <span className="flex-1" />
                <button
                  aria-label={`Revoke ${d.id}`}
                  disabled={busy !== ''}
                  onClick={() => void run(d.id, () => revokeDevice(d.id), `Revoked ${d.id}`)}
                  className="px-2 py-0.5 rounded bg-[#5f0000] hover:bg-[#870000] text-white disabled:opacity-40"
                >
                  Revoke
                </button>
              </div>
            )}
            {st === 'pending' && (
              <p className="mt-2 text-[#d7af5f]">
                control is full use of this machine: the device can type ## commands as you, has a shell with
                your rights, and can approve other devices. Grant it only to a device you would trust with this
                machine. admin is not a limit above control.
              </p>
            )}
            {st === 'pending' && (
              <p className="mt-1 text-[#8a8a8a]">
                ports lets the device see the ports the panes listen on and forward one of this machine&apos;s dev
                servers to itself, when policy browser.port_forward allows it.
              </p>
            )}
            {st === 'pending' && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  aria-label={`Code for ${d.id}`}
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="code"
                  value={codes[d.id] || ''}
                  onChange={(e) => setCodes((c) => ({ ...c, [d.id]: e.target.value.replace(/\D/g, '') }))}
                  className="w-[80px] px-2 py-0.5 bg-[#1e1e1e] border border-[#3c3c3c] rounded font-mono"
                />
                {DEVICE_SCOPES.filter((s) => s !== 'view').map((s) => (
                  <label key={s} className="flex items-center gap-1 text-[#bbb]">
                    <input
                      type="checkbox"
                      aria-label={`${s} for ${d.id}`}
                      checked={chosen.includes(s)}
                      onChange={() => toggleScope(d.id, s)}
                    />
                    {s}
                  </label>
                ))}
                <button
                  aria-label={`Approve ${d.id}`}
                  disabled={busy !== '' || (codes[d.id] || '').length !== 6}
                  onClick={() =>
                    void run(d.id, () => approveDevice(d.id, codes[d.id] || '', chosen), `Approved ${d.id}`)
                  }
                  className="px-2 py-0.5 rounded bg-[#005f00] hover:bg-[#008700] text-white disabled:opacity-40"
                >
                  Approve
                </button>
              </div>
            )}
          </div>
        );
      })}

      {rows !== null && rows.length > 0 && (
        <div className="mt-3">
          {!confirmAll ? (
            <button
              onClick={() => setConfirmAll(true)}
              className="px-2 py-1 rounded bg-[#333] hover:bg-[#3c3c3c] text-[#f48771]"
            >
              Revoke all
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-[#f48771]">Every device signs in again, and the signing key changes.</span>
              <button
                onClick={() => {
                  setConfirmAll(false);
                  void run('all', () => revokeAllDevices(), 'Revoked every device');
                }}
                className="px-2 py-1 rounded bg-[#5f0000] hover:bg-[#870000] text-white"
              >
                Yes, revoke every device
              </button>
              <button onClick={() => setConfirmAll(false)} className="px-2 py-1 rounded bg-[#333] text-[#bbb]">
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
