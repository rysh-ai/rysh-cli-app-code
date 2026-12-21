// Sprint 0.2.20 S1 G1b (desktop half): a native notification when an agent
// pane starts needing the user. The renderer sends the panes that need the
// user now (from the daemon's live meta attention = needs_you); this module
// notifies once per pane and reason, closes the notification when the pane
// is answered, and focuses that pane on click. Electron's Notification and the
// window are injected, so the rules are tested without Electron.
//
// Sprint 0.2.28 DESKTOP-NOTIFY: a plain yes/no approval the window holds (the
// renderer sends its request id) gets Approve and Deny buttons. A button goes
// back to the window, which answers through the overlay's one
// approval_response path with that request id; main never answers itself. A
// notification is answered at most once. macOS only for now: Windows needs a
// toast with an activator (step 2).
//
// MED-1 (security-lead-rysh-code 15703): macOS shows the buttons on the lock
// screen, so while the screen is locked (or its state is unknown) Approve only
// focuses the pane and Deny may answer; the body names the request kind from a
// fixed map here, never pane text; the pane-set title loses control and format
// characters and is capped at 40.

export interface NeedsYouPane {
  id: string
  title: string
  reason: string
  /** Set only for a plain yes/no approval the window holds: the request the buttons answer. */
  requestId?: string
  /** The request's type (rysh-shared msg ApprovalType); shown only through KIND_TEXT. */
  kind?: string
}

export type NotifyDecision = 'yes' | 'no'

/** The buttons, in order: index 0 approves, 1 denies. */
export const NOTIFY_ACTIONS = ['Approve', 'Deny'] as const
const ACTION_DECISION: NotifyDecision[] = ['yes', 'no']
const MAX_REQUEST_ID = 128
const KIND_RE = /^[a-z0-9_.-]{1,32}$/

/** The only words a body may carry about a request (rysh-shared msg ApprovalType). */
const KIND_TEXT: Record<string, string> = {
  diff: 'file change',
  destructive_action: 'destructive action',
  choice: 'choice',
  question: 'question',
}

export interface ShownNotification {
  close: () => void
}

export interface NeedsYouNotifierDeps {
  /**
   * Show one notification; click is called when the user clicks it. action,
   * when given, is the button handler (index into NOTIFY_ACTIONS).
   */
  notify: (title: string, body: string, click: () => void, action?: (index: number) => void) => ShownNotification
  /** Bring the window forward and select the pane. */
  focus: (paneId: string) => void
  /** A button was pressed: the window answers that request. */
  decide?: (paneId: string, requestId: string, decision: NotifyDecision) => void
  /** True while the screen is locked (or its state is unknown): Approve then only focuses. */
  isLocked?: () => boolean
}

const REASON_TEXT: Record<string, string> = {
  approval: 'Waiting for your approval',
  question: 'Has a question for you',
  prompt: 'Waiting for your input',
  'usage-limit': 'Hit a usage limit',
}

const MAX_NAME = 40
/** Most panes the renderer may report in one update. */
export const MAX_NEEDS_YOU_PANES = 64

function paneName(title: string): string {
  const one = title
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
  if (!one) return 'A pane'
  return one.length > MAX_NAME ? one.slice(0, MAX_NAME) + '…' : one
}

export function createNeedsYouNotifier(deps: NeedsYouNotifierDeps) {
  const shown = new Map<string, { reason: string; requestId?: string; n: ShownNotification }>()
  let disposed = false

  return {
    update(panes: NeedsYouPane[]) {
      if (disposed) return
      const now = new Map(panes.map((p) => [p.id, p]))
      for (const [id, s] of shown) {
        const p = now.get(id)
        if (!p || p.reason !== s.reason || p.requestId !== s.requestId) {
          s.n.close()
          shown.delete(id)
        }
      }
      for (const p of panes) {
        if (shown.has(p.id)) continue
        const title = `${paneName(p.title)} needs you`
        let body = REASON_TEXT[p.reason] ?? 'Needs your attention'
        if (p.reason === 'approval' && p.requestId) body += ': ' + (KIND_TEXT[p.kind ?? ''] ?? 'tool action')
        const requestId = p.reason === 'approval' && deps.decide ? p.requestId : undefined
        let answered = false
        const entry: { reason: string; requestId?: string; n: ShownNotification } = { reason: p.reason, requestId: p.requestId, n: { close: () => {} } }
        const action = requestId
          ? (index: number) => {
              const decision = ACTION_DECISION[index]
              if (disposed || answered || !decision) return
              if (decision === 'yes' && (!deps.isLocked || deps.isLocked())) {
                deps.focus(p.id)
                return
              }
              answered = true
              entry.n.close()
              deps.decide!(p.id, requestId, decision)
            }
          : undefined
        entry.n = deps.notify(title, body, () => deps.focus(p.id), action)
        shown.set(p.id, entry)
      }
    },
    dispose() {
      disposed = true
      for (const s of shown.values()) s.n.close()
      shown.clear()
    },
  }
}

/** The renderer's IPC input, reduced to well-formed string fields and capped. */
export function sanitizeNeedsYouPanes(input: unknown): NeedsYouPane[] {
  if (!Array.isArray(input)) return []
  const out: NeedsYouPane[] = []
  for (const v of input) {
    if (out.length >= MAX_NEEDS_YOU_PANES) break
    if (!v || typeof v !== 'object') continue
    const o = v as Record<string, unknown>
    if (typeof o.id !== 'string' || o.id === '') continue
    out.push({
      id: o.id,
      title: typeof o.title === 'string' ? o.title : '',
      reason: typeof o.reason === 'string' ? o.reason : '',
      ...(typeof o.requestId === 'string' && o.requestId !== '' && o.requestId.length <= MAX_REQUEST_ID ? { requestId: o.requestId } : {}),
      ...(typeof o.kind === 'string' && KIND_RE.test(o.kind) ? { kind: o.kind } : {}),
    })
  }
  return out
}

// ---- Electron wiring --------------------------------------------------------
// Only the main app frame at the known renderer URL may update (web panes,
// child frames and a navigated window are refused), as for FaceTime.

interface IpcLike {
  handle: (name: string, fn: (event: SenderEvent, ...args: unknown[]) => unknown) => void
  removeHandler: (name: string) => void
}
interface SenderEvent {
  sender: unknown
  senderFrame: unknown
}
interface WindowLike {
  isDestroyed: () => boolean
  isMinimized: () => boolean
  restore: () => void
  show: () => void
  focus: () => void
  on: (event: 'closed', cb: () => void) => void
  webContents: { mainFrame: { url: string }; send: (channel: string, ...args: unknown[]) => void }
}
interface NotificationLike {
  show: () => void
  close: () => void
  on(event: 'click', cb: () => void): void
  on(event: 'action', cb: (event: unknown, index: number) => void): void
}
interface NotificationCtor {
  new (opts: { title: string; body: string; actions?: { type: 'button'; text: string }[] }): NotificationLike
  isSupported: () => boolean
}

export const NEEDS_YOU_UPDATE = 'needs-you:update'
export const NEEDS_YOU_FOCUS = 'needs-you:focus'
/** main -> window: a notification button, {paneId, requestId, decision}. */
export const NEEDS_YOU_DECIDE = 'needs-you:decide'

export function registerNeedsYouNotify(
  win: WindowLike,
  rendererURL: string,
  deps: {
    ipc: IpcLike
    Notification: NotificationCtor
    platform?: string
    /** Electron's powerMonitor; without it the screen counts as locked (Approve only focuses). */
    powerMonitor?: { getSystemIdleState: (idleThreshold: number) => string }
  },
): void {
  const expectedURL = new URL(rendererURL).href
  // Electron's notification buttons work on macOS only.
  const buttons = (deps.platform ?? process.platform) === 'darwin'
  const notifier = createNeedsYouNotifier({
    notify: (title, body, click, action) => {
      if (!deps.Notification.isSupported()) return { close: () => {} }
      const withButtons = buttons && action !== undefined
      const n = new deps.Notification(
        withButtons ? { title, body, actions: NOTIFY_ACTIONS.map((text) => ({ type: 'button' as const, text })) } : { title, body },
      )
      n.on('click', click)
      if (withButtons) {
        const press = action
        n.on('action', (_event, index) => press(index))
      }
      n.show()
      return { close: () => n.close() }
    },
    focus: (paneId) => {
      if (win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.webContents.send(NEEDS_YOU_FOCUS, paneId)
    },
    decide: buttons
      ? (paneId, requestId, decision) => {
          if (win.isDestroyed()) return
          win.webContents.send(NEEDS_YOU_DECIDE, { paneId, requestId, decision })
        }
      : undefined,
    // Only a known unlocked state lets Approve answer; locked, unknown or an error does not.
    isLocked: () => {
      try {
        const s = deps.powerMonitor?.getSystemIdleState(60)
        return s !== 'active' && s !== 'idle'
      } catch {
        return true
      }
    },
  })
  deps.ipc.handle(NEEDS_YOU_UPDATE, (event, panes) => {
    if (
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      win.webContents.mainFrame.url !== expectedURL
    ) {
      throw new Error('Notifications are only available in the Rysh desktop window.')
    }
    notifier.update(sanitizeNeedsYouPanes(panes))
  })
  win.on('closed', () => {
    notifier.dispose()
    deps.ipc.removeHandler(NEEDS_YOU_UPDATE)
  })
}
