// webPaneRemote.ts — DESKTOP-REMOTE c3 (design 147 slice c3; plan out/desktop-remote/c3-plan.md,
// security-lead-rysh-code 17070 RP-1..RP-6).
//
// On a remote session the daemon that drives a web pane is the paired Mac mini, not this Mac's sidecar. A web pane
// it drives runs HERE, so without these rules it could load file:// or this Mac's loopback services and read them
// back (get_text / get_html / screenshot / execute_js). A remote pane therefore:
//   R-1  loads only http / https (or about:blank) and never a refused host (RP-2: loopback, unspecified,
//        link-local, this Mac's own interface addresses, a name resolving to one of those);
//   RP-1 has that rule on EVERY request of its partition (subframes, subresources, fetch / XHR, websockets);
//   R-3  lives in its own partition per route, never this Mac's own profiles;
//   RP-4 gets no permission but fullscreen; RP-5 no download;
//   RP-6 runs only the listed browser_action verbs, each with its rule (R-2 / RP-3: paste never reads this
//        Mac's clipboard).
// Residual (17070 RP-2): DNS rebinding between the onBeforeRequest lookup and Chromium's own connect.

import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'

export const REMOTE_REFUSED = 'not available on a remote session'

export type RemoteVerdict = { ok: true } | { ok: false; why: string }

const OK: RemoteVerdict = { ok: true }
const no = (why: string): RemoteVerdict => ({ ok: false, why })

const ROUTE_ID = /^[0-9a-f]{32}$/
const PARTITION_NAME = /^[A-Za-z0-9_.-]{1,80}$/

/** R-3: the partition of a remote pane, or null when the route id or the name is not well formed. */
export function remotePartition(routeId: unknown, name: string): string | null {
  if (typeof routeId !== 'string' || !ROUTE_ID.test(routeId)) return null
  if (typeof name !== 'string' || !PARTITION_NAME.test(name)) return null
  return `persist:remote-${routeId}-${name}`
}

/** An IPv4 dotted quad as four numbers, or null. */
function v4(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return null
  const n = m.slice(1).map(Number)
  return n.every((x) => x <= 255) ? n : null
}

/** The canonical lower-case form of an address (zone dropped, IPv6 compressed by the URL parser, ::ffff:a.b.c.d to a.b.c.d). */
function canonical(ip: string): string {
  let a = ip.trim().toLowerCase().replace(/^\[|\]$/g, '')
  const zone = a.indexOf('%')
  if (zone >= 0) a = a.slice(0, zone)
  if (a.includes(':')) {
    try {
      a = new URL(`http://[${a}]/`).hostname.replace(/^\[|\]$/g, '')
    } catch {
      return a
    }
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a)
    if (mapped) {
      const hi = parseInt(mapped[1], 16)
      const lo = parseInt(mapped[2], 16)
      return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
    }
  }
  return a
}

/** RP-2: loopback, unspecified, link-local, or one of this Mac's own interface addresses. */
export function refusedAddress(ip: string, local: ReadonlySet<string>): boolean {
  const a = canonical(ip)
  if (local.has(a)) return true
  const q = v4(a)
  if (q) return q[0] === 127 || q[0] === 0 || (q[0] === 169 && q[1] === 254)
  if (!a.includes(':')) return true // not an address at all: refuse
  if (a === '::1' || a === '::') return true
  const first = parseInt(a.split(':')[0] || '0', 16)
  return (first & 0xffc0) === 0xfe80 // fe80::/10
}

/** This Mac's own interface addresses, canonical (lower case, no zone). */
export function localAddresses(ifaces?: NodeJS.Dict<NetworkInterfaceInfo[]>): Set<string> {
  const list = ifaces ?? networkInterfaces()
  const out = new Set<string>()
  for (const infos of Object.values(list)) for (const i of infos ?? []) out.add(canonical(i.address))
  return out
}

/** The host of a parsed URL as an address literal (brackets dropped), or null when it is a name. */
function literal(host: string): string | null {
  const h = host.replace(/^\[|\]$/g, '')
  if (h.includes(':') || v4(h)) return h
  return null
}

/** Names that always mean this machine, whatever DNS says. */
function loopbackName(host: string): boolean {
  const h = host.replace(/\.$/, '')
  return h === 'localhost' || h.endsWith('.localhost')
}

/** The host rule shared by R-1 and RP-1, without DNS: a refused literal or a loopback name. */
function hostRefused(host: string, local: ReadonlySet<string>): string | null {
  if (host === '') return 'no host'
  if (loopbackName(host)) return `this Mac (${host})`
  const lit = literal(host)
  if (lit !== null && refusedAddress(lit, local)) return `this Mac (${host})`
  return null
}

/** R-1: what a remote pane may load as a page (create, navigate, will-navigate, will-redirect, popups). */
export function remoteUrlCheck(url: string, local: ReadonlySet<string>): RemoteVerdict {
  if (typeof url !== 'string') return no('not a web address')
  if (/^about:blank([?#].*)?$/.test(url)) return OK
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return no('not a web address')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return no(`${u.protocol} pages`)
  const bad = hostRefused(u.hostname, local)
  return bad ? no(bad) : OK
}

/** RP-1 + RP-2: any request of a remote partition, with the host's names resolved (any refused address refuses). */
export async function remoteRequestCheck(
  url: string,
  local: ReadonlySet<string>,
  resolve: (host: string) => Promise<string[]>,
): Promise<RemoteVerdict> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return no('not a web address')
  }
  if (u.protocol === 'data:' || u.protocol === 'blob:') return OK // in the page; reaches no host
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return no(`${u.protocol} requests`)
  const host = u.hostname
  const bad = hostRefused(host, local)
  if (bad) return no(bad)
  if (literal(host) !== null) return OK
  let addrs: string[]
  try {
    addrs = await resolve(host.replace(/\.$/, ''))
  } catch {
    return no(`cannot resolve ${host}`)
  }
  if (addrs.length === 0) return no(`cannot resolve ${host}`)
  for (const a of addrs) if (refusedAddress(a, local)) return no(`this Mac (${host} is ${a})`)
  return OK
}

/** RP-4: a remote partition grants no permission but fullscreen. */
export function remotePermission(permission: string): boolean {
  return permission === 'fullscreen'
}

const PASTE_MODS = new Set(['meta', 'cmd', 'command', 'control', 'ctrl'])

/** RP-3: a key press that pastes (Cmd/Ctrl+V in any combination, Shift+Insert, the Paste key). */
export function isPasteKey(key: string, modifiers: readonly string[]): boolean {
  const k = String(key)
  const mods = (Array.isArray(modifiers) ? modifiers : []).map((m) => String(m).toLowerCase())
  if (k === 'Paste') return true
  if (k.toLowerCase() === 'v' && mods.some((m) => PASTE_MODS.has(m))) return true
  if (k === 'Insert' && mods.includes('shift')) return true
  return false
}

/** RP-6: every browser_action verb of webPaneExecutor.ts with its rule on a remote pane. Anything else is refused. */
export const REMOTE_VERB_RULES: Readonly<Record<string, string>> = Object.freeze({
  navigate: 'R-1 on the url; will-navigate / will-redirect and the partition guard re-check',
  click: 'runs in the page; a navigation it starts is re-checked by will-navigate and the partition guard',
  type: 'inserts text, no modifiers: cannot paste',
  select: 'runs in the page',
  check: 'runs in the page',
  scroll: 'runs in the page',
  hover: 'runs in the page',
  wait: 'runs in the page',
  screenshot: 'captures this pane only (an R-1 page)',
  get_text: 'reads this pane only (an R-1 page)',
  get_html: 'reads this pane only (an R-1 page)',
  get_elements: 'reads this pane only (an R-1 page)',
  get_value: 'reads this pane only (an R-1 page)',
  get_tabs: 'lists this pane only',
  switch_tab: 'unsupported in the desktop executor',
  new_tab: 'unsupported in the desktop executor',
  close_tab: 'unsupported in the desktop executor',
  back: 're-checked by will-navigate and the partition guard',
  forward: 're-checked by will-navigate and the partition guard',
  reload: 're-checked by the partition guard',
  execute_js: 'runs in the page main world only (no node, sandboxed)',
  press_key: 'RP-3: a paste key (Cmd/Ctrl+V, Shift+Insert, Paste) is refused',
  paste: 'R-2: needs text or html; refused while the clipboard holds a non-text format; the clipboard is restored',
  drag_drop: 'synthetic DOM events in the page; no file is dropped',
})

const TEXT_FORMATS = new Set(['text/plain', 'text/html', 'text/rtf'])

/** RP-6: may this verb run on a remote pane? */
export function remoteVerbCheck(
  action: string,
  params: Record<string, unknown>,
  ctx: { local: ReadonlySet<string>; clipboardFormats: readonly string[] },
): RemoteVerdict {
  if (typeof action !== 'string' || !Object.prototype.hasOwnProperty.call(REMOTE_VERB_RULES, action)) {
    return no(`the ${String(action) || 'unnamed'} action`)
  }
  const p = params && typeof params === 'object' ? params : {}
  if (action === 'navigate') {
    if (typeof p.url !== 'string') return no('navigate without a url')
    return remoteUrlCheck(p.url, ctx.local)
  }
  if (action === 'press_key') {
    const mods = Array.isArray(p.modifiers) ? (p.modifiers as unknown[]).map(String) : []
    if (isPasteKey(String(p.key ?? ''), mods)) return no('a paste key reads this Mac clipboard')
    return OK
  }
  if (action === 'paste') {
    const has = (v: unknown) => typeof v === 'string' && v !== ''
    if (!has(p.text) && !has(p.html)) return no('paste without text reads this Mac clipboard')
    const other = ctx.clipboardFormats.filter((f) => !TEXT_FORMATS.has(f))
    if (other.length) return no(`paste while the clipboard holds ${other.join(', ')}`)
    return OK
  }
  return OK
}

/** The parts of an Electron session a remote partition's guards use. */
export interface RemoteSessionLike {
  webRequest: {
    onBeforeRequest(
      filter: { urls: string[] },
      listener: (details: { url: string; resourceType?: string }, callback: (r: { cancel: boolean }) => void) => void,
    ): void
  }
  setPermissionRequestHandler(fn: (wc: unknown, permission: string, cb: (ok: boolean) => void, details?: unknown) => void): void
  setPermissionCheckHandler(fn: (wc: unknown, permission: string, origin?: string, details?: unknown) => boolean): void
  setDevicePermissionHandler(fn: (details: unknown) => boolean): void
  setDisplayMediaRequestHandler(fn: (req: unknown, cb: (streams?: unknown) => void) => void): void
  on(event: 'will-download', fn: (event: { preventDefault(): void }, item: { cancel(): void }) => void): void
}

/** RP-1, RP-4, RP-5: the guards every remote partition carries. Install once per session. */
export function installRemoteSession(
  ses: RemoteSessionLike,
  deps: { local: () => ReadonlySet<string>; resolve: (host: string) => Promise<string[]> },
): void {
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    remoteRequestCheck(details.url, deps.local(), deps.resolve).then(
      (v) => {
        if (!v.ok) console.warn(`[webPane:remote] refused ${details.resourceType ?? 'request'}: ${v.why}`)
        callback({ cancel: !v.ok })
      },
      () => callback({ cancel: true }),
    )
  })
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(remotePermission(permission)))
  ses.setPermissionCheckHandler((_wc, permission) => remotePermission(permission))
  ses.setDevicePermissionHandler(() => false)
  ses.setDisplayMediaRequestHandler((_req, cb) => cb())
  ses.on('will-download', (event, item) => {
    event.preventDefault()
    item.cancel()
  })
}
