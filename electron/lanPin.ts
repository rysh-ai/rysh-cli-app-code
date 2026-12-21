import { createHash, randomBytes } from 'crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { isIP } from 'net'
import { dirname } from 'path'
import { privateMode } from './privatePath'

/**
 * Design 119 S2, R-5 (lan half): the lan door of a rysh session serves HTTPS with a certificate the session
 * made itself, so no CA vouches for it. The app takes such a certificate only when its SHA-256 matches a pin
 * learned from a pairing link (or its QR) made on the host with `##rysh web pair` (later also from the relay
 * route list, fetched over rysh.ai TLS). There is no trust on first use: a host with no pin keeps Chromium's
 * own check, which refuses a self-signed certificate, and the certificate it showed is never saved.
 *
 * The pin is the hex SHA-256 of the certificate's DER, the value `##rysh web lan` prints and the link carries
 * as `fp`. A pairing link carries its code, the session and the pin after `#`, never a token or a password.
 *
 * A pin is per IP address, not per port: Electron's verify proc is not told the port, so a pinned address's
 * certificate is checked on every HTTPS port of that address (security-lead 15407 LOW-1). Each address has one
 * pin; a new one replaces it (15407 MED-1). learn() itself never asks: the caller (the intake, not shipped
 * yet) learns only on the user's own paste or scan, shows host, session and fingerprint and asks first, and
 * for a pinned address says the certificate changed before it replaces the pin.
 */

/** setCertificateVerifyProc results: accept, reject, or keep Chromium's own verdict. */
export const VERIFY_OK = 0
export const VERIFY_FAIL = -2
export const VERIFY_USE_CHROMIUM = -3

export interface LanPairing {
  /** The lan door's https origin. */
  base: string
  /** Its address, an IP literal (no brackets). */
  host: string
  session: string
  /** The one-time pairing code; sent once with the sign-in, never stored. */
  code: string
  /** Lower-case hex SHA-256 of the door's certificate. */
  fp: string
}

const FP_RE = /^[0-9a-f]{64}$/
const CODE_RE = /^[0-9a-f]{32}$/
const LINK_KEYS = new Set(['fp', 'pair', 's'])
/**
 * True for a private or link-local IP literal: another machine's lan door. Loopback is refused: a lan door
 * on loopback is never another device (security-lead 15407 LOW-2).
 */
export function lanAddress(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (isIP(h) === 4) {
    const [a, b] = h.split('.').map(Number)
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  if (isIP(h) === 6) {
    return /^fe[89ab][0-9a-f]:/.test(h) || /^f[cd][0-9a-f]{2}:/.test(h)
  }
  return false
}

function normHost(host: string): string {
  return host.replace(/^\[|\]$/g, '').toLowerCase()
}

/**
 * The lan pairing in a link `##rysh web pair` made, or null when the link could not have come from it: https
 * only, a lan IP literal, no credentials, no query, and exactly `fp`, `pair` and `s` in the fragment.
 */
export function parsePairingLink(link: string): LanPairing | null {
  let u: URL
  try {
    u = new URL(link.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search !== '' || u.pathname !== '/') return null
  const host = normHost(u.hostname)
  if (!lanAddress(host)) return null
  const frag = new URLSearchParams(u.hash.replace(/^#/, ''))
  for (const k of frag.keys()) if (!LINK_KEYS.has(k)) return null
  for (const k of LINK_KEYS) if (frag.getAll(k).length !== 1) return null
  const fp = (frag.get('fp') ?? '').toLowerCase()
  const code = frag.get('pair') ?? ''
  const session = frag.get('s') ?? ''
  if (!FP_RE.test(fp) || !CODE_RE.test(code)) return null
  if (session === '' || session.length > 256 || /[\u0000-\u001f\u007f]/.test(session)) return null
  return { base: u.origin, host, session, code, fp }
}

/** Hex SHA-256 of the DER in a PEM certificate, or null when there is none. */
export function pemFingerprint(pem: string): string | null {
  const m = /-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----/.exec(pem)
  if (!m) return null
  const der = Buffer.from(m[1].replace(/\s+/g, ''), 'base64')
  if (der.length === 0) return null
  return createHash('sha256').update(der).digest('hex')
}

interface PinFile {
  version: 1
  pins: Record<string, string[]>
}

/**
 * The learned pins, host -> fingerprints, kept in an owner-only (0600) file. Only a parsed pairing link adds
 * one; a file other users could change is ignored (no pins). The one-time code is never kept.
 */
export class LanPins {
  private pins = new Map<string, string[]>()

  constructor(private readonly file: string | null) {
    if (file) this.load(file)
  }

  private load(file: string): void {
    try {
      const st = lstatSync(file)
      if (!st.isFile() || !privateMode(st, file)) return
      if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return
      const doc = JSON.parse(readFileSync(file, 'utf-8')) as PinFile
      if (doc?.version !== 1 || typeof doc.pins !== 'object' || doc.pins === null) return
      for (const [host, fps] of Object.entries(doc.pins)) {
        if (!lanAddress(host) || !Array.isArray(fps)) continue
        const ok = fps.filter((f) => typeof f === 'string' && FP_RE.test(f)).slice(-1)
        if (ok.length > 0) this.pins.set(normHost(host), ok)
      }
    } catch {
      this.pins.clear()
    }
  }

  private save(): void {
    if (!this.file) return
    const doc: PinFile = { version: 1, pins: Object.fromEntries(this.pins) }
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.tmp-${randomBytes(6).toString('hex')}`
    try {
      writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      chmodSync(tmp, 0o600)
      renameSync(tmp, this.file)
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
   * Pin the certificate a host-made pairing link names for its lan address, replacing any earlier pin of
   * that address (one pin per address). The caller asks the user first; see the comment at the top.
   */
  learn(p: LanPairing): void {
    const host = normHost(p.host)
    if (!lanAddress(host) || !FP_RE.test(p.fp)) return
    this.pins.set(host, [p.fp])
    this.save()
  }

  pinsFor(host: string): string[] {
    return [...(this.pins.get(normHost(host)) ?? [])]
  }

  forget(host: string): void {
    if (this.pins.delete(normHost(host))) this.save()
  }
}

export interface VerifyRequest {
  hostname: string
  certificate: { data: string }
  verificationResult: string
}

/**
 * The verdict for one TLS certificate: a pinned host passes on its pin only (whatever Chromium thought of the
 * chain); any other host keeps Chromium's verdict. Nothing is ever learned here.
 */
export function lanPinVerdict(pins: LanPins, req: VerifyRequest): number {
  const want = pins.pinsFor(req.hostname)
  if (want.length === 0) return VERIFY_USE_CHROMIUM
  const got = pemFingerprint(req.certificate?.data ?? '')
  return got !== null && want.includes(got) ? VERIFY_OK : VERIFY_FAIL
}

interface CertSessionLike {
  setCertificateVerifyProc: (proc: (req: VerifyRequest, callback: (verdict: number) => void) => void) => void
}

/** Install the pin check on `ses` (the app window's default session). */
export function installLanPinVerify(ses: CertSessionLike, pins: LanPins): void {
  ses.setCertificateVerifyProc((req, callback) => {
    let verdict = VERIFY_USE_CHROMIUM
    try {
      verdict = lanPinVerdict(pins, req)
    } catch {
      // Chromium's own check still refuses a self-signed certificate, so this never trusts one on first use.
      verdict = pins.pinsFor(req?.hostname ?? '').length > 0 ? VERIFY_FAIL : VERIFY_USE_CHROMIUM
    }
    callback(verdict)
  })
}
