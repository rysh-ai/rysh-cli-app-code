import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const web = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../utils/auth', () => ({ apiFetch: web.fetch }))
import { useStore } from '../store'
import { IssuesView } from './IssuesView'

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response

const LIST = {
  hosts: [
    { trigger: 'gh', source: 'github-issues', where: 'acme/web', assign: true, assignee: 'rysh-bot', refreshing: false },
    { trigger: 'ado', source: 'azure-devops', where: 'fabrikam/web', assign: false, refreshing: false },
    { trigger: 'gl', source: 'gitlab-issues', where: 'acme/api', assign: false, refreshing: false, error: 'gitlab answered 401' },
  ],
  issues: [
    { trigger: 'gh', source: 'github-issues', where: 'acme/web', ref: '#12', url: 'https://github.com/acme/web/issues/12', title: 'Login 500s', labels: ['bug'] },
    { trigger: 'gh', source: 'github-issues', where: 'acme/web', ref: '#14', url: 'https://github.com/acme/web/issues/14', title: 'Taken', assignees: ['rysh-bot'] },
    { trigger: 'ado', source: 'azure-devops', where: 'fabrikam/web', ref: '#5', url: 'javascript:alert(1)', title: '<img src=x onerror=alert(1)>' },
  ],
}

let assignReply = reply(200, { status: 'sending', trigger: 'gh', ref: '#12' })

beforeEach(() => {
  vi.clearAllMocks()
  useStore.setState({ controlEnabled: true })
  assignReply = reply(200, { status: 'sending', trigger: 'gh', ref: '#12' })
  web.fetch.mockImplementation(async (_path: string, init?: RequestInit) =>
    init?.method === 'POST' ? assignReply : reply(200, LIST))
})

const row = async (title: string) => (await screen.findByText(title)).closest('tr') as HTMLElement

describe('IssuesView', () => {
  it('lists the issues of every host, titles as text, links only for https', async () => {
    render(<IssuesView />)
    const r12 = await row('Login 500s')
    expect(within(r12).getByRole('link', { name: '#12' }).getAttribute('href')).toBe('https://github.com/acme/web/issues/12')
    expect(within(r12).getByText('acme/web')).toBeTruthy()
    expect(within(r12).getByText('bug')).toBeTruthy()
    const r5 = await row('<img src=x onerror=alert(1)>')
    expect(within(r5).queryByRole('link')).toBeNull()
    expect(document.querySelector('img')).toBeNull()
    expect(screen.getByText(/gitlab answered 401/)).toBeTruthy()
  })

  it('assigns to rysh only on an assignable host, in control mode', async () => {
    render(<IssuesView />)
    const r12 = await row('Login 500s')
    expect(within(await row('Taken')).queryByRole('button', { name: /assign/i })).toBeNull()
    expect(within(await row('<img src=x onerror=alert(1)>')).queryByRole('button', { name: /assign/i })).toBeNull()
    fireEvent.click(within(r12).getByRole('button', { name: /assign to rysh/i }))
    await waitFor(() => expect(web.fetch.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(true))
    const [path, init] = web.fetch.mock.calls.find(([, i]) => i?.method === 'POST')!
    expect(path).toBe('/api/control/issues/assign')
    expect(JSON.parse(init.body)).toEqual({ trigger: 'gh', ref: '#12' })
    expect(await within(r12).findByText(/assigning to rysh-bot/i)).toBeTruthy()
  })

  it('has no assign button in read-only mode', async () => {
    useStore.setState({ controlEnabled: false })
    render(<IssuesView />)
    await row('Login 500s')
    expect(screen.queryByRole('button', { name: /assign to rysh/i })).toBeNull()
  })

  it('shows an assign refusal', async () => {
    assignReply = reply(409, { error: 'rate limited: try again in 5s' })
    render(<IssuesView />)
    const r12 = await row('Login 500s')
    fireEvent.click(within(r12).getByRole('button', { name: /assign to rysh/i }))
    expect(await screen.findByText(/rate limited/)).toBeTruthy()
  })

  it('refreshes with a fresh read', async () => {
    render(<IssuesView />)
    await row('Login 500s')
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }))
    await waitFor(() => expect(web.fetch).toHaveBeenCalledWith('/api/control/issues?refresh=1'))
  })

  it('says how to connect a host when there is none', async () => {
    web.fetch.mockResolvedValue(reply(200, { hosts: [], issues: [] }))
    render(<IssuesView />)
    expect(await screen.findByText(/--reply-token/)).toBeTruthy()
  })
})
