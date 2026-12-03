// SC-E6 (sprint 0.2.21): the live pane meter, read from pane meta the daemon already sends (rysh-cli
// docs/pane-meter.md). Only the usage ledger writes meter.*; an empty or missing key means "not known", so every
// field here is optional and a value that is not a whole number is treated as missing.
export interface PaneMeter {
  contextPct?: number;
  contextTokens?: number;
  costUsd?: number;
  budgetPct?: number;
  limitVendor?: string;
  limitResetAt?: number;
}

function whole(v: string | undefined): number | undefined {
  if (!v || !/^\d{1,15}$/.test(v)) return undefined;
  return Number(v);
}

export function paneMeter(meta: Record<string, string> | undefined): PaneMeter {
  const m = meta || {};
  const cost = whole(m['meter.cost_today_micro_usd']);
  return {
    contextPct: whole(m['meter.context_pct']),
    contextTokens: whole(m['meter.context_tokens']),
    costUsd: cost === undefined ? undefined : cost / 1_000_000,
    budgetPct: whole(m['meter.budget_pct']),
    limitVendor: m['usage_limit'] || undefined,
    limitResetAt: whole(m['usage_limit.reset_at']),
  };
}

export function hasMeter(p: PaneMeter): boolean {
  return p.contextPct !== undefined || p.contextTokens !== undefined || p.costUsd !== undefined ||
    p.budgetPct !== undefined || p.limitVendor !== undefined;
}

/** 1234 -> "1.2k", 156000 -> "156k", 999 -> "999". */
export function shortTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return (Math.floor(n / 100) / 10).toFixed(1).replace(/\.0$/, '') + 'k';
  if (n < 1_000_000) return Math.floor(n / 1000) + 'k';
  return (Math.floor(n / 100_000) / 10).toFixed(1).replace(/\.0$/, '') + 'M';
}

export function costLabel(usd: number): string {
  if (usd > 0 && usd < 0.01) return '<$0.01 today';
  return `$${usd.toFixed(2)} today`;
}

/** The budget is worth a warning from 80 % (docs/pane-meter.md). */
export const BUDGET_WARN_PCT = 80;

export function limitLabel(p: PaneMeter, now: number = Date.now()): string {
  if (!p.limitVendor) return '';
  if (p.limitResetAt === undefined) return 'limit reached; reset time unknown';
  if (p.limitResetAt <= now) return 'limit reached; reset time passed';
  const t = new Date(p.limitResetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `limit reached; resets ${t}`;
}
