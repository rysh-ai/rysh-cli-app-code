import { useEffect, useState } from 'react';
import type { InsightsLoad, InsightsSpan, InsightsWeek } from '../types/teamInsights';
import { costPerMergedPR, formatAgentHours, loadTeamInsights, sumWeeks } from '../utils/teamInsights';
import { formatMicroUSD, formatTokens } from '../utils/usageHistory';

/**
 * TeamInsightsView (TEAM-INSIGHTS): each member's agent time, merged PRs,
 * approvals, tokens and estimated list-price cost over the last weeks, read
 * from the collaboration server (GET /api/workspaces/:ws/insights) through
 * this session's web server (api/control/insights). The server sends whole
 * numbers only; the sums over the span and cost per merged PR are made here.
 */

const SPANS: InsightsSpan[] = [2, 4, 12];

export function TeamInsightsView() {
  const [weeks, setWeeks] = useState<InsightsSpan>(2);
  const [load, setLoad] = useState<InsightsLoad | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    loadTeamInsights(weeks)
      .then((r) => { if (live) setLoad(r); })
      .catch(() => { if (live) setLoad({ ok: false, error: 'Team insights could not be read.' }); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [weeks]);

  const pill = (active: boolean) =>
    `px-2 py-0.5 rounded text-[11px] transition-colors ${
      active ? 'bg-[#5f5f87] text-[#ffffaf] font-bold' : 'text-[#8a8a8a] hover:text-[#bbb] hover:bg-[#2a2a2a]'
    }`;
  const reply = load?.ok ? load.reply : undefined;
  const line = (key: string, name: string, w: InsightsWeek, bold = false) => (
    <tr key={key} className={bold ? 'text-[#ffffaf] font-bold border-t border-[#333]' : 'text-[#d0d0d0]'}>
      <td className="text-left pr-3 max-w-[180px] truncate" title={name}>{name}</td>
      <td className="text-right pr-3">{formatAgentHours(w.agent_seconds)}</td>
      <td className="text-right pr-3">{w.prs_merged}</td>
      <td className="text-right pr-3">{w.approvals}</td>
      <td className="text-right pr-3">{formatTokens(w.tokens)}</td>
      <td className="text-right pr-3">{formatMicroUSD(w.list_cost_micro_usd)}</td>
      <td className="text-right">{costPerMergedPR(w)}</td>
    </tr>
  );

  return (
    <div className="space-y-2 text-[12px]">
      <div className="flex items-center gap-1 flex-wrap">
        {SPANS.map((n) => (
          <button key={n} className={pill(weeks === n)} onClick={() => setWeeks(n)} disabled={loading}>{n} weeks</button>
        ))}
      </div>
      {loading && <div className="text-[#8a8a8a]">Reading the workspace&apos;s insights…</div>}
      {load && !load.ok && <div className="text-[#ff8787]">{load.error}</div>}
      {reply && (
        <>
          <div className="text-[#8a8a8a]">
            Weeks from {reply.weeks[reply.weeks.length - 1] ?? '—'} (Mondays, UTC); the newest week is still running.
            Agent time is estimated ({reply.basis || 'agent-active time'}). Cost is the estimated list-price
            equivalent, not what was paid. Merged PRs count merges made by rysh review merge.
          </div>
          {reply.members.length === 0 ? (
            <div className="text-[#8a8a8a]">No member has insights in these weeks.</div>
          ) : (
            <table className="font-mono w-full">
              <thead>
                <tr className="text-[#8a8a8a]">
                  <th className="text-left pr-3 font-normal">member</th>
                  <th className="text-right pr-3 font-normal">agent time</th>
                  <th className="text-right pr-3 font-normal">PRs merged</th>
                  <th className="text-right pr-3 font-normal">approvals</th>
                  <th className="text-right pr-3 font-normal">tokens</th>
                  <th className="text-right pr-3 font-normal">list cost</th>
                  <th className="text-right font-normal">per merged PR</th>
                </tr>
              </thead>
              <tbody>
                {reply.members.map((m) => line(m.user_id, m.name, sumWeeks(m.weeks)))}
                {line('total', 'total', sumWeeks(reply.total.weeks), true)}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
