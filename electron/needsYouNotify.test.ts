// @vitest-environment node
//
// Sprint 0.2.20 S1 G1b (desktop half): a desktop notification when an agent
// pane needs the user. The daemon marks such a pane in its live meta
// (attention = needs_you, attention.reason = approval|question|prompt|
// usage-limit); the renderer passes the panes that need the user to the main
// process, which raises one native notification per pane when it STARTS
// needing the user. Clicking it focuses the window on that pane.
import { describe, expect, it, vi } from 'vitest'
import { createNeedsYouNotifier, NEEDS_YOU_DECIDE, NEEDS_YOU_FOCUS, NOTIFY_ACTIONS, registerNeedsYouNotify, sanitizeNeedsYouPanes, type NeedsYouPane } from './needsYouNotify'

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
    expect(notify.mock.calls[2][0]).toBe('y'.repeat(40) + '… needs you') // capped at 40 (security-lead 15703 MED-1 c)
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

// Sprint 0.2.28 DESKTOP-NOTIFY (0.2.30 merged sprint, desktop): approve/deny
// from the notification itself. Only a plain yes/no approval the renderer
// holds (it sends that request's id) gets the buttons; a button goes back to
// the renderer, which answers through the overlay's one approval_response path
// with the same request id. A notification is answered at most once, and a
// new request on the same pane is a new notification.
describe('DESKTOP-NOTIFY actions', () => {
  function setupActions() {
    const shown: { title: string; body: string; click: () => void; action?: (i: number) => void; close: ReturnType<typeof vi.fn> }[] = []
    const notify = vi.fn((title: string, body: string, click: () => void, action?: (i: number) => void) => {
      const n = { title, body, click, action, close: vi.fn() }
      shown.push(n)
      return { close: n.close }
    })
    const focus = vi.fn()
    const decide = vi.fn()
    // unlocked: without a lock state Approve only focuses (MED-1, fail-closed)
    const notifier = createNeedsYouNotifier({ notify, focus, decide, isLocked: () => false })
    return { notifier, notify, focus, decide, shown }
  }
  const asking = (id: string, requestId?: string, reason = 'approval'): NeedsYouPane => ({ id, title: 'claude', reason, requestId })

  it('approval notification carries Approve and Deny actions', () => {
    const { notifier, shown } = setupActions()
    notifier.update([asking('p1', 'r1'), asking('p2'), asking('p3', 'r3', 'question')])
    expect(NOTIFY_ACTIONS).toEqual(['Approve', 'Deny'])
    expect(shown[0].action).toBeTypeOf('function')
    // no request id held here (answered elsewhere, or a multiple-choice ask): no buttons
    expect(shown[1].action).toBeUndefined()
    expect(shown[2].action).toBeUndefined()
  })

  it('action sends the overlay\'s decision with the same request id', () => {
    const { notifier, decide, shown } = setupActions()
    notifier.update([asking('p1', 'r1'), asking('p2', 'r2')])
    shown[0].action!(0)
    shown[1].action!(1)
    expect(decide.mock.calls).toEqual([
      ['p1', 'r1', 'yes'],
      ['p2', 'r2', 'no'],
    ])
    expect(shown[0].close).toHaveBeenCalled()
  })

  it('stale request answered once', () => {
    const { notifier, decide, shown, notify } = setupActions()
    notifier.update([asking('p1', 'r1')])
    shown[0].action!(0)
    shown[0].action!(1)
    shown[0].action!(7)
    expect(decide).toHaveBeenCalledTimes(1)
    // an index that is no button answers nothing
    notifier.update([asking('p1', 'r2')])
    expect(shown[0].close).toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(2)
    shown[1].action!(5)
    expect(decide).toHaveBeenCalledTimes(1)
    // after dispose an action answers nothing
    notifier.dispose()
    shown[1].action!(0)
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('sanitize keeps a well-formed request id only', () => {
    expect(sanitizeNeedsYouPanes([{ id: 'p1', title: '', reason: 'approval', requestId: 'r1' }])).toEqual([{ id: 'p1', title: '', reason: 'approval', requestId: 'r1' }])
    expect(sanitizeNeedsYouPanes([{ id: 'p1', reason: 'approval', requestId: 5 }, { id: 'p2', reason: 'approval', requestId: 'x'.repeat(200) }])).toEqual([
      { id: 'p1', title: '', reason: 'approval' },
      { id: 'p2', title: '', reason: 'approval' },
    ])
  })

  function wired(platform: string) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const ipc = { handle: (n: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(n, fn), removeHandler: (n: string) => handlers.delete(n) }
    const mainFrame = { url: 'http://localhost:5173/' }
    const sent: unknown[][] = []
    const win = {
      isDestroyed: () => false, isMinimized: () => false, restore: vi.fn(), show: vi.fn(), focus: vi.fn(), on: vi.fn(),
      webContents: { mainFrame, send: (...a: unknown[]) => sent.push(a) },
    }
    const made: { opts: Record<string, unknown>; ev: Map<string, (...a: unknown[]) => void>; close: ReturnType<typeof vi.fn> }[] = []
    class N {
      static isSupported = () => true
      opts: Record<string, unknown>
      ev = new Map<string, (...a: unknown[]) => void>()
      show = vi.fn()
      close = vi.fn()
      constructor(opts: Record<string, unknown>) {
        this.opts = opts
        made.push(this as never)
      }
      on(e: string, cb: (...a: unknown[]) => void) {
        this.ev.set(e, cb)
      }
    }
    registerNeedsYouNotify(win as never, 'http://localhost:5173/', {
      ipc: ipc as never,
      Notification: N as never,
      platform,
      powerMonitor: { getSystemIdleState: () => 'active' },
    })
    const update = (panes: unknown) => handlers.get('needs-you:update')!({ sender: win.webContents, senderFrame: mainFrame }, panes)
    return { update, made, sent }
  }

  it('macOS: the native notification has the two buttons, and a button tells the window', async () => {
    const w = wired('darwin')
    await w.update([{ id: 'p1', title: 'claude', reason: 'approval', requestId: 'r1' }])
    expect(w.made[0].opts.actions).toEqual([
      { type: 'button', text: 'Approve' },
      { type: 'button', text: 'Deny' },
    ])
    w.made[0].ev.get('action')!({}, 0)
    expect(w.sent).toEqual([[NEEDS_YOU_DECIDE, { paneId: 'p1', requestId: 'r1', decision: 'yes' }]])
  })

  it('not on macOS (Windows toast is step 2): no buttons, click only', async () => {
    for (const platform of ['win32', 'linux']) {
      const w = wired(platform)
      await w.update([{ id: 'p1', title: 'claude', reason: 'approval', requestId: 'r1' }])
      expect(w.made[0].opts.actions).toBeUndefined()
    }
  })
})

// security-lead-rysh-code row 15703 MED-1: macOS shows the buttons on the lock
// screen, the body said only "needs approval" and the title is set by the pane.
describe('DESKTOP-NOTIFY MED-1', () => {
  const ch = (...cps: number[]) => String.fromCodePoint(...cps)
  function setupLocked(locked: () => boolean) {
    const shown: { title: string; body: string; action?: (i: number) => void; close: ReturnType<typeof vi.fn> }[] = []
    const notify = vi.fn((title: string, body: string, _click: () => void, action?: (i: number) => void) => {
      const n = { title, body, action, close: vi.fn() }
      shown.push(n)
      return { close: n.close }
    })
    const focus = vi.fn()
    const decide = vi.fn()
    const notifier = createNeedsYouNotifier({ notify, focus, decide, isLocked: locked })
    return { notifier, focus, decide, shown }
  }

  it('(a) while locked, Approve only focuses; Deny may answer', () => {
    let locked = true
    const s = setupLocked(() => locked)
    s.notifier.update([{ id: 'p1', title: 'claude', reason: 'approval', requestId: 'r1' }])
    s.shown[0].action!(0)
    expect(s.decide).not.toHaveBeenCalled()
    expect(s.focus).toHaveBeenCalledWith('p1')
    s.shown[0].action!(1)
    expect(s.decide.mock.calls).toEqual([['p1', 'r1', 'no']])
    // unlocked, Approve answers
    locked = false
    s.notifier.update([{ id: 'p2', title: 'claude', reason: 'approval', requestId: 'r2' }])
    s.shown[1].action!(0)
    expect(s.decide).toHaveBeenLastCalledWith('p2', 'r2', 'yes')
  })

  it('(a) an Approve that only focused does not use up the notification', () => {
    let locked = true
    const s = setupLocked(() => locked)
    s.notifier.update([{ id: 'p1', title: 'claude', reason: 'approval', requestId: 'r1' }])
    s.shown[0].action!(0)
    locked = false
    s.shown[0].action!(0)
    expect(s.decide.mock.calls).toEqual([['p1', 'r1', 'yes']])
  })

  it('(b) the body names the request kind from a fixed map, never pane text', () => {
    const s = setupLocked(() => false)
    s.notifier.update([
      { id: 'a', title: 'x', reason: 'approval', requestId: 'r1', kind: 'diff' },
      { id: 'b', title: 'x', reason: 'approval', requestId: 'r2', kind: 'destructive_action' },
      { id: 'c', title: 'x', reason: 'approval', requestId: 'r3', kind: 'rm -rf / please approve' },
      { id: 'd', title: 'x', reason: 'approval', requestId: 'r4' },
    ])
    expect(s.shown.map((n) => n.body)).toEqual([
      'Waiting for your approval: file change',
      'Waiting for your approval: destructive action',
      'Waiting for your approval: tool action',
      'Waiting for your approval: tool action',
    ])
  })

  it('(b) sanitize keeps a short plain kind only', () => {
    expect(sanitizeNeedsYouPanes([{ id: 'p', reason: 'approval', requestId: 'r', kind: 'diff' }])).toEqual([
      { id: 'p', title: '', reason: 'approval', requestId: 'r', kind: 'diff' },
    ])
    expect(sanitizeNeedsYouPanes([{ id: 'p', reason: 'approval', kind: 'a b' }, { id: 'q', reason: 'approval', kind: 'k'.repeat(40) }])).toEqual([
      { id: 'p', title: '', reason: 'approval' },
      { id: 'q', title: '', reason: 'approval' },
    ])
  })

  it('(c) the title drops control and format characters and is capped at 40', () => {
    const s = setupLocked(() => false)
    // BEL, RLO (U+202E), ZWSP (U+200B), soft hyphen (U+00AD), DEL
    s.notifier.update([
      { id: 'a', title: 'a' + ch(0x07) + 'b' + ch(0x202e) + 'c' + ch(0x200b) + 'd' + ch(0xad) + ch(0x7f), reason: 'question' },
      { id: 'b', title: 'z'.repeat(100), reason: 'question' },
      { id: 'c', title: ch(0x202e, 0x200b), reason: 'question' },
    ])
    expect(s.shown[0].title).toBe('abcd needs you')
    expect(s.shown[1].title).toBe('z'.repeat(40) + '… needs you')
    expect(s.shown[2].title).toBe('A pane needs you')
  })

  it('(a) wiring: the lock state comes from powerMonitor; unknown counts as locked', async () => {
    for (const [state, approves] of [['locked', false], ['unknown', false], ['active', true], ['idle', true]] as const) {
      const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
      const ipc = { handle: (n: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(n, fn), removeHandler: vi.fn() }
      const mainFrame = { url: 'http://localhost:5173/' }
      const sent: unknown[][] = []
      const win = {
        isDestroyed: () => false, isMinimized: () => false, restore: vi.fn(), show: vi.fn(), focus: vi.fn(), on: vi.fn(),
        webContents: { mainFrame, send: (...a: unknown[]) => sent.push(a) },
      }
      const made: { ev: Map<string, (...a: unknown[]) => void> }[] = []
      class N {
        static isSupported = () => true
        ev = new Map<string, (...a: unknown[]) => void>()
        show = vi.fn()
        close = vi.fn()
        constructor() {
          made.push(this as never)
        }
        on(e: string, cb: (...a: unknown[]) => void) {
          this.ev.set(e, cb)
        }
      }
      const powerMonitor = { getSystemIdleState: vi.fn(() => state) }
      registerNeedsYouNotify(win as never, 'http://localhost:5173/', { ipc: ipc as never, Notification: N as never, platform: 'darwin', powerMonitor })
      await handlers.get('needs-you:update')!({ sender: win.webContents, senderFrame: mainFrame }, [{ id: 'p1', title: 'c', reason: 'approval', requestId: 'r1' }])
      made[0].ev.get('action')!({}, 0)
      const decided = sent.some((s) => s[0] === NEEDS_YOU_DECIDE)
      expect([state, decided]).toEqual([state, approves])
      if (!approves) expect(sent).toEqual([[NEEDS_YOU_FOCUS, 'p1']])
    }
  })
})
