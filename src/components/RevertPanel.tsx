import { useCallback, useEffect, useState } from 'react';
import { controlEnabled, listCheckpoints, restoreCheckpoint, type Checkpoint, type RestoreReceipt } from '../utils/checkpointsApi';

// SC-E4: one-click revert to any agent turn. The pane's checkpoints, newest first, each with a Revert button
// when the daemon is in control mode (GET /api/control/status). A revert asks once, then shows what came back:
// the files put back and what the agent was told. Every label and file name is text, never markup.

const when = (t: string) => {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? t : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export function RevertPanel({ paneId, onClose }: { paneId: string; onClose: () => void }) {
  const [items, setItems] = useState<Checkpoint[] | null>(null);
  const [control, setControl] = useState(false);
  const [asking, setAsking] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<RestoreReceipt | null>(null);
  const [problem, setProblem] = useState('');

  const load = useCallback(async () => {
    try {
      setItems(await listCheckpoints(paneId));
    } catch (e) {
      setItems([]);
      setProblem((e as Error).message || 'Could not read the checkpoints.');
    }
  }, [paneId]);

  useEffect(() => {
    void load();
    void controlEnabled().then(setControl);
  }, [load]);

  const revert = async (n: number) => {
    setBusy(true);
    setProblem('');
    try {
      setReceipt(await restoreCheckpoint(paneId, n));
      setAsking(null);
      await load();
    } catch (e) {
      setProblem((e as Error).message || 'The revert did not go through.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col text-[12px] text-[#d0d0d0]">
      <div className="flex items-center justify-between border-b border-[#333] px-2 py-1">
        <span className="font-bold">Revert</span>
        <button type="button" onClick={onClose} className="px-1 text-[#aaa] hover:text-white" aria-label="Close revert">
          ×
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2 py-1">
        {receipt && (
          <div role="status" className="mb-2 rounded border border-[#355] bg-[#132] p-2">
            <div>{`Reverted to #${receipt.restored_to} (${receipt.restored_commit.slice(0, 8)}).`}</div>
            {receipt.files.length > 0 ? (
              <ul className="mt-1 list-disc pl-4" aria-label="Files put back">
                {receipt.files.map((f) => (
                  <li key={f} className="break-all">{f}</li>
                ))}
              </ul>
            ) : (
              <div className="mt-1 text-[#999]">No files changed.</div>
            )}
            {receipt.agent_note && <div className="mt-1 text-[#9cf]">{`Agent: ${receipt.agent_note}`}</div>}
            {!receipt.agent_told && <div className="mt-1 text-[#999]">No running agent was told.</div>}
            <div className="mt-1 text-[#999]">The files you had are saved as #1: revert #1 to undo this.</div>
          </div>
        )}
        {problem && (
          <div role="alert" className="mb-2 text-[#ffaf5f]">
            {problem}
          </div>
        )}
        {items === null ? (
          <div className="text-[#888]">Loading…</div>
        ) : items.length === 0 ? (
          <div className="text-[#888]">No checkpoints for this pane yet. One is saved at the start of each agent turn.</div>
        ) : (
          <ul aria-label="Checkpoints">
            {items.map((c) => (
              <li key={`${c.n}-${c.commit}`} className="flex items-center gap-2 border-b border-[#2a2a2a] py-1">
                <span className="w-8 shrink-0 text-[#87afff]">{`#${c.n}`}</span>
                <span className="w-28 shrink-0 text-[#888]">{when(c.time)}</span>
                <span className="min-w-0 flex-1 break-words">{c.label || '(no label)'}</span>
                {control &&
                  (asking === c.n ? (
                    <span className="flex shrink-0 items-center gap-1">
                      <span className="text-[#ffaf5f]">Put the files back?</span>
                      <button type="button" disabled={busy} onClick={() => void revert(c.n)} className="rounded bg-[#5f2f00] px-1.5 text-[#ffd7af] hover:bg-[#7f3f00]">
                        Yes, revert
                      </button>
                      <button type="button" disabled={busy} onClick={() => setAsking(null)} className="rounded bg-[#3a3a3a] px-1.5 hover:bg-[#4a4a4a]">
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button type="button" disabled={busy} onClick={() => { setAsking(c.n); setProblem(''); }} className="shrink-0 rounded bg-[#3a3a3a] px-1.5 hover:bg-[#4a4a4a]" aria-label={`Revert to #${c.n}`}>
                      Revert
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        )}
        {items && items.length > 0 && !control && (
          <div className="mt-2 text-[#888]">Read-only: this rysh is not in control mode, so reverting is off here.</div>
        )}
      </div>
    </div>
  );
}
