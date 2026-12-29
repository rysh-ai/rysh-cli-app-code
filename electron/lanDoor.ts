import { createHash, randomBytes } from 'crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { request as httpRequest } from 'http'
import { isIP } from 'net'
import { dirname } from 'path'
import { connect as tlsConnect } from 'tls'
import { lanAddress, type LanPairing, type LanPins } from './lanPin'
import { privateMode } from './privatePath'

/**
 * Design 147 LAN-DOOR, app half (security-lead-rysh-code 16153): the lan door's socket lives in the main
 * process, so the renderer never holds a lan URL or a device token.
 *
 * L-1: every connection is TLS 1.3 to an address that has a pin, and the socket is handed on (to the pair
 * request or the WebSocket upgrade) only after the leaf certificate's DER SHA-256 equals that pin; otherwise it
 * is destroyed before any application byte. There is no CA fallback and no "accept anyway": a changed
 * certificate is refused until the user pairs again. With TLS 1.3 the server has signed the handshake
 * transcript, our fresh random included, with the pinned certificate's key (16147 condition 1).
 * L-2: pairing is code-only, POST /api/auth/pair {pair_code, device_name}; no password is asked or sent.
 * L-3: no token is stored unless safeStorage really encrypts (not unavailable, not the basic_text backend).
 * L-4: callers name a learned route id only; the token is decrypted here, put in the upgrade's subprotocol
 * and never returned, logged or put in an error.
 * L-5: forget drops the route with its token, and the address's pin when no other route of it is left.
 * 16164: N-1 the pair request has its own timeout once the socket is pinned; N-4 the pin is learned only after the
 * route and its token are saved, and nothing is kept when the save fails.
 * DESKTOP-REMOTE c2 (17030 DR-1..DR-7, T2 3486 C2-1..C2-6): request() makes one REST call on a learned route over
 * the same pinned socket, with exactly Host (the route's), X-Rysh-Token, Connection: close and, on POST,
 * Content-Length: 0; one timer covers connect, TLS, header and body; the raw body is capped at LAN_REQUEST_MAX and
 * the header block at LAN_HEADER_MAX; nothing is decompressed, no redirect followed and nothing retried.
 */

export interface ConnectOptions {
  host: string
  port: number
  minVersion: 'TLSv1.3'
  rejectUnauthorized: false
  ALPNProtocols: string[]
}

export interface TlsSocketLike {
  once(event: string, fn: (...args: unknown[]) => void): unknown
  getPeerCertificate(): { raw?: Buffer }
  getProtocol(): string | null
  write(data: unknown): boolean
  destroy(): unknown
}

export interface PostRequest {
  host: string
  port: number
  path: string
  body: Record<string, string>
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend?(): string
  encryptString(plain: string): Buffer
  decryptString(enc: Buffer): string
}

export interface LanDoorOptions {
  /** The owner-only file the routes and their encrypted tokens are kept in; null keeps them in memory. */
  file: string | null
  pins: LanPins
  safeStorage: SafeStorageLike
  connect?: (o: ConnectOptions) => TlsSocketLike
  post?: (socket: TlsSocketLike, req: PostRequest) => Promise<{ status: number; body: unknown }>
  /** Hands a pin-checked socket to the WebSocket client; the result is what dial() returns. */
  upgrade: (socket: TlsSocketLike, url: string, protocols: string[]) => unknown
  deviceName?: string
  /** How long the pair request may take once the socket is pinned (default 10 s). */
  postTimeoutMs?: number
  /** The one budget of a request(): connect, TLS, header and body (default 15 s, DR-2). */
  requestTimeoutMs?: number
}

export interface LanRouteInfo {
  id: string
  session: string
  host: string
}

export type LanDoorCode =
  | 'no_secure_storage'
  | 'not_paired'
  | 'certificate_changed'
  | 'tls_version'
  | 'connect_failed'
  | 'pair_refused'
  | 'unknown_route'
  | 'expired'
  | 'store_failed'
  | 'too_large'
  | 'bad_answer'
  | 'bad_request'

const SAY: Record<LanDoorCode, string> = {
  no_secure_storage: 'this computer cannot encrypt the lan sign-in, so nothing was paired',
  not_paired: 'this lan door is not paired',
  certificate_changed: 'the lan door shows another certificate than the one it was paired with; pair again',
  tls_version: 'the lan door does not speak TLS 1.3',
  connect_failed: 'the lan door could not be reached',
  pair_refused: 'the pairing code was refused (wrong, used or expired)',
  unknown_route: 'no such lan route',
  expired: 'the lan sign-in expired; pair again',
  store_failed: 'the lan sign-in could not be saved, so nothing was paired',
  too_large: 'the remote answer was too large',
  bad_answer: 'the remote answer was not understood',
  bad_request: 'the lan sign-in or address is damaged; pair again',
}

/** An error that names what went wrong and nothing else: no host, URL or token. */
export class LanDoorError extends Error {
  constructor(readonly code: LanDoorCode) {
    super(SAY[code])
    this.name = 'LanDoorError'
  }
}

interface StoredRoute {
  host: string
  port: number
  session: string
  /** base64 of safeStorage.encryptString(token). */
  token: string
  expires_at: string
}

interface DoorFile {
  version: 1
  routes: Record<string, StoredRoute>
}

const ROUTE_ID_RE = /^[0-9a-f]{32}$/
const FP_RE = /^[0-9a-f]{64}$/
const TOKEN_RE = /^[A-Za-z0-9._-]{16,4096}$/
const CONNECT_MS = 10_000
const POST_MS = 10_000
const MAX_BODY = 64 * 1024
const REQUEST_MS = 15_000
/** The largest raw answer body request() reads, chunk framing included (DR-2, C2-2). */
export const LAN_REQUEST_MAX = 12 * 1024 * 1024
/** The largest answer header block request() reads (DR-2). */
export const LAN_HEADER_MAX = 16 * 1024
const HEADER_SAFE = /^[!-~]+$/

/** What request() sends: built by main from the fixed table (lanFetch.ts) and the route; never renderer data. */
export interface LanRequest {
  host: string
  port: number
  method: 'GET' | 'POST'
  path: string
  token: string
}

/** The exact request bytes (DR-1, C2-2): request line, Host, X-Rysh-Token, Connection: close, POST length 0. */
export function lanRequestBytes(r: LanRequest): string {
  // 17045 LT-1: both come from pairing, but the header writer trusts neither: printable ASCII with no space only.
  if (!HEADER_SAFE.test(r.token) || !HEADER_SAFE.test(r.host)) throw new LanDoorError('bad_request')
  const lines = [`${r.method} ${r.path} HTTP/1.1`, `Host: ${hostLiteral(r.host)}:${r.port}`, `X-Rysh-Token: ${r.token}`, 'Connection: close']
  if (r.method === 'POST') lines.push('Content-Length: 0')
  return lines.join('\r\n') + '\r\n\r\n'
}

/** The plain WebSocket subprotocol next to the token-carrying one (rysh-cli auth.go TokenSubprotocol). */
const TOKEN_PROTOCOL = 'rysh-auth'

export class LanDoor {
  private routesById = new Map<string, StoredRoute>()

  constructor(private readonly opts: LanDoorOptions) {
    if (opts.file) this.load(opts.file)
  }

  private secureStorage(): boolean {
    const ss = this.opts.safeStorage
    try {
      if (!ss.isEncryptionAvailable()) return false
      return ss.getSelectedStorageBackend?.() !== 'basic_text'
    } catch {
      return false
    }
  }

  private load(file: string): void {
    try {
      const st = lstatSync(file)
      if (!st.isFile() || !privateMode(st, file)) return
      if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return
      const doc = JSON.parse(readFileSync(file, 'utf-8')) as DoorFile
      if (doc?.version !== 1 || typeof doc.routes !== 'object' || doc.routes === null) return
      for (const [id, r] of Object.entries(doc.routes)) {
        if (!ROUTE_ID_RE.test(id) || !r || !lanAddress(r.host) || !Number.isInteger(r.port)) continue
        if (typeof r.session !== 'string' || typeof r.token !== 'string' || typeof r.expires_at !== 'string') continue
        this.routesById.set(id, { host: r.host, port: r.port, session: r.session, token: r.token, expires_at: r.expires_at })
      }
    } catch {
      this.routesById.clear()
    }
  }

  private save(): void {
    const file = this.opts.file
    if (!file) return
    const doc: DoorFile = { version: 1, routes: Object.fromEntries(this.routesById) }
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const tmp = `${file}.tmp-${randomBytes(6).toString('hex')}`
    try {
      writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      chmodSync(tmp, 0o600)
      renameSync(tmp, file)
    } catch (err) {
      try {
        unlinkSync(tmp)
      } catch {
        /* never written */
      }
      throw err
    }
  }

  /**
   * L-1: a TLS 1.3 connection whose leaf certificate is one of `want`, or a LanDoorError with the socket
   * destroyed and nothing written on it.
   */
  private open(host: string, port: number, want: string[]): Promise<TlsSocketLike> {
    const connect = this.opts.connect ?? defaultConnect
    return new Promise((resolve, reject) => {
      let done = false
      let socket: TlsSocketLike | null = null
      const fail = (code: LanDoorCode) => {
        if (done) return
        done = true
        clearTimeout(timer)
        try {
          socket?.destroy()
        } catch {
          /* already gone */
        }
        reject(new LanDoorError(code))
      }
      const timer = setTimeout(() => fail('connect_failed'), CONNECT_MS)
      try {
        socket = connect({ host, port, minVersion: 'TLSv1.3', rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] })
      } catch {
        fail('connect_failed')
        return
      }
      const s = socket
      s.once('error', () => fail('connect_failed'))
      s.once('secureConnect', () => {
        if (done) return
        if (s.getProtocol() !== 'TLSv1.3') return fail('tls_version')
        const raw = s.getPeerCertificate()?.raw
        const got = raw && raw.length > 0 ? createHash('sha256').update(raw).digest('hex') : null
        if (got === null || !want.includes(got)) return fail('certificate_changed')
        done = true
        clearTimeout(timer)
        resolve(s)
      })
    })
  }

  /**
   * Pair with the lan door a host-made link names (the caller has shown host, session and fingerprint and the
   * user said yes). The pin is learned only when the door took the code.
   */
  async pair(p: LanPairing): Promise<LanRouteInfo> {
    if (!this.secureStorage()) throw new LanDoorError('no_secure_storage')
    const fp = p.fp.toLowerCase()
    if (!lanAddress(p.host) || !FP_RE.test(fp)) throw new LanDoorError('not_paired')
    const port = portOf(p.base)
    if (port === null) throw new LanDoorError('not_paired')
    const socket = await this.open(p.host, port, [fp])
    let res: { status: number; body: unknown }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const posted = (this.opts.post ?? defaultPost)(socket, {
        host: p.host,
        port,
        path: '/api/auth/pair',
        body: { pair_code: p.code, device_name: this.opts.deviceName ?? 'rysh desktop' },
      })
      const late = new Promise<never>((_, no) => {
        timer = setTimeout(() => no(new Error('timeout')), this.opts.postTimeoutMs ?? POST_MS)
      })
      res = await Promise.race([posted, late])
    } catch {
      throw new LanDoorError('connect_failed')
    } finally {
      clearTimeout(timer)
      try {
        socket.destroy()
      } catch {
        /* already gone */
      }
    }
    const body = (res.body ?? {}) as { token?: unknown; expires_at?: unknown }
    if (res.status !== 200 || typeof body.token !== 'string' || !TOKEN_RE.test(body.token)) {
      throw new LanDoorError('pair_refused')
    }
    const expires = typeof body.expires_at === 'string' && !Number.isNaN(Date.parse(body.expires_at)) ? body.expires_at : ''
    if (expires === '') throw new LanDoorError('pair_refused')
    if (!this.secureStorage()) throw new LanDoorError('no_secure_storage')
    const token = this.opts.safeStorage.encryptString(body.token).toString('base64')
    const id = randomBytes(16).toString('hex')
    this.routesById.set(id, { host: p.host, port, session: p.session, token, expires_at: expires })
    try {
      this.save()
    } catch {
      this.routesById.delete(id)
      throw new LanDoorError('store_failed')
    }
    this.opts.pins.learn({ ...p, fp })
    return { id, session: p.session, host: p.host }
  }

  /** L-4: open the session socket of a learned route, named by its id only. */
  async dial(id: string): Promise<unknown> {
    const r = typeof id === 'string' && ROUTE_ID_RE.test(id) ? this.routesById.get(id) : undefined
    if (!r) throw new LanDoorError('unknown_route')
    const want = this.opts.pins.pinsFor(r.host)
    if (want.length === 0) throw new LanDoorError('not_paired')
    if (Date.parse(r.expires_at) <= Date.now()) throw new LanDoorError('expired')
    let token: string
    try {
      if (!this.secureStorage()) throw new Error('storage')
      token = this.opts.safeStorage.decryptString(Buffer.from(r.token, 'base64'))
    } catch {
      throw new LanDoorError('no_secure_storage')
    }
    const socket = await this.open(r.host, r.port, want)
    return this.opts.upgrade(socket, `wss://${hostLiteral(r.host)}:${r.port}/ws?stream=1`, [TOKEN_PROTOCOL, `${TOKEN_PROTOCOL}.${token}`])
  }

  /** The one timer of a request(), in ms. */
  requestTimeout(): number {
    return this.opts.requestTimeoutMs ?? REQUEST_MS
  }

  /**
   * DESKTOP-REMOTE c2: one REST call on a learned route, named by its id only (C2-4: it resolves here or fails
   * before any dial). Method and path come from lanFetchRequest. A status is returned as it is (DR-7: 401/403 too);
   * every failure is a LanDoorError code, never the token, host or path (DR-6).
   */
  async request(id: string, method: 'GET' | 'POST', path: string): Promise<{ status: number; json: unknown }> {
    const r = typeof id === 'string' && ROUTE_ID_RE.test(id) ? this.routesById.get(id) : undefined
    if (!r) throw new LanDoorError('unknown_route')
    const want = this.opts.pins.pinsFor(r.host)
    if (want.length === 0) throw new LanDoorError('not_paired')
    if (Date.parse(r.expires_at) <= Date.now()) throw new LanDoorError('expired')
    let token: string
    try {
      if (!this.secureStorage()) throw new Error('storage')
      token = this.opts.safeStorage.decryptString(Buffer.from(r.token, 'base64'))
    } catch {
      throw new LanDoorError('no_secure_storage')
    }
    // LT-1: the bytes are built (and a damaged token or host refused) before any dial.
    const bytes = lanRequestBytes({ host: r.host, port: r.port, method, path, token })
    let socket: TlsSocketLike | null = null
    let late = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const kill = () => {
      try {
        socket?.destroy()
      } catch {
        /* already gone */
      }
    }
    const budget = new Promise<never>((_, no) => {
      timer = setTimeout(() => {
        late = true
        kill()
        no(new LanDoorError('connect_failed'))
      }, this.requestTimeout())
    })
    const work = (async () => {
      const s = await this.open(r.host, r.port, want)
      socket = s
      if (late) {
        kill()
        throw new LanDoorError('connect_failed')
      }
      return exchange(s, bytes)
    })()
    try {
      return await Promise.race([work, budget])
    } catch (err) {
      throw err instanceof LanDoorError ? err : new LanDoorError('connect_failed')
    } finally {
      clearTimeout(timer)
      kill()
      work.catch(() => {})
    }
  }

  /** The learned routes: id, session and address, never a token. */
  routes(): LanRouteInfo[] {
    return [...this.routesById].map(([id, r]) => ({ id, session: r.session, host: r.host }))
  }

  /** L-5: drop the route and its token, and the address's pin when it was that address's last route. */
  forget(id: string): void {
    const r = typeof id === 'string' ? this.routesById.get(id) : undefined
    if (!r) return
    this.routesById.delete(id)
    this.save()
    if (![...this.routesById.values()].some((o) => o.host === r.host)) this.opts.pins.forget(r.host)
  }
}

function portOf(base: string): number | null {
  try {
    const u = new URL(base)
    if (u.protocol !== 'https:') return null
    const port = u.port === '' ? 443 : Number(u.port)
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null
  } catch {
    return null
  }
}

function hostLiteral(host: string): string {
  return isIP(host) === 6 ? `[${host}]` : host
}

interface StreamSocket extends TlsSocketLike {
  on(event: string, fn: (...args: unknown[]) => void): unknown
}

/**
 * Write the request and read one answer: a status line, a header block of at most LAN_HEADER_MAX, then a body
 * by content-length, chunked framing or the close, at most LAN_REQUEST_MAX raw bytes. A content-encoding other
 * than identity is refused (never decompressed). The parsed JSON body, or null.
 */
function exchange(socket: TlsSocketLike, bytes: string): Promise<{ status: number; json: unknown }> {
  const s = socket as StreamSocket
  return new Promise((resolve, reject) => {
    let done = false
    let head: Buffer = Buffer.alloc(0)
    let status = 0
    let mode: 'head' | 'length' | 'chunked' | 'close' = 'head'
    let want = 0
    let raw = 0
    const body: Buffer[] = []
    const chunked = new ChunkReader()
    const finish = (err: LanDoorCode | null) => {
      if (done) return
      done = true
      try {
        s.destroy()
      } catch {
        /* already gone */
      }
      if (err) return reject(new LanDoorError(err))
      const text = Buffer.concat(mode === 'chunked' ? chunked.out : body).toString('utf-8')
      let json: unknown = null
      try {
        json = text === '' ? null : JSON.parse(text)
      } catch {
        json = null
      }
      resolve({ status, json })
    }
    const takeBody = (b: Buffer) => {
      if (mode === 'length') {
        // 17045 LT-2: the body is exactly content-length bytes; anything after it is dropped.
        const room = want - raw
        if (room <= 0) return
        const keep = b.length > room ? b.subarray(0, room) : b
        raw += keep.length
        body.push(keep)
        if (raw >= want) finish(null)
        return
      }
      raw += b.length
      if (raw > LAN_REQUEST_MAX) return finish('too_large')
      if (mode === 'chunked') {
        const st = chunked.feed(b)
        if (st === 'bad') return finish('bad_answer')
        if (st === 'done') return finish(null)
        return
      }
      body.push(b)
    }
    s.on('data', (d: unknown) => {
      if (done) return
      const b = Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'latin1')
      if (mode !== 'head') return takeBody(b)
      head = Buffer.concat([head, b])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) {
        if (head.length > LAN_HEADER_MAX) finish('bad_answer')
        return
      }
      if (end + 4 > LAN_HEADER_MAX) return finish('bad_answer')
      const lines = head.subarray(0, end).toString('latin1').split('\r\n')
      const m = /^HTTP\/1\.[01] (\d{3})(?: |$)/.exec(lines[0])
      if (!m) return finish('bad_answer')
      status = Number(m[1])
      const h = new Map<string, string>()
      for (const line of lines.slice(1)) {
        const i = line.indexOf(':')
        if (i <= 0) return finish('bad_answer')
        h.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim())
      }
      const enc = (h.get('content-encoding') ?? 'identity').toLowerCase()
      if (enc !== 'identity') return finish('bad_answer')
      const te = (h.get('transfer-encoding') ?? '').toLowerCase()
      if (te !== '' && te !== 'chunked') return finish('bad_answer')
      if (te === 'chunked') mode = 'chunked'
      else if (h.has('content-length')) {
        const cl = h.get('content-length')!
        if (!/^\d{1,12}$/.test(cl)) return finish('bad_answer')
        want = Number(cl)
        if (want > LAN_REQUEST_MAX) return finish('too_large')
        mode = 'length'
      } else mode = 'close'
      const rest = head.subarray(end + 4)
      head = Buffer.alloc(0)
      if (mode === 'length' && want === 0) return finish(null)
      if (rest.length > 0) takeBody(rest)
    })
    s.on('end', () => finish(mode === 'close' ? null : 'connect_failed'))
    s.on('close', () => finish(mode === 'close' && status !== 0 ? null : 'connect_failed'))
    s.on('error', () => finish('connect_failed'))
    try {
      s.write(bytes)
    } catch {
      finish('connect_failed')
    }
  })
}

/** An incremental chunked-framing reader: the decoded bytes in `out`, 'done' after the last chunk and trailer. */
class ChunkReader {
  out: Buffer[] = []
  private pending: Buffer = Buffer.alloc(0)
  private state: 'size' | 'data' | 'crlf' | 'trailer' | 'done' = 'size'
  private left = 0

  feed(b: Buffer): 'more' | 'done' | 'bad' {
    this.pending = this.pending.length === 0 ? b : Buffer.concat([this.pending, b])
    for (;;) {
      if (this.state === 'done') return 'done'
      if (this.state === 'size' || this.state === 'trailer') {
        const i = this.pending.indexOf('\r\n')
        if (i < 0) return this.pending.length > 1024 ? 'bad' : 'more'
        const line = this.pending.subarray(0, i).toString('latin1')
        this.pending = this.pending.subarray(i + 2)
        if (this.state === 'trailer') {
          if (line === '') this.state = 'done'
          continue
        }
        const size = line.split(';')[0].trim()
        if (!/^[0-9a-fA-F]{1,8}$/.test(size)) return 'bad'
        this.left = parseInt(size, 16)
        this.state = this.left === 0 ? 'trailer' : 'data'
        continue
      }
      if (this.state === 'data') {
        if (this.pending.length === 0) return 'more'
        const take = Math.min(this.left, this.pending.length)
        this.out.push(this.pending.subarray(0, take))
        this.pending = this.pending.subarray(take)
        this.left -= take
        if (this.left === 0) this.state = 'crlf'
        continue
      }
      if (this.pending.length < 2) return 'more'
      if (this.pending[0] !== 0x0d || this.pending[1] !== 0x0a) return 'bad'
      this.pending = this.pending.subarray(2)
      this.state = 'size'
    }
  }
}

function defaultConnect(o: ConnectOptions): TlsSocketLike {
  return tlsConnect({ host: o.host, port: o.port, minVersion: o.minVersion, rejectUnauthorized: o.rejectUnauthorized, ALPNProtocols: o.ALPNProtocols })
}

/** One JSON POST over the pin-checked socket: no redirect is followed, the answer is read up to 64 KiB. */
export function defaultPost(socket: TlsSocketLike, req: PostRequest): Promise<{ status: number; body: unknown }> {
  const payload = JSON.stringify(req.body)
  return new Promise((resolve, reject) => {
    const r = httpRequest(
      {
        // No agent key: with agent:false node makes its own Agent, which ignores createConnection and dials a new
        // plain connection to the TLS port (LAN-PAIR-POST, founder demo bug 12-21). The pinned socket carries it.
        createConnection: () => socket as never,
        method: 'POST',
        host: req.host,
        port: req.port,
        path: req.path,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          if (size > MAX_BODY) {
            r.destroy()
            reject(new Error('answer too large'))
            return
          }
          chunks.push(c)
        })
        res.on('end', () => {
          let body: unknown = null
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf-8'))
          } catch {
            body = null
          }
          resolve({ status: res.statusCode ?? 0, body })
        })
        res.on('error', reject)
      },
    )
    r.on('error', reject)
    r.end(payload)
  })
}
