import { LanDoorError, type LanRouteInfo } from './lanDoor'
import { lanFetchRequest } from './lanFetch'
import { parsePairingLink, type LanPairing } from './lanPin'

/**
 * Design 147 LAN-DOOR app b: the ipc bridge between the renderer and the main-process lan door
 * (security-lead-rysh-code 16153 L-4). The renderer pastes a pairing link, lists learned routes, and dials one by
 * its id; it never names a host, URL or token and never receives the token. Frames cross as strings on numbered
 * channels; a channel belongs to the window (webContents) that dialed it, and closes with it. A failure crosses as
 * its LanDoorError code only.
 *
 * Every call is refused unless opts.trusted passes the caller (the main frame of an app window on the app's own
 * renderer, 16187 B-2), and lan:send takes at most LAN_MAX_FRAME bytes. A dialed socket that gets no channel (one
 * the bridge cannot use, or one whose window closed while it was dialing) is closed, never left open (B-1).
 */

export const LAN_ROUTES = 'lan:routes'
export const LAN_PAIR = 'lan:pair'
export const LAN_DIAL = 'lan:dial'
export const LAN_SEND = 'lan:send'
export const LAN_CLOSE = 'lan:close'
export const LAN_FORGET = 'lan:forget'
/** DESKTOP-REMOTE c4 L-1: the renderer names the route it now shows, or null. */
export const LAN_ACTIVE = 'lan:active'
/** DESKTOP-REMOTE c4 L-3 / L-7: main tells the renderer to leave the remote session (back to this Mac). */
export const LAN_LEAVE = 'lan:leave'
/** DESKTOP-REMOTE c2: renderer -> main (routeId, op, args): one REST call from the fixed table (lanFetch.ts). */
export const LAN_FETCH = 'lan:fetch'
/** main -> window: (channel, frame). */
export const LAN_FRAME = 'lan:frame'
/** main -> window: (channel, close code), once per channel. */
export const LAN_CLOSED = 'lan:closed'
/** The largest frame lan:send takes, in UTF-8 bytes (security-lead-rysh-code 16187 B-2). */
export const LAN_MAX_FRAME = 1 << 20

/** What the WebSocket adapter makes of a pin-checked socket (LanDoorOptions.upgrade). */
export interface BridgedSocket {
  send(data: string): void
  close(): void
  onMessage(fn: (data: string) => void): void
  onClose(fn: (code: number) => void): void
}

export interface LanDoorLike {
  routes(): LanRouteInfo[]
  pair(p: LanPairing): Promise<LanRouteInfo>
  dial(id: string): Promise<unknown>
  forget(id: string): void
  request(id: string, method: 'GET' | 'POST', path: string): Promise<{ status: number; json: unknown }>
}

export interface SenderLike {
  id: number
  send(channel: string, ...args: unknown[]): void
  once(event: 'destroyed', fn: () => void): void
  isDestroyed(): boolean
}

export interface LanIpcEvent {
  sender: SenderLike
  senderFrame?: unknown
}

export interface IpcLike {
  handle(channel: string, fn: (e: LanIpcEvent, ...args: unknown[]) => unknown): void
}

export interface LanBridgeOptions {
  /** True only for the main frame of an app window showing the app's own renderer (16187 B-2). */
  trusted(e: LanIpcEvent): boolean
  /** DESKTOP-REMOTE c3: after a route is forgotten (its web panes and partitions are cleared). */
  onForget?(id: string): void
  /** DESKTOP-REMOTE c4 L-1: the route a window now shows (from the door record), or null. */
  onActive?(windowId: number, route: { id: string; session: string; host: string } | null): void
}

/**
 * The trusted check main passes to registerLanBridge (security-lead-rysh-code 16190): the caller is the main frame
 * of an app window (fromWebContents finds one) and that frame shows the app renderer: protocol, host and path equal
 * the parsed rendererURL exactly, never a prefix (search and hash may differ).
 */
export function lanTrusted(rendererURL: string, fromWebContents: (wc: unknown) => unknown): (e: LanIpcEvent) => boolean {
  const want = samePage(rendererURL)
  return (e) => {
    try {
      const main = (e.sender as unknown as { mainFrame?: { url?: unknown } }).mainFrame
      if (want === null || !main || e.senderFrame !== main || !fromWebContents(e.sender)) return false
      return typeof main.url === 'string' && samePage(main.url) === want
    } catch {
      return false
    }
  }
}

/** protocol//host/path of a URL (no search, no hash), or null when it does not parse. */
function samePage(u: string): string | null {
  try {
    const x = new URL(u)
    return `${x.protocol}//${x.host}${x.pathname}`
  } catch {
    return null
  }
}

type Reply = { ok: true; [k: string]: unknown } | { ok: false; code: string }

const failed = (err: unknown): Reply => ({ ok: false, code: err instanceof LanDoorError ? err.code : 'failed' })
const route = (r: LanRouteInfo) => ({ id: r.id, session: r.session, host: r.host })

/** Close whatever dial() gave back that will not get a channel. */
function drop(s: unknown): void {
  const o = s as { close?: unknown; destroy?: unknown } | null
  try {
    if (o && typeof o.close === 'function') o.close()
    else if (o && typeof o.destroy === 'function') o.destroy()
  } catch {
    /* already closed */
  }
}

function isBridged(s: unknown): s is BridgedSocket {
  const o = s as Partial<BridgedSocket> | null
  return !!o && typeof o.send === 'function' && typeof o.close === 'function' && typeof o.onMessage === 'function' && typeof o.onClose === 'function'
}

export function registerLanBridge(ipcIn: IpcLike, door: LanDoorLike, opts: LanBridgeOptions): { closeAll(): void } {
  const ipc: IpcLike = {
    handle: (channel, fn) =>
      ipcIn.handle(channel, (e, ...args) => {
        let ok = false
        try {
          ok = opts.trusted(e) === true
        } catch {
          ok = false
        }
        return ok ? fn(e, ...args) : { ok: false, code: 'not_app_window' }
      }),
  }
  let next = 1
  const channels = new Map<number, { owner: number; sock: BridgedSocket }>()
  const watched = new Set<number>()

  const own = (sender: SenderLike, ch: unknown) => {
    const c = typeof ch === 'number' ? channels.get(ch) : undefined
    return c && c.owner === sender.id ? c : undefined
  }

  const watch = (sender: SenderLike) => {
    if (watched.has(sender.id)) return
    watched.add(sender.id)
    sender.once('destroyed', () => {
      watched.delete(sender.id)
      for (const [ch, c] of channels) {
        if (c.owner !== sender.id) continue
        channels.delete(ch)
        try {
          c.sock.close()
        } catch {
          /* already closed */
        }
      }
    })
  }

  ipc.handle(LAN_ROUTES, (): Reply => ({ ok: true, routes: door.routes().map(route) }))

  ipc.handle(LAN_PAIR, async (_e, link): Promise<Reply> => {
    const p = typeof link === 'string' ? parsePairingLink(link) : null
    if (!p) return { ok: false, code: 'not_a_pairing_link' }
    try {
      return { ok: true, route: route(await door.pair(p)) }
    } catch (err) {
      return failed(err)
    }
  })

  ipc.handle(LAN_DIAL, async (e, id): Promise<Reply> => {
    if (typeof id !== 'string') return { ok: false, code: 'unknown_route' }
    let sock: unknown
    try {
      sock = await door.dial(id)
    } catch (err) {
      return failed(err)
    }
    const sender = e.sender
    if (!isBridged(sock) || sender.isDestroyed()) {
      drop(sock)
      return { ok: false, code: 'failed' }
    }
    const ch = next++
    channels.set(ch, { owner: sender.id, sock })
    sock.onMessage((data) => {
      if (channels.get(ch)?.sock === sock) sender.send(LAN_FRAME, ch, data)
    })
    sock.onClose((code) => {
      if (channels.get(ch)?.sock !== sock) return
      channels.delete(ch)
      sender.send(LAN_CLOSED, ch, code)
    })
    watch(sender)
    return { ok: true, channel: ch }
  })

  ipc.handle(LAN_SEND, (e, ch, data): Reply => {
    const c = own(e.sender, ch)
    if (!c) return { ok: false, code: 'unknown_channel' }
    if (typeof data !== 'string') return { ok: false, code: 'bad_frame' }
    // A string's UTF-16 length never exceeds its UTF-8 byte length, so the cheap test goes first.
    if (data.length > LAN_MAX_FRAME || Buffer.byteLength(data, 'utf-8') > LAN_MAX_FRAME) return { ok: false, code: 'frame_too_large' }
    try {
      c.sock.send(data)
    } catch {
      return { ok: false, code: 'failed' }
    }
    return { ok: true }
  })

  ipc.handle(LAN_CLOSE, (e, ch): Reply => {
    const c = own(e.sender, ch)
    if (!c) return { ok: false, code: 'unknown_channel' }
    channels.delete(ch as number)
    try {
      c.sock.close()
    } catch {
      /* already closed */
    }
    return { ok: true }
  })

  // DESKTOP-REMOTE c2 (17030, T2 3486): an operation, never a path; the reply is status + json as data (DR-3) and a
  // failure is a code (DR-6). Nothing is retried (C2-5).
  ipc.handle(LAN_FETCH, async (_e, id, op, args): Promise<Reply> => {
    if (typeof id !== 'string') return { ok: false, code: 'unknown_route' }
    const req = lanFetchRequest(op, args)
    if (!req) return { ok: false, code: 'not_allowed' }
    try {
      const r = await door.request(id, req.method, req.path)
      return { ok: true, status: r.status, json: r.json }
    } catch (err) {
      return failed(err)
    }
  })

  ipc.handle(LAN_FORGET, (_e, id): Reply => {
    if (typeof id !== 'string') return { ok: false, code: 'unknown_route' }
    door.forget(id)
    opts.onForget?.(id)
    return { ok: true }
  })

  // DESKTOP-REMOTE c4 L-1: the renderer names the route it now shows (or null). Main hears the door's own record for
  // it; nothing else the renderer sends is used.
  ipc.handle(LAN_ACTIVE, (e, id): Reply => {
    if (id === null) {
      opts.onActive?.(e.sender.id, null)
      return { ok: true }
    }
    if (typeof id !== 'string') return { ok: false, code: 'unknown_route' }
    const known = door.routes().find((r) => r.id === id)
    if (!known) return { ok: false, code: 'unknown_route' }
    opts.onActive?.(e.sender.id, route(known))
    return { ok: true }
  })

  // DESKTOP-REMOTE c4 L-4: Quit closes every open channel of every window.
  return {
    closeAll: () => {
      for (const [ch, c] of [...channels]) {
        channels.delete(ch)
        try {
          c.sock.close()
        } catch {
          /* already closed */
        }
      }
    },
  }
}
