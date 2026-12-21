import { beforeEach, describe, expect, it, vi } from 'vitest'
const web = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../utils/auth', () => ({ apiFetch: web.fetch }))
import { assignIssue, IssuesError, listIssues } from './issuesApi'

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response

beforeEach(() => vi.clearAllMocks())

describe('issuesApi', () => {
  it('lists the hosts and issues, and drops malformed entries', async () => {
    web.fetch.mockResolvedValue(reply(200, {
      hosts: [{ trigger: 'gh', source: 'github-issues', where: 'acme/web', assign: true, assignee: 'rysh-bot', refreshing: false }, null, { source: 'x' }],
      issues: [
        { trigger: 'gh', source: 'github-issues', where: 'acme/web', ref: '#12', url: 'https://github.com/acme/web/issues/12', title: 'Login 500s' },
        { trigger: 'gh', ref: 7, title: 'no url' },
        'junk',
      ],
    }))
    const got = await listIssues()
    expect(web.fetch).toHaveBeenCalledWith('/api/control/issues')
    expect(got.hosts.map((h) => h.trigger)).toEqual(['gh'])
    expect(got.issues.map((i) => i.ref)).toEqual(['#12'])
  })

  it('asks for a fresh read with refresh', async () => {
    web.fetch.mockResolvedValue(reply(200, { hosts: [], issues: [] }))
    await listIssues(true)
    expect(web.fetch).toHaveBeenCalledWith('/api/control/issues?refresh=1')
  })

  it('posts an assign as JSON', async () => {
    web.fetch.mockResolvedValue(reply(200, { status: 'sending', trigger: 'gh', ref: '#12' }))
    await assignIssue('gh', '#12')
    const [path, init] = web.fetch.mock.calls[0]
    expect(path).toBe('/api/control/issues/assign')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ trigger: 'gh', ref: '#12' })
  })

  it('names control mode on a 403 and passes a refusal through', async () => {
    web.fetch.mockResolvedValueOnce(reply(403, { error: 'ignored' }))
    await expect(assignIssue('gh', '#12')).rejects.toThrow(/control mode/i)
    web.fetch.mockResolvedValueOnce(reply(409, { error: 'the trigger starts on a label, not an assignment' }))
    const err = await assignIssue('gh', '#12').catch((e) => e)
    expect(err).toBeInstanceOf(IssuesError)
    expect(err.status).toBe(409)
    expect(err.message).toMatch(/starts on a label/)
  })

  it('throws on a failed list', async () => {
    web.fetch.mockResolvedValue(reply(502, {}))
    await expect(listIssues()).rejects.toBeInstanceOf(IssuesError)
  })
})
