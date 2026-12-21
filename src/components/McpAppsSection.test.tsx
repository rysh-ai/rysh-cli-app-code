import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const web = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../utils/auth', () => ({ apiFetch: web.fetch }))
import { useStore } from '../store'
import { McpAppsSection } from './McpAppsSection'

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response
const APPS = { apps: [{ server: 'charts', tool: 'show_chart', description: 'Show a chart.', resource: 'ui://charts/main' }] }
const VIEW = { app: '0123456789abcdef0123456789abcdef', server: 'charts', tool: 'show_chart', resource: 'ui://charts/main', html: '<p>chart</p>', input: {}, result: { content: [] } }

let openReply = reply(200, VIEW)

// An app frame runs scripts: only the desktop app's belt (electron/artifactBelt.ts) keeps its navigations off
// the network, so apps open in the desktop app only.
const desktop = (on: boolean) => {
  const w = window as unknown as { electronAPI?: unknown }
  if (on) w.electronAPI = {}
  else delete w.electronAPI
}

afterEach(() => desktop(false))

beforeEach(() => {
  vi.clearAllMocks()
  desktop(true)
  useStore.setState({ controlEnabled: true })
  openReply = reply(200, VIEW)
  web.fetch.mockImplementation(async (_path: string, init?: RequestInit) => (init?.method === 'POST' ? openReply : reply(200, APPS)))
})

describe('McpAppsSection', () => {
  it('lists the UI tools of the connected servers', async () => {
    render(<McpAppsSection />)
    expect(await screen.findByText('charts/show_chart')).toBeTruthy()
    expect(screen.getByText('Show a chart.')).toBeTruthy()
  })

  it('opens an app in control mode and renders its frame', async () => {
    render(<McpAppsSection />)
    fireEvent.click(await screen.findByRole('button', { name: /open charts\/show_chart/i }))
    await waitFor(() => expect(screen.getByTitle('charts/show_chart')).toBeTruthy())
    const [path, init] = web.fetch.mock.calls.find(([, i]) => i?.method === 'POST')!
    expect(path).toBe('/api/control/mcp-apps/open')
    expect(JSON.parse(init.body)).toEqual({ server: 'charts', tool: 'show_chart', args: {} })
  })

  it('has no open button in read-only mode (opening runs the tool)', async () => {
    useStore.setState({ controlEnabled: false })
    render(<McpAppsSection />)
    await screen.findByText('charts/show_chart')
    expect(screen.queryByRole('button', { name: /open/i })).toBeNull()
    expect(screen.getByText(/control mode/i)).toBeTruthy()
  })

  it('opens no app outside the desktop app (no belt there)', async () => {
    desktop(false)
    render(<McpAppsSection />)
    await screen.findByText('charts/show_chart')
    expect(screen.queryByRole('button', { name: /open/i })).toBeNull()
    expect(screen.getByText(/desktop app/i)).toBeTruthy()
    expect(web.fetch.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(false)
  })

  it('shows a refused open', async () => {
    openReply = reply(409, { error: 'refused', message: 'ui://charts/main is "text/html", not an MCP App' })
    render(<McpAppsSection />)
    fireEvent.click(await screen.findByRole('button', { name: /open charts\/show_chart/i }))
    expect(await screen.findByText(/not an MCP App/)).toBeTruthy()
  })

  it('says when no server offers an app', async () => {
    web.fetch.mockResolvedValue(reply(200, { apps: [] }))
    render(<McpAppsSection />)
    expect(await screen.findByText(/no MCP app/i)).toBeTruthy()
  })
})
