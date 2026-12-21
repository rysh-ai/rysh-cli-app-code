// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanPins, parsePairingLink } from './lanPin'
import { LanDoor, type ConnectOptions, type PostRequest, type SafeStorageLike } from './lanDoor'

// Design 147 LAN-DOOR, app half (security-lead-rysh-code 16153): the lan socket lives in the main process. Its
// TLS connection is made first and handed on only when the leaf certificate's SHA-256 is the pin (L-1); the
// device token is kept encrypted with safeStorage, never as plain text (L-3); the renderer names a learned route
// id only and the token never leaves main (L-4); forget drops the pin and the token together (L-5). Pairing is
// code-only (L-2): the pairing code goes once to POST /api/auth/pair, never a password.

const tmp = () => mkdtempSync(join(tmpdir(), 'landoor-'))
const derA = Buffer.from(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }))
const derB = Buffer.from('another certificate, not the paired one')
const fpA = createHash('sha256').update(derA).digest('hex')
const code = 'c0de'.repeat(8)
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.TOKENMARKER7f3a.sig'
const pairing = parsePairingLink(`https://192.168.1.20:7443/#fp=${fpA}&pair=${code}&s=work`)!

/** A TLS socket after its handshake: the peer certificate and protocol it shows, and every byte written. */
class FakeSocket extends EventEmitter {
  writes: unknown[] = []
  destroyed = false
  constructor(
    private readonly der: Buffer,
    private readonly proto = 'TLSv1.3',
  ) {
    super()
  }
  getPeerCertificate() {
    return { raw: this.der }
  }
  getProtocol() {
    return this.proto
  }
  write(d: unknown) {
    this.writes.push(d)
    return true
  }
  end(d?: unknown) {
    if (d !== undefined) this.writes.push(d)
    return this
  }
  destroy() {
    this.destroyed = true
    return this
  }
}

/** safeStorage stand-in: XOR 0x5a, so the token never sits in the file as plain text. */
function storage(available = true, backend?: string): SafeStorageLike {
  const x = (b: Buffer) => Buffer.from(b.map((c) => c ^ 0x5a))
  return {
    isEncryptionAvailable: () => available,
    ...(backend ? { getSelectedStorageBackend: () => backend } : {}),
    encryptString: (s: string) => x(Buffer.from(s, 'utf-8')),
    decryptString: (b: Buffer) => x(b).toString('utf-8'),
  }
}

function rig(opts: { der?: Buffer; proto?: string; available?: boolean; backend?: string; status?: number; body?: unknown } = {}) {
  const dir = tmp()
  const file = join(dir, 'lan-door.json')
  const pins = new LanPins(join(dir, 'lan-pins.json'))
  const sockets: FakeSocket[] = []
  const connects: ConnectOptions[] = []
  const posts: PostRequest[] = []
  const upgrades: { socket: unknown; url: string; protocols: string[] }[] = []
  const door = new LanDoor({
    file,
    pins,
    safeStorage: storage(opts.available ?? true, opts.backend),
    connect: (o) => {
      connects.push(o)
      const s = new FakeSocket(opts.der ?? derA, opts.proto)
      sockets.push(s)
      setTimeout(() => s.emit('secureConnect'), 0)
      return s
    },
    post: async (_socket, req) => {
      posts.push(req)
      return { status: opts.status ?? 200, body: opts.body ?? { token: TOKEN, expires_at: '2099-01-01T00:00:00Z' } }
    },
    upgrade: (socket, url, protocols) => {
      upgrades.push({ socket, url, protocols })
      return { bridged: true }
    },
  })
  return { dir, file, pins, door, sockets, connects, posts, upgrades }
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }
async function settle<T>(p: () => Promise<T> | T): Promise<Settled<T>> {
  try {
    return { ok: true, value: await p() }
  } catch (error) {
    return { ok: false, error }
  }
}
const codeOf = (s: Settled<unknown>) => (s.ok ? 'ok' : ((s.error as { code?: string })?.code ?? String(s.error)))
const idOf = (s: Settled<unknown>) => (s.ok ? ((s.value as { id?: string })?.id ?? '') : '')

describe('LanDoor L-1: the pin is checked on the TLS socket before any byte', () => {
  it('pairs over TLS 1.3 to the pinned certificate with the code only, then dials /ws with the token', async () => {
    const r = rig()
    const paired = await settle(() => r.door.pair(pairing))
    expect(codeOf(paired)).toBe('ok')
    expect(r.connects[0]).toMatchObject({ host: '192.168.1.20', port: 7443, minVersion: 'TLSv1.3', rejectUnauthorized: false })
    expect(r.posts).toEqual([{ host: '192.168.1.20', port: 7443, path: '/api/auth/pair', body: { pair_code: code, device_name: expect.any(String) } }])
    expect(r.pins.pinsFor('192.168.1.20')).toEqual([fpA])
    const dialed = await settle(() => r.door.dial(idOf(paired)))
    expect(codeOf(dialed)).toBe('ok')
    expect(r.upgrades).toHaveLength(1)
    expect(r.upgrades[0].socket).toBe(r.sockets[1])
    expect(r.upgrades[0].url).toBe('wss://192.168.1.20:7443/ws?stream=1')
    expect(r.upgrades[0].protocols).toEqual(['rysh-auth', `rysh-auth.${TOKEN}`])
  })

  it('a certificate other than the pin: refused as changed, 0 bytes written, the socket destroyed', async () => {
    const r = rig()
    const paired = await settle(() => r.door.pair(pairing))
    // A pairing whose door shows a certificate other than the link's fingerprint.
    const changed = rig({ der: derB })
    const pairChanged = await settle(() => changed.door.pair(pairing))
    expect(codeOf(pairChanged)).toBe('certificate_changed')
    expect(changed.posts).toEqual([])
    expect(changed.sockets[0]?.writes).toEqual([])
    expect(changed.sockets[0]?.destroyed).toBe(true)
    expect(changed.pins.pinsFor('192.168.1.20')).toEqual([])

    // A paired route whose host changed its certificate.
    expect(codeOf(paired)).toBe('ok')
    r.sockets.length = 0
    const swap = new LanDoor({
      file: r.file,
      pins: r.pins,
      safeStorage: storage(),
      connect: () => {
        const s = new FakeSocket(derB)
        r.sockets.push(s)
        setTimeout(() => s.emit('secureConnect'), 0)
        return s
      },
      post: async () => ({ status: 500, body: {} }),
      upgrade: (socket, url, protocols) => {
        r.upgrades.push({ socket, url, protocols })
        return {}
      },
    })
    const dialed = await settle(() => swap.dial(idOf(paired)))
    expect(codeOf(dialed)).toBe('certificate_changed')
    expect(r.upgrades).toEqual([])
    expect(r.sockets[0]?.writes).toEqual([])
    expect(r.sockets[0]?.destroyed).toBe(true)
  })

  it('a door that speaks TLS 1.2 is refused before any byte', async () => {
    const r = rig({ proto: 'TLSv1.2' })
    const paired = await settle(() => r.door.pair(pairing))
    expect(codeOf(paired)).toBe('tls_version')
    expect(r.posts).toEqual([])
    expect(r.sockets[0]?.writes).toEqual([])
    expect(r.sockets[0]?.destroyed).toBe(true)
  })

  it('a refused pairing keeps no pin, no route and no token', async () => {
    const r = rig({ status: 401, body: { error: 'the pairing code is wrong, used or expired' } })
    const paired = await settle(() => r.door.pair(pairing))
    expect(codeOf(paired)).toBe('pair_refused')
    expect(r.pins.pinsFor('192.168.1.20')).toEqual([])
    expect(r.door.routes()).toEqual([])
  })
})

describe('LanDoor app b LOWs (security-lead-rysh-code 16164)', () => {
  it('N-1: a pair request that never answers times out: refused, the socket destroyed, no pin', async () => {
    const dir = tmp()
    const pins = new LanPins(join(dir, 'lan-pins.json'))
    const sockets: FakeSocket[] = []
    const door = new LanDoor({
      file: join(dir, 'lan-door.json'),
      pins,
      safeStorage: storage(),
      postTimeoutMs: 30,
      connect: () => {
        const s = new FakeSocket(derA)
        sockets.push(s)
        setTimeout(() => s.emit('secureConnect'), 0)
        return s
      },
      post: () => new Promise(() => {}),
      upgrade: () => ({}),
    })
    const paired = await settle(() => Promise.race([door.pair(pairing), new Promise((_, no) => setTimeout(() => no(new Error('no timeout')), 2000))]))
    expect(codeOf(paired)).toBe('connect_failed')
    expect(sockets[0]?.destroyed).toBe(true)
    expect(pins.pinsFor('192.168.1.20')).toEqual([])
  })

  it('N-4: when the route file cannot be written, no pin is learned and no route is kept', async () => {
    const dir = tmp()
    const blocker = join(dir, 'not-a-dir')
    writeFileSync(blocker, 'x')
    const pins = new LanPins(join(dir, 'lan-pins.json'))
    const door = new LanDoor({
      file: join(blocker, 'lan-door.json'),
      pins,
      safeStorage: storage(),
      connect: () => {
        const s = new FakeSocket(derA)
        setTimeout(() => s.emit('secureConnect'), 0)
        return s
      },
      post: async () => ({ status: 200, body: { token: TOKEN, expires_at: '2099-01-01T00:00:00Z' } }),
      upgrade: () => ({}),
    })
    const paired = await settle(() => door.pair(pairing))
    expect(paired.ok).toBe(false)
    expect(pins.pinsFor('192.168.1.20')).toEqual([])
    expect(door.routes()).toEqual([])
  })
})

describe('LanDoor L-3: no token is stored without real encryption', () => {
  for (const [name, available, backend] of [
    ['encryption unavailable', false, undefined],
    ['the basic_text backend', true, 'basic_text'],
  ] as const) {
    it(`${name}: pairing is refused before any connection, nothing is learned or written`, async () => {
      const r = rig({ available, backend })
      const paired = await settle(() => r.door.pair(pairing))
      expect(codeOf(paired)).toBe('no_secure_storage')
      expect(r.connects).toEqual([])
      expect(r.pins.pinsFor('192.168.1.20')).toEqual([])
      expect(existsSync(r.file)).toBe(false)
    })
  }

  it('the stored token is encrypted, in an owner-only file', async () => {
    const r = rig()
    expect(codeOf(await settle(() => r.door.pair(pairing)))).toBe('ok')
    expect(existsSync(r.file)).toBe(true)
    expect(statSync(r.file).mode & 0o777).toBe(0o600)
    expect(readFileSync(r.file, 'utf-8')).not.toContain('TOKENMARKER')
    // The field holds bytes, base64: decoded, it is still not the token (base64 of the plain token would pass above).
    const doc = JSON.parse(readFileSync(r.file, 'utf-8')) as { routes: Record<string, { token: string }> }
    const stored = Object.values(doc.routes).map((x) => Buffer.from(x.token, 'base64').toString('utf-8'))
    expect(stored).toHaveLength(1)
    expect(stored[0]).not.toContain('TOKENMARKER')
  })
})

describe('LanDoor L-4: the renderer names a route id only; the token never leaves main', () => {
  it('a host, a URL or an unknown id is refused without a connection', async () => {
    const r = rig()
    expect(codeOf(await settle(() => r.door.pair(pairing)))).toBe('ok')
    const before = r.connects.length
    for (const bad of ['192.168.1.20', 'https://192.168.1.20:7443', 'wss://192.168.1.20:7443/ws', '0'.repeat(32), '', '../x']) {
      expect(codeOf(await settle(() => r.door.dial(bad)))).toBe('unknown_route')
    }
    expect(r.connects.length).toBe(before)
  })

  it('the token is in no route listing, error or log line', async () => {
    const logs: string[] = []
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')))
    }
    const r = rig()
    const paired = await settle(() => r.door.pair(pairing))
    expect(codeOf(paired)).toBe('ok')
    const listing = JSON.stringify([paired.ok ? paired.value : null, r.door.routes()])
    expect(listing).toContain('work')
    const swapped = new LanDoor({
      file: r.file,
      pins: r.pins,
      safeStorage: storage(),
      connect: () => {
        const s = new FakeSocket(derB)
        setTimeout(() => s.emit('secureConnect'), 0)
        return s
      },
      post: async () => ({ status: 500, body: {} }),
      upgrade: () => ({}),
    })
    const failed = await settle(() => swapped.dial(idOf(paired)))
    const errText = failed.ok ? '' : `${String(failed.error)} ${JSON.stringify(failed.error)} ${(failed.error as Error)?.stack ?? ''}`
    for (const out of [listing, errText, logs.join('\n')]) {
      expect(out).not.toContain('TOKENMARKER')
    }
  })
})

describe('LanDoor L-5: forget drops the pin and the token together', () => {
  it('after forget the route is gone, the pin is gone and the file keeps no token', async () => {
    const r = rig()
    const paired = await settle(() => r.door.pair(pairing))
    expect(codeOf(paired)).toBe('ok')
    r.door.forget(idOf(paired))
    expect(r.door.routes()).toEqual([])
    expect(r.pins.pinsFor('192.168.1.20')).toEqual([])
    const text = existsSync(r.file) ? readFileSync(r.file, 'utf-8') : ''
    expect(text).not.toContain(idOf(paired))
    expect(codeOf(await settle(() => r.door.dial(idOf(paired))))).toBe('unknown_route')
    // A fresh door on the same files remembers nothing.
    const again = new LanDoor({ file: r.file, pins: new LanPins(join(r.dir, 'lan-pins.json')), safeStorage: storage(), upgrade: () => ({}) })
    expect(again.routes()).toEqual([])
  })
})
