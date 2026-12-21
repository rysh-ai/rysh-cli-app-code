// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parsePairingLink } from './lanPin'
import { previewPairingLink } from '../src/utils/lanLink'

// Design 147 LAN-DOOR intake: what the intake shows for a pasted link (renderer, previewPairingLink) and what main
// pairs with (parsePairingLink) are one verdict, one host, one session and one fingerprint, so the user never
// confirms a host or certificate other than the one main pins.

const FP = 'ab12'.repeat(16)
const CODE = '0f'.repeat(16)
const link = (host: string, frag = `fp=${FP}&pair=${CODE}&s=work`, path = '/') => `https://${host}:7443${path}#${frag}`

const CORPUS = [
  link('192.168.1.20'),
  link('10.0.0.5'),
  link('172.16.0.1'),
  link('172.31.0.1'),
  link('172.15.0.1'),
  link('172.32.0.1'),
  link('169.254.1.1'),
  link('192.169.1.1'),
  link('127.0.0.1'),
  link('0.0.0.0'),
  link('8.8.8.8'),
  link('192.168.1'),
  link('0xc0.0xa8.1.20'),
  link('3232235796'),
  link('[fe80::1]'),
  link('[FE80::1]'),
  link('[febf::1]'),
  link('[fec0::1]'),
  link('[fc00::1]'),
  link('[fd12:3456::9]'),
  link('[::1]'),
  link('[::ffff:192.168.1.20]'),
  link('[2001:db8::1]'),
  link('example.lan'),
  link('192.168.1.20.nip.io'),
  `  ${link('192.168.1.20')}\n`,
  link('192.168.1.20').replace('https:', 'http:'),
  link('192.168.1.20').replace('https://', 'https://u@'),
  link('192.168.1.20').replace('https://', 'https://u:p@'),
  link('192.168.1.20', undefined, '/x'),
  link('192.168.1.20', undefined, '/?a=1'),
  link('192.168.1.20', undefined, '/?'),
  link('192.168.1.20', `fp=${FP.toUpperCase()}&pair=${CODE}&s=work`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE.toUpperCase()}&s=work`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}&s=a+b%20c`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}&s=work&x=1`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}&s=work&s=two`),
  link('192.168.1.20', `fp=${FP}&fp=${FP}&pair=${CODE}&s=work`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}`),
  link('192.168.1.20', `pair=${CODE}&s=work`),
  link('192.168.1.20', `fp=${FP.slice(2)}&pair=${CODE}&s=work`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE.slice(2)}&s=work`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}&s=`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}&s=a%0Ab`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}&s=a%7Fb`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}&s=${'x'.repeat(256)}`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}&s=${'x'.repeat(257)}`),
  link('192.168.1.20', `fp=${FP}&pair=${CODE}&s=%E2%9C%93`),
  `https://192.168.1.20/#fp=${FP}&pair=${CODE}&s=work`,
  '',
  'not a url',
  'javascript:alert(1)',
]

describe('intake preview agrees with the main-process link parser', () => {
  it('has both verdicts in the corpus', () => {
    const ok = CORPUS.filter((l) => parsePairingLink(l) !== null).length
    expect(ok).toBeGreaterThanOrEqual(10)
    expect(CORPUS.length - ok).toBeGreaterThanOrEqual(25)
  })

  it('gives the same verdict, host, session and fingerprint, and never the code, for every link', () => {
    const differ = CORPUS.flatMap((l) => {
      const m = parsePairingLink(l)
      const want = m === null ? null : { host: m.host, session: m.session, fp: m.fp }
      const got = previewPairingLink(l)
      return JSON.stringify(got) === JSON.stringify(want) ? [] : [{ link: l, want, got }]
    })
    expect(differ).toEqual([])
  })
})
