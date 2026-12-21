// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanPins } from './lanPin'
import { LanDoor, type SafeStorageLike } from './lanDoor'
import { LAN_ACTIVE, LAN_CLOSE, LAN_CLOSED, LAN_DIAL, LAN_FORGET, LAN_FRAME, LAN_MAX_FRAME, LAN_PAIR, LAN_ROUTES, LAN_SEND, lanTrusted, registerLanBridge, type BridgedSocket } from './lanBridge'

// Design 147 LAN-DOOR app b, the bridge (security-lead-rysh-code 16153 L-4): the renderer reaches the main-process
// lan door over ipc and names a learned route id only. Nothing that crosses to the renderer (a reply or a pushed
// frame event) carries the device token, an error crosses as its code only, and a socket belongs to the window
// that dialed it.

const derA = Buffer.from(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }))
const fpA = createHash('sha256').update(derA).digest('hex')
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.TOKENMARKER9b1c.sig'
const LINK = `https://192.168.1.20:7443/#fp=${fpA}&pair=${'c0de'.repeat(8)}&s=work`

class FakeTls extends EventEmitter {
  getPeerCertificate() {
    return { raw: derA }
  }
  getProtocol() {
    return 'TLSv1.3'
  }
  write() {
    return true
  }
  destroy() {
    return this
  }
}

/** What the ws adapter hands the bridge: a socket with send/close and message/close events. */
class FakeBridged implements BridgedSocket {
  sent: string[] = []
  closed = false
  private msg: ((d: string) => void) | null = null
  private cls: ((c: number) => void) | null = null
  send(d: string) {
    this.sent.push(d)
  }
  close() {
    this.closed = true
  }
  onMessage(fn: (d: string) => void) {
    this.msg = fn
  }
  onClose(fn: (c: number) => void) {
    this.cls = fn
  }
  emitMessage(d: string) {
    this.msg?.(d)
  }
  emitClose(c: number) {
    this.cls?.(c)
  }
}

const xor = (b: Buffer) => Buffer.from(b.map((c) => c ^ 0x5a))
const storage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => xor(Buffer.from(s, 'utf-8')),
  decryptString: (b) => xor(b).toString('utf-8'),
}

class FakeSender {
  pushed: { channel: string; args: unknown[] }[] = []
  private gone: (() => void) | null = null
  private dead = false
  /** app = the main frame of an app window showing the app renderer (what the trusted check passes). */
  constructor(readonly id: number, readonly app = true) {}
  send(channel: string, ...args: unknown[]) {
    this.pushed.push({ channel, args })
  }
  once(_ev: 'destroyed', fn: () => void) {
    this.gone = fn
  }
  isDestroyed() {
    return this.dead
  }
  destroy() {
    this.dead = true
    this.gone?.()
  }
}

/** A dialed socket the adapter could not bridge: it has close() but no send/onMessage. */
class FakeRaw {
  closed = false
  close() {
    this.closed = true
  }
}

function rig(
  opts: {
    raw?: boolean
    onForget?: (id: string) => void
    onActive?: (windowId: number, route: { id: string; session: string; host: string } | null) => void
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'lanbridge-'))
  const sockets: FakeBridged[] = []
  const raws: FakeRaw[] = []
  let connects = 0
  const door = new LanDoor({
    file: join(dir, 'lan-door.json'),
    pins: new LanPins(join(dir, 'lan-pins.json')),
    safeStorage: storage,
    connect: () => {
      connects++
      const s = new FakeTls()
      setTimeout(() => s.emit('secureConnect'), 0)
      return s
    },
    post: async () => ({ status: 200, body: { token: TOKEN, expires_at: '2099-01-01T00:00:00Z' } }),
    upgrade: () => {
      if (opts.raw) {
        const w = new FakeRaw()
        raws.push(w)
        return w as never
      }
      const b = new FakeBridged()
      sockets.push(b)
      return b
    },
  })
  const handlers = new Map<string, (e: { sender: FakeSender }, ...a: unknown[]) => unknown>()
  const bridge = registerLanBridge({ handle: (ch, fn) => void handlers.set(ch, fn as never) }, door, {
    trusted: (e) => (e.sender as FakeSender).app,
    onForget: opts.onForget,
    onActive: opts.onActive,
  })
  const replies: unknown[] = []
  const call = async (sender: FakeSender, ch: string, ...a: unknown[]) => {
    const fn = handlers.get(ch)
    const r = fn ? await fn({ sender }, ...a) : { missing: ch }
    replies.push(r)
    return r as Record<string, unknown>
  }
  return { door, bridge, sockets, raws, call, replies, connects: () => connects }
}

const crossed = (r: ReturnType<typeof rig>, ...senders: FakeSender[]) => JSON.stringify([r.replies, senders.map((s) => s.pushed)])

describe('lan bridge L-4: the renderer names a route id; the token stays in main', () => {
  it('pairs from a link, dials by id, carries frames both ways, and no reply or push holds the token', async () => {
    const r = rig()
    const win = new FakeSender(1)
    const paired = await r.call(win, LAN_PAIR, LINK)
    expect(paired).toMatchObject({ ok: true, route: { session: 'work', host: '192.168.1.20' } })
    const id = (paired.route as { id: string }).id
    expect(await r.call(win, LAN_ROUTES)).toEqual({ ok: true, routes: [{ id, session: 'work', host: '192.168.1.20' }] })
    const dialed = await r.call(win, LAN_DIAL, id)
    expect(dialed).toEqual({ ok: true, channel: expect.any(Number) })
    const ch = dialed.channel as number
    r.sockets[0].emitMessage('{"type":"layout"}')
    expect(win.pushed).toContainEqual({ channel: LAN_FRAME, args: [ch, '{"type":"layout"}'] })
    expect(await r.call(win, LAN_SEND, ch, '{"type":"input"}')).toEqual({ ok: true })
    expect(r.sockets[0].sent).toEqual(['{"type":"input"}'])
    expect(crossed(r, win)).not.toContain('TOKENMARKER')
  })

  it('a host, a URL or a non-string is refused before any connection; a non-link does not pair', async () => {
    const r = rig()
    const win = new FakeSender(1)
    expect((await r.call(win, LAN_PAIR, LINK)).ok).toBe(true)
    const before = r.connects()
    for (const bad of ['192.168.1.20', 'https://192.168.1.20:7443', 'wss://192.168.1.20:7443/ws', 42, { id: 'x' }, undefined]) {
      expect(await r.call(win, LAN_DIAL, bad)).toMatchObject({ ok: false, code: 'unknown_route' })
    }
    expect(r.connects()).toBe(before)
    for (const bad of ['https://example.com/', 'not a link', 7]) {
      expect(await r.call(win, LAN_PAIR, bad)).toMatchObject({ ok: false, code: 'not_a_pairing_link' })
    }
  })

  it('a socket belongs to the window that dialed it', async () => {
    const r = rig()
    const a = new FakeSender(1)
    const b = new FakeSender(2)
    const id = ((await r.call(a, LAN_PAIR, LINK)).route as { id: string }).id
    const ch = (await r.call(a, LAN_DIAL, id)).channel as number
    expect(await r.call(b, LAN_SEND, ch, 'x')).toEqual({ ok: false, code: 'unknown_channel' })
    expect(await r.call(b, LAN_CLOSE, ch)).toEqual({ ok: false, code: 'unknown_channel' })
    expect(r.sockets[0].sent).toEqual([])
    expect(r.sockets[0].closed).toBe(false)
    r.sockets[0].emitMessage('frame')
    expect(b.pushed).toEqual([])
  })

  it('a closed socket tells its window once and frees the channel; a closed window closes its sockets', async () => {
    const r = rig()
    const win = new FakeSender(1)
    const id = ((await r.call(win, LAN_PAIR, LINK)).route as { id: string }).id
    const ch1 = (await r.call(win, LAN_DIAL, id)).channel as number
    r.sockets[0].emitClose(1006)
    expect(win.pushed.filter((p) => p.channel === LAN_CLOSED)).toEqual([{ channel: LAN_CLOSED, args: [ch1, 1006] }])
    expect(await r.call(win, LAN_SEND, ch1, 'x')).toEqual({ ok: false, code: 'unknown_channel' })
    await r.call(win, LAN_DIAL, id)
    win.destroy()
    expect(r.sockets[1].closed).toBe(true)
  })

  // The one test that pins the reply shape of a failure: ok and code, nothing else.
  it('a failure crosses as its code only, and forget takes the route away', async () => {
    const r = rig()
    const win = new FakeSender(1)
    const id = ((await r.call(win, LAN_PAIR, LINK)).route as { id: string }).id
    expect(await r.call(win, LAN_FORGET, id)).toEqual({ ok: true })
    expect(await r.call(win, LAN_ROUTES)).toEqual({ ok: true, routes: [] })
    const failed = await r.call(win, LAN_DIAL, id)
    expect(Object.keys(failed).sort()).toEqual(['code', 'ok'])
    expect(failed).toEqual({ ok: false, code: 'unknown_route' })
  })

  // DESKTOP-REMOTE c3: Forget also reaches the web panes (WebPaneManager.forgetRemote clears the route partitions).
  it('forget tells main the route id, after the route is gone; a refused forget tells nothing', async () => {
    const forgot: string[] = []
    const r = rig({ onForget: (fid) => forgot.push(fid) })
    const win = new FakeSender(1)
    const id = ((await r.call(win, LAN_PAIR, LINK)).route as { id: string }).id
    await r.call(win, LAN_FORGET, 42)
    expect(forgot).toEqual([])
    await r.call(win, LAN_FORGET, id)
    expect(forgot).toEqual([id])
    expect(await r.call(win, LAN_ROUTES)).toEqual({ ok: true, routes: [] })
  })
})

describe('DESKTOP-REMOTE c4 L-1 + L-4 (security-lead-rysh-code 17094)', () => {
  const active = () => {
    const seen: [number, unknown][] = []
    const r = rig({ onActive: (w, route) => seen.push([w, route]) })
    return { r, seen }
  }

  it('lan:active with a known route id tells main the door record (session, host), never what the renderer adds', async () => {
    const { r, seen } = active()
    const win = new FakeSender(4)
    const id = ((await r.call(win, LAN_PAIR, LINK)).route as { id: string }).id
    const door = ((await r.call(win, LAN_ROUTES)).routes as { id: string; session: string; host: string }[])[0]
    expect(await r.call(win, LAN_ACTIVE, id, { session: 'evil', host: 'evil' })).toEqual({ ok: true })
    expect(seen).toEqual([[4, { id, session: door.session, host: door.host }]])
    expect(door.session).toBe('work')
  })

  it('null clears it for that window', async () => {
    const { r, seen } = active()
    const win = new FakeSender(4)
    expect(await r.call(win, LAN_ACTIVE, null)).toEqual({ ok: true })
    expect(seen).toEqual([[4, null]])
  })

  it('an unknown id or a non-string is refused and changes nothing', async () => {
    const { r, seen } = active()
    const win = new FakeSender(4)
    await r.call(win, LAN_PAIR, LINK)
    for (const bad of ['f'.repeat(32), 42, undefined, { id: 'x' }, ['x']]) {
      expect(await r.call(win, LAN_ACTIVE, bad), String(bad)).toEqual({ ok: false, code: 'unknown_route' })
    }
    expect(seen).toEqual([])
  })

  it('an untrusted sender is refused before main hears anything', async () => {
    const { r, seen } = active()
    const app = new FakeSender(4)
    const id = ((await r.call(app, LAN_PAIR, LINK)).route as { id: string }).id
    expect(await r.call(new FakeSender(5, false), LAN_ACTIVE, id)).toEqual({ ok: false, code: 'not_app_window' })
    expect(seen).toEqual([])
  })

  it('L-4: closeAll closes every open channel of every window (Quit)', async () => {
    const r = rig()
    const a = new FakeSender(1)
    const b = new FakeSender(2)
    const id = ((await r.call(a, LAN_PAIR, LINK)).route as { id: string }).id
    await r.call(a, LAN_DIAL, id)
    await r.call(b, LAN_DIAL, id)
    expect(r.sockets).toHaveLength(2)
    r.bridge.closeAll()
    expect(r.sockets.map((s) => s.closed)).toEqual([true, true])
    expect(await r.call(a, LAN_SEND, 1, 'x')).toEqual({ ok: false, code: 'unknown_channel' })
  })
})

describe('lan bridge b2 (security-lead-rysh-code 16187 B-1, B-2)', () => {
  it('B-1: a dialed socket the bridge cannot use is closed, and no channel is made', async () => {
    const r = rig({ raw: true })
    const win = new FakeSender(1)
    const id = ((await r.call(win, LAN_PAIR, LINK)).route as { id: string }).id
    expect(await r.call(win, LAN_DIAL, id)).toEqual({ ok: false, code: 'failed' })
    expect(r.raws.map((w) => w.closed)).toEqual([true])
    expect(await r.call(win, LAN_SEND, 1, 'x')).toEqual({ ok: false, code: 'unknown_channel' })
  })

  it('B-1: a window closed while its dial waits gets no channel, and the socket is closed', async () => {
    const r = rig()
    const win = new FakeSender(1)
    const id = ((await r.call(win, LAN_PAIR, LINK)).route as { id: string }).id
    const dialing = r.call(win, LAN_DIAL, id)
    win.destroy()
    expect(await dialing).toEqual({ ok: false, code: 'failed' })
    expect(r.sockets.map((s) => s.closed)).toEqual([true])
    r.sockets[0].emitMessage('frame')
    expect(win.pushed).toEqual([])
  })

  it('B-2: a caller that is not the app renderer is refused on every call and never reaches the door', async () => {
    const r = rig()
    const app = new FakeSender(1)
    const id = ((await r.call(app, LAN_PAIR, LINK)).route as { id: string }).id
    const ch = (await r.call(app, LAN_DIAL, id)).channel as number
    const before = r.connects()
    const other = new FakeSender(1, false)
    const calls: [string, ...unknown[]][] = [[LAN_ROUTES], [LAN_PAIR, LINK], [LAN_DIAL, id], [LAN_SEND, ch, 'x'], [LAN_CLOSE, ch], [LAN_FORGET, id]]
    for (const [name, ...args] of calls) {
      expect(await r.call(other, name, ...args)).toEqual({ ok: false, code: 'not_app_window' })
    }
    expect(r.connects()).toBe(before)
    expect(r.sockets[0].sent).toEqual([])
    expect(r.sockets[0].closed).toBe(false)
    expect((await r.call(app, LAN_ROUTES)).routes).toEqual([{ id, session: 'work', host: '192.168.1.20' }])
  })

  it('B-2: lan:send takes a frame up to the cap in UTF-8 bytes and refuses a larger one', async () => {
    const r = rig()
    const win = new FakeSender(1)
    const id = ((await r.call(win, LAN_PAIR, LINK)).route as { id: string }).id
    const ch = (await r.call(win, LAN_DIAL, id)).channel as number
    expect(LAN_MAX_FRAME).toBe(1 << 20)
    const atCap = 'x'.repeat(LAN_MAX_FRAME)
    expect(await r.call(win, LAN_SEND, ch, atCap)).toEqual({ ok: true })
    const overInBytes = '\u00e9'.repeat(LAN_MAX_FRAME / 2 + 1)
    expect(await r.call(win, LAN_SEND, ch, overInBytes)).toEqual({ ok: false, code: 'frame_too_large' })
    expect(r.sockets[0].sent).toEqual([atCap])
  })
})

describe('lanTrusted (security-lead-rysh-code 16190 b2b): the app window main frame on the app renderer only', () => {
  const R = 'file:///Applications/Rysh.app/Contents/Resources/app.asar/out/renderer/index.html'
  const caller = (url: string, opts: { child?: boolean; window?: boolean } = {}) => {
    const mainFrame = { url }
    const sender = { id: 1, mainFrame, send: () => {}, once: () => {}, isDestroyed: () => false }
    const e = { sender, senderFrame: opts.child ? { url } : mainFrame }
    const fromWebContents = (wc: unknown) => (opts.window === false ? null : wc === sender ? { id: 9 } : null)
    return { e, fromWebContents }
  }
  const check = (rendererURL: string, url: string, opts?: { child?: boolean; window?: boolean }) => {
    const c = caller(url, opts)
    return lanTrusted(rendererURL, c.fromWebContents)(c.e as never)
  }

  it('passes the app window main frame on the renderer page (hash or search may differ)', () => {
    expect(check(R, R)).toBe(true)
    expect(check(R, `${R}#/lan`)).toBe(true)
    expect(check('http://localhost:5173/', 'http://localhost:5173/?x=1')).toBe(true)
  })

  it('refuses a child frame, a webContents with no app window, another page, a path prefix, another port, or a bad URL', () => {
    expect(check(R, R, { child: true })).toBe(false)
    expect(check(R, R, { window: false })).toBe(false)
    expect(check(R, 'file:///tmp/index.html')).toBe(false)
    expect(check(R, `${R}.evil`)).toBe(false)
    expect(check(R, `${R}/x`)).toBe(false)
    expect(check(R, 'https://example.com/index.html')).toBe(false)
    expect(check('http://localhost:5173/', 'http://localhost:5174/')).toBe(false)
    expect(check('http://localhost:5173/', 'http://localhost:5173/other')).toBe(false)
    expect(check(R, 'not a url')).toBe(false)
    expect(check('not a url', 'not a url')).toBe(false)
  })
})
