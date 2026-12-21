/**
 * Design 147 LAN-DOOR app b2b: the lan calls the preload exposes as window.electronAPI.lan
 * (security-lead-rysh-code 16187 B-2: six calls and two events, nothing else; DESKTOP-REMOTE c2 adds fetch, 17030; c4 adds
 * active and the leave event, 17094). It names channels by string so the
 * preload bundle never pulls in the main-process lan door; lanApi.test.ts holds these equal to lanBridge's.
 */

export const LAN_API_CHANNELS = {
  routes: 'lan:routes',
  pair: 'lan:pair',
  dial: 'lan:dial',
  send: 'lan:send',
  close: 'lan:close',
  forget: 'lan:forget',
  fetch: 'lan:fetch',
  active: 'lan:active',
  frame: 'lan:frame',
  closed: 'lan:closed',
  leave: 'lan:leave',
} as const

export type LanReply = { ok: true; [k: string]: unknown } | { ok: false; code: string }

export interface LanAPI {
  routes(): Promise<LanReply>
  pair(link: string): Promise<LanReply>
  dial(routeId: string): Promise<LanReply>
  send(channel: number, frame: string): Promise<LanReply>
  close(channel: number): Promise<LanReply>
  forget(routeId: string): Promise<LanReply>
  /** DESKTOP-REMOTE c2: one REST operation on a learned route; {ok, status, json} or {ok:false, code}. */
  fetch(routeId: string, op: string, args: Record<string, unknown>): Promise<LanReply>
  /** A frame on a dialed channel; returns the unsubscribe. */
  onFrame(cb: (channel: number, frame: string) => void): () => void
  /** A dialed channel closed (once per channel); returns the unsubscribe. */
  onClosed(cb: (channel: number, code: number) => void): () => void
  /** DESKTOP-REMOTE c4 L-1: tell main which route this window now shows (null = this Mac). */
  active(routeId: string | null): Promise<LanReply>
  /** DESKTOP-REMOTE c4 L-3 / L-7: main asks the window to leave the remote session; returns the unsubscribe. */
  onLeave(cb: () => void): () => void
}

export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, fn: (event: unknown, ...args: unknown[]) => void): unknown
  removeListener(channel: string, fn: (event: unknown, ...args: unknown[]) => void): unknown
}

export function makeLanApi(ipc: IpcRendererLike): LanAPI {
  const C = LAN_API_CHANNELS
  const call = (ch: string, ...a: unknown[]) => ipc.invoke(ch, ...a) as Promise<LanReply>
  const listen = <A extends unknown[]>(ch: string, cb: (...a: A) => void) => {
    // The ipc event object never reaches the renderer callback.
    const fn = (_e: unknown, ...a: unknown[]) => cb(...(a as A))
    ipc.on(ch, fn)
    return () => void ipc.removeListener(ch, fn)
  }
  return {
    routes: () => call(C.routes),
    pair: (link) => call(C.pair, link),
    dial: (routeId) => call(C.dial, routeId),
    send: (channel, frame) => call(C.send, channel, frame),
    close: (channel) => call(C.close, channel),
    forget: (routeId) => call(C.forget, routeId),
    fetch: (routeId, op, args) => call(C.fetch, routeId, op, args),
    onFrame: (cb) => listen<[number, string]>(C.frame, cb),
    onClosed: (cb) => listen<[number, number]>(C.closed, cb),
    active: (routeId) => call(C.active, routeId),
    onLeave: (cb) => listen<[]>(C.leave, () => cb()),
  }
}
