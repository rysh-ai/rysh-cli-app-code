import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// EM-CONV b (rysh-0.2.30 row; API agreed with channels 2026-12-10): per-customer
// e-mail threads with the agents' drafts, and the human yes before a draft is
// sent. Reads GET api/control/email/threads[?customer] and /threads/:id; the yes
// is POST api/control/email/drafts/:humanoid/:id/send (discard likewise), which
// the session hands to the live e-mail humanoid. Server refusals show as text.
// M-1 (security-lead 16220): the yes carries the digest of the draft the page
// showed, as JSON; a draft without one cannot be sent from here.

const web = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../utils/auth', () => ({ apiFetch: web.fetch }))
import { EmailThreadsView } from './EmailThreadsView'

const reply = (body: unknown, status = 200) => ({ status, json: async () => body })
const T1 = 't-aaaaaaaaaaaa'
const DIGEST = 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd'
const JSON_POST = { method: 'POST', headers: { 'Content-Type': 'application/json' } }
const list = {
  ok: true,
  threads: [
    { id: 't-bbbbbbbbbbbb', customer: 'bob@example.com', subject: 'Hello', last_date: '2026-12-09T12:00:00Z', messages: 1, drafts_pending: 0 },
    { id: T1, customer: 'ann@example.com', subject: 'Order 12', last_date: '2026-12-09T11:00:00Z', messages: 2, drafts_pending: 1 },
  ],
}
const thread = {
  ok: true,
  thread: {
    id: T1, customer: 'ann@example.com', subject: 'Order 12',
    messages: [
      { message_id: '<a1@x>', from: 'ann@example.com', subject: 'Order 12', date: '2026-12-09T10:00:00Z' },
      { message_id: '<a2@x>', in_reply_to: '<a1@x>', from: 'ann@example.com', subject: 'Re: Order 12', date: '2026-12-09T11:00:00Z' },
    ],
  },
  drafts: [
    { humanoid: 'mail-bot', id: 'draft-1', to: 'ann@example.com', subject: 'Re: Order 12', body: 'It ships Monday.',
      in_reply_to: '<a2@x>', created_at: '2026-12-09T11:05:00Z', attachments: ['label.pdf'], approved: false, digest: DIGEST },
  ],
}

function routes(over: Record<string, unknown> = {}) {
  web.fetch.mockImplementation(async (path: string) => {
    if (path in over) return over[path]
    if (path.startsWith('api/control/email/threads/')) return reply(thread)
    if (path.startsWith('api/control/email/threads')) return reply(list)
    return reply({ ok: true })
  })
}

async function openAnn() {
  render(<EmailThreadsView />)
  const table = await screen.findByRole('table', { name: 'E-mail threads' })
  fireEvent.click(within(table).getByRole('button', { name: 'Order 12' }))
  return screen.findByRole('region', { name: 'Draft draft-1 by mail-bot' })
}

beforeEach(() => {
  vi.clearAllMocks()
  routes()
})

describe('EmailThreadsView', () => {
  it('lists threads per customer with pending drafts', async () => {
    render(<EmailThreadsView />)
    const table = await screen.findByRole('table', { name: 'E-mail threads' })
    expect(web.fetch).toHaveBeenCalledWith('api/control/email/threads')
    const ann = within(table).getByText('ann@example.com').closest('tr')!
    expect(within(ann).getByText('Order 12')).toBeTruthy()
    expect(within(ann).getByText('1 draft waiting')).toBeTruthy()
    const bob = within(table).getByText('bob@example.com').closest('tr')!
    expect(within(bob).queryByText(/draft waiting/)).toBeNull()
  })

  it('filters by customer', async () => {
    render(<EmailThreadsView />)
    await screen.findByRole('table', { name: 'E-mail threads' })
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'ann@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(web.fetch).toHaveBeenLastCalledWith('api/control/email/threads?customer=ann%40example.com'))
  })

  it('opens a thread: headers, the draft and its attachment names', async () => {
    const draft = await openAnn()
    expect(web.fetch).toHaveBeenCalledWith(`api/control/email/threads/${T1}`)
    expect(screen.getByRole('list', { name: 'Messages' }).querySelectorAll('li')).toHaveLength(2)
    expect(within(draft).getByText('It ships Monday.')).toBeTruthy()
    expect(within(draft).getByText('label.pdf')).toBeTruthy()
    expect(within(draft).getByText('Waiting for your yes')).toBeTruthy()
  })

  it('sends a draft only on the human yes', async () => {
    const draft = await openAnn()
    expect(web.fetch).not.toHaveBeenCalledWith(expect.stringContaining('/send'), expect.anything())
    fireEvent.click(within(draft).getByRole('button', { name: 'Yes, send' }))
    await waitFor(() =>
      expect(web.fetch).toHaveBeenCalledWith('api/control/email/drafts/mail-bot/draft-1/send', { ...JSON_POST, body: JSON.stringify({ digest: DIGEST }) }),
    )
    expect(await screen.findByText('Sent.')).toBeTruthy()
  })

  it('discards a draft', async () => {
    const draft = await openAnn()
    fireEvent.click(within(draft).getByRole('button', { name: 'Discard' }))
    await waitFor(() =>
      expect(web.fetch).toHaveBeenCalledWith('api/control/email/drafts/mail-bot/draft-1/discard', { ...JSON_POST, body: '{}' }),
    )
    expect(await screen.findByText('Discarded.')).toBeTruthy()
  })

  it('shows the server refusal (humanoid not running)', async () => {
    routes({ 'api/control/email/drafts/mail-bot/draft-1/send': reply({ ok: false, error: 'start the e-mail humanoid to send' }, 503) })
    const draft = await openAnn()
    fireEvent.click(within(draft).getByRole('button', { name: 'Yes, send' }))
    expect(await screen.findByText('start the e-mail humanoid to send')).toBeTruthy()
    expect(screen.queryByText('Sent.')).toBeNull()
  })

  it('says when this rysh has no e-mail threads route', async () => {
    routes({ 'api/control/email/threads': reply({}, 404) })
    render(<EmailThreadsView />)
    expect(await screen.findByText('This rysh has no e-mail thread view yet: update rysh.')).toBeTruthy()
  })

  it('shows the reload words when the draft changed', async () => {
    const words = 'the draft changed since you opened it: reload and look again'
    routes({ 'api/control/email/drafts/mail-bot/draft-1/send': reply({ ok: false, error: words }, 409) })
    const draft = await openAnn()
    fireEvent.click(within(draft).getByRole('button', { name: 'Yes, send' }))
    expect(await screen.findByText(words)).toBeTruthy()
    expect(screen.queryByText('Sent.')).toBeNull()
  })

  it('never says not sent when the humanoid did not answer', async () => {
    const words = 'no answer from the e-mail humanoid in 30s; the mail may have gone out: check the thread before pressing again'
    routes({ 'api/control/email/drafts/mail-bot/draft-1/send': reply({ ok: false, error: words }, 504) })
    const draft = await openAnn()
    fireEvent.click(within(draft).getByRole('button', { name: 'Yes, send' }))
    expect(await screen.findByText(words)).toBeTruthy()
    expect(within(draft).queryByRole('button', { name: 'Yes, send' })).toBeNull()
  })

  it('offers no send for a draft without a digest', async () => {
    const old = { ...thread, drafts: [{ ...thread.drafts[0], digest: undefined }] }
    routes({ [`api/control/email/threads/${T1}`]: reply(old) })
    const draft = await openAnn()
    expect(within(draft).queryByRole('button', { name: 'Yes, send' })).toBeNull()
    expect(within(draft).getByText('This rysh cannot check the draft before sending: update rysh.')).toBeTruthy()
  })

  it('a 504 without a JSON body also removes the yes (security-lead 16226 LOW-1)', async () => {
    routes({ 'api/control/email/drafts/mail-bot/draft-1/send': { status: 504, json: async () => { throw new Error('not json') } } })
    const draft = await openAnn()
    fireEvent.click(within(draft).getByRole('button', { name: 'Yes, send' }))
    expect(await screen.findByText('Unexpected reply from the rysh session (HTTP 504).')).toBeTruthy()
    expect(within(draft).queryByRole('button', { name: 'Yes, send' })).toBeNull()
  })

  it('a send that got no answer at all also removes the yes', async () => {
    routes()
    const base = web.fetch.getMockImplementation()!
    web.fetch.mockImplementation(async (path: string, init?: unknown) => {
      if (path === 'api/control/email/drafts/mail-bot/draft-1/send') throw new Error('network down')
      return base(path, init)
    })
    const draft = await openAnn()
    fireEvent.click(within(draft).getByRole('button', { name: 'Yes, send' }))
    expect(await screen.findByText('The rysh session did not answer.')).toBeTruthy()
    expect(within(draft).queryByRole('button', { name: 'Yes, send' })).toBeNull()
  })
})
