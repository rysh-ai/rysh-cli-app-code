import { useState } from 'react';
import { artifactPublish, DiffApiError, type ArtifactPublishReply } from '../utils/diffApi';
import { clearArtifactComments, useArtifactCommentCount } from '../utils/artifactComments';
import { sendCommand } from '../utils/commands';
import { useStore } from '../store';

// CW-N1 (root out/cw-n1-design.md A.4 + B.3; security-lead ledger 1174): Publish link for the selected artifact, and
// the comments waiting on it. Every value sent is a fixed choice or a checked label. The link comes back to this
// window only (CW-2) and lives in component state until the popover closes. Nothing here renders HTML.

const EXPIRY = [
  { label: '1 hour', seconds: 3600 },
  { label: '1 day', seconds: 86_400 },
  { label: '7 days', seconds: 604_800 },
] as const;

/** C.4 / A.1 label rule: at most 80 characters, one line, no control or bidi characters. */
export function labelOK(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return [...s].length <= 80 && !/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/.test(s);
}

const WHY: Record<string, string> = {
  not_shared: 'Share the pane first (##share pane), then publish.',
  forbidden: 'Only a workspace owner or admin can publish a link.',
  not_found: 'The server has links turned off, or the share is gone.',
  read_only: 'This window is read-only.',
};

export function ArtifactPublish({ paneId, name }: { paneId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [expiry, setExpiry] = useState<number>(EXPIRY[0].seconds);
  const [comments, setComments] = useState(false);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<ArtifactPublishReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const queued = useArtifactCommentCount(paneId, name);

  const close = () => {
    setOpen(false);
    setLink(null);
    setError(null);
  };
  const run = (text: string) => {
    sendCommand('submit_input', { text, mode: 'rysh', pane_id: paneId });
    useStore.getState().setInputMode(paneId, 'rysh');
  };
  const publish = () => {
    if (!labelOK(label)) {
      setError('The label must be one line of at most 80 characters.');
      return;
    }
    setBusy(true);
    setError(null);
    artifactPublish(paneId, name, expiry, comments, label.trim()).then(
      (r) => {
        setBusy(false);
        setLink(r);
      },
      (e: unknown) => {
        setBusy(false);
        const code = e instanceof DiffApiError ? e.code : '';
        setError(WHY[code] ?? (e instanceof Error ? e.message : String(e)));
      },
    );
  };

  return (
    <span className="relative ml-2 inline-flex items-center gap-1">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        className="rounded border border-[#444] px-1 text-[#bcbcbc] hover:text-white"
      >
        Publish link…
      </button>
      {queued > 0 && (
        <>
          <span data-testid="artifact-comment-count" className="text-[#ffd7af]">
            {queued} comment{queued === 1 ? '' : 's'} waiting
          </span>
          <button type="button" onClick={() => run(`##artifact comments ${name}`)} className="px-1 text-[#bcbcbc] hover:text-white">
            Show
          </button>
          <button
            type="button"
            onClick={() => {
              run(`##artifact comments send ${name}`);
              clearArtifactComments(paneId, name);
            }}
            className="px-1 text-[#bcbcbc] hover:text-white"
          >
            Send to the agent
          </button>
          <button
            type="button"
            onClick={() => {
              run(`##artifact comments drop ${name}`);
              clearArtifactComments(paneId, name);
            }}
            className="px-1 text-[#bcbcbc] hover:text-white"
          >
            Drop
          </button>
        </>
      )}
      {open && (
        <div role="dialog" aria-label="Publish link" className="absolute left-0 top-full z-20 mt-1 w-[300px] rounded border border-[#444] bg-[#222] p-2 shadow-lg">
          {!link ? (
            <>
              <label className="block py-1">
                Expires after{' '}
                <select value={expiry} onChange={(e) => setExpiry(Number(e.target.value))} className="bg-[#111]">
                  {EXPIRY.map((x) => (
                    <option key={x.seconds} value={x.seconds}>
                      {x.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block py-1">
                <input type="checkbox" checked={comments} onChange={(e) => setComments(e.target.checked)} /> Let teammates comment
              </label>
              <label className="block py-1">
                Label{' '}
                <input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} className="w-[180px] bg-[#111] px-1" />
              </label>
              <button type="button" disabled={busy} onClick={publish} className="mt-1 rounded bg-[#2d4a6b] px-2 py-px text-white disabled:opacity-50">
                {busy ? 'Publishing…' : 'Publish'}
              </button>
            </>
          ) : (
            <>
              <input data-testid="artifact-link" readOnly value={link.url} onFocus={(e) => e.target.select()} className="w-full bg-[#111] px-1 font-mono" />
              <div className="flex items-center gap-2 py-1">
                <button type="button" onClick={() => void navigator.clipboard?.writeText(link.url)} className="rounded border border-[#444] px-1">
                  Copy
                </button>
                <span className="text-[#808080]">until {new Date(link.expires_at).toLocaleString()}</span>
              </div>
              <p className="text-[#808080]">Anyone with this link can view this artifact until it expires.</p>
              <button
                type="button"
                onClick={() => {
                  run(`##artifact unpublish ${name}`);
                  close();
                }}
                className="mt-1 rounded border border-[#444] px-1"
              >
                Unpublish
              </button>
            </>
          )}
          {error && (
            <div role="alert" className="mt-1 bg-[#3a1f00] px-1 text-[#ffd7af]">
              {error}
            </div>
          )}
        </div>
      )}
    </span>
  );
}
