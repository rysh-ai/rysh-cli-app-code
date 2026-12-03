import { describe, expect, it } from 'vitest'
import type { UsageRow } from '../types/usageHistory'
import { decodeUsageHistory, formatMicroUSD, formatTokens, groupUsage } from './usageHistory'

const row = (over: Partial<UsageRow>): UsageRow => ({
  day: '2026-11-22', harness: 'claude', model: 'claude-opus-5-5', workspace: '/w/a',
  in_tokens: 0, out_tokens: 0, cache_read: 0, cache_write: 0, replies: 0,
  list_cost_micro_usd: 0, cost_known: true, ...over,
})

const ROWS = [
  row({ model: 'claude-opus-5-5', workspace: '/w/a', day: '2026-11-21', in_tokens: 100, out_tokens: 10, replies: 2, list_cost_micro_usd: 3_000_000 }),
  row({ model: 'claude-opus-5-5', workspace: '/w/b', day: '2026-11-22', in_tokens: 50, out_tokens: 5, cache_read: 7, cache_write: 1, replies: 1, list_cost_micro_usd: 1_000_000 }),
  row({ model: 'gpt-5.5-codex', harness: 'codex', workspace: '/w/a', day: '2026-11-22', in_tokens: 10, out_tokens: 1, replies: 1, list_cost_micro_usd: 0, cost_known: false }),
]

describe('groupUsage', () => {
  it('sums by model, the costliest first', () => {
    const g = groupUsage(ROWS, 'model')
    expect(g.groups.map((x) => x.key)).toEqual(['claude-opus-5-5', 'gpt-5.5-codex'])
    expect(g.groups[0]).toMatchObject({ in_tokens: 150, out_tokens: 15, cache_read: 7, cache_write: 1, replies: 3, list_cost_micro_usd: 4_000_000, cost_known: true })
    expect(g.groups[1].cost_known).toBe(false)
  })

  it('sums by workspace', () => {
    const g = groupUsage(ROWS, 'workspace')
    expect(g.groups.map((x) => [x.key, x.list_cost_micro_usd])).toEqual([['/w/a', 3_000_000], ['/w/b', 1_000_000]])
  })

  it('sums by day, oldest first', () => {
    const g = groupUsage(ROWS, 'day')
    expect(g.groups.map((x) => [x.key, x.replies])).toEqual([['2026-11-21', 2], ['2026-11-22', 2]])
  })

  it('totals every row, and the total is unknown-cost when any row is', () => {
    const g = groupUsage(ROWS, 'model')
    expect(g.total).toMatchObject({ key: 'total', in_tokens: 160, out_tokens: 16, replies: 4, list_cost_micro_usd: 4_000_000, cost_known: false })
    expect(groupUsage(ROWS.slice(0, 2), 'model').total.cost_known).toBe(true)
  })

  it('names an empty model or workspace instead of hiding it', () => {
    const g = groupUsage([row({ model: '', workspace: '' })], 'model')
    expect(g.groups[0].key).toBe('(unknown)')
    expect(groupUsage([row({ workspace: '' })], 'workspace').groups[0].key).toBe('(unknown)')
  })

  it('returns no groups for no rows', () => {
    const g = groupUsage([], 'day')
    expect(g.groups).toEqual([])
    expect(g.total.list_cost_micro_usd).toBe(0)
  })
})

describe('formatting', () => {
  it('formats micro-USD as dollars', () => {
    expect(formatMicroUSD(0)).toBe('$0.00')
    expect(formatMicroUSD(412_345)).toBe('$0.41')
    expect(formatMicroUSD(1_234_567_890)).toBe('$1,234.57')
    expect(formatMicroUSD(4_000)).toBe('<$0.01')
  })

  it('formats token counts compactly', () => {
    expect(formatTokens(0)).toBe('0')
    expect(formatTokens(999)).toBe('999')
    expect(formatTokens(12_345)).toBe('12.3k')
    expect(formatTokens(4_560_000)).toBe('4.56M')
    expect(formatTokens(7_100_000_000)).toBe('7.10B')
  })
})

describe('decodeUsageHistory (shared by the desktop bridge and the web route)', () => {
  it('reads a scan and drops a malformed row', () => {
    const scan = { from: '2026-11-16', to: '2026-11-22', rows: [row({}), { ...row({}), replies: '1' }], files: 1, unreadable_lines: 0, long_lines: 0, skipped_files: ['a.jsonl'] }
    const s = decodeUsageHistory(JSON.stringify(scan))
    expect(s.rows).toEqual([row({})])
    expect(s.skipped_files).toBe(1)
  })

  it('refuses what is not a scan', () => {
    expect(() => decodeUsageHistory('{"from":1}')).toThrow()
  })
})
