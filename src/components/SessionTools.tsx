// DESK-CATCHUP G5/G6 (0.2.23): chat search (E7-SRCH `##search`) and the agents tree / stop-all (SC-E3 `##agents`)
// in the header. Each sends the TUI's own `##` line in rysh mode for the pane the user sees, so the daemon's checks
// and search policy apply unchanged, then shows that pane's rysh output where the answer prints.
import { useState } from 'react';
import { useStore } from '../store';
import { sendCommand } from '../utils/commands';

/** One plain line of 1-200 characters, trimmed; null = refused (a control character could start a second line). */
export function searchQuery(v: string): string | null {
  const s = v.trim();
  // eslint-disable-next-line no-control-regex
  return s.length > 0 && s.length <= 200 && !/[\u0000-\u001f\u007f]/.test(s) ? s : null;
}

function runInFocusedPane(text: string) {
  const st = useStore.getState();
  const paneId = st.getEffectiveActivePaneID();
  if (!paneId) return;
  sendCommand('submit_input', { text, mode: 'rysh', pane_id: paneId });
  st.setInputMode(paneId, 'rysh');
}

const chip = 'px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer select-none bg-[#333] text-[#808080] hover:bg-[#444] hover:text-[#bbb]';

export function SessionTools() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const submit = () => {
    const q = searchQuery(query);
    if (q === null) return;
    runInFocusedPane(`##search ${q}`);
    setQuery('');
    setOpen(false);
  };
  return (
    <>
      <div className="relative shrink-0">
        <button type="button" aria-label="Search chats" title="Search what was said: pane output, agent transcripts, shell history (##search)" onClick={() => setOpen((v) => !v)} className={chip}>
          {'⌕'}
        </button>
        {open && (
          <div className="absolute top-7 right-0 z-50 bg-[#1e1e1e] border border-[#555] rounded p-2 shadow-lg flex flex-col gap-1.5 w-64">
            <span className="text-[10px] text-[#808080] uppercase tracking-wide">Search chats (##search)</span>
            <input
              type="text"
              aria-label="Search query"
              value={query}
              autoFocus
              maxLength={200}
              placeholder="what was said, e.g. deploy failed"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); submit(); }
                if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
              }}
              className="bg-[#1a1a1a] border border-[#00d7d7] rounded px-2 py-0.5 text-[#d4d4d4] font-mono text-[12px] outline-none"
            />
            <span className="text-[10px] text-[#585858]">results print in the focused pane (rysh view)</span>
            <button
              type="button"
              aria-label="Search"
              onClick={submit}
              disabled={!query.trim()}
              className="px-2 py-0.5 rounded text-[11px] font-bold cursor-pointer bg-[#005f5f] text-[#afffff] hover:bg-[#008787] disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Search
            </button>
          </div>
        )}
      </div>
      <button type="button" aria-label="Agents tree" title="Every agent pane: kind, running or not, who started it (##agents tree)" onClick={() => runInFocusedPane('##agents tree')} className={chip}>
        {'⊶'}
      </button>
      <button
        type="button"
        aria-label="Stop all agents"
        title="Hard-stop every agent pane in this session (##agents stop-all)"
        onClick={() => {
          if (window.confirm('Stop every agent pane in this session?')) runInFocusedPane('##agents stop-all');
        }}
        className="px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer select-none bg-[#333] text-[#d75f5f] hover:bg-[#5f0000] hover:text-[#ff8787]"
      >
        {'⏹'}
      </button>
    </>
  );
}
