import { apiFetch } from './auth'

// EM-CONV b: the session's e-mail thread routes (rysh-cli internal/web/
// email_threads_api.go). Replies are checked field by field; a refusal keeps
// the server's own words.

export interface EmailThreadSummary {
  id: string
  customer: string
  subject: string
  last_date: string
  messages: number
  drafts_pending: number
}

export interface EmailThreadMessage {
  message_id: string
  in_reply_to?: string
  from: string
  subject: string
  date: string
}

export interface EmailDraft {
  humanoid: string
  id: string
  to: string
  subject: string
  body: string
  in_reply_to: string
  created_at: string
  attachments: string[]
  /** channels.DraftDigest of the draft shown; '' from a rysh that does not give one. */
  digest: string
}

export interface EmailThread {
  id: string
  customer: string
  subject: string
  messages: EmailThreadMessage[]
}

// status is the HTTP status of a refusal; it is absent when no answer came at all.
export type Result<T> = { ok: true; value: T } | { ok: false; error: string; status?: number }

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

async function call(path: string, init?: RequestInit): Promise<Result<Record<string, unknown>>> {
  let resp: Response
  try {
    resp = init ? await apiFetch(path, init) : await apiFetch(path)
  } catch {
    return { ok: false, error: 'The rysh session did not answer.' }
  }
  if (resp.status === 404 && path.startsWith('api/control/email/threads') && !path.startsWith('api/control/email/threads/')) {
    return { ok: false, error: 'This rysh has no e-mail thread view yet: update rysh.' }
  }
  let body: Record<string, unknown> = {}
  try {
    body = obj(await resp.json())
  } catch {
    return { ok: false, error: `Unexpected reply from the rysh session (HTTP ${resp.status}).`, status: resp.status }
  }
  if (body.ok !== true) {
    const e = str(body.error)
    return { ok: false, error: e || `The rysh session refused (HTTP ${resp.status}).`, status: resp.status }
  }
  return { ok: true, value: body }
}

export async function loadEmailThreads(customer: string): Promise<Result<EmailThreadSummary[]>> {
  const c = customer.trim()
  const r = await call(c ? `api/control/email/threads?customer=${encodeURIComponent(c)}` : 'api/control/email/threads')
  if (!r.ok) return r
  const threads = Array.isArray(r.value.threads) ? r.value.threads : []
  return {
    ok: true,
    value: threads.map(obj).filter((t) => str(t.id)).map((t) => ({
      id: str(t.id), customer: str(t.customer), subject: str(t.subject), last_date: str(t.last_date),
      messages: num(t.messages), drafts_pending: num(t.drafts_pending),
    })),
  }
}

export async function loadEmailThread(id: string): Promise<Result<{ thread: EmailThread; drafts: EmailDraft[] }>> {
  const r = await call(`api/control/email/threads/${encodeURIComponent(id)}`)
  if (!r.ok) return r
  const t = obj(r.value.thread)
  const messages = (Array.isArray(t.messages) ? t.messages : []).map(obj).map((m) => ({
    message_id: str(m.message_id), in_reply_to: str(m.in_reply_to) || undefined, from: str(m.from), subject: str(m.subject), date: str(m.date),
  }))
  const drafts = (Array.isArray(r.value.drafts) ? r.value.drafts : []).map(obj).filter((d) => str(d.humanoid) && str(d.id)).map((d) => ({
    humanoid: str(d.humanoid), id: str(d.id), to: str(d.to), subject: str(d.subject), body: str(d.body),
    in_reply_to: str(d.in_reply_to), created_at: str(d.created_at),
    attachments: Array.isArray(d.attachments) ? d.attachments.filter((a): a is string => typeof a === 'string') : [],
    digest: /^[0-9a-f]{64}$/.test(str(d.digest)) ? str(d.digest) : '',
  }))
  return { ok: true, value: { thread: { id: str(t.id), customer: str(t.customer), subject: str(t.subject), messages }, drafts } }
}

/**
 * The human yes (send) or a discard: the session hands it to the live e-mail
 * humanoid. A send carries the digest of the draft shown, so an edit made
 * after the page loaded is refused (security-lead 16220 M-1).
 */
export async function actOnDraft(d: EmailDraft, action: 'send' | 'discard'): Promise<Result<null>> {
  const body = action === 'send' ? JSON.stringify({ digest: d.digest }) : '{}'
  const r = await call(`api/control/email/drafts/${encodeURIComponent(d.humanoid)}/${encodeURIComponent(d.id)}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  })
  return r.ok ? { ok: true, value: null } : r
}
