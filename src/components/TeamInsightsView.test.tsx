import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const web = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../utils/auth', () => ({ apiFetch: web.fetch }))
import { TeamInsightsView } from './TeamInsightsView'

const w = (agent_seconds: number, prs_merged: number, approvals: number, list_cost_micro_usd: number, tokens: number) =>
  ({ agent_seconds, prs_merged, approvals, list_cost_micro_usd, tokens })
const REPLY = {
  weeks: ['2026-11-30', '2026-11-23'],
  basis: 'agent-active 5-minute slots',
  members: [
    { user_id: 'u1', name: 'Ada', weeks: [w(7200, 2, 3, 4_000_000, 100_000), w(3600, 1, 1, 2_000_000, 50_000)] },
    { user_id: 'u2', name: 'Bo', weeks: [w(1800, 0, 0, 1_000_000, 1_000), w(0, 0, 0, 0, 0)] },
  ],
  total: { weeks: [w(9000, 2, 3, 5_000_000, 101_000), w(3600, 1, 1, 2_000_000, 50_000)] },
}
const answer = (status: number, body: unknown) => ({ status, ok: status === 200, json: async () => body })

beforeEach(() => {
  vi.clearAllMocks()
  web.fetch.mockResolvedValue(answer(200, REPLY))
})

describe('TeamInsightsView', () => {
  it('reads two weeks through the local rysh and shows each member, the total and cost per merged PR', async () => {
    render(<TeamInsightsView />)
    expect(web.fetch).toHaveBeenCalledWith('api/control/insights?weeks=2')
    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row')
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/member/),
      expect.stringMatching(/^Ada.*3\.0 h.*3.*4.*\$6\.00.*\$2\.00/),
      expect.stringMatching(/^Bo.*0\.5 h.*0.*\$1\.00.*—/),
      expect.stringMatching(/^total.*3\.5 h.*3.*4.*\$7\.00.*\$2\.33/),
    ])
    expect(screen.getAllByText(/estimated/i).length).toBeGreaterThan(0)
    expect(screen.getByText(/list-price equivalent/i)).toBeTruthy()
    expect(screen.getByText(/agent-active 5-minute slots/)).toBeTruthy()
    expect(screen.getByText(/2026-11-23/)).toBeTruthy()
    expect(document.body.textContent ?? '').not.toMatch(/\b(ROI|spend|spent|billed|charged)\b/i)
  })

  it('reads again for another span', async () => {
    render(<TeamInsightsView />)
    await screen.findByRole('table')
    fireEvent.click(screen.getByRole('button', { name: '12 weeks' }))
    await waitFor(() => expect(web.fetch).toHaveBeenLastCalledWith('api/control/insights?weeks=12'))
  })

  it('says the page is off when usage history is off, and admin-only on 403', async () => {
    web.fetch.mockResolvedValueOnce(answer(404, {}))
    const { unmount } = render(<TeamInsightsView />)
    expect(await screen.findByText(/usage history setting is off/i)).toBeTruthy()
    unmount()
    web.fetch.mockResolvedValueOnce(answer(403, {}))
    render(<TeamInsightsView />)
    expect(await screen.findByText(/workspace admins/i)).toBeTruthy()
  })

  it('shows the error of a reply it cannot read and of an unreachable rysh', async () => {
    web.fetch.mockResolvedValueOnce(answer(200, { weeks: 'x' }))
    const { unmount } = render(<TeamInsightsView />)
    expect(await screen.findByText(/unexpected reply/i)).toBeTruthy()
    unmount()
    web.fetch.mockRejectedValueOnce(new Error('down'))
    render(<TeamInsightsView />)
    expect(await screen.findByText(/did not answer/i)).toBeTruthy()
  })

  it('passes on the error the server or the local rysh gave', async () => {
    web.fetch.mockResolvedValueOnce(answer(503, { error: 'This rysh has no upstream workspace.' }))
    render(<TeamInsightsView />)
    expect(await screen.findByText('This rysh has no upstream workspace.')).toBeTruthy()
  })
})
