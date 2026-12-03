// Usage history (design 096 H-4, desktop view): the rows the bundled
// `rysh usage history --json` prints — this machine's own Claude Code and
// Codex usage records, per day, harness, model and workspace.

export type UsageDays = 7 | 30 | 90
/** A day window, or the rolling last 24 hours (T3-6, `--hours 24`). */
export type UsageWindow = UsageDays | '24h'
export type UsageBy = 'model' | 'workspace' | 'day'

/** One row as the CLI prints it (usagehist.Row). */
export interface UsageRow {
  day: string
  harness: string
  model: string
  /** Full local path; shown on this machine only, never uploaded (design 096 T-1). */
  workspace: string
  in_tokens: number
  out_tokens: number
  cache_read: number
  cache_write: number
  replies: number
  /** List-price equivalent in micro-USD, not what was paid. */
  list_cost_micro_usd: number
  cost_known: boolean
}

/** The window the CLI read (usagehist.Scan), with its rows checked. */
export interface UsageScan {
  from: string
  to: string
  rows: UsageRow[]
  files: number
  unreadable_lines: number
  long_lines: number
  skipped_files: number
}

/**
 * One pane's daily budget today (T3-6b), from the session's usage ledger: use
 * against its token and/or estimated-cost ceiling; stopped once the rysh proxy
 * refuses the pane's provider calls. Only the web route sends these today.
 */
export interface UsageBudget {
  pane: string
  name?: string
  ceiling_tokens?: number
  spent_tokens: number
  ceiling_micro_usd?: number
  spent_micro_usd?: number
  stopped: boolean
}

export interface UsageHistoryReply {
  version: 1
  ok: boolean
  error?: string
  scan?: UsageScan
  budgets?: UsageBudget[]
}

export interface UsageHistoryAPI {
  load: (span: UsageWindow) => Promise<UsageHistoryReply>
}
