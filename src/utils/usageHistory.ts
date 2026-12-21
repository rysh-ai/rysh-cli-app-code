import { apiFetch } from './auth'
import { remoteResponse, remoteRouteId } from './lanRest'
import type { UsageBudget, UsageBy, UsageHistoryReply, UsageRow, UsageWindow } from '../types/usageHistory'
import { decodeUsageHistory } from './usageHistoryDecode'

export { decodeUsageHistory }

/** One line of the usage-history table: the sum of the rows sharing a key. */
export interface UsageGroup {
  key: string
  in_tokens: number
  out_tokens: number
  cache_read: number
  cache_write: number
  replies: number
  list_cost_micro_usd: number
  /** False when any summed row could not be priced. */
  cost_known: boolean
}

const UNKNOWN = '(unknown)'

const empty = (key: string): UsageGroup => ({
  key, in_tokens: 0, out_tokens: 0, cache_read: 0, cache_write: 0, replies: 0, list_cost_micro_usd: 0, cost_known: true,
})

function add(g: UsageGroup, r: UsageRow): void {
  g.in_tokens += r.in_tokens
  g.out_tokens += r.out_tokens
  g.cache_read += r.cache_read
  g.cache_write += r.cache_write
  g.replies += r.replies
  g.list_cost_micro_usd += r.list_cost_micro_usd
  if (!r.cost_known) g.cost_known = false
}

/**
 * Groups the CLI's rows by model, workspace or day (the CLI's --by applies to
 * its text table only; --json prints the rows). Days run oldest first; the
 * other views put the costliest first.
 */
export function groupUsage(rows: UsageRow[], by: UsageBy): { groups: UsageGroup[]; total: UsageGroup } {
  const m = new Map<string, UsageGroup>()
  const total = empty('total')
  for (const r of rows) {
    const key = (by === 'model' ? r.model : by === 'workspace' ? r.workspace : r.day) || UNKNOWN
    let g = m.get(key)
    if (!g) m.set(key, (g = empty(key)))
    add(g, r)
    add(total, r)
  }
  const groups = [...m.values()]
  if (by === 'day') groups.sort((a, b) => a.key.localeCompare(b.key))
  else groups.sort((a, b) => b.list_cost_micro_usd - a.list_cost_micro_usd || a.key.localeCompare(b.key))
  return { groups, total }
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function formatMicroUSD(micro: number): string {
  if (micro > 0 && micro < 5_000) return '<$0.01'
  return usd.format(micro / 1_000_000)
}

export function formatTokens(n: number): string {
  if (n < 1_000) return String(n)
  if (n < 1_000_000) return `${(n / 1_000).toFixed(1)}k`
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  return `${(n / 1_000_000_000).toFixed(2)}B`
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

/**
 * Reads the web route's budgets (T3-6b), checked like the scan: an entry
 * without a pane id, a boolean stopped and at least one ceiling is dropped.
 */
export function decodeUsageBudgets(v: unknown): UsageBudget[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: UsageBudget[] = []
  for (const e of v) {
    if (!e || typeof e !== 'object') continue
    const o = e as Record<string, unknown>
    const ceilingTokens = num(o.ceiling_tokens)
    const ceilingUSD = num(o.ceiling_micro_usd)
    if (typeof o.pane !== 'string' || !o.pane || typeof o.stopped !== 'boolean' || (!ceilingTokens && !ceilingUSD)) continue
    out.push({
      pane: o.pane,
      name: typeof o.name === 'string' && o.name ? o.name : undefined,
      ceiling_tokens: ceilingTokens,
      spent_tokens: num(o.spent_tokens) ?? 0,
      ceiling_micro_usd: ceilingUSD,
      spent_micro_usd: num(o.spent_micro_usd),
      stopped: o.stopped,
    })
  }
  return out
}

/**
 * Loads the window: through the desktop bridge when there is one (the bundled
 * CLI, full workspace paths), else from this session's web server (web build
 * and phone; each workspace is its last path element there).
 */
export async function loadUsageHistory(span: UsageWindow): Promise<UsageHistoryReply> {
  // DESKTOP-REMOTE c2: a remote session's history comes from its daemon through main, never this Mac's CLI.
  const remote = remoteRouteId() !== null
  const bridge = typeof window !== 'undefined' ? window.electronAPI?.usageHistory : undefined
  if (bridge && !remote) return bridge.load(span)
  const fail = (error: string): UsageHistoryReply => ({ version: 1, ok: false, error })
  let resp: Response
  try {
    resp = remote
      ? await remoteResponse('usage', { span })
      : await apiFetch(`api/control/usage-history?${span === '24h' ? 'hours=24' : `days=${span}`}`)
  } catch {
    return fail('The rysh session did not answer.')
  }
  if (resp.status === 404) return fail('This rysh has no usage history for the web yet: update rysh.')
  let body: unknown
  try {
    body = await resp.json()
  } catch {
    return fail(`Unexpected reply from the rysh session (HTTP ${resp.status}).`)
  }
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  if (b.ok !== true) return fail(typeof b.error === 'string' && b.error ? b.error : `Usage history could not be read (HTTP ${resp.status}).`)
  try {
    const budgets = decodeUsageBudgets(b.budgets)
    return { version: 1, ok: true, scan: decodeUsageHistory(JSON.stringify(b.scan)), ...(budgets ? { budgets } : {}) }
  } catch {
    return fail('Unexpected reply from the rysh session. Update the app and rysh together.')
  }
}
