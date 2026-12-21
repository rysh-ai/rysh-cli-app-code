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
  // USAGE-BAR (design 129): a codex pane's subscription window reading, before any hit. Never a hit itself.
  windowPct?: number;
  windowLabel?: string;
  windowResetAt?: number;
}

/** security-lead 15459 LOW-1: a window label is [0-9a-z]{1,4} or it is dropped, never stripped. */
const WINDOW_LABEL = /^[0-9a-z]{1,4}$/;

function whole(v: string | undefined): number | undefined {
  if (!v || !/^\d{1,15}$/.test(v)) return undefined;
  return Number(v);
}

export function paneMeter(meta: Record<string, string> | undefined): PaneMeter {
  const m = meta || {};
  const cost = whole(m['meter.cost_today_micro_usd']);
  const pct = whole(m['usage_limit.pct']);
  return {
    contextPct: whole(m['meter.context_pct']),
    contextTokens: whole(m['meter.context_tokens']),
    costUsd: cost === undefined ? undefined : cost / 1_000_000,
    budgetPct: whole(m['meter.budget_pct']),
    limitVendor: m['usage_limit'] || undefined,
    limitResetAt: whole(m['usage_limit.reset_at']),
    windowPct: pct === undefined || pct > 100 ? undefined : pct,
    windowLabel: WINDOW_LABEL.test(m['usage_limit.window'] || '') ? m['usage_limit.window'] : undefined,
    windowResetAt: whole(m['usage_limit.window_reset_at']),
  };
}

export function hasMeter(p: PaneMeter): boolean {
  return p.contextPct !== undefined || p.contextTokens !== undefined || p.costUsd !== undefined ||
    p.budgetPct !== undefined || p.limitVendor !== undefined || (p.windowPct !== undefined && p.windowLabel !== undefined);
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

/** USAGE-BAR (design 129): the window reading, e.g. "5h 62%; resets 14:30"; '' when unknown or the reset passed. */
export function windowText(p: PaneMeter, now: number = Date.now()): string {
  if (p.windowPct === undefined || p.windowLabel === undefined || p.windowResetAt === undefined) return '';
  if (p.windowResetAt <= now) return '';
  const t = new Date(p.windowResetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${p.windowLabel} ${p.windowPct}%; resets ${t}`;
}

export function limitLabel(p: PaneMeter, now: number = Date.now()): string {
  if (!p.limitVendor) return '';
  if (p.limitResetAt === undefined) return 'limit reached; reset time unknown';
  if (p.limitResetAt <= now) return 'limit reached; reset time passed';
  const t = new Date(p.limitResetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `limit reached; resets ${t}`;
}
