// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { LAN_WS_HANDSHAKE_MS, LAN_WS_MAX_PAYLOAD, lanUpgrade, type WsClientOptions, type WsLike } from './lanWs'

// Design 147 LAN-DOOR app b2b, the ws adapter (security-lead-rysh-code 16164 N-2, 16193): a client on the very
// pin-checked socket, no compression, capped payload, a handshake timeout, no redirects; the token protocol is
// never written anywhere; any failure before the upgrade is connect_failed and destroys the socket.

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.TOKENMARKER7c2d.sig'
const URL_ = 'wss://192.168.1.20:7443/ws?stream=1'
const PROTOCOLS = ['rysh-auth', `rysh-auth.${TOKEN}`]

class FakeTls {
  destroyed = false
  destroy() {
    this.destroyed = true
    return this
  }
  write() {
    return true
  }
}

class FakeWs extends EventEmitter implements WsLike {
  readyState = 0
  sent: string[] = []
  closed = false
  terminated = false
  send(d: string) {
    this.sent.push(d)
  }
  close() {
    this.closed = true
  }
  terminate() {
    this.terminated = true
  }
  open() {
    this.readyState = 1
    this.emit('open')
  }
}

function rig() {
  const made: { url: string; protocols: string[]; opts: WsClientOptions; ws: FakeWs }[] = []
  const up = lanUpgrade((url, protocols, opts) => {
    const ws = new FakeWs()
    made.push({ url, protocols, opts, ws })
    return ws
  })
  return { up, made }
}

/** Everything console would have printed while fn ran, each argument as its text (an Error shows its message). */
async function quiet<T>(fn: () => Promise<T>): Promise<{ out: string; value: T | Error }> {
  const seen: string[][] = []
  const keep = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug }
  for (const k of Object.keys(keep) as (keyof typeof keep)[]) console[k] = (...a: unknown[]) => void seen.push(a.map(String))
  try {
    // fn runs first: what it printed is read only after it settled.
    const value = await fn().catch((e: Error) => e)
    return { out: JSON.stringify(seen), value }
  } finally {
    Object.assign(console, keep)
  }
}

describe('lan ws adapter (N-2, 16193)', () => {
  it('opens a client on the pinned socket with the agreed options, and carries text frames both ways', async () => {
    const r = rig()
    const sock = new FakeTls()
    const p = r.up(sock as never, URL_, PROTOCOLS)
    expect(r.made).toHaveLength(1)
    const m = r.made[0]
    expect(m.url).toBe(URL_)
    expect(m.protocols).toEqual(PROTOCOLS)
    expect(m.opts.createConnection()).toBe(sock)
    expect({ ...m.opts, createConnection: null }).toEqual({
      perMessageDeflate: false,
      maxPayload: LAN_WS_MAX_PAYLOAD,
      handshakeTimeout: LAN_WS_HANDSHAKE_MS,
      followRedirects: false,
      createConnection: null,
    })
    m.ws.open()
    const b = await p
    const got: string[] = []
    const codes: number[] = []
    b.onMessage((d) => got.push(d))
    b.onClose((c) => codes.push(c))
    m.ws.emit('message', Buffer.from('{"type":"layout"}'), false)
    m.ws.emit('message', Buffer.from([0, 1, 2]), true)
    expect(got).toEqual(['{"type":"layout"}'])
    b.send('{"type":"input"}')
    expect(m.ws.sent).toEqual(['{"type":"input"}'])
    m.ws.emit('close', 1000)
    expect(codes).toEqual([1000])
    expect(sock.destroyed).toBe(false)
  })

  it.each([
    ['an error', (ws: FakeWs) => ws.emit('error', new Error(`bad protocol rysh-auth.${TOKEN}`))],
    ['a refused upgrade', (ws: FakeWs) => ws.emit('unexpected-response')],
    ['a close before open', (ws: FakeWs) => ws.emit('close', 1006)],
  ])('%s before the upgrade is connect_failed, destroys the socket, and prints nothing', async (_n, act) => {
    const r = rig()
    const sock = new FakeTls()
    const { out, value } = await quiet(async () => {
      const p = r.up(sock as never, URL_, PROTOCOLS)
      act(r.made[0].ws)
      return p
    })
    expect(value).toMatchObject({ code: 'connect_failed' })
    expect(String((value as Error).message)).not.toContain('TOKENMARKER')
    expect(sock.destroyed).toBe(true)
    expect(r.made[0].ws.terminated).toBe(true)
    expect(out).not.toContain('TOKENMARKER')
    expect(out).toBe('[]')
  })

  it('a send after the socket stopped being open throws, so the bridge answers failed', async () => {
    const r = rig()
    const p = r.up(new FakeTls() as never, URL_, PROTOCOLS)
    r.made[0].ws.open()
    const b = await p
    r.made[0].ws.readyState = 2
    expect(() => b.send('x')).toThrow()
    expect(r.made[0].ws.sent).toEqual([])
  })
})
