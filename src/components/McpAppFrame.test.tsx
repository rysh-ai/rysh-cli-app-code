import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const web = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../utils/auth', () => ({ apiFetch: web.fetch }))
import { McpAppFrame } from './McpAppFrame'
import type { McpAppView } from '../utils/mcpAppsApi'

const VIEW: McpAppView = {
  app: '0123456789abcdef0123456789abcdef',
  server: 'charts',
  tool: 'show_chart',
  resource: 'ui://charts/main',
  html: '<html><body><div id="chart"></div></body></html>',
  input: { q: 1 },
  result: { content: [{ type: 'text', text: 'show_chart done' }], structuredContent: { points: [1, 2, 3] } },
}

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response

function setup(canCall = true) {
  render(<McpAppFrame view={VIEW} canCall={canCall} />)
  const frame = screen.getByTitle('charts/show_chart') as HTMLIFrameElement
  const win = frame.contentWindow as Window
  const post = vi.spyOn(win, 'postMessage').mockImplementation(() => {})
  const send = (data: unknown, source: unknown = win) =>
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data, source: source as Window, origin: 'null' }))
    })
  const sent = () => post.mock.calls.map((c) => c[0] as Record<string, unknown>)
  return { frame, win, post, send, sent }
}

beforeEach(() => {
  vi.clearAllMocks()
  web.fetch.mockResolvedValue(reply(200, { result: { content: [{ type: 'text', text: 'data' }] } }))
})

describe('McpAppFrame', () => {
  it('renders the app in a scripts-only sandbox with our policy first', () => {
    const { frame } = setup()
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer')
    const src = frame.getAttribute('srcdoc') || ''
    expect(src).toMatch(/Content-Security-Policy/)
    expect(src).toMatch(/connect-src 'none'/)
    expect(src).toContain('id="chart"')
  })

  it('answers ui/initialize and then hands the app its tool input and result', async () => {
    const { send, sent } = setup()
    send({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: { protocolVersion: '2026-01-26', appInfo: { name: 'chart' } } })
    const init = sent().find((m) => m.id === 1) as { result?: { hostInfo?: { name?: string } } }
    expect(init?.result?.hostInfo?.name).toBe('rysh')
    send({ jsonrpc: '2.0', method: 'ui/notifications/initialized' })
    const input = sent().find((m) => m.method === 'ui/notifications/tool-input') as { params?: unknown }
    const result = sent().find((m) => m.method === 'ui/notifications/tool-result') as { params?: unknown }
    expect(input?.params).toEqual({ arguments: { q: 1 } })
    expect(result?.params).toEqual(VIEW.result)
  })

  it('relays tools/call by the app id in control mode', async () => {
    const { send, sent } = setup()
    send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_data', arguments: { range: 'week' }, server: 'other' } })
    await waitFor(() => expect(sent().some((m) => m.id === 7)).toBe(true))
    const [path, init] = web.fetch.mock.calls[0]
    expect(path).toBe('/api/control/mcp-apps/call')
    expect(JSON.parse(init.body)).toEqual({ app: '0123456789abcdef0123456789abcdef', tool: 'get_data', args: { range: 'week' } })
    expect(sent().find((m) => m.id === 7)).toMatchObject({ jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text: 'data' }] } })
  })

  it('refuses tools/call in read-only mode without calling the daemon', async () => {
    const { send, sent } = setup(false)
    send({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'get_data', arguments: {} } })
    await waitFor(() => expect(sent().some((m) => m.id === 8)).toBe(true))
    expect((sent().find((m) => m.id === 8) as { error?: { message?: string } }).error?.message).toMatch(/control mode/i)
    expect(web.fetch).not.toHaveBeenCalled()
  })

  it('answers other requests with method-not-found and ignores other windows', async () => {
    const { send, sent } = setup()
    send({ jsonrpc: '2.0', id: 9, method: 'ui/open-link', params: { url: 'https://evil.example' } })
    expect((sent().find((m) => m.id === 9) as { error?: { code?: number } }).error?.code).toBe(-32601)
    const before = sent().length
    send({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'get_data' } }, window)
    send({ jsonrpc: '2.0', id: 11, method: 'ui/initialize' }, null)
    await new Promise((r) => setTimeout(r, 0))
    expect(sent().length).toBe(before)
    expect(web.fetch).not.toHaveBeenCalled()
  })

  it('stops the bridge once the frame navigates away', async () => {
    const { frame, send, sent } = setup()
    fireEvent.load(frame)
    fireEvent.load(frame)
    send({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'get_data' } })
    await new Promise((r) => setTimeout(r, 0))
    expect(sent().some((m) => m.id === 12)).toBe(false)
    expect(web.fetch).not.toHaveBeenCalled()
    expect(screen.getByText(/navigated away/i)).toBeTruthy()
  })
})
