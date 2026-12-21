import React, { useCallback, useEffect, useState } from 'react'
import { actOnDraft, loadEmailThread, loadEmailThreads } from '../utils/emailThreads'
import type { EmailDraft, EmailThread, EmailThreadSummary } from '../utils/emailThreads'

// EM-CONV b: per-customer e-mail threads with the agents' drafts. A draft goes
// out only when the human presses "Yes, send"; the session hands the yes to
// the live e-mail humanoid, which sends through its own approval gate.

const when = (iso: string) => (iso ? iso.replace('T', ' ').replace(/(\.\d+)?Z$/, 'Z') : '')

function DraftCard({ draft }: { draft: EmailDraft }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState('')
  // After no answer the mail may have gone out: no second yes from this card.
  const [unsure, setUnsure] = useState(false)
  const act = async (action: 'send' | 'discard') => {
    setBusy(true)
    setProblem('')
    const r = await actOnDraft(draft, action)
    setBusy(false)
    if (!r.ok) {
      setProblem(r.error)
      // No answer (504, or none at all): the mail may have gone out.
      if (r.status === 504 || r.status === undefined) setUnsure(true)
      return
    }
    setNote(action === 'send' ? 'Sent.' : 'Discarded.')
  }
  return (
    <section aria-label={`Draft ${draft.id} by ${draft.humanoid}`} className="border border-gray-700 rounded p-3 mt-2">
      <div className="text-xs text-gray-400">
        {draft.humanoid} · to {draft.to} · {when(draft.created_at)}
      </div>
      <div className="text-sm font-medium mt-1">{draft.subject}</div>
      <pre className="whitespace-pre-wrap text-sm mt-1">{draft.body}</pre>
      {draft.attachments.length > 0 && (
        <ul aria-label="Attachments" className="text-xs text-gray-400 mt-1">
          {draft.attachments.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}
      {note ? (
        <p className="text-sm text-green-400 mt-2">{note}</p>
      ) : unsure ? null : (
        <div className="flex items-center gap-2 mt-2">
          <span className="text-xs text-yellow-400">Waiting for your yes</span>
          {draft.digest ? (
            <button type="button" disabled={busy} onClick={() => act('send')}>Yes, send</button>
          ) : (
            <span className="text-xs text-gray-400">This rysh cannot check the draft before sending: update rysh.</span>
          )}
          <button type="button" disabled={busy} onClick={() => act('discard')}>Discard</button>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-red-400 mt-2">{problem}</p>}
    </section>
  )
}

export function EmailThreadsView() {
  const [customer, setCustomer] = useState('')
  const [filter, setFilter] = useState('')
  const [threads, setThreads] = useState<EmailThreadSummary[] | null>(null)
  const [problem, setProblem] = useState('')
  const [openId, setOpenId] = useState('')
  const [open, setOpen] = useState<{ thread: EmailThread; drafts: EmailDraft[] } | null>(null)
  const [openProblem, setOpenProblem] = useState('')

  useEffect(() => {
    let stopped = false
    loadEmailThreads(filter).then((r) => {
      if (stopped) return
      if (r.ok) {
        setThreads(r.value)
        setProblem('')
      } else {
        setThreads(null)
        setProblem(r.error)
      }
    })
    return () => {
      stopped = true
    }
  }, [filter])

  const loadOpen = useCallback(async (id: string) => {
    const r = await loadEmailThread(id)
    if (r.ok) {
      setOpen(r.value)
      setOpenProblem('')
    } else {
      setOpen(null)
      setOpenProblem(r.error)
    }
  }, [])

  useEffect(() => {
    if (openId) void loadOpen(openId)
  }, [openId, loadOpen])

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setFilter(customer)
  }

  return (
    <div className="p-4 text-gray-200">
      <h2 className="text-lg font-semibold mb-1">E-mail</h2>
      <p className="text-sm text-gray-400 mb-3">
        Conversations per customer. Drafts the agents wrote wait here; nothing is sent until you press Yes, send.
      </p>
      <form onSubmit={submit} className="flex items-end gap-2 mb-3">
        <label className="flex flex-col text-xs text-gray-400">
          Customer
          <input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="name@example.com" />
        </label>
        <button type="submit">Show</button>
      </form>
      {problem && <p role="alert" className="text-sm text-red-400">{problem}</p>}
      {threads && (
        <table aria-label="E-mail threads" className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500">
              <th>Customer</th>
              <th>Subject</th>
              <th>Messages</th>
              <th>Last</th>
              <th>Drafts</th>
            </tr>
          </thead>
          <tbody>
            {threads.map((t) => (
              <tr key={t.id}>
                <td>{t.customer}</td>
                <td>
                  <button type="button" onClick={() => setOpenId(t.id)}>{t.subject || '(no subject)'}</button>
                </td>
                <td>{t.messages}</td>
                <td>{when(t.last_date)}</td>
                <td>{t.drafts_pending > 0 ? `${t.drafts_pending} draft${t.drafts_pending === 1 ? '' : 's'} waiting` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {threads && threads.length === 0 && <p className="text-sm text-gray-400 mt-2">No e-mail threads yet.</p>}
      {openProblem && <p role="alert" className="text-sm text-red-400 mt-3">{openProblem}</p>}
      {open && (
        <div className="mt-4">
          <h3 className="font-medium">
            {open.thread.subject} · {open.thread.customer}
          </h3>
          <ul aria-label="Messages" className="text-sm mt-1">
            {open.thread.messages.map((m) => (
              <li key={m.message_id}>
                {when(m.date)} · {m.from} · {m.subject}
              </li>
            ))}
          </ul>
          {open.drafts.map((d) => (
            <DraftCard key={`${d.humanoid}/${d.id}`} draft={d} />
          ))}
        </div>
      )}
    </div>
  )
}
