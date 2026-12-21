import React, { useCallback, useEffect, useState } from 'react';
import { closeForward, forwardLink, listPorts, openForward, previewQR, type ForwardRow, type PortsListing, type PreviewQR } from '../utils/ports';

/**
 * Ports tab (design 120 S2): the TCP listeners this session's panes own and
 * the open forwards. A forward opens only here, on the device that will use
 * it, with the ports scope and policy browser.port_forward (security-lead
 * ledger 1296). Its one-time link is in that reply only, so it is shown once;
 * it sets the forward's cookie on first use and works for 5 minutes. The
 * server is the gate; this view only sends {port} and {id}. preselect (from
 * #ports?preview=<port>, PREVIEW a) only marks a row; it never opens a forward.
 */
export const PortsView = React.memo(function PortsView({ preselect }: { preselect?: number | null } = {}) {
  const [data, setData] = useState<PortsListing | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [opened, setOpened] = useState<ForwardRow | null>(null);
  // PREVIEW a open on phone: the daemon's QR of <lan door>/#ports?preview=<port>; null = unusable reply.
  const [phone, setPhone] = useState<{ port: number; qr: PreviewQR | null | 'no-door' } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await listPorts());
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
    async (key: string, what: () => Promise<void>) => {
      setBusy(key);
      setError('');
      try {
        await what();
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy('');
      }
    },
    [load],
  );

  const forward = (port: number) =>
    run(`p${port}`, async () => {
      setOpened(null);
      setOpened(await openForward(port));
    });

  const onPhone = (port: number) =>
    run(`q${port}`, async () => {
      setPhone(null);
      setPhone({ port, qr: await previewQR(port) });
    });

  const link = opened ? forwardLink(opened) : '';
  return (
    <div className="text-[12px] text-[#d4d4d4]">
      <div className="text-[#8a8a8a] mb-3">
        Ports the panes listen on. Open one in a browser pane at its localhost address, or forward it to this
        device.
      </div>
      {data && !data.forwardAllowed && (
        <div className="mb-2 text-[#8a8a8a]">Forwarding is off (policy browser.port_forward).</div>
      )}
      {error && <div className="mb-2 text-[#f48771]">{error}</div>}
      {opened && (
        <div className="mb-2 p-2 rounded border border-[#5f5f87] bg-[#2a2a2a]">
          {link ? (
            <>
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open forward ${opened.id}`}
                className="text-[#87afff] underline"
              >
                Open port {opened.port}
              </a>
              <span className="ml-2 text-[#8a8a8a]">The link works once, within 5 minutes, on this device.</span>
            </>
          ) : (
            <span className="text-[#f48771]">Forward {opened.id} opened, but the reply had no usable link.</span>
          )}
        </div>
      )}
      {phone && (
        <div className="mb-2 p-2 rounded border border-[#5f5f87] bg-[#2a2a2a]">
          {phone.qr === 'no-door' ? (
            <span className="text-[#8a8a8a]">No lan door is open. Open one with ##rysh web lan start, then pair the phone.</span>
          ) : phone.qr === null ? (
            <span className="text-[#f48771]">The reply had no usable phone address for port {phone.port}.</span>
          ) : (
            <div className="flex items-center gap-3">
              <img src={phone.qr.png} alt={`QR for port ${phone.port}`} className="w-32 h-32 bg-white" />
              <div>
                <div className="font-mono text-[#bbb] break-all">{phone.qr.url}</div>
                <div className="text-[#8a8a8a] mt-1">
                  Scan it with a phone paired on your LAN. The phone opens its own forward; this code carries no access.
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {data === null && !error && <div className="text-[#808080]">Loading…</div>}
      {data !== null && data.ports.length === 0 && (
        <div className="text-[#808080]">No ports yet — a dev server started in a pane shows up here.</div>
      )}

      {data?.ports.map((p) => (
        <div
          key={`${p.pane}-${p.port}`}
          data-testid={`port-row-${p.port}`}
          aria-current={preselect === p.port ? 'true' : undefined}
          className={`mb-2 p-2 rounded border ${preselect === p.port ? 'border-[#5f5f87]' : 'border-[#333]'} bg-[#2a2a2a] flex items-center gap-2`}
        >
          <span className="font-mono font-bold">{p.port}</span>
          <span className="text-[#8a8a8a]">
            {p.command} · {p.pane}
          </span>
          <span className="font-mono text-[#bbb]">{p.url}</span>
          <span className="flex-1" />
          {!p.forwardable && <span className="text-[#808080]">not on loopback or rysh&apos;s own</span>}
          {p.forwardable && data.forwardAllowed && (
            <button
              aria-label={`Forward port ${p.port}`}
              disabled={busy !== ''}
              onClick={() => void forward(p.port)}
              className="px-2 py-0.5 rounded bg-[#005f00] hover:bg-[#008700] text-white disabled:opacity-40"
            >
              Forward
            </button>
          )}
          {p.forwardable && data.forwardAllowed && (
            <button
              aria-label={`Open port ${p.port} on phone`}
              disabled={busy !== ''}
              onClick={() => void onPhone(p.port)}
              className="px-2 py-0.5 rounded bg-[#3a3a3a] hover:bg-[#4a4a4a] text-[#d0d0d0] disabled:opacity-40"
            >
              On phone
            </button>
          )}
        </div>
      ))}

      {data !== null && data.forwards.length > 0 && <div className="mt-3 mb-1 text-[#8a8a8a]">Open forwards</div>}
      {data?.forwards.map((f) => (
        <div key={f.id} className="mb-2 p-2 rounded border border-[#333] bg-[#2a2a2a] flex items-center gap-2">
          <span className="font-mono">{f.id}</span>
          <span>
            port {f.port} on :{f.listen_port}
          </span>
          <span className="flex-1" />
          <button
            aria-label={`Close forward ${f.id}`}
            disabled={busy !== ''}
            onClick={() => void run(f.id, () => closeForward(f.id).then(() => undefined))}
            className="px-2 py-0.5 rounded bg-[#5f0000] hover:bg-[#870000] text-white disabled:opacity-40"
          >
            Close
          </button>
        </div>
      ))}
    </div>
  );
});
