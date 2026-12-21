import { describe, expect, it } from 'vitest'
import { costPerMergedPR, decodeInsights, formatAgentHours, sumWeeks } from './teamInsights'

const w = (agent_seconds: number, prs_merged: number, approvals: number, list_cost_micro_usd: number, tokens: number) =>
  ({ agent_seconds, prs_merged, approvals, list_cost_micro_usd, tokens })

const reply = () => ({
  weeks: ['2026-11-30', '2026-11-23'],
  basis: 'agent-active 5-minute slots',
  members: [{ user_id: 'u1', name: 'Ada', weeks: [w(7200, 2, 3, 4_000_000, 100_000), w(3600, 1, 1, 2_000_000, 50_000)] }],
  total: { weeks: [w(7200, 2, 3, 4_000_000, 100_000), w(3600, 1, 1, 2_000_000, 50_000)] },
})

describe('team insights utils', () => {
  it('decodes the server shape', () => {
    const r = decodeInsights(reply())
    expect(r.weeks).toEqual(['2026-11-30', '2026-11-23'])
    expect(r.members[0].name).toBe('Ada')
    expect(r.total.weeks[1].prs_merged).toBe(1)
  })

  it('refuses a reply whose numbers are not integers >= 0 or whose week counts differ', () => {
    const neg = reply(); neg.total.weeks[0].tokens = -1
    expect(() => decodeInsights(neg)).toThrow()
    const frac = reply(); frac.members[0].weeks[0].agent_seconds = 1.5
    expect(() => decodeInsights(frac)).toThrow()
    const short = reply(); short.members[0].weeks = short.members[0].weeks.slice(0, 1)
    expect(() => decodeInsights(short)).toThrow()
    expect(() => decodeInsights({ error: 'x' })).toThrow()
    expect(() => decodeInsights(null)).toThrow()
  })

  it('sums weeks, shows hours and divides cost by merged PRs only when there is one', () => {
    const s = sumWeeks(reply().total.weeks)
    expect(s).toEqual(w(10_800, 3, 4, 6_000_000, 150_000))
    expect(formatAgentHours(10_800)).toBe('3.0 h')
    expect(formatAgentHours(0)).toBe('0.0 h')
    expect(costPerMergedPR(s)).toBe('$2.00')
    expect(costPerMergedPR(w(1800, 0, 0, 1_000_000, 0))).toBe('—')
  })
})
