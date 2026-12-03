import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const web = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../utils/auth', () => ({ apiFetch: web.fetch }))
import { UsageHistoryView } from './UsageHistoryView'

const ROWS = [
  { day: '2026-11-21', harness: 'claude', model: 'claude-opus-5-5', workspace: '/work/alpha', in_tokens: 1000, out_tokens: 200,
    cache_read: 0, cache_write: 0, replies: 3, list_cost_micro_usd: 2_500_000, cost_known: true },
  { day: '2026-11-22', harness: 'codex', model: 'gpt-5.5-codex', workspace: '/work/beta', in_tokens: 500, out_tokens: 50,
    cache_read: 0, cache_write: 0, replies: 1, list_cost_micro_usd: 0, cost_known: false },
]
const scan = (over = {}) => ({ from: '2026-10-24', to: '2026-11-22', rows: ROWS, files: 4, unreadable_lines: 0, long_lines: 0, skipped_files: 0, ...over })

const api = { load: vi.fn() }
const setBridge = (value: unknown) => Object.defineProperty(window, 'electronAPI', { configurable: true, value })

beforeEach(() => {
  vi.clearAllMocks()
  api.load.mockResolvedValue({ version: 1, ok: true, scan: scan() })
  setBridge({ usageHistory: api })
})

describe('UsageHistoryView', () => {
  it('loads 30 days by model and shows each model, the total and that cost is list price', async () => {
    render(<UsageHistoryView />)
    expect(api.load).toHaveBeenCalledWith(30)
    const table = await screen.findByRole('table')
    expect(within(table).getByText('claude-opus-5-5')).toBeTruthy()
    expect(within(table).getByText('gpt-5.5-codex')).toBeTruthy()
    expect(within(table).getByText('total')).toBeTruthy()
    expect(within(table).getAllByText('$2.50').length).toBeGreaterThan(0)
    expect(screen.getByText(/list-price equivalent/i)).toBeTruthy()
    expect(screen.getByText(/2026-10-24/)).toBeTruthy()
  })

  it('marks a cost it could not price', async () => {
    render(<UsageHistoryView />)
    const table = await screen.findByRole('table')
    expect(within(table).getAllByText(/unknown/).length).toBeGreaterThan(0)
  })

  it('groups by workspace and by day without reloading', async () => {
    render(<UsageHistoryView />)
    await screen.findByRole('table')
    fireEvent.click(screen.getByRole('button', { name: 'workspace' }))
    expect(within(screen.getByRole('table')).getByText('alpha')).toBeTruthy()
    expect(within(screen.getByRole('table')).getByTitle('/work/beta')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'day' }))
    expect(within(screen.getByRole('table')).getByText('2026-11-21')).toBeTruthy()
    expect(api.load).toHaveBeenCalledTimes(1)
  })

  it('reloads for another window', async () => {
    render(<UsageHistoryView />)
    await screen.findByRole('table')
    fireEvent.click(screen.getByRole('button', { name: '7 days' }))
    await waitFor(() => expect(api.load).toHaveBeenLastCalledWith(7))
  })

  it('shows the error the CLI gave', async () => {
    api.load.mockResolvedValue({ version: 1, ok: false, error: 'The rysh binary was not found at /x. Reinstall the desktop app.' })
    render(<UsageHistoryView />)
    expect(await screen.findByText(/not found at \/x/)).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('says when the window has no records', async () => {
    api.load.mockResolvedValue({ version: 1, ok: true, scan: scan({ rows: [] }) })
    render(<UsageHistoryView />)
    expect(await screen.findByText(/no usage records/i)).toBeTruthy()
  })

  it('says what it could not read', async () => {
    api.load.mockResolvedValue({ version: 1, ok: true, scan: scan({ unreadable_lines: 3, skipped_files: 2 }) })
    render(<UsageHistoryView />)
    expect(await screen.findByText(/3 unreadable lines/)).toBeTruthy()
    expect(screen.getByText(/2 files skipped/)).toBeTruthy()
  })

  it('reads the web route when there is no desktop bridge (web build, phone)', async () => {
    setBridge(undefined)
    web.fetch.mockResolvedValue(new Response(JSON.stringify({ version: 1, ok: true, scan: scan({ rows: [{ ...ROWS[0], workspace: 'alpha' }] }) }), { status: 200 }))
    render(<UsageHistoryView />)
    const table = await screen.findByRole('table')
    expect(within(table).getByText('claude-opus-5-5')).toBeTruthy()
    expect(web.fetch).toHaveBeenCalledWith('api/control/usage-history?days=30')
    fireEvent.click(screen.getByRole('button', { name: '90 days' }))
    await waitFor(() => expect(web.fetch).toHaveBeenLastCalledWith('api/control/usage-history?days=90'))
    expect(api.load).not.toHaveBeenCalled()
  })

  it('shows the web route error', async () => {
    setBridge(undefined)
    web.fetch.mockResolvedValue(new Response(JSON.stringify({ version: 1, ok: false, error: 'usage history is already being read; try again shortly' }), { status: 200 }))
    render(<UsageHistoryView />)
    expect(await screen.findByText(/already being read/)).toBeTruthy()
  })

  it('names an older rysh without the web route', async () => {
    setBridge(undefined)
    web.fetch.mockResolvedValue(new Response('404 page not found', { status: 404 }))
    render(<UsageHistoryView />)
    expect(await screen.findByText(/update rysh/i)).toBeTruthy()
  })

  it('checks the web reply like the desktop one', async () => {
    setBridge(undefined)
    web.fetch.mockResolvedValue(new Response(JSON.stringify({ version: 1, ok: true, scan: { from: 1 } }), { status: 200 }))
    render(<UsageHistoryView />)
    expect(await screen.findByText(/unexpected reply/i)).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('offers the rolling 24 hours (T3-6b)', async () => {
    render(<UsageHistoryView />)
    await screen.findByRole('table')
    fireEvent.click(screen.getByRole('button', { name: '24 hours' }))
    await waitFor(() => expect(api.load).toHaveBeenLastCalledWith('24h'))
  })

  it('asks the web route for hours=24 (T3-6b)', async () => {
    setBridge(undefined)
    web.fetch.mockResolvedValue(new Response(JSON.stringify({ version: 1, ok: true, scan: scan() }), { status: 200 }))
    render(<UsageHistoryView />)
    await screen.findByRole('table')
    fireEvent.click(screen.getByRole('button', { name: '24 hours' }))
    await waitFor(() => expect(web.fetch).toHaveBeenLastCalledWith('api/control/usage-history?hours=24'))
  })

  it('shows the pane budgets the web route sends, and which are stopped (T3-6b)', async () => {
    setBridge(undefined)
    const budgets = [
      { pane: 'p-over-123456', name: 'builder', ceiling_tokens: 1000, spent_tokens: 1200, stopped: true },
      { pane: 'p-under-98765', ceiling_micro_usd: 5_000_000, spent_micro_usd: 1_000_000, spent_tokens: 0, stopped: false },
      { pane: 42, stopped: 'yes' },
    ]
    web.fetch.mockResolvedValue(new Response(JSON.stringify({ version: 1, ok: true, scan: scan(), budgets }), { status: 200 }))
    render(<UsageHistoryView />)
    const region = await screen.findByRole('region', { name: 'Budgets today' })
    const rows = within(region).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('builder')
    expect(rows[0].textContent).toContain('1.2k / 1.0k tokens')
    expect(rows[0].textContent).toContain('STOPPED')
    expect(rows[1].textContent).toContain('p-under-')
    expect(rows[1].textContent).toContain('$1.00 / $5.00')
    expect(rows[1].textContent).not.toContain('STOPPED')
  })

  it('shows no budgets section when the reply has none', async () => {
    render(<UsageHistoryView />)
    await screen.findByRole('table')
    expect(screen.queryByRole('region', { name: 'Budgets today' })).toBeNull()
  })
})
