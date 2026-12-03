// DESK-CATCHUP G1-G4 (0.2.23): what rysh-cli's TUI offers per pane, as one "Agent" popover in the pane title bar.
// Each control sends the same `##` line a user would type in rysh mode for this pane (SC-E7 ##pane mode and ##action,
// E6-B ##cost budget, the native ##claude/##codex/##opencode/##cursor panes), so the daemon's own command checks
// every one. Only fixed choices reach the line; the budget is the one typed value and budgetArg checks it first.
import { useState } from 'react';
import type { PaneSnapshot } from '../types';
import { sendCommand } from '../utils/commands';

const KINDS = ['claude', 'codex', 'opencode', 'cursor'] as const;
type Kind = (typeof KINDS)[number];

// rysh-cli internal/actors/agent_mode.go: a switch is offered only where the agent's CLI documents a flag for it.
const EFFORTS: Partial<Record<Kind, readonly string[]>> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high'],
};
const PLAN: ReadonlySet<Kind> = new Set(['claude', 'cursor']);
const FAST: ReadonlySet<Kind> = new Set(['claude', 'codex']);
const ACTIONS = ['review', 'create-pr', 'fix-errors', 'resolve-conflicts'] as const;

/** The `##cost budget` argument: tokens (k/m suffix ok) or $dollars (2 decimals), 0 clears; null = refused. */
export function budgetArg(v: string): string | null {
  const s = v.trim();
  return /^(\d{1,12}[km]?|\$\d{1,9}(\.\d{1,2})?)$/i.test(s) ? s.toLowerCase() : null;
}

export function AgentControls({ pane }: { pane: PaneSnapshot }) {
  const [open, setOpen] = useState(false);
  const [budget, setBudget] = useState('');
  const meta = pane.meta ?? {};
  const kind = (KINDS as readonly string[]).includes(meta['agent.kind'] ?? '') ? (meta['agent.kind'] as Kind) : null;
  const run = (text: string) => sendCommand('submit_input', { text, mode: 'rysh', pane_id: pane.id });
  const efforts = kind ? EFFORTS[kind] : undefined;
  const btn = 'bg-[#3a3a3a] text-[#d0d0d0] hover:bg-[#4a4a4a] px-1.5 py-0.5 rounded text-[11px] cursor-pointer';

  return (
    <span className="relative" onMouseDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-label="Agent"
        title={kind ? `${kind}: plan, effort, fast, actions, budget` : 'Start a coding agent in this pane'}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        className="bg-[#3a3a3a] text-[#d0d0d0] hover:bg-[#4a4a4a] px-1 rounded text-[10px] whitespace-nowrap cursor-pointer"
      >
        {kind ?? 'Agent'}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Agent controls"
          onClick={(e) => e.stopPropagation()}
          className="absolute top-5 right-0 z-50 w-60 bg-[#1e1e1e] border border-[#555] rounded p-2 shadow-lg flex flex-col gap-1.5 text-[11px] text-[#d0d0d0] font-normal"
        >
          {!kind && (
            <>
              <span className="text-[10px] text-[#808080] uppercase tracking-wide">Start in this pane</span>
              <div className="flex flex-wrap gap-1">
                {KINDS.map((k) => (
                  <button key={k} type="button" aria-label={`Start ${k}`} onClick={() => run(`##${k}`)} className={btn}>
                    {k}
                  </button>
                ))}
              </div>
            </>
          )}
          {kind && (
            <>
              <span className="text-[10px] text-[#808080] uppercase tracking-wide">Mode (applied at start and resume)</span>
              {PLAN.has(kind) && (
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    aria-label="Plan mode"
                    checked={meta['agent.mode.plan'] === '1'}
                    onChange={(e) => run(`##pane mode plan ${e.target.checked ? 'on' : 'off'}`)}
                  />
                  Plan mode
                </label>
              )}
              {FAST.has(kind) && (
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    aria-label="Fast mode"
                    checked={meta['agent.mode.fast'] === '1'}
                    onChange={(e) => run(`##pane mode fast ${e.target.checked ? 'on' : 'off'}`)}
                  />
                  Fast mode
                </label>
              )}
              {efforts && (
                <label className="flex items-center gap-1.5">
                  Effort
                  <select
                    aria-label="Effort"
                    value={efforts.includes(meta['agent.effort'] ?? '') ? meta['agent.effort'] : ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === '' || efforts.includes(v)) run(`##pane mode effort ${v || 'off'}`);
                    }}
                    className="flex-1 bg-[#252526] border border-[#555] rounded px-1"
                  >
                    <option value="">default</option>
                    {efforts.map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                </label>
              )}
              <span className="text-[10px] text-[#808080] uppercase tracking-wide">Repository action</span>
              <div className="flex flex-wrap gap-1">
                {ACTIONS.map((a) => (
                  <button key={a} type="button" aria-label={`Action ${a}`} onClick={() => run(`##action ${a}`)} className={btn}>
                    {a}
                  </button>
                ))}
              </div>
            </>
          )}
          <span className="text-[10px] text-[#808080] uppercase tracking-wide">Daily budget (500k tokens or $5; 0 clears)</span>
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              const arg = budgetArg(budget);
              if (arg !== null) run(`##cost budget ${arg}`);
            }}
          >
            <input
              aria-label="Daily budget"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="flex-1 min-w-0 bg-[#252526] border border-[#555] rounded px-1"
            />
            <button type="submit" aria-label="Set budget" disabled={!budget} className={btn}>Set</button>
          </form>
        </div>
      )}
    </span>
  );
}
