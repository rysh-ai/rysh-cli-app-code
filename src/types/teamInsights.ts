/**
 * TEAM-INSIGHTS (rysh-server GET /api/workspaces/:ws/insights, read through
 * the local rysh at api/control/insights). Every number is an integer >= 0;
 * the server sends no ratios, the page divides.
 */
export interface InsightsWeek {
  agent_seconds: number
  prs_merged: number
  approvals: number
  list_cost_micro_usd: number
  tokens: number
}

export interface InsightsMember {
  user_id: string
  name: string
  /** One per reply week, in the same order as InsightsReply.weeks. */
  weeks: InsightsWeek[]
}

export interface InsightsReply {
  /** Monday UTC dates, newest first; weeks[0] is the week still running. */
  weeks: string[]
  basis: string
  members: InsightsMember[]
  total: { weeks: InsightsWeek[] }
}

export type InsightsSpan = 2 | 4 | 12

export type InsightsLoad = { ok: true; reply: InsightsReply } | { ok: false; error: string }
