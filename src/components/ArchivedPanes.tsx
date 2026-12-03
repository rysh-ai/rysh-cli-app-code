// ARCH on the phone: the archived panes (agent chats) of this session, each with Unarchive.
import { useEffect, useState } from 'react';
import { listArchived, unarchivePane, type ArchivedPane } from '../utils/archiveApi';

export function ArchivedPanes() {
  const [panes, setPanes] = useState<ArchivedPane[] | null>(null);
  const [problem, setProblem] = useState('');
  const load = () => listArchived().then(setPanes, () => setPanes(null));
  useEffect(() => {
    void load();
  }, []);
  if (!panes || panes.length === 0) return null;
  return (
    <section aria-label="Archived panes" className="border-t border-[#333] px-3 py-2 text-[14px]">
      <h2 className="text-[#999] text-[12px] uppercase mb-1">Archived</h2>
      <ul className="flex flex-col gap-1">
        {panes.map((p) => (
          <li key={p.id} className="flex items-center gap-2">
            <span className="flex-1 min-w-0 truncate">{p.name || p.id}<span className="text-[#777]">{p.tab ? ` · ${p.tab}` : ''}</span></span>
            <button
              type="button"
              className="text-[13px] px-2 py-0.5 rounded bg-[#333] border border-[#555] active:bg-[#444]"
              aria-label={`Unarchive ${p.name || p.id}`}
              onClick={() => {
                setProblem('');
                unarchivePane(p.id).then(load, (e: unknown) => setProblem(e instanceof Error ? e.message : 'That did not go through.'));
              }}
            >
              Unarchive
            </button>
          </li>
        ))}
      </ul>
      {problem && <p role="alert" className="text-[#ff8787] mt-1">{problem}</p>}
    </section>
  );
}
