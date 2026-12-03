import { useEffect, useState } from 'react';
import type { UsageBudget, UsageBy, UsageHistoryReply, UsageWindow } from '../types/usageHistory';
import { formatMicroUSD, formatTokens, groupUsage, loadUsageHistory, type UsageGroup } from '../utils/usageHistory';

/**
 * UsageHistoryView (design 096 H-4): this machine's own agent CLI usage for
 * the last 24 hours or 7, 30 or 90 days, by model, workspace or day. In the desktop app
 * the main process runs the bundled `rysh usage history --json`
 * (electron/usageHistory.ts); in the web build and on the phone the session's
 * web server answers GET /api/control/usage-history (MsgUsageHistory), with
 * each workspace as its last path element. Grouping happens here, so
 * switching the view does not scan again.
 */

const WINDOWS: UsageWindow[] = ['24h', 7, 30, 90];
const windowLabel = (w: UsageWindow) => (w === '24h' ? '24 hours' : `${w} days`);

/** Today's pane budgets (T3-6b): use against each ceiling, and which the proxy stops. */
function BudgetsToday({ budgets }: { budgets: UsageBudget[] }) {
  const use = (b: UsageBudget) =>
    [
      b.ceiling_tokens ? `${formatTokens(b.spent_tokens)} / ${formatTokens(b.ceiling_tokens)} tokens` : '',
      b.ceiling_micro_usd ? `${formatMicroUSD(b.spent_micro_usd ?? 0)} / ${formatMicroUSD(b.ceiling_micro_usd)} estimated` : '',
    ].filter(Boolean).join(', ');
  return (
    <section aria-label="Budgets today" className="space-y-1">
      <div className="text-[#8a8a8a]">Budgets today: the rysh proxy stops a pane at its ceiling until the next UTC day or a raised budget.</div>
      <table className="font-mono w-full">
        <thead>
          <tr className="text-[#8a8a8a]">
            <th className="text-left pr-3 font-normal">pane</th>
            <th className="text-left pr-3 font-normal">used / ceiling</th>
            <th className="text-right font-normal">state</th>
          </tr>
        </thead>
        <tbody>
          {budgets.map((b) => (
            <tr key={b.pane} className="text-[#d0d0d0]">
              <td className="text-left pr-3 max-w-[180px] truncate" title={b.pane}>{b.name ?? b.pane.slice(0, 8)}</td>
              <td className="text-left pr-3">{use(b)}</td>
              <td className={`text-right ${b.stopped ? 'text-[#ff8787] font-bold' : 'text-[#8a8a8a]'}`}>{b.stopped ? 'STOPPED' : 'running'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
const BYS: UsageBy[] = ['model', 'workspace', 'day'];

function basename(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

export function UsageHistoryView() {
  const [days, setDays] = useState<UsageWindow>(30);
  const [by, setBy] = useState<UsageBy>('model');
  const [reply, setReply] = useState<UsageHistoryReply | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    loadUsageHistory(days)
      .then((r) => { if (live) setReply(r); })
      .catch(() => { if (live) setReply({ version: 1, ok: false, error: 'Usage history could not be read.' }); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [days]);

  const pill = (active: boolean) =>
    `px-2 py-0.5 rounded text-[11px] transition-colors ${
      active ? 'bg-[#5f5f87] text-[#ffffaf] font-bold' : 'text-[#8a8a8a] hover:text-[#bbb] hover:bg-[#2a2a2a]'
    }`;
  const scan = reply?.ok ? reply.scan : undefined;
  const view = scan ? groupUsage(scan.rows, by) : null;
  const label = (g: UsageGroup) =>
    by === 'workspace' && g.key !== '(unknown)' ? <span title={g.key}>{basename(g.key)}</span> : g.key;
  const cost = (g: UsageGroup) => (g.cost_known ? formatMicroUSD(g.list_cost_micro_usd) : `${formatMicroUSD(g.list_cost_micro_usd)} + unknown`);
  const line = (g: UsageGroup, bold = false) => (
    <tr key={g.key} className={bold ? 'text-[#ffffaf] font-bold border-t border-[#333]' : 'text-[#d0d0d0]'}>
      <td className="text-left pr-3 max-w-[180px] truncate">{bold ? 'total' : label(g)}</td>
      <td className="text-right pr-3">{formatTokens(g.in_tokens)}</td>
      <td className="text-right pr-3">{formatTokens(g.out_tokens)}</td>
      <td className="text-right pr-3">{formatTokens(g.cache_read)}</td>
      <td className="text-right pr-3">{g.replies}</td>
      <td className="text-right">{cost(g)}</td>
    </tr>
  );

  return (
    <div className="space-y-2 text-[12px]">
      <div className="flex items-center gap-1 flex-wrap">
        {WINDOWS.map((d) => (
          <button key={d} className={pill(days === d)} onClick={() => setDays(d)} disabled={loading}>{windowLabel(d)}</button>
        ))}
        <span className="mx-2 text-[#555]">|</span>
        <span className="text-[#666] text-[11px] mr-1">by</span>
        {BYS.map((b) => (
          <button key={b} className={pill(by === b)} onClick={() => setBy(b)}>{b}</button>
        ))}
      </div>
      {loading && <div className="text-[#8a8a8a]">Reading this machine&apos;s usage records…</div>}
      {reply && !reply.ok && <div className="text-[#ff8787]">{reply.error ?? 'Usage history could not be read.'}</div>}
      {scan && view && (
        <>
          <div className="text-[#8a8a8a]">
            Agent CLIs on this machine, {scan.from} to {scan.to} (UTC). Cost is the list-price equivalent, not
            what was paid.
          </div>
          {view.groups.length === 0 ? (
            <div className="text-[#8a8a8a]">No usage records in this window.</div>
          ) : (
            <table className="font-mono w-full">
              <thead>
                <tr className="text-[#8a8a8a]">
                  <th className="text-left pr-3 font-normal">{by}</th>
                  <th className="text-right pr-3 font-normal">in</th>
                  <th className="text-right pr-3 font-normal">out</th>
                  <th className="text-right pr-3 font-normal">cache read</th>
                  <th className="text-right pr-3 font-normal">replies</th>
                  <th className="text-right font-normal">list cost</th>
                </tr>
              </thead>
              <tbody>
                {view.groups.map((g) => line(g))}
                {line(view.total, true)}
              </tbody>
            </table>
          )}
          {(scan.unreadable_lines > 0 || scan.skipped_files > 0) && (
            <div className="text-[#d7af5f]">
              {scan.unreadable_lines > 0 && `${scan.unreadable_lines} unreadable lines`}
              {scan.unreadable_lines > 0 && scan.skipped_files > 0 && ', '}
              {scan.skipped_files > 0 && `${scan.skipped_files} files skipped (over the size cap)`}; those are not counted.
            </div>
          )}
        </>
      )}
      {reply?.ok && reply.budgets && reply.budgets.length > 0 && <BudgetsToday budgets={reply.budgets} />}
    </div>
  );
}
