// remoteSession.ts — DESKTOP-REMOTE c4 (design 147 slice c4; plan out/desktop-remote/c4-plan.md,
// security-lead-rysh-code 17094 LC-1..LC-3).
//
// Main's own record of the remote session each app window shows. The renderer names a route id only (lan:active);
// the session and host come from the lan door's record. Main uses the record to refuse what would act on THIS Mac's
// daemon while the user drives another machine (Restart, Detach, company connect), and to title the window.

/** A remote session as main knows it: the route id, and session + host from the lan door's own record. */
export interface RemoteRouteInfo {
  id: string
  session: string
  host: string
}

export type RemoteAction = 'restart' | 'detach' | 'company'

/** L-2 / L-3 / L-8: what main answers when an action is asked for on a remote session. */
export const REMOTE_ACTION_REFUSED: Readonly<Record<RemoteAction, string>> = Object.freeze({
  restart: 'Restart Daemon is not available on a remote session',
  detach: 'Detach Session is not available on a remote session',
  company: 'Company connect is not available on a remote session',
})

const TITLE_PART_MAX = 64
// LC-1: every control (Cc) and format (Cf) character: bidi overrides and isolates, zero-width marks, soft hyphen.
const UNSEEN = /[\p{Cc}\p{Cf}]/gu

/** LC-1: a session or host name fit for a window title. */
export function cleanTitlePart(s: unknown): string {
  if (typeof s !== 'string') return ''
  return Array.from(s.replace(UNSEEN, '')).slice(0, TITLE_PART_MAX).join('')
}

/** L-5: the window title on a remote session, or null when there is none (main gives the old title back). */
export function remoteTitle(label: string | null | undefined, route: RemoteRouteInfo | null): string | null {
  if (!route) return null
  const where = `${cleanTitlePart(route.session) || '?'} on ${cleanTitlePart(route.host) || '?'}`
  return label ? `Rysh — ${label} — ${where}` : where
}

/** The parts of a window's webContents the LC-2 watch uses. */
export interface WatchedContents {
  id: number
  on(event: string, fn: (...args: any[]) => void): unknown
}

/** True for a did-start-navigation that replaces the main document (a reload too), in either event form. */
function mainDocumentNavigation(args: unknown[]): boolean {
  const d = args[0] as { isMainFrame?: unknown; isSameDocument?: unknown } | undefined
  if (d && typeof d === 'object' && typeof d.isMainFrame === 'boolean') {
    return d.isMainFrame && d.isSameDocument !== true
  }
  // (event, url, isInPlace, isMainFrame)
  return args[3] === true && args[2] !== true
}

/** L-1 + LC-3: the remote session of each app window, by webContents id. */
export class RemoteSessions {
  private readonly byWindow = new Map<number, RemoteRouteInfo>()
  private readonly watched = new Set<number>()
  private readonly listeners: ((windowId: number, route: RemoteRouteInfo | null) => void)[] = []

  set(windowId: number, route: RemoteRouteInfo | null): void {
    const old = this.byWindow.get(windowId) ?? null
    const next = route ? { id: route.id, session: route.session, host: route.host } : null
    if (old === null && next === null) return
    if (old && next && old.id === next.id && old.session === next.session && old.host === next.host) return
    if (next) this.byWindow.set(windowId, next)
    else this.byWindow.delete(windowId)
    for (const cb of this.listeners) cb(windowId, next ? { ...next } : null)
  }

  get(windowId: number): RemoteRouteInfo | null {
    const r = this.byWindow.get(windowId)
    return r ? { ...r } : null
  }

  forgetRoute(routeId: string): void {
    for (const [w, r] of [...this.byWindow]) if (r.id === routeId) this.set(w, null)
  }

  onChange(cb: (windowId: number, route: RemoteRouteInfo | null) => void): void {
    this.listeners.push(cb)
  }

  /** LC-2: a reload, crash or main-frame navigation of the window clears its remote session. */
  watch(wc: WatchedContents): void {
    if (this.watched.has(wc.id)) return
    this.watched.add(wc.id)
    const id = wc.id
    wc.on('did-start-navigation', (...args: unknown[]) => {
      if (mainDocumentNavigation(args)) this.set(id, null)
    })
    wc.on('render-process-gone', () => this.set(id, null))
    wc.on('destroyed', () => {
      this.set(id, null)
      this.watched.delete(id)
    })
  }
}
