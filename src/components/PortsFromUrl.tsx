import { useState } from 'react';
import { PortsView } from './PortsView';
import { previewPortFromHash } from '../utils/ports';

/**
 * PREVIEW a phone leg (security-lead-rysh-code 15452): the token-free entry
 * <lan door>/#ports?preview=<port> that the desktop's "open on phone" QR names.
 * It shows the Ports view with that row pre-selected and clears the hash so a
 * reload does not reopen it. It opens no forward: the phone opens its own,
 * bound to the phone, by its own click in PortsView (ledger 1296).
 */
function clearHash() {
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

function readOnce(): number | null {
  const port = previewPortFromHash(window.location.hash);
  if (port !== null) clearHash();
  return port;
}

export function PortsFromUrl() {
  const [port, setPort] = useState(readOnce);
  if (port === null) return null;
  return (
    <div
      role="dialog"
      aria-label="Ports"
      aria-modal
      // CTL-CLOSE: out of the window drag region, or on macOS its Close takes no click.
      className="titlebar-no-drag fixed inset-0 z-[210] flex flex-col bg-[#1a1a1a] p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[env(safe-area-inset-bottom)] overflow-auto"
    >
      <div className="flex items-center mb-2">
        <span className="text-[13px] text-[#d4d4d4] font-bold">Ports</span>
        <span className="flex-1" />
        <button
          type="button"
          aria-label="Close ports"
          onClick={() => setPort(null)}
          className="px-2 py-0.5 rounded bg-[#3a3a3a] text-[#d0d0d0] hover:bg-[#4a4a4a] text-[12px]"
        >
          Close
        </button>
      </div>
      <PortsView preselect={port} />
    </div>
  );
}
