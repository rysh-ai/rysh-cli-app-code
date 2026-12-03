import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DiffApiError, onDiffEvent, paneTimeline, type PaneTimelineReply, type TimelineEvent } from '../utils/diffApi';
import { buildRows, mergeEvents, type TimelineRow } from '../utils/timeline';
import { useIsMobileUI } from '../mobileUIContext';

// TL: a pane's timeline (rysh-cli session-persist-tl-daemon, out/tl-daemon-spec.md): its turns, tool calls with
// their approvals and results, subagents and attention, newest last. Fetched once on open, then only on
// timeline_changed for this pane with the last next_since; no polling. Every summary is text, never markup.

/**
 * The daemon watches a pane for changes for 15 minutes after its last pane_timeline read, so an open panel
 * re-reads well inside that window to keep the pushes coming.
 */
export const REARM_MS = 10 * 60 * 1000;

const time = (ms: number) => new Date(ms).toTimeString().slice(0, 8);

function label(ev: TimelineEvent): string {
  switch (ev.kind) {
    case 'prompt':
      return ev.agent === 'main' ? 'you' : 'task';
    case 'reply':
      return 'agent';
    case 'tool_call':
      return ev.tool || 'tool';
    case 'tool_result':
      return `${ev.tool || 'tool'} ${ev.error ? 'failed' : 'done'}`;
    case 'approval':
      return `${ev.tool ? ev.tool + ' ' : ''}${ev.decision || 'approval'}${ev.by ? ' by ' + ev.by : ''}`;
    case 'subagent_start':
      return `subagent ${ev.agent}`;
    case 'attention':
      return ev.decision === 'off' ? 'done waiting' : 'needs you';
    default:
      return ev.kind;
  }
}

const RESULT_TEXT: Record<string, string> = { running: 'running', ok: 'ok', failed: 'failed' };
const RESULT_CLASS: Record<string, string> = { running: 'text-[#d7af00]', ok: 'text-[#5faf5f]', failed: 'text-[#ff5f5f]' };

function Row({ row, depth }: { row: TimelineRow; depth: number }) {
  const [open, setOpen] = useState(false);
  const { ev } = row;
  const isSub = ev.kind === 'subagent_start';
  return (
    <li>
      <div className="flex gap-2 py-px" style={{ paddingLeft: depth * 14 }}>
        <span className="shrink-0 text-[#666]">{time(ev.at)}</span>
        {isSub ? (
          <button type="button" onClick={() => setOpen((o) => !o)} className="shrink-0 text-[#87afff] hover:underline" aria-expanded={open}>
            {open ? '▾' : '▸'} {label(ev)}
          </button>
        ) : (
          <span className={`shrink-0 ${ev.kind === 'attention' ? 'text-[#ffaf00]' : ev.kind === 'prompt' ? 'text-[#87d7ff]' : 'text-[#bcbcbc]'}`}>{label(ev)}</span>
        )}
        {ev.summary && <span className="min-w-0 break-words">{ev.summary}</span>}
        {row.result && <span className={`shrink-0 ${RESULT_CLASS[row.result]}`}>{RESULT_TEXT[row.result]}</span>}
        {row.approvals.map((a) => (
          <span key={a.id} className="shrink-0 text-[#808080]">
            {a.decision}
            {a.by ? ` by ${a.by}` : ''}
          </span>
        ))}
      </div>
      {row.children.length > 0 && (!isSub || open) && (
        <ul>
          {row.children.map((c) => (
            <Row key={c.ev.id} row={c} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function TimelinePanel({ paneId, onClose }: { paneId: string; onClose?: () => void }) {
  const mobile = useIsMobileUI();
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [meta, setMeta] = useState<Pick<PaneTimelineReply, 'source' | 'note' | 'via'> | null>(null);
  const [error, setError] = useState('');
  const since = useRef(0);
  const inFlight = useRef(false);
  const again = useRef(false);
  const alive = useRef(true);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const fetchNow = useCallback(async () => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    try {
      const r = await paneTimeline(paneId, since.current);
      if (!alive.current) return;
      since.current = r.next_since;
      setEvents((prev) => mergeEvents(prev, r.events || []));
      setMeta({ source: r.source, note: r.note, via: r.via });
      setError('');
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof DiffApiError && e.code === 'pane_gone') {
        closeRef.current?.();
        return;
      }
      // 'busy' and a timeout clear on the next change; anything else is shown as the daemon put it.
      if (!(e instanceof DiffApiError && e.code === 'busy')) setError(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
      if (again.current && alive.current) {
        again.current = false;
        void fetchNow();
      }
    }
  }, [paneId]);

  useEffect(() => {
    alive.current = true;
    since.current = 0;
    setEvents([]);
    void fetchNow();
    const off = onDiffEvent((e) => {
      if (e.type === 'timeline_changed' && e.paneId === paneId) void fetchNow();
    });
    const rearm = setInterval(() => void fetchNow(), REARM_MS);
    return () => {
      alive.current = false;
      off();
      clearInterval(rearm);
    };
  }, [paneId, fetchNow]);

  const rows = useMemo(() => buildRows(events), [events]);

  return (
    <div
      data-testid="timeline-panel"
      className={`flex h-full min-h-0 flex-col bg-[#1a1a1a] text-[12px] text-[#d0d0d0]${mobile ? ' max-w-full overflow-hidden text-[14px]' : ''}`}
    >
      <div className="flex items-center justify-between border-b border-[#333] px-2 py-1">
        <span className="truncate">
          <span className="font-bold">Timeline</span>
          {meta && (
            <span className="ml-2 text-[#808080]">
              {meta.source}
              {meta.via ? ` via ${meta.via}` : ''}
            </span>
          )}
        </span>
        <button
          type="button"
          aria-label="Close"
          onClick={() => onClose?.()}
          className={`px-1 text-[#888] hover:text-white${mobile ? ' min-h-[44px] min-w-[44px] text-[18px]' : ''}`}
        >
          ×
        </button>
      </div>
      {meta?.note && <div className="border-b border-[#333] px-2 py-1 text-[#808080]">{meta.note}</div>}
      {error && <div className="bg-[#3a1f00] px-2 py-1 text-[#ffd7af]">{error}</div>}
      <ul className="min-h-0 flex-1 overflow-auto px-2 py-1 font-mono">
        {rows.map((r) => (
          <Row key={r.ev.id} row={r} depth={0} />
        ))}
        {meta && rows.length === 0 && !error && <li className="text-[#808080]">nothing yet</li>}
      </ul>
    </div>
  );
}
