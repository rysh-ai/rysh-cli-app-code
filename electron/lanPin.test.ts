// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LanPins,
  installLanPinVerify,
  lanPinVerdict,
  parsePairingLink,
  pemFingerprint,
  VERIFY_FAIL,
  VERIFY_OK,
  VERIFY_USE_CHROMIUM,
} from './lanPin'

// Design 119 S2, R-5 (lan half): the app takes a lan door's self-signed certificate only on a SHA-256 it
// learned from a pairing link or QR made on the host. No trust on first use: a fingerprint learned any
// other way is refused and never saved. A link never carries a token.

const tmp = (tag: string) => mkdtempSync(join(tmpdir(), `lanpin-${tag}-`))
const mode = (p: string) => statSync(p).mode & 0o777

// A PEM block with arbitrary DER bytes: the pin is the SHA-256 of the DER, nothing is parsed.
function pemOf(der: Buffer): string {
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`
}
const derA = Buffer.from(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }))
const derB = Buffer.from('another certificate, not the paired one')
const fpA = createHash('sha256').update(derA).digest('hex')
const code = 'a'.repeat(32)
const link = (base: string, frag: string) => `${base}/#${frag}`

describe('parsePairingLink', () => {
  it('takes an https lan link with pair, session and a 64-hex fingerprint in the fragment', () => {
    const p = parsePairingLink(link('https://192.168.1.20:7443', `fp=${fpA}&pair=${code}&s=work`))
    expect(p).toEqual({ base: 'https://192.168.1.20:7443', host: '192.168.1.20', session: 'work', code, fp: fpA })
  })

  it('takes an upper-case fingerprint and keeps it lower-case', () => {
    const p = parsePairingLink(link('https://10.0.0.5:7443', `fp=${fpA.toUpperCase()}&pair=${code}&s=w`))
    expect(p?.fp).toBe(fpA)
  })

  it('refuses links that could not have come from ##rysh web pair for a lan door', () => {
    const bad = [
      link('http://192.168.1.20:7443', `fp=${fpA}&pair=${code}&s=w`), // not https
      link('https://example.com:7443', `fp=${fpA}&pair=${code}&s=w`), // a name, not a LAN address
      link('https://8.8.8.8:7443', `fp=${fpA}&pair=${code}&s=w`), // public address
      link('https://127.0.0.1:7443', `fp=${fpA}&pair=${code}&s=w`), // loopback: never another device (15407 LOW-2)
      link('https://[::1]:7443', `fp=${fpA}&pair=${code}&s=w`), // loopback v6
      link('https://u:p@192.168.1.20:7443', `fp=${fpA}&pair=${code}&s=w`), // credentials in the URL
      link('https://192.168.1.20:7443', `pair=${code}&s=w`), // no fingerprint
      link('https://192.168.1.20:7443', `fp=${fpA.slice(1)}&pair=${code}&s=w`), // short fingerprint
      link('https://192.168.1.20:7443', `fp=${fpA}&pair=xyz&s=w`), // not a pairing code
      link('https://192.168.1.20:7443', `fp=${fpA}&pair=${code}`), // no session
      `https://192.168.1.20:7443/?fp=${fpA}&pair=${code}&s=w`, // in the query: a server would see it
      link('https://192.168.1.20:7443', `fp=${fpA}&pair=${code}&s=w&token=x`), // a token never rides along
      'not a link',
    ]
    for (const l of bad) expect(parsePairingLink(l), l).toBeNull()
  })
})

describe('pemFingerprint', () => {
  it('is the hex SHA-256 of the DER, the same value ##rysh web lan prints', () => {
    expect(pemFingerprint(pemOf(derA))).toBe(fpA)
    expect(pemFingerprint('no pem here')).toBeNull()
  })
})

describe('LanPins', () => {
  it('learns only from a parsed pairing link, keeps it in a 0600 file, and a new instance reads it back', () => {
    const file = join(tmp('store'), 'lan-pins.json')
    const pins = new LanPins(file)
    const p = parsePairingLink(link('https://192.168.1.20:7443', `fp=${fpA}&pair=${code}&s=w`))!
    pins.learn(p)
    expect(pins.pinsFor('192.168.1.20')).toEqual([fpA])
    expect(mode(file)).toBe(0o600)
    const text = readFileSync(file, 'utf-8')
    expect(text.includes(code)).toBe(false) // the one-time code is never kept
    expect(new LanPins(file).pinsFor('192.168.1.20')).toEqual([fpA])
  })

  it('refuses a pin file other users can read, and starts empty', () => {
    const file = join(tmp('loose'), 'lan-pins.json')
    writeFileSync(file, JSON.stringify({ version: 1, pins: { '192.168.1.20': [fpA] } }))
    chmodSync(file, 0o644)
    expect(new LanPins(file).pinsFor('192.168.1.20')).toEqual([])
  })

  // security-lead 15407 MED-1: one pin per host; a new fingerprint replaces the old one (the intake asks the
  // user first and says the certificate changed), it is never trusted beside it.
  it('a new fingerprint for a pinned host replaces its pin, never sits beside it', () => {
    const file = join(tmp('replace'), 'lan-pins.json')
    const pins = new LanPins(file)
    const fpB = createHash('sha256').update(derB).digest('hex')
    pins.learn(parsePairingLink(link('https://192.168.1.20:7443', `fp=${fpA}&pair=${code}&s=w`))!)
    pins.learn(parsePairingLink(link('https://192.168.1.20:7443', `fp=${fpB}&pair=${code}&s=w`))!)
    expect(pins.pinsFor('192.168.1.20')).toEqual([fpB])
    expect(new LanPins(file).pinsFor('192.168.1.20')).toEqual([fpB])
  })

  it('forget drops a host', () => {
    const file = join(tmp('forget'), 'lan-pins.json')
    const pins = new LanPins(file)
    pins.learn(parsePairingLink(link('https://192.168.1.20:7443', `fp=${fpA}&pair=${code}&s=w`))!)
    pins.forget('192.168.1.20')
    expect(pins.pinsFor('192.168.1.20')).toEqual([])
    expect(new LanPins(file).pinsFor('192.168.1.20')).toEqual([])
  })
})

describe('lanPinVerdict (no trust on first use)', () => {
  const file = () => join(tmp('verdict'), 'lan-pins.json')

  it('a pinned host is accepted on its pin only, whatever Chromium thought of the chain', () => {
    const pins = new LanPins(file())
    pins.learn(parsePairingLink(link('https://192.168.1.20:7443', `fp=${fpA}&pair=${code}&s=w`))!)
    expect(lanPinVerdict(pins, { hostname: '192.168.1.20', certificate: { data: pemOf(derA) }, verificationResult: 'net::ERR_CERT_AUTHORITY_INVALID' })).toBe(VERIFY_OK)
    expect(lanPinVerdict(pins, { hostname: '192.168.1.20', certificate: { data: pemOf(derB) }, verificationResult: 'net::ERR_CERT_AUTHORITY_INVALID' })).toBe(VERIFY_FAIL)
    expect(lanPinVerdict(pins, { hostname: '192.168.1.20', certificate: { data: pemOf(derB) }, verificationResult: 'net::OK' })).toBe(VERIFY_FAIL)
    expect(lanPinVerdict(pins, { hostname: '192.168.1.20', certificate: { data: 'garbage' }, verificationResult: 'net::OK' })).toBe(VERIFY_FAIL)
  })

  it('an unpinned host keeps Chromium’s own result, and the certificate it showed is never saved', () => {
    const f = file()
    const pins = new LanPins(f)
    expect(lanPinVerdict(pins, { hostname: '192.168.1.30', certificate: { data: pemOf(derA) }, verificationResult: 'net::ERR_CERT_AUTHORITY_INVALID' })).toBe(VERIFY_USE_CHROMIUM)
    expect(pins.pinsFor('192.168.1.30')).toEqual([])
    expect(existsSync(f)).toBe(false)
  })

  it('installLanPinVerify puts the verdict on the session', () => {
    const pins = new LanPins(file())
    pins.learn(parsePairingLink(link('https://192.168.1.20:7443', `fp=${fpA}&pair=${code}&s=w`))!)
    let proc: ((req: any, cb: (v: number) => void) => void) | null = null
    installLanPinVerify({ setCertificateVerifyProc: (p) => { proc = p } }, pins)
    const got: number[] = []
    proc!({ hostname: '192.168.1.20', certificate: { data: pemOf(derB) }, verificationResult: 'net::OK' }, (v) => got.push(v))
    proc!({ hostname: 'rysh.ai', certificate: { data: pemOf(derB) }, verificationResult: 'net::OK' }, (v) => got.push(v))
    expect(got).toEqual([VERIFY_FAIL, VERIFY_USE_CHROMIUM])
  })
})
