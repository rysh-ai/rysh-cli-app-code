import { BUDGET_WARN_PCT, costLabel, hasMeter, limitLabel, paneMeter, shortTokens, windowText } from '../utils/paneMeter';

// SC-E6: context fill, cost today, budget and limit reset in the pane title bar, from the pane's meter.* meta
// (rysh-cli docs/pane-meter.md). Shows nothing until the ledger has written a key.
export function PaneMeterChips({ meta }: { meta?: Record<string, string> }) {
  const m = paneMeter(meta);
  if (!hasMeter(m)) return null;
  const chip = 'px-1 rounded text-[10px] whitespace-nowrap';
  const limit = limitLabel(m);
  const windowChip = limit ? '' : windowText(m); // a hit wins over a reading
  return (
    <span className="flex items-center gap-1" data-testid="pane-meter">
      {m.contextPct !== undefined ? (
        <span
          className={`${chip} bg-[#2a2a2a] text-[#bcbcbc] flex items-center gap-1`}
          title={`Context: ${m.contextPct}% of the model's window${m.contextTokens !== undefined ? ` (${m.contextTokens.toLocaleString('en-US')} tokens)` : ''}`}
        >
          <span className="inline-block w-[28px] h-[5px] bg-[#444] rounded-sm overflow-hidden" aria-hidden="true">
            <span
              data-testid="pane-meter-bar"
              className={`block h-full ${m.contextPct >= 90 ? 'bg-[#d75f5f]' : m.contextPct >= 70 ? 'bg-[#d7af5f]' : 'bg-[#5fafd7]'}`}
              style={{ width: `${Math.min(m.contextPct, 100)}%` }}
            />
          </span>
          ctx {m.contextPct}%
        </span>
      ) : m.contextTokens !== undefined ? (
        <span className={`${chip} bg-[#2a2a2a] text-[#bcbcbc]`} title={`Context: ${m.contextTokens.toLocaleString('en-US')} tokens in the last call`}>
          ctx {shortTokens(m.contextTokens)}
        </span>
      ) : null}
      {m.costUsd !== undefined && (
        <span className={`${chip} bg-[#2a2a2a] text-[#bcbcbc]`} title="Estimated cost today (UTC), from rysh's price table, not the provider's invoice">
          {costLabel(m.costUsd)}
        </span>
      )}
      {m.budgetPct !== undefined && (
        <span
          className={`${chip} ${m.budgetPct >= BUDGET_WARN_PCT ? 'bg-[#5f2f00] text-[#ffaf5f]' : 'bg-[#2a2a2a] text-[#bcbcbc]'}`}
          title="Share of this pane's daily token budget used today (##cost budget)"
        >
          budget {m.budgetPct}%
        </span>
      )}
      {limit && (
        <span
          className={`${chip} bg-[#870000] text-[#ff8787]`}
          title={`${m.limitVendor} usage limit${m.limitResetAt !== undefined ? `; resets ${new Date(m.limitResetAt).toISOString()}` : ''}`}
        >
          {limit}
        </span>
      )}
      {windowChip && (
        <span
          className={`${chip} ${m.windowPct !== undefined && m.windowPct >= 90 ? 'bg-[#5f2f00] text-[#ffaf5f]' : 'bg-[#2a2a2a] text-[#bcbcbc]'}`}
          title="Subscription window used, from the CLI's own records (Codex); not a limit hit"
          data-testid="pane-meter-window"
        >
          {windowChip}
        </span>
      )}
    </span>
  );
}
