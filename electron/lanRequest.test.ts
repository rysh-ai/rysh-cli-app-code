// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { Duplex } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanPins, parsePairingLink } from './lanPin'
import { LAN_HEADER_MAX, LAN_REQUEST_MAX, LanDoor, lanRequestBytes, type SafeStorageLike, type TlsSocketLike } from './lanDoor'
import { lanFetchRequest } from './lanFetch'

// DESKTOP-REMOTE c2 (design 147 slice c2; plan out/desktop-remote/c2-plan.md, security-lead-rysh-code 17030
// DR-1..DR-7): the REST calls a remote session needs go through main over the same pinned TLS 1.3 door as the
// session socket. The renderer names an operation; main builds the request from a fixed table (lanFetchRequest),
// resolves the route by the dial lookup and dials its pin (L-1). The request bytes are exactly the request line,
// Host (the route's own host:port), X-Rysh-Token, Connection: close and, on POST, content-length 0 (DR-1 + T2 C2-2:
// one request per socket, no Accept-Encoding). One timer covers connect,
// TLS, header and body (DR-2); the decoded body is capped at LAN_REQUEST_MAX and the header block at LAN_HEADER_MAX;
// no redirect is followed; 401/403 come back as a status (DR-7); the token is in no error or reply (DR-6).

const derA = Buffer.from(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }))
const fpA = createHash('sha256').update(derA).digest('hex')
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.TOKENMARKERc2a1.sig'
const pairing = parsePairingLink(`https://192.168.1.20:7443/#fp=${fpA}&pair=${'c0de'.repeat(8)}&s=work`)!
const xor = (b: Buffer) => Buffer.from(b.map((c) => c ^ 0x5a))
const storage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => xor(Buffer.from(s, 'utf-8')),
  decryptString: (b) => xor(b).toString('utf-8'),
}

/** The pairing socket: a TLS 1.3 handshake to the pinned certificate, then the pair answer. */
class FakeTls extends EventEmitter {
  destroyed = false
  writes: unknown[] = []
  constructor(private readonly der: Buffer) {
    super()
  }
  getPeerCertificate() {
    return { raw: this.der }
  }
  getProtocol() {
    return 'TLSv1.3'
  }
  write(d: unknown) {
    this.writes.push(d)
    return true
  }
  destroy() {
    this.destroyed = true
    return this
  }
}

/** An in-memory socket pair: what one end writes the other reads; end and destroy reach the peer. No network:
 * the AFFECTED WEB run is deny-network (ledger 181 W-b), and this file needs no listener. */
function socketPair(): [Duplex, Duplex] {
  const ends: Duplex[] = []
  const end = (me: number) =>
    new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        const p = ends[1 - me]
        if (!p.destroyed) p.push(chunk)
        cb()
      },
      final(cb) {
        const p = ends[1 - me]
        if (!p.destroyed) p.push(null)
        cb()
      },
      destroy(err, cb) {
        const p = ends[1 - me]
        if (!p.destroyed) {
          p.push(null)
          p.destroy()
        }
        cb(err)
      },
    })
  ends.push(end(0), end(1))
  return [ends[0], ends[1]]
}

/** The test servers by made-up port; a port with no server refuses the dial. */
const listeners = new Map<number, (sock: Duplex) => void>()
let nextPort = 40000
afterEach(() => listeners.clear())

/** One end of a pair to a test server, dressed as the pinned TLS socket (the handshake is lanDoor.test's). */
function dressed(port: number, der: Buffer): TlsSocketLike & { sock: Duplex } {
  const [sock, peer] = socketPair()
  const s = sock as unknown as TlsSocketLike & { sock: Duplex }
  Object.assign(sock, { getPeerCertificate: () => ({ raw: der }), getProtocol: () => 'TLSv1.3', sock })
  const accept = listeners.get(port)
  setTimeout(() => {
    if (!accept) return void sock.destroy(new Error('ECONNREFUSED'))
    accept(peer)
    sock.emit('secureConnect')
  }, 0)
  return s
}

/** A raw test server: records every byte each connection sends, and answers with what `answer` writes. */
async function raw(answer: (sock: Duplex, got: () => string) => void) {
  const conns: Buffer[][] = []
  const port = nextPort++
  listeners.set(port, (sock) => {
    const bufs: Buffer[] = []
    conns.push(bufs)
    let answered = false
    sock.on('data', (d: Buffer) => {
      bufs.push(d)
      if (!answered && Buffer.concat(bufs).includes('\r\n\r\n')) {
        answered = true
        answer(sock, () => Buffer.concat(bufs).toString('latin1'))
      }
    })
    sock.on('error', () => {})
  })
  return { port, conns }
}

function rig(port: number, o: { der?: () => Buffer; timeoutMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lanreq-'))
  const tls: FakeTls[] = []
  const dialed: (TlsSocketLike & { sock: Duplex })[] = []
  const door = new LanDoor({
    file: join(dir, 'lan-door.json'),
    pins: new LanPins(join(dir, 'lan-pins.json')),
    safeStorage: storage,
    connect: () => {
      // The first connection is the pairing one; the rest go to the raw test server.
      if (tls.length === 0) {
        const s = new FakeTls(derA)
        tls.push(s)
        setTimeout(() => s.emit('secureConnect'), 0)
        return s
      }
      const s = dressed(port, o.der ? o.der() : derA)
      dialed.push(s)
      return s
    },
    post: async () => ({ status: 200, body: { token: TOKEN, expires_at: '2099-01-01T00:00:00Z' } }),
    upgrade: () => ({}),
    requestTimeoutMs: o.timeoutMs,
  })
  return { door, dialed, pair: async () => (await door.pair(pairing)).id }
}

const json = (status: number, body: string, extra = '') => `HTTP/1.1 ${status} X\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\n${extra}\r\n${body}`

async function failOf(p: Promise<unknown>): Promise<{ code: string; text: string }> {
  try {
    await p
    return { code: 'ok', text: '' }
  } catch (e) {
    const err = e as Error & { code?: string }
    return { code: err.code ?? String(e), text: JSON.stringify(err) + String(err) + String(err.message) + String(err.stack) }
  }
}

describe('lanFetchRequest: the renderer names an operation; main builds the request', () => {
  it('builds the six fixed requests', () => {
    expect(lanFetchRequest('archived', {})).toEqual({ method: 'GET', path: '/api/control/archived' })
    expect(lanFetchRequest('archive', { pane: 'p-1_A' })).toEqual({ method: 'POST', path: '/api/control/panes/p-1_A/archive' })
    expect(lanFetchRequest('unarchive', { pane: 'p2' })).toEqual({ method: 'POST', path: '/api/control/panes/p2/unarchive' })
    expect(lanFetchRequest('artifacts', { pane: 'p2' })).toEqual({ method: 'GET', path: '/api/panes/p2/artifacts' })
    expect(lanFetchRequest('artifact', { pane: 'p2', name: 'report.v2.html' })).toEqual({ method: 'GET', path: '/api/panes/p2/artifacts/report.v2.html' })
    expect(lanFetchRequest('usage', { span: '24h' })).toEqual({ method: 'GET', path: '/api/control/usage-history?hours=24' })
    expect(lanFetchRequest('usage', { span: 30 })).toEqual({ method: 'GET', path: '/api/control/usage-history?days=30' })
    expect(lanFetchRequest('usage', { span: 400 })).toEqual({ method: 'GET', path: '/api/control/usage-history?days=400' })
  })

  it('anything outside the table is null: unknown op, bad pane, bad name, bad span, odd shapes', () => {
    const bad: [unknown, unknown][] = [
      ['env', {}],
      ['/api/control/archived', {}],
      ['toString', {}],
      ['__proto__', {}],
      ['constructor', {}],
      ['archive', {}],
      ['archive', { pane: '../x' }],
      ['archive', { pane: 'a/b' }],
      ['archive', { pane: 'a?x=1' }],
      ['archive', { pane: 'a%2Fb' }],
      ['archive', { pane: 'x'.repeat(65) }],
      ['archive', { pane: 7 }],
      ['artifacts', { pane: '' }],
      ['artifact', { pane: 'p', name: '../etc.html' }],
      ['artifact', { pane: 'p', name: 'Report.html' }],
      ['artifact', { pane: 'p', name: 'a.htm' }],
      ['artifact', { pane: 'p', name: 'a.html?x=1' }],
      ['usage', { span: 0 }],
      ['usage', { span: 401 }],
      ['usage', { span: 1.5 }],
      ['usage', { span: '7' }],
      ['usage', {}],
      ['archived', null],
      ['archived', 'x'],
      [7, {}],
    ]
    for (const [op, args] of bad) expect(lanFetchRequest(op, args), JSON.stringify([op, args])).toBeNull()
  })
})

describe('DR-1: exact request bytes, Host from the route', () => {
  it('GET: request line, Host = the route host:port, X-Rysh-Token, nothing else', () => {
    expect(lanRequestBytes({ host: '192.168.1.20', port: 7443, method: 'GET', path: '/api/control/archived', token: TOKEN })).toBe(
      `GET /api/control/archived HTTP/1.1\r\nHost: 192.168.1.20:7443\r\nX-Rysh-Token: ${TOKEN}\r\nConnection: close\r\n\r\n`,
    )
  })
  it('POST adds content-length 0 and no body; an IPv6 route host is bracketed', () => {
    expect(lanRequestBytes({ host: 'fe80::1', port: 7443, method: 'POST', path: '/api/control/panes/p/archive', token: TOKEN })).toBe(
      `POST /api/control/panes/p/archive HTTP/1.1\r\nHost: [fe80::1]:7443\r\nX-Rysh-Token: ${TOKEN}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    )
  })

  it('through the door: the wire carries exactly those bytes, and the socket is closed after', async () => {
    const srv = await raw((sock) => sock.end(json(200, '{"panes":[]}')))
    const r = rig(srv.port)
    const id = await r.pair()
    expect(await r.door.request(id, 'POST', '/api/control/panes/p/archive')).toEqual({ status: 200, json: { panes: [] } })
    expect(srv.conns).toHaveLength(1)
    expect(Buffer.concat(srv.conns[0]).toString('latin1')).toBe(
      `POST /api/control/panes/p/archive HTTP/1.1\r\nHost: 192.168.1.20:7443\r\nX-Rysh-Token: ${TOKEN}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    )
    expect(r.dialed[0].sock.destroyed).toBe(true)
  })

  it('an unknown route id, a host or a URL is refused without a connection', async () => {
    const srv = await raw((sock) => sock.end(json(200, '{}')))
    const r = rig(srv.port)
    await r.pair()
    for (const id of ['b'.repeat(32), '192.168.1.20', 'https://192.168.1.20:7443', 7]) {
      expect((await failOf(r.door.request(id as string, 'GET', '/api/control/archived'))).code).toBe('unknown_route')
    }
    expect(r.dialed).toHaveLength(0)
  })

  it('a certificate other than the pin: certificate_changed, not one byte sent', async () => {
    const srv = await raw((sock) => sock.end(json(200, '{}')))
    const r = rig(srv.port, { der: () => Buffer.from('not the paired certificate') })
    const id = await r.pair()
    expect((await failOf(r.door.request(id, 'GET', '/api/control/archived'))).code).toBe('certificate_changed')
    await new Promise((ok) => setTimeout(ok, 20))
    expect(srv.conns.flat()).toEqual([])
  })
})

describe('DR-2: one timer, decoded-body cap, header-block cap', () => {
  it('a chunked answer is decoded', async () => {
    const srv = await raw((sock) => sock.end('HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n5\r\n{"a":\r\n3\r\n12}\r\n0\r\n\r\n'))
    const r = rig(srv.port)
    expect(await r.door.request(await r.pair(), 'GET', '/api/control/archived')).toEqual({ status: 200, json: { a: 12 } })
  })

  it(`a chunked answer over LAN_REQUEST_MAX (12 MiB decoded) fails too_large`, async () => {
    expect(LAN_REQUEST_MAX).toBe(12 * 1024 * 1024)
    const srv = await raw((sock) => {
      sock.write('HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n')
      const mb = Buffer.alloc(1024 * 1024, 0x61)
      for (let i = 0; i < 13; i++) sock.write(`${mb.length.toString(16)}\r\n`), sock.write(mb), sock.write('\r\n')
      sock.end('0\r\n\r\n')
    })
    const r = rig(srv.port)
    const f = await failOf(r.door.request(await r.pair(), 'GET', '/api/panes/p/artifacts/a.html'))
    expect(f.code).toBe('too_large')
    expect(r.dialed[0].sock.destroyed).toBe(true)
  })

  it('a content-length answer over the cap fails too_large without reading it all', async () => {
    const srv = await raw((sock) => {
      sock.write(`HTTP/1.1 200 OK\r\ncontent-length: ${LAN_REQUEST_MAX + 1}\r\n\r\n`)
      sock.write(Buffer.alloc(1024, 0x61))
    })
    const r = rig(srv.port)
    expect((await failOf(r.door.request(await r.pair(), 'GET', '/api/control/archived'))).code).toBe('too_large')
  })

  it(`a header block over LAN_HEADER_MAX (16 KiB) fails closed`, async () => {
    expect(LAN_HEADER_MAX).toBe(16 * 1024)
    const srv = await raw((sock) => sock.end(`HTTP/1.1 200 OK\r\nx-pad: ${'a'.repeat(17 * 1024)}\r\ncontent-length: 2\r\n\r\n{}`))
    const r = rig(srv.port)
    expect((await failOf(r.door.request(await r.pair(), 'GET', '/api/control/archived'))).code).toBe('bad_answer')
  })

  it('a slow drip hits the one timer: connect_failed, socket destroyed', async () => {
    const srv = await raw((sock) => {
      sock.write('HTTP/1.1 200 OK\r\ncontent-length: 1000\r\n\r\n')
      const t = setInterval(() => (sock.destroyed ? clearInterval(t) : sock.write('a')), 10)
    })
    const r = rig(srv.port, { timeoutMs: 120 })
    const started = Date.now()
    expect((await failOf(r.door.request(await r.pair(), 'GET', '/api/control/archived'))).code).toBe('connect_failed')
    expect(Date.now() - started).toBeLessThan(2000)
    expect(r.dialed[0].sock.destroyed).toBe(true)
  })

  it('the default timer is 15 s', () => {
    const r = rig(1)
    expect((r.door as unknown as { requestTimeout(): number }).requestTimeout()).toBe(15_000)
  })
})

describe('T2 C2-2: raw bytes capped, nothing decompressed', () => {
  it('a chunked answer whose RAW bytes pass 12 MiB fails too_large even though it decodes small', async () => {
    const frames = Buffer.from('1\r\na\r\n'.repeat(2_200_000))
    expect(frames.length).toBeGreaterThan(LAN_REQUEST_MAX)
    const srv = await raw((sock) => {
      sock.write('HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n')
      sock.write(frames)
      sock.end('0\r\n\r\n')
    })
    const r = rig(srv.port)
    expect((await failOf(r.door.request(await r.pair(), 'GET', '/api/control/archived'))).code).toBe('too_large')
    expect(r.dialed[0].sock.destroyed).toBe(true)
    // 2.2M one-byte chunks through TLS: 2.6 s alone, over 5 s beside 46 other files in the full run.
  }, 30_000)

  it('an encoded answer (gzip) is refused, never decompressed', async () => {
    const srv = await raw((sock) => sock.end('HTTP/1.1 200 OK\r\ncontent-encoding: gzip\r\ncontent-length: 2\r\n\r\n{}'))
    const r = rig(srv.port)
    expect((await failOf(r.door.request(await r.pair(), 'GET', '/api/control/archived'))).code).toBe('bad_answer')
  })

  it('C2-5: a POST that fails is not retried: one connection, one request', async () => {
    const srv = await raw((sock) => sock.destroy())
    const r = rig(srv.port)
    expect((await failOf(r.door.request(await r.pair(), 'POST', '/api/control/panes/p/archive'))).code).toBe('connect_failed')
    await new Promise((ok) => setTimeout(ok, 30))
    expect(srv.conns).toHaveLength(1)
    expect(r.dialed).toHaveLength(1)
  })
})

describe('17045 LT-1: the header writer trusts neither the token nor the host', () => {
  const base = { host: '192.168.1.20', port: 7443, method: 'GET' as const, path: '/api/control/archived', token: TOKEN }
  for (const [name, over] of [
    ['token with CR LF', { token: `${TOKEN}\r\nX-Evil: 1` }],
    ['token with a space', { token: `${TOKEN} x` }],
    ['token with a control byte', { token: `${TOKEN}\u0001` }],
    ['empty token', { token: '' }],
    ['host with CR LF', { host: '192.168.1.20\r\nX-Evil: 1' }],
    ['host with a space', { host: '192.168.1.20 x' }],
    ['host with a control byte', { host: '192.168.1.20\u0000' }],
  ] as const) {
    it(`${name}: refused with a code, no bytes`, () => {
      let code = 'ok'
      let bytes: string | undefined
      try {
        bytes = lanRequestBytes({ ...base, ...over })
      } catch (e) {
        code = (e as { code?: string }).code ?? String(e)
      }
      expect(code).toBe('bad_request')
      expect(bytes).toBeUndefined()
    })
  }

  it('a stored token holding CR LF is refused through the door with 0 bytes on the wire', async () => {
    const srv = await raw((sock) => sock.end(json(200, '{}')))
    const r = rig(srv.port)
    await r.pair()
    // Tamper with the owner-only route file: the stored (encrypted) token now holds a header break.
    const file = (r.door as unknown as { opts: { file: string } }).opts.file
    const doc = JSON.parse(readFileSync(file, 'utf-8'))
    const id = Object.keys(doc.routes)[0]
    doc.routes[id].token = storage.encryptString(`${TOKEN}\r\nX-Evil: 1`).toString('base64')
    writeFileSync(file, JSON.stringify(doc))
    const again = new LanDoor({ ...(r.door as unknown as { opts: ConstructorParameters<typeof LanDoor>[0] }).opts })
    const f = await failOf(again.request(id, 'GET', '/api/control/archived'))
    expect(f.code).toBe('bad_request')
    expect(f.text).not.toContain('TOKENMARKER')
    await new Promise((ok) => setTimeout(ok, 20))
    expect(srv.conns.flat()).toEqual([])
  })
})

describe('17045 LT-2: a content-length body is exactly content-length bytes', () => {
  it('bytes past content-length are not part of the body', async () => {
    const srv = await raw((sock) => sock.end('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{}TRAILING-JUNK'))
    const r = rig(srv.port)
    expect(await r.door.request(await r.pair(), 'GET', '/api/control/archived')).toEqual({ status: 200, json: {} })
  })
})

describe('DR-7 and redirects: a status is a status', () => {
  for (const status of [401, 403]) {
    it(`${status} comes back as its status, after one request, with nothing retried`, async () => {
      const srv = await raw((sock) => sock.end(json(status, '{"error":"no"}')))
      const r = rig(srv.port)
      expect(await r.door.request(await r.pair(), 'GET', '/api/control/archived')).toEqual({ status, json: { error: 'no' } })
      expect(srv.conns).toHaveLength(1)
      expect(r.dialed).toHaveLength(1)
    })
  }
  it('a 302 is not followed', async () => {
    const srv = await raw((sock) => sock.end('HTTP/1.1 302 Found\r\nlocation: http://127.0.0.1:1/x\r\ncontent-length: 0\r\n\r\n'))
    const r = rig(srv.port)
    expect(await r.door.request(await r.pair(), 'GET', '/api/control/archived')).toEqual({ status: 302, json: null })
    expect(srv.conns).toHaveLength(1)
  })
})

describe('DR-6: the token is in no error', () => {
  it('every failure crosses as a code; no token, host or path in it', async () => {
    const cases: [string, (sock: Duplex) => void, number?][] = [
      ['reset', (sock) => sock.destroy()],
      ['garbage', (sock) => sock.end(`NOT HTTP ${TOKEN}\r\n\r\n`)],
      ['too_large', (sock) => sock.end(`HTTP/1.1 200 OK\r\ncontent-length: ${LAN_REQUEST_MAX + 1}\r\n\r\n`)],
      ['slow', () => {}, 50],
    ]
    for (const [name, answer, timeoutMs] of cases) {
      const srv = await raw(answer)
      const r = rig(srv.port, { timeoutMs })
      const f = await failOf(r.door.request(await r.pair(), 'GET', '/api/control/archived'))
      expect(f.code, name).not.toBe('ok')
      expect(f.text, name).not.toContain('TOKENMARKER')
      expect(f.text, name).not.toContain('192.168.1.20')
      expect(f.text, name).not.toContain('/api/control')
    }
  })
})
