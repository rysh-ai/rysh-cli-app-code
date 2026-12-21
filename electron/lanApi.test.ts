// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { LAN_API_CHANNELS, makeLanApi, type IpcRendererLike, type LanAPI } from './lanApi'
import { LAN_ACTIVE, LAN_CLOSE, LAN_CLOSED, LAN_DIAL, LAN_FETCH, LAN_FORGET, LAN_FRAME, LAN_LEAVE, LAN_PAIR, LAN_ROUTES, LAN_SEND } from './lanBridge'

/** DESKTOP-REMOTE c4: the two members it adds (typed here so the RED compiles before they exist). */
type LanApiC4 = LanAPI & { active(routeId: string | null): Promise<unknown>; onLeave(cb: (...a: unknown[]) => void): () => void }

// Design 147 LAN-DOOR app b2b, the preload half (security-lead-rysh-code 16187 B-2, 16190): window.electronAPI.lan
// is six calls and two events on the bridge's own channels, nothing else; an event reaches the renderer without
// the ipc event object, and its unsubscribe removes the listener.

class FakeIpc implements IpcRendererLike {
  invoked: { channel: string; args: unknown[] }[] = []
  listeners = new Map<string, ((e: unknown, ...a: unknown[]) => void)[]>()
  async invoke(channel: string, ...args: unknown[]) {
    this.invoked.push({ channel, args })
    return { ok: true }
  }
  on(channel: string, fn: (e: unknown, ...a: unknown[]) => void) {
    this.listeners.set(channel, [...(this.listeners.get(channel) ?? []), fn])
  }
  removeListener(channel: string, fn: (e: unknown, ...a: unknown[]) => void) {
    this.listeners.set(channel, (this.listeners.get(channel) ?? []).filter((f) => f !== fn))
  }
  emit(channel: string, ...args: unknown[]) {
    for (const fn of this.listeners.get(channel) ?? []) fn({ sender: 'IPCEVENTMARKER' }, ...args)
  }
}

describe('lan preload api (B-2)', () => {
  it('is exactly eight calls and three events, each call on its bridge channel (lan:fetch: c2; lan:active, lan:leave: c4)', async () => {
    const ipc = new FakeIpc()
    const api = makeLanApi(ipc) as LanApiC4
    expect(Object.keys(api).sort()).toEqual(['active', 'close', 'dial', 'fetch', 'forget', 'onClosed', 'onFrame', 'onLeave', 'pair', 'routes', 'send'])
    expect(LAN_API_CHANNELS).toEqual({
      routes: LAN_ROUTES,
      pair: LAN_PAIR,
      dial: LAN_DIAL,
      send: LAN_SEND,
      close: LAN_CLOSE,
      forget: LAN_FORGET,
      fetch: LAN_FETCH,
      active: LAN_ACTIVE,
      frame: LAN_FRAME,
      closed: LAN_CLOSED,
      leave: LAN_LEAVE,
    })
    await api.routes()
    await api.pair('https://192.168.1.20:7443/#fp=x&pair=y&s=z')
    await api.dial('a'.repeat(32))
    await api.send(3, '{"type":"input"}')
    await api.close(3)
    await api.forget('a'.repeat(32))
    await api.fetch('a'.repeat(32), 'artifact', { pane: 'p', name: 'a.html' })
    expect(api.active, 'lan.active').toBeTypeOf('function')
    await api.active('a'.repeat(32))
    await api.active(null)
    expect(ipc.invoked).toEqual([
      { channel: LAN_ROUTES, args: [] },
      { channel: LAN_PAIR, args: ['https://192.168.1.20:7443/#fp=x&pair=y&s=z'] },
      { channel: LAN_DIAL, args: ['a'.repeat(32)] },
      { channel: LAN_SEND, args: [3, '{"type":"input"}'] },
      { channel: LAN_CLOSE, args: [3] },
      { channel: LAN_FORGET, args: ['a'.repeat(32)] },
      { channel: LAN_FETCH, args: ['a'.repeat(32), 'artifact', { pane: 'p', name: 'a.html' }] },
      { channel: LAN_ACTIVE, args: ['a'.repeat(32)] },
      { channel: LAN_ACTIVE, args: [null] },
    ])
  })

  it('an event reaches the callback without the ipc event, and its unsubscribe removes the listener', () => {
    const ipc = new FakeIpc()
    const api = makeLanApi(ipc)
    const frames: unknown[][] = []
    const closes: unknown[][] = []
    const offFrame = api.onFrame((...a) => void frames.push(a))
    const offClosed = api.onClosed((...a) => void closes.push(a))
    ipc.emit(LAN_FRAME, 3, '{"type":"layout"}')
    ipc.emit(LAN_CLOSED, 3, 1006)
    expect(frames).toEqual([[3, '{"type":"layout"}']])
    expect(closes).toEqual([[3, 1006]])
    expect(JSON.stringify([frames, closes])).not.toContain('IPCEVENTMARKER')
    offFrame()
    offClosed()
    expect(ipc.listeners.get(LAN_FRAME)).toEqual([])
    expect(ipc.listeners.get(LAN_CLOSED)).toEqual([])
  })

  it('DESKTOP-REMOTE c4: lan:leave reaches the callback with no arguments, and its unsubscribe removes the listener', () => {
    const ipc = new FakeIpc()
    const api = makeLanApi(ipc) as LanApiC4
    expect(api.onLeave, 'lan.onLeave').toBeTypeOf('function')
    const got: unknown[][] = []
    const off = api.onLeave((...a) => void got.push(a))
    ipc.emit(LAN_LEAVE, 'extra')
    expect(got).toEqual([[]])
    off()
    expect(ipc.listeners.get(LAN_LEAVE)).toEqual([])
  })
})
