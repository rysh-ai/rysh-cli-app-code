import { useEffect, useState } from 'react';
import { findPane, useStore } from '../store';
import { sendCommand } from '../utils/commands';
import { paneNeedsYou } from '../utils/paneAttention';
import { ReplyBox } from '../components/ReplyBox';
import { openApproval } from '../utils/approvals';
import { disablePush, enablePush, pushEnabled, pushSupported } from './webPush';

// W5 (rysh W-G1), browser half. NotifyToggle: "Notify me on this device", shown only where the daemon has push
// on (/api/env capabilities.push) and the browser can do it. PaneReplyFromUrl: a notification click opens
// /?pane=<id> (public/sw.js); that focuses the pane and opens desktop's ReplyBox for a one-line answer.

export function NotifyToggle() {
  const can = useStore((s) => !!s.webEnv?.capabilities.push) && pushSupported();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!can) return;
    let live = true;
    pushEnabled().then((v) => live && setOn(v)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [can]);

  if (!can) return null;
  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      if (on) {
        await disablePush();
        setOn(false);
      } else {
        await enablePush();
        setOn(true);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fixed bottom-3 left-3 z-[200] flex max-w-xs flex-col gap-1 text-[12px]">
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        className="rounded border border-[#444] bg-[#252525] px-3 py-1.5 text-[#ddd] hover:bg-[#333]"
      >
        {on ? 'Notifications on: turn off' : 'Notify me on this device'}
      </button>
      {error && <p role="alert" className="rounded bg-[#3a1f1f] px-2 py-1 text-[#ffb4b4]">{error}</p>}
    </div>
  );
}

const PANE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function paneFromUrl(): string {
  const p = new URLSearchParams(window.location.search).get('pane') || '';
  return PANE_ID.test(p) ? p : '';
}

function clearPaneParam() {
  const u = new URL(window.location.href);
  u.searchParams.delete('pane');
  window.history.replaceState(null, '', u.pathname + (u.search === '?' ? '' : u.search) + u.hash);
}

export function PaneReplyFromUrl() {
  const [paneId, setPaneId] = useState(paneFromUrl);
  const focusPane = useStore((s) => s.focusPane);
  // The reply box only for a pane that needs you now: a crafted ?pane= link to a shell pane just focuses it.
  const needsYou = useStore((s) => {
    const p = paneId ? findPane(s.snapshot, paneId) : null;
    return !!p && !!paneNeedsYou(p);
  });

  // GV (0.2.21 S2): an approval this client holds for the pane is answered in desktop's approval dialog
  // (openApproval, the one answer path), not typed into the reply box. It may reach the inbox after the tap.
  const held = useStore((s) => (paneId ? s.approvalInbox.find((a) => a.pane_id === paneId) : undefined));

  useEffect(() => {
    if (!paneId) return;
    focusPane(paneId);
    sendCommand('focus_pane_by_id', { id: paneId });
  }, [paneId, focusPane]);

  useEffect(() => {
    if (!paneId || !held) return;
    openApproval(held);
    clearPaneParam();
    setPaneId('');
  }, [paneId, held]);

  // A click while a rysh tab is open arrives as a message from the service worker (public/sw.js).
  useEffect(() => {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!sw || typeof sw.addEventListener !== 'function') return;
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; pane?: string } | null;
      if (d?.type === 'rysh-push-open' && typeof d.pane === 'string' && PANE_ID.test(d.pane)) setPaneId(d.pane);
    };
    sw.addEventListener('message', onMessage);
    return () => sw.removeEventListener('message', onMessage);
  }, []);

  if (!paneId || !needsYou || held) return null;
  const close = () => {
    clearPaneParam();
    setPaneId('');
  };
  return (
    <div className="fixed inset-x-3 bottom-14 z-[205] mx-auto max-w-lg">
      <ReplyBox paneId={paneId} autoFocus onSent={close} onClose={close} />
    </div>
  );
}
