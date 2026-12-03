import { useState } from 'react';
import { useStore } from '../store';

// Sprint 0.2.20 (desktop review S1 known gap): the desktop and web UI run only
// the daemon, so an untrusted workspace (rysh-cli WT-3) was never announced
// here. The daemon's snapshot now says so (workspace_untrusted +
// workspace_trust_why, agreed with cli-core); this is the one line telling the
// user how to review and trust it. Dismissable for this session.

export function UntrustedBanner() {
  const untrusted = useStore((s) => !!s.snapshot?.workspace_untrusted);
  const why = useStore((s) => s.snapshot?.workspace_trust_why || '');
  const [dismissed, setDismissed] = useState(false);
  if (!untrusted || dismissed) return null;
  return (
    <div role="status" className="flex items-center justify-between gap-2 bg-[#3a2a00] px-3 py-1 text-[12px] text-[#ffd787]">
      <span>
        Workspace not trusted{why ? `: ${why}` : ''}. Its config's commands, cron, triggers and plugins are off until you trust it. Type{' '}
        <code className="text-white">##ws trust status</code> in a pane to review, then <code className="text-white">##ws trust</code>.
      </span>
      <button type="button" aria-label="Dismiss" onClick={() => setDismissed(true)} className="shrink-0 px-1 text-[#bcbcbc] hover:text-white">
        ×
      </button>
    </div>
  );
}
