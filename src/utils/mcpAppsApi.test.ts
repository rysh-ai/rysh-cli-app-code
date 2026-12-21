import { beforeEach, describe, expect, it, vi } from 'vitest'
const web = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../utils/auth', () => ({ apiFetch: web.fetch }))
import { callMcpAppTool, listMcpApps, McpAppsError, openMcpApp } from './mcpAppsApi'

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response
const posted = () => {
  const [path, init] = web.fetch.mock.calls[0]
  return { path, method: init?.method, body: JSON.parse(init.body) }
}

beforeEach(() => vi.clearAllMocks())

describe('mcpAppsApi', () => {
  it('lists the UI tools and drops malformed rows', async () => {
    web.fetch.mockResolvedValue(reply(200, { apps: [{ server: 'charts', tool: 'show_chart', resource: 'ui://charts/main' }, { server: 'x' }, null] }))
    const apps = await listMcpApps()
    expect(web.fetch).toHaveBeenCalledWith('/api/control/mcp-apps')
    expect(apps).toEqual([{ server: 'charts', tool: 'show_chart', resource: 'ui://charts/main' }])
  })

  it('opens an app with its arguments', async () => {
    web.fetch.mockResolvedValue(reply(200, { app: '0123456789abcdef0123456789abcdef', server: 'charts', tool: 'show_chart', resource: 'ui://charts/main', html: '<p>x</p>', input: { q: 1 }, result: { content: [] } }))
    const v = await openMcpApp('charts', 'show_chart', { q: 1 })
    expect(posted()).toEqual({ path: '/api/control/mcp-apps/open', method: 'POST', body: { server: 'charts', tool: 'show_chart', args: { q: 1 } } })
    expect(v.html).toBe('<p>x</p>')
    expect(v.app).toBe('0123456789abcdef0123456789abcdef')
  })

  it('refuses an open reply without html or app id', async () => {
    web.fetch.mockResolvedValue(reply(200, { server: 'charts', tool: 'show_chart' }))
    await expect(openMcpApp('charts', 'show_chart')).rejects.toBeInstanceOf(McpAppsError)
    web.fetch.mockResolvedValue(reply(200, { app: 'x/../y', server: 'charts', tool: 'show_chart', resource: 'ui://charts/main', html: '<p>x</p>', input: {}, result: {} }))
    await expect(openMcpApp('charts', 'show_chart')).rejects.toBeInstanceOf(McpAppsError)
  })

  it('relays a tool call by app id and returns its result', async () => {
    web.fetch.mockResolvedValue(reply(200, { result: { content: [{ type: 'text', text: 'ok' }] } }))
    const r = await callMcpAppTool('0123456789abcdef0123456789abcdef', 'get_data', { range: 'week' })
    expect(posted()).toEqual({ path: '/api/control/mcp-apps/call', method: 'POST', body: { app: '0123456789abcdef0123456789abcdef', tool: 'get_data', args: { range: 'week' } } })
    expect(r).toEqual({ content: [{ type: 'text', text: 'ok' }] })
  })

  it('names control mode on a 403 and passes a refusal through', async () => {
    web.fetch.mockResolvedValueOnce(reply(403, {}))
    await expect(callMcpAppTool('0123456789abcdef0123456789abcdef', 'get_data', {})).rejects.toThrow(/control mode/i)
    web.fetch.mockResolvedValueOnce(reply(409, { error: 'refused', message: 'charts has no tool "x"' }))
    const e = await callMcpAppTool('0123456789abcdef0123456789abcdef', 'x', {}).catch((x) => x)
    expect(e).toBeInstanceOf(McpAppsError)
    expect(e.status).toBe(409)
    expect(e.message).toMatch(/has no tool/)
  })
})
