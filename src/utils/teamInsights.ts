import { apiFetch } from './auth'
import type { InsightsLoad, InsightsMember, InsightsReply, InsightsSpan, InsightsWeek } from '../types/teamInsights'
import { formatMicroUSD } from './usageHistory'

const KEYS = ['agent_seconds', 'prs_merged', 'approvals', 'list_cost_micro_usd', 'tokens'] as const

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

function decodeWeek(v: unknown): InsightsWeek {
  if (!v || typeof v !== 'object') throw new Error('insights: week is not an object')
  const o = v as Record<string, unknown>
  const out = {} as InsightsWeek
  for (const k of KEYS) {
    if (!isCount(o[k])) throw new Error(`insights: ${k} is not an integer >= 0`)
    out[k] = o[k] as number
  }
  return out
}

function decodeWeeks(v: unknown, n: number): InsightsWeek[] {
  if (!Array.isArray(v) || v.length !== n) throw new Error('insights: week count differs from the reply weeks')
  return v.map(decodeWeek)
}

/** Reads the server's insights reply; throws on a reply of another shape. */
export function decodeInsights(v: unknown): InsightsReply {
  if (!v || typeof v !== 'object') throw new Error('insights: reply is not an object')
  const o = v as Record<string, unknown>
  if (!Array.isArray(o.weeks) || !o.weeks.every((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))) {
    throw new Error('insights: weeks are not dates')
  }
  const weeks = o.weeks as string[]
  if (!Array.isArray(o.members)) throw new Error('insights: members is not a list')
  const members: InsightsMember[] = o.members.map((m) => {
    if (!m || typeof m !== 'object') throw new Error('insights: member is not an object')
    const mo = m as Record<string, unknown>
    if (typeof mo.user_id !== 'string' || typeof mo.name !== 'string') throw new Error('insights: member without id or name')
    return { user_id: mo.user_id, name: mo.name, weeks: decodeWeeks(mo.weeks, weeks.length) }
  })
  const total = o.total as Record<string, unknown> | undefined
  if (!total || typeof total !== 'object') throw new Error('insights: no total')
  return { weeks, basis: typeof o.basis === 'string' ? o.basis : '', members, total: { weeks: decodeWeeks(total.weeks, weeks.length) } }
}

/** The sum of the given weeks. */
export function sumWeeks(ws: InsightsWeek[]): InsightsWeek {
  const s: InsightsWeek = { agent_seconds: 0, prs_merged: 0, approvals: 0, list_cost_micro_usd: 0, tokens: 0 }
  for (const w of ws) for (const k of KEYS) s[k] += w[k]
  return s
}

/** Agent time as hours with one decimal ("12.5 h"). */
export function formatAgentHours(seconds: number): string {
  return `${(seconds / 3600).toFixed(1)} h`
}

/** Estimated list-price cost per merged PR; a dash when no PR was merged. */
export function costPerMergedPR(w: InsightsWeek): string {
  return w.prs_merged > 0 ? formatMicroUSD(Math.round(w.list_cost_micro_usd / w.prs_merged)) : '—'
}

/**
 * Reads the insights through this session's web server, which asks the
 * daemon; the daemon calls the collaboration server with its own key and
 * passes the status and body back unchanged.
 */
export async function loadTeamInsights(weeks: InsightsSpan): Promise<InsightsLoad> {
  let resp: Response
  try {
    resp = await apiFetch(`api/control/insights?weeks=${weeks}`)
  } catch {
    return { ok: false, error: 'The rysh session did not answer.' }
  }
  let body: unknown
  try {
    body = await resp.json()
  } catch {
    body = undefined
  }
  const err = body && typeof body === 'object' ? (body as Record<string, unknown>).error : undefined
  if (resp.status === 404) {
    return { ok: false, error: "Team insights are off: the workspace's usage history setting is off, or this rysh is older than the page." }
  }
  if (resp.status === 403) {
    return { ok: false, error: 'Team insights are for workspace admins, on a rysh with control mode on.' }
  }
  if (resp.status !== 200) {
    return { ok: false, error: typeof err === 'string' && err ? err : `Team insights could not be read (HTTP ${resp.status}).` }
  }
  try {
    return { ok: true, reply: decodeInsights(body) }
  } catch {
    return { ok: false, error: 'Unexpected reply from the server. Update the app and rysh together.' }
  }
}
