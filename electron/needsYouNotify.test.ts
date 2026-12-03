// @vitest-environment node
//
// Sprint 0.2.20 S1 G1b (desktop half): a desktop notification when an agent
// pane needs the user. The daemon marks such a pane in its live meta
// (attention = needs_you, attention.reason = approval|question|prompt|
// usage-limit); the renderer passes the panes that need the user to the main
// process, which raises one native notification per pane when it STARTS
// needing the user. Clicking it focuses the window on that pane.
import { describe, expect, it, vi } from 'vitest'
import { createNeedsYouNotifier, registerNeedsYouNotify, sanitizeNeedsYouPanes, type NeedsYouPane } from './needsYouNotify'

function setup() {
  const shown: { title: string; body: string; click: () => void; close: ReturnType<typeof vi.fn> }[] = []
  const notify = vi.fn((title: string, body: string, click: () => void) => {
    const n = { title, body, click, close: vi.fn() }
    shown.push(n)
    return { close: n.close }
  })
  const focus = vi.fn()
  const notifier = createNeedsYouNotifier({ notify, focus })
  return { notifier, notify, focus, shown }
}

const pane = (id: string, reason = 'approval', title = 'claude'): NeedsYouPane => ({ id, title, reason })

describe('createNeedsYouNotifier', () => {
  it('notifies once when a pane starts needing the user', () => {
    const { notifier, notify, shown } = setup()
    notifier.update([pane('p1')])
    expect(notify).toHaveBeenCalledTimes(1)
    expect(shown[0].title).toBe('claude needs you')
    expect(shown[0].body).toBe('Waiting for your approval')
  })

  it('does not notify again while the same pane keeps needing the user', () => {
    const { notifier, notify } = setup()
    notifier.update([pane('p1')])
    notifier.update([pane('p1')])
    notifier.update([pane('p1')])
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('notifies again after the pane was answered and needs the user again', () => {
    const { notifier, notify } = setup()
    notifier.update([pane('p1')])
    notifier.update([])
    notifier.update([pane('p1')])
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('closes the notification once the pane no longer needs the user', () => {
    const { notifier, shown } = setup()
    notifier.update([pane('p1')])
    notifier.update([])
    expect(shown[0].close).toHaveBeenCalledTimes(1)
  })

  it('notifies a second pane on its own', () => {
    const { notifier, notify } = setup()
    notifier.update([pane('p1')])
    notifier.update([pane('p1'), pane('p2', 'question', 'codex')])
    expect(notify).toHaveBeenCalledTimes(2)
    expect(notify.mock.calls[1][0]).toBe('codex needs you')
    expect(notify.mock.calls[1][1]).toBe('Has a question for you')
  })

  it('a new reason on the same pane is a new notification, and the old one closes', () => {
    const { notifier, notify, shown } = setup()
    notifier.update([pane('p1', 'approval')])
    notifier.update([pane('p1', 'usage-limit')])
    expect(notify).toHaveBeenCalledTimes(2)
    expect(notify.mock.calls[1][1]).toBe('Hit a usage limit')
    expect(shown[0].close).toHaveBeenCalledTimes(1)
  })

  it('click focuses the window on that pane', () => {
    const { notifier, focus, shown } = setup()
    notifier.update([pane('p1'), pane('p2')])
    shown[1].click()
    expect(focus).toHaveBeenCalledWith('p2')
  })

  it('maps each reason to its text, with a plain fallback', () => {
    const { notifier, notify } = setup()
    notifier.update([pane('a', 'approval'), pane('b', 'question'), pane('c', 'prompt'), pane('d', 'usage-limit'), pane('e', 'other')])
    expect(notify.mock.calls.map((c) => c[1])).toEqual([
      'Waiting for your approval',
      'Has a question for you',
      'Waiting for your input',
      'Hit a usage limit',
      'Needs your attention',
    ])
  })

  it('uses a plain name when the pane has no title, and one short line otherwise', () => {
    const { notifier, notify } = setup()
    notifier.update([{ id: 'p1', title: '', reason: 'approval' }])
    notifier.update([{ id: 'p1', title: '', reason: 'approval' }, { id: 'p2', title: '<b>x</b>\nsecond line', reason: 'approval' }])
    notifier.update([
      { id: 'p1', title: '', reason: 'approval' },
      { id: 'p2', title: '<b>x</b>\nsecond line', reason: 'approval' },
      { id: 'p3', title: 'y'.repeat(100), reason: 'approval' },
    ])
    expect(notify.mock.calls[0][0]).toBe('A pane needs you')
    // the OS renders it as plain text; line breaks become spaces
    expect(notify.mock.calls[1][0]).toBe('<b>x</b> second line needs you')
    expect(notify.mock.calls[2][0]).toBe('y'.repeat(60) + '… needs you')
  })

  it('dispose closes every open notification and stops notifying', () => {
    const { notifier, notify, shown } = setup()
    notifier.update([pane('p1'), pane('p2')])
    notifier.dispose()
    expect(shown.every((n) => n.close.mock.calls.length === 1)).toBe(true)
    notifier.update([pane('p3')])
    expect(notify).toHaveBeenCalledTimes(2)
  })
})

describe('sanitizeNeedsYouPanes (the IPC input from the renderer)', () => {
  it('keeps well-formed entries as strings', () => {
    expect(sanitizeNeedsYouPanes([{ id: 'p1', title: 't', reason: 'approval', extra: 1 }])).toEqual([{ id: 'p1', title: 't', reason: 'approval' }])
  })

  it('drops anything malformed and caps the list', () => {
    expect(sanitizeNeedsYouPanes(undefined)).toEqual([])
    expect(sanitizeNeedsYouPanes('x')).toEqual([])
    expect(sanitizeNeedsYouPanes([null, { id: '' }, { id: 5 }, { id: 'ok', title: 7, reason: null }])).toEqual([{ id: 'ok', title: '', reason: '' }])
    const many = Array.from({ length: 500 }, (_, i) => ({ id: `p${i}`, title: '', reason: '' }))
    expect(sanitizeNeedsYouPanes(many)).toHaveLength(64)
  })
})

// The main-process wiring, with fakes for ipcMain, the window and Notification.
describe('registerNeedsYouNotify', () => {
  const URL_ = 'http://localhost:5173/'
  function fakes() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = {
      handle: (name: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(name, fn),
      removeHandler: (name: string) => handlers.delete(name),
    }
    const winEvents = new Map<string, () => void>()
    const mainFrame = { url: URL_ }
    const sent: unknown[][] = []
    const win = {
      isDestroyed: () => false,
      isMinimized: vi.fn(() => true),
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      on: (ev: string, cb: () => void) => winEvents.set(ev, cb),
      webContents: { mainFrame, send: (...a: unknown[]) => sent.push(a) },
    }
    const made: { opts: { title: string; body: string }; click?: () => void; show: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = []
    class FakeNotification {
      static isSupported = () => true
      opts: { title: string; body: string }
      show = vi.fn()
      close = vi.fn()
      constructor(opts: { title: string; body: string }) {
        this.opts = opts
        made.push(this as never)
      }
      on(ev: string, cb: () => void) {
        if (ev === 'click') (this as unknown as { click: () => void }).click = cb
      }
    }
    const fromWindow = { sender: win.webContents, senderFrame: mainFrame }
    return { handlers, ipc, win, winEvents, sent, made, FakeNotification, fromWindow }
  }

  it('the window main frame may update; a notification is shown, and its click focuses the pane', async () => {
    const f = fakes()
    registerNeedsYouNotify(f.win as never, URL_, { ipc: f.ipc as never, Notification: f.FakeNotification as never })
    await f.handlers.get('needs-you:update')!(f.fromWindow, [{ id: 'p1', title: 'claude', reason: 'question' }])
    expect(f.made).toHaveLength(1)
    expect(f.made[0].opts).toMatchObject({ title: 'claude needs you', body: 'Has a question for you' })
    expect(f.made[0].show).toHaveBeenCalled()
    f.made[0].click!()
    expect(f.win.restore).toHaveBeenCalled()
    expect(f.win.show).toHaveBeenCalled()
    expect(f.win.focus).toHaveBeenCalled()
    expect(f.sent).toEqual([['needs-you:focus', 'p1']])
  })

  it('refuses another sender or frame (web panes, child frames, a navigated window)', async () => {
    const f = fakes()
    registerNeedsYouNotify(f.win as never, URL_, { ipc: f.ipc as never, Notification: f.FakeNotification as never })
    const update = f.handlers.get('needs-you:update')!
    expect(() => update({ sender: {}, senderFrame: f.win.webContents.mainFrame }, [{ id: 'p1' }])).toThrow()
    expect(() => update({ sender: f.win.webContents, senderFrame: { url: URL_ } }, [{ id: 'p1' }])).toThrow()
    f.win.webContents.mainFrame.url = 'https://evil.example/'
    expect(() => update({ sender: f.win.webContents, senderFrame: f.win.webContents.mainFrame }, [{ id: 'p1' }])).toThrow()
    expect(f.made).toHaveLength(0)
  })

  it('no notifications where the OS does not support them', async () => {
    const f = fakes()
    f.FakeNotification.isSupported = () => false
    registerNeedsYouNotify(f.win as never, URL_, { ipc: f.ipc as never, Notification: f.FakeNotification as never })
    await f.handlers.get('needs-you:update')!(f.fromWindow, [{ id: 'p1', title: 'x', reason: 'approval' }])
    expect(f.made).toHaveLength(0)
  })

  it('closing the window closes the notifications and removes the handler', async () => {
    const f = fakes()
    registerNeedsYouNotify(f.win as never, URL_, { ipc: f.ipc as never, Notification: f.FakeNotification as never })
    await f.handlers.get('needs-you:update')!(f.fromWindow, [{ id: 'p1', title: 'x', reason: 'approval' }])
    f.winEvents.get('closed')!()
    expect(f.made[0].close).toHaveBeenCalled()
    expect(f.handlers.has('needs-you:update')).toBe(false)
  })
})
