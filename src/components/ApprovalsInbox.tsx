import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { sendCommand } from '../utils/commands';
import { openApproval } from '../utils/approvals';
import { inboxRows } from '../utils/approvalInbox';

// Sprint 0.2.21 S2 GV (approvals inbox, desktop + phone UI): one place that
// lists every approval waiting on this user. Answer opens the approval dialog
// for that request (the dialog sends the decision, the one path in
// utils/approvals); a pane the daemon marks as waiting whose request this
// client never received is a jump to the pane. Hidden when nothing waits.

export function ApprovalsInbox() {
  const snapshot = useStore((s) => s.snapshot);
  const inbox = useStore((s) => s.approvalInbox);
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const rows = inboxRows(snapshot, inbox);

  useEffect(() => {
    if (open) listRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!rows.length) setOpen(false);
  }, [rows.length]);

  if (!rows.length) return null;
  const label = `${rows.length} approval${rows.length === 1 ? '' : 's'} waiting`;

  return (
    <div className="fixed bottom-10 left-4 z-40 flex flex-col items-start gap-2 max-w-[calc(100vw-32px)]">
      {open && (
        <div
          ref={listRef}
          role="dialog"
          aria-label="Approvals waiting"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setOpen(false);
            }
          }}
          className="w-96 max-w-full max-h-[60vh] overflow-y-auto bg-[#1c1c1c] border border-[#ffffaf] rounded shadow-lg p-2 text-sm outline-none"
        >
          <h3 className="text-[#ffffaf] font-bold mb-2">Approvals waiting</h3>
          <ul className="flex flex-col gap-2">
            {rows.map((r) => (
              <li key={r.key} className="border border-[#444] rounded p-2">
                <div className="text-[#d0d0d0] font-bold truncate">{r.paneTitle}</div>
                <div className="text-[#bcbcbc] break-words">{r.text}</div>
                <div className="flex gap-2 mt-1">
                  {r.approval && (
                    <button
                      type="button"
                      className="px-2 py-0.5 rounded bg-[#ffffaf] text-black"
                      aria-label={`Answer: ${r.paneTitle}`}
                      onClick={() => {
                        openApproval(r.approval!);
                        setOpen(false);
                      }}
                    >
                      Answer
                    </button>
                  )}
                  <button
                    type="button"
                    className="px-2 py-0.5 rounded border border-[#808080] text-[#d0d0d0]"
                    aria-label={`Go to pane: ${r.paneTitle}`}
                    onClick={() => {
                      sendCommand('focus_pane_by_id', { id: r.paneId });
                      setOpen(false);
                    }}
                  >
                    Go to pane
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((v) => !v)}
        className="px-3 py-1 rounded-full bg-[#ffffaf] text-black text-sm font-bold shadow"
      >
        {label}
      </button>
    </div>
  );
}
