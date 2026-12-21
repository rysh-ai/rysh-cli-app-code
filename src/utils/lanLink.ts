/**
 * Design 147 LAN-DOOR intake (renderer half): what a pasted pairing link shows the user before anything is paired.
 * Display only; the main process parses the link again (electron/lanPin.ts parsePairingLink) and is the gate.
 * lanLinkAgree.test.ts holds the two parsers to the same verdict, host, session and fingerprint on one corpus.
 * The preview never carries the pairing code: it is sent once by main and never shown.
 */

export interface LanLinkPreview {
  /** The lan door's address, an IP literal (no brackets). */
  host: string
  session: string
  /** Lower-case hex SHA-256 of the door's certificate. */
  fp: string
}

const FP_RE = /^[0-9a-f]{64}$/
const CODE_RE = /^[0-9a-f]{32}$/
const LINK_KEYS = ['fp', 'pair', 's']
const V4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/

/** A private or link-local IP literal, loopback refused (the same set as lanPin.ts lanAddress). */
function lanHost(h: string): boolean {
  if (V4_RE.test(h)) {
    const [a, b] = h.split('.').map(Number)
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  // The URL parser has already checked and compressed a bracketed IPv6 literal.
  if (h.includes(':')) return /^fe[89ab][0-9a-f]:/.test(h) || /^f[cd][0-9a-f]{2}:/.test(h)
  return false
}

/** Host, session and fingerprint of a link `##rysh web pair` made, or null when it could not have come from it. */
export function previewPairingLink(link: string): LanLinkPreview | null {
  let u: URL
  try {
    u = new URL(link.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search !== '' || u.pathname !== '/') return null
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!lanHost(host)) return null
  const frag = new URLSearchParams(u.hash.replace(/^#/, ''))
  for (const k of frag.keys()) if (!LINK_KEYS.includes(k)) return null
  for (const k of LINK_KEYS) if (frag.getAll(k).length !== 1) return null
  const fp = (frag.get('fp') ?? '').toLowerCase()
  const session = frag.get('s') ?? ''
  if (!FP_RE.test(fp) || !CODE_RE.test(frag.get('pair') ?? '')) return null
  if (session === '' || session.length > 256 || /[\u0000-\u001f\u007f]/.test(session)) return null
  return { host, session, fp }
}

/** A fingerprint in groups of four, the way the host prints it for reading aloud. */
export function fpGroups(fp: string): string {
  return (fp.match(/.{1,4}/g) ?? []).join(' ')
}

const SAY: Record<string, string> = {
  not_a_pairing_link: 'this is not a pairing link from ##rysh web pair',
  no_secure_storage: 'this computer cannot encrypt the lan sign-in, so nothing was paired',
  not_paired: 'this lan door is not paired',
  certificate_changed: 'the lan door shows another certificate than the one it was paired with; pair again',
  tls_version: 'the lan door does not speak TLS 1.3',
  connect_failed: 'the lan door could not be reached',
  pair_refused: 'the pairing code was refused (wrong, used or expired)',
  unknown_route: 'no such lan route',
  expired: 'the lan sign-in expired; pair again',
  store_failed: 'the lan sign-in could not be saved, so nothing was paired',
  not_app_window: 'only the app window may use the lan door',
  // DESKTOP-REMOTE c2 (lan:fetch).
  not_allowed: 'not available on a remote session',
  too_large: 'the remote answer was too large',
  bad_answer: 'the remote answer was not understood',
  bad_request: 'the lan sign-in or address is damaged; pair again',
}

/** The user-facing words for a lan bridge error code. */
export function lanSay(code: string): string {
  return SAY[code] ?? 'the lan door failed'
}
