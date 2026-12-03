// Sprint 0.2.20 S1 G1b (desktop half): a native notification when an agent
// pane starts needing the user. The renderer sends the panes that need the
// user now (from the daemon's live meta attention = needs_you); this module
// notifies once per pane and reason, closes the notification when the pane
// is answered, and focuses that pane on click. Electron's Notification and the
// window are injected, so the rules are tested without Electron.

export interface NeedsYouPane {
  id: string
  title: string
  reason: string
}

export interface ShownNotification {
  close: () => void
}

export interface NeedsYouNotifierDeps {
  /** Show one notification; click is called when the user clicks it. */
  notify: (title: string, body: string, click: () => void) => ShownNotification
  /** Bring the window forward and select the pane. */
  focus: (paneId: string) => void
}

const REASON_TEXT: Record<string, string> = {
  approval: 'Waiting for your approval',
  question: 'Has a question for you',
  prompt: 'Waiting for your input',
  'usage-limit': 'Hit a usage limit',
}

const MAX_NAME = 60
/** Most panes the renderer may report in one update. */
export const MAX_NEEDS_YOU_PANES = 64

function paneName(title: string): string {
  const one = title.replace(/[\r\n]+/g, ' ').trim()
  if (!one) return 'A pane'
  return one.length > MAX_NAME ? one.slice(0, MAX_NAME) + '…' : one
}

export function createNeedsYouNotifier(deps: NeedsYouNotifierDeps) {
  const shown = new Map<string, { reason: string; n: ShownNotification }>()
  let disposed = false

  return {
    update(panes: NeedsYouPane[]) {
      if (disposed) return
      const now = new Map(panes.map((p) => [p.id, p]))
      for (const [id, s] of shown) {
        const p = now.get(id)
        if (!p || p.reason !== s.reason) {
          s.n.close()
          shown.delete(id)
        }
      }
      for (const p of panes) {
        if (shown.has(p.id)) continue
        const title = `${paneName(p.title)} needs you`
        const body = REASON_TEXT[p.reason] ?? 'Needs your attention'
        shown.set(p.id, { reason: p.reason, n: deps.notify(title, body, () => deps.focus(p.id)) })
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
  on: (event: 'click', cb: () => void) => void
}
interface NotificationCtor {
  new (opts: { title: string; body: string }): NotificationLike
  isSupported: () => boolean
}

export const NEEDS_YOU_UPDATE = 'needs-you:update'
export const NEEDS_YOU_FOCUS = 'needs-you:focus'

export function registerNeedsYouNotify(
  win: WindowLike,
  rendererURL: string,
  deps: { ipc: IpcLike; Notification: NotificationCtor },
): void {
  const expectedURL = new URL(rendererURL).href
  const notifier = createNeedsYouNotifier({
    notify: (title, body, click) => {
      if (!deps.Notification.isSupported()) return { close: () => {} }
      const n = new deps.Notification({ title, body })
      n.on('click', click)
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
