import type { UsageRow, UsageScan } from '../types/usageHistory'

// The check of a usage-history scan (usagehist.Scan JSON), shared by the
// desktop bridge (electron/usageHistory.ts, main process) and the web route
// (utils/usageHistory.ts). No DOM and no imports beyond types, so both sides
// can use it.

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const isText = (v: unknown): v is string => typeof v === 'string'

function decodeRow(v: unknown): UsageRow | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  if (!isText(r.day) || !isText(r.harness) || !isText(r.model) || !isText(r.workspace)) return null
  if (!isCount(r.in_tokens) || !isCount(r.out_tokens) || !isCount(r.cache_read) || !isCount(r.cache_write) ||
      !isCount(r.replies) || !isCount(r.list_cost_micro_usd) || typeof r.cost_known !== 'boolean') return null
  return {
    day: r.day, harness: r.harness, model: r.model, workspace: r.workspace,
    in_tokens: r.in_tokens, out_tokens: r.out_tokens, cache_read: r.cache_read, cache_write: r.cache_write,
    replies: r.replies, list_cost_micro_usd: r.list_cost_micro_usd, cost_known: r.cost_known,
  }
}

/** Checks the CLI's JSON (usagehist.Scan); a malformed row is dropped, a malformed scan throws. */
export function decodeUsageHistory(stdout: string): UsageScan {
  const v: unknown = JSON.parse(stdout)
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not a usage scan')
  const s = v as Record<string, unknown>
  if (!isText(s.from) || !isText(s.to)) throw new Error('not a usage scan')
  if (s.rows !== null && s.rows !== undefined && !Array.isArray(s.rows)) throw new Error('not a usage scan')
  const rows = (Array.isArray(s.rows) ? s.rows : []).map(decodeRow).filter((r): r is UsageRow => r !== null)
  return {
    from: s.from, to: s.to, rows,
    files: isCount(s.files) ? s.files : 0,
    unreadable_lines: isCount(s.unreadable_lines) ? s.unreadable_lines : 0,
    long_lines: isCount(s.long_lines) ? s.long_lines : 0,
    skipped_files: Array.isArray(s.skipped_files) ? s.skipped_files.length : 0,
  }
}
