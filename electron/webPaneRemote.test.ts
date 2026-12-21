// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  REMOTE_VERB_RULES,
  installRemoteSession,
  isPasteKey,
  localAddresses,
  refusedAddress,
  remotePartition,
  remotePermission,
  remoteRequestCheck,
  remoteUrlCheck,
  remoteVerbCheck,
  type RemoteSessionLike,
} from './webPaneRemote'

// DESKTOP-REMOTE c3 (design 147 slice c3; plan out/desktop-remote/c3-plan.md; security-lead-rysh-code 17070
// RP-1..RP-6): on a remote session the daemon that drives a web pane is the paired Mac mini, not this Mac's
// sidecar. A remote pane may load only http/https (or about:blank), never this Mac's loopback, link-local or own
// interface addresses (R-1, RP-2), on every request of its partition (RP-1); it lives in its own partition per route
// (R-3); its partition grants no permission but fullscreen (RP-4) and no download (RP-5); and every browser_action
// verb has a remote rule (RP-6), with paste never reading this Mac's clipboard (R-2, RP-3).

const ROUTE = '0123456789abcdef0123456789abcdef'
const LOCAL = new Set(['192.168.1.5', 'fe80::abcd'])

describe('R-3: a remote pane has its own partition per route', () => {
  it('names persist:remote-<route>-<name>', () => {
    expect(remotePartition(ROUTE, 'work')).toBe(`persist:remote-${ROUTE}-work`)
    expect(remotePartition(ROUTE, 'pane-p_1.x')).toBe(`persist:remote-${ROUTE}-pane-p_1.x`)
  })
  it.each([
    ['empty route', '', 'work'],
    ['upper-case route', ROUTE.toUpperCase(), 'work'],
    ['31 hex', ROUTE.slice(1), 'work'],
    ['path in route', '../' + ROUTE.slice(3), 'work'],
    ['not a string', 123 as unknown as string, 'work'],
    ['empty name', ROUTE, ''],
    ['colon in name', ROUTE, 'a:b'],
    ['slash in name', ROUTE, 'a/b'],
  ])('%s is refused', (_n, route, name) => {
    expect(remotePartition(route, name)).toBeNull()
  })
})

describe('RP-2: refused addresses', () => {
  it.each([
    '127.0.0.1',
    '127.8.9.10',
    '0.0.0.0',
    '::1',
    '0:0:0:0:0:0:0:1',
    '::',
    '::ffff:127.0.0.1',
    '169.254.169.254',
    '169.254.1.1',
    'fe80::1',
    'fe80::1%en0',
    '192.168.1.5',
    '::ffff:192.168.1.5',
    'FE80::ABCD',
  ])('%s is refused', (ip) => {
    expect(refusedAddress(ip, LOCAL)).toBe(true)
  })
  it.each(['192.168.1.20', '8.8.8.8', '2001:db8::1', '10.0.0.7'])('%s is allowed', (ip) => {
    expect(refusedAddress(ip, LOCAL)).toBe(false)
  })
  it('this Mac own interface addresses, lower-case, without a zone', () => {
    const got = localAddresses({
      en0: [
        { address: '192.168.1.5', family: 'IPv4', internal: false } as never,
        { address: 'FE80::ABCD%en0', family: 'IPv6', internal: false } as never,
      ],
      lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true } as never],
    })
    expect([...got].sort()).toEqual(['127.0.0.1', '192.168.1.5', 'fe80::abcd'])
  })
})

describe('R-1: what a remote pane may load (create, navigate, will-navigate, will-redirect, popups)', () => {
  it.each(['https://example.com/a?b=1', 'http://192.168.1.20:8080/', 'about:blank', 'https://[2001:db8::1]/'])(
    '%s loads',
    (url) => {
      expect(remoteUrlCheck(url, LOCAL)).toEqual({ ok: true })
    },
  )
  it.each([
    'file:///etc/passwd',
    'data:text/html,<b>x</b>',
    'javascript:alert(1)',
    'blob:https://example.com/0f',
    'chrome://gpu',
    'devtools://devtools/bundled/inspector.html',
    'view-source:https://example.com',
    'ftp://example.com/',
    'ws://example.com/',
    'about:config',
    'http://localhost:3000/',
    'http://LOCALHOST/',
    'http://a.localhost/',
    'http://localhost./',
    'http://127.0.0.2/',
    'http://[::1]:7443/',
    'http://[::ffff:127.0.0.1]/',
    'http://0.0.0.0/',
    'http://[::]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[fe80::1]/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://127.1/',
    'https://192.168.1.5:47391/',
    'not a url',
    '',
  ])('%s is refused with a reason', (url) => {
    const v = remoteUrlCheck(url, LOCAL)
    expect(v.ok).toBe(false)
    expect((v as { why: string }).why).toMatch(/\S/)
  })
})

describe('RP-1 + RP-2: every request of a remote partition, names resolved', () => {
  const resolver = (table: Record<string, string[]>) =>
    vi.fn(async (host: string) => {
      if (host in table) return table[host]
      throw new Error('ENOTFOUND')
    })

  it('a public name loads; an IP literal is never resolved', async () => {
    const resolve = resolver({ 'example.com': ['93.184.216.34'] })
    expect(await remoteRequestCheck('https://example.com/x.js', LOCAL, resolve)).toEqual({ ok: true })
    expect(await remoteRequestCheck('wss://example.com/socket', LOCAL, resolve)).toEqual({ ok: true })
    expect(await remoteRequestCheck('https://93.184.216.34/', LOCAL, resolve)).toEqual({ ok: true })
    expect(resolve).toHaveBeenCalledTimes(2)
  })
  it('a name that resolves to a refused address is refused (any address of it)', async () => {
    const resolve = resolver({
      'localtest.me': ['127.0.0.1'],
      '127.0.0.1.nip.io': ['127.0.0.1'],
      'mixed.example': ['93.184.216.34', '::1'],
      'meta.example': ['169.254.169.254'],
      'self.example': ['192.168.1.5'],
    })
    for (const u of [
      'http://localtest.me:47391/',
      'http://127.0.0.1.nip.io/',
      'https://mixed.example/',
      'http://meta.example/',
      'ws://self.example:7443/',
    ]) {
      expect((await remoteRequestCheck(u, LOCAL, resolve)).ok, u).toBe(false)
    }
  })
  it('a name that does not resolve is refused', async () => {
    expect((await remoteRequestCheck('https://nowhere.invalid/', LOCAL, resolver({}))).ok).toBe(false)
  })
  it('literal loopback, websockets to loopback and other schemes are refused; data and blob stay in the page', async () => {
    const resolve = resolver({})
    for (const u of ['http://127.0.0.1:47391/', 'ws://localhost:7443/', 'ws://[::1]/', 'file:///Users/x/.ssh/id_ed25519', 'chrome://version']) {
      expect((await remoteRequestCheck(u, LOCAL, resolve)).ok, u).toBe(false)
    }
    expect(await remoteRequestCheck('data:image/png;base64,AAAA', LOCAL, resolve)).toEqual({ ok: true })
    expect(await remoteRequestCheck('blob:https://example.com/0f', LOCAL, resolve)).toEqual({ ok: true })
  })
})

describe('RP-4: a remote partition grants no permission but fullscreen', () => {
  it.each([
    'media',
    'display-capture',
    'clipboard-read',
    'clipboard-sanitized-write',
    'notifications',
    'geolocation',
    'midi',
    'midiSysex',
    'hid',
    'serial',
    'usb',
    'fileSystem',
    'openExternal',
    'pointerLock',
    'keyboardLock',
    'idle-detection',
    'window-management',
    'unknown',
    '',
  ])('denies %s', (p) => {
    expect(remotePermission(p)).toBe(false)
  })
  it('allows fullscreen', () => {
    expect(remotePermission('fullscreen')).toBe(true)
  })
})

describe('RP-3: a paste through keys', () => {
  it.each([
    ['v', ['meta']],
    ['V', ['cmd']],
    ['v', ['command']],
    ['v', ['control']],
    ['v', ['ctrl', 'shift']],
    ['v', ['meta', 'alt', 'shift']],
    ['Insert', ['shift']],
    ['Paste', []],
  ])('%s + %j is a paste', (key, mods) => {
    expect(isPasteKey(key, mods)).toBe(true)
  })
  it.each([
    ['v', []],
    ['a', ['meta']],
    ['c', ['meta']],
    ['Insert', []],
    ['Enter', []],
  ])('%s + %j is not', (key, mods) => {
    expect(isPasteKey(key, mods)).toBe(false)
  })
})

describe('RP-6: every browser_action verb has a remote rule; an unknown verb is refused', () => {
  const ctx = { local: LOCAL, clipboardFormats: ['text/plain'] }
  it('the table names exactly the 24 executor verbs', () => {
    expect(Object.keys(REMOTE_VERB_RULES).sort()).toEqual(
      [
        'navigate', 'click', 'type', 'select', 'check', 'scroll', 'hover', 'wait', 'screenshot', 'get_text',
        'get_html', 'get_elements', 'get_value', 'get_tabs', 'switch_tab', 'new_tab', 'close_tab', 'back',
        'forward', 'reload', 'execute_js', 'press_key', 'paste', 'drag_drop',
      ].sort(),
    )
    for (const rule of Object.values(REMOTE_VERB_RULES)) expect(rule).toMatch(/\S/)
  })
  it('navigate follows R-1', () => {
    expect(remoteVerbCheck('navigate', { url: 'https://example.com' }, ctx)).toEqual({ ok: true })
    expect(remoteVerbCheck('navigate', { url: 'file:///etc/hosts' }, ctx).ok).toBe(false)
    expect(remoteVerbCheck('navigate', { url: 'http://localhost:3000' }, ctx).ok).toBe(false)
    expect(remoteVerbCheck('navigate', {}, ctx).ok).toBe(false)
  })
  it('R-2: paste needs text or html, and no non-text format on the clipboard', () => {
    expect(remoteVerbCheck('paste', {}, ctx).ok).toBe(false)
    expect(remoteVerbCheck('paste', { text: '' }, ctx).ok).toBe(false)
    expect(remoteVerbCheck('paste', { text: 'hi' }, ctx)).toEqual({ ok: true })
    expect(remoteVerbCheck('paste', { html: '<b>hi</b>' }, { ...ctx, clipboardFormats: ['text/plain', 'text/html', 'text/rtf'] })).toEqual({ ok: true })
    expect(remoteVerbCheck('paste', { text: 'hi' }, { ...ctx, clipboardFormats: ['image/png'] }).ok).toBe(false)
    expect(remoteVerbCheck('paste', { text: 'hi' }, { ...ctx, clipboardFormats: ['text/plain', 'text/uri-list'] }).ok).toBe(false)
    expect(remoteVerbCheck('paste', { text: 'hi' }, { ...ctx, clipboardFormats: [] })).toEqual({ ok: true })
  })
  it('RP-3: press_key that pastes is refused; type carries no modifiers and runs', () => {
    expect(remoteVerbCheck('press_key', { key: 'v', modifiers: ['meta'] }, ctx).ok).toBe(false)
    expect(remoteVerbCheck('press_key', { key: 'Insert', modifiers: ['shift'] }, ctx).ok).toBe(false)
    expect(remoteVerbCheck('press_key', { key: 'Enter' }, ctx)).toEqual({ ok: true })
    expect(remoteVerbCheck('type', { selector: '#q', text: 'hello' }, ctx)).toEqual({ ok: true })
  })
  it.each(['execute_js', 'get_html', 'get_text', 'screenshot', 'click', 'back', 'reload'])('%s runs in the page', (verb) => {
    expect(remoteVerbCheck(verb, {}, ctx)).toEqual({ ok: true })
  })
  it.each(['download', 'print', 'save_page', 'set_files', '', '__proto__', 'constructor', 'toString'])('%s is refused', (verb) => {
    expect(remoteVerbCheck(verb, {}, ctx).ok).toBe(false)
  })
})

describe('installRemoteSession: the guards on a remote partition', () => {
  function fakeSession() {
    const got: {
      before?: Parameters<RemoteSessionLike['webRequest']['onBeforeRequest']>[1]
      filter?: { urls: string[] }
      request?: Parameters<RemoteSessionLike['setPermissionRequestHandler']>[0]
      check?: Parameters<RemoteSessionLike['setPermissionCheckHandler']>[0]
      device?: Parameters<RemoteSessionLike['setDevicePermissionHandler']>[0]
      display?: Parameters<RemoteSessionLike['setDisplayMediaRequestHandler']>[0]
      download?: Parameters<RemoteSessionLike['on']>[1]
    } = {}
    const ses: RemoteSessionLike = {
      webRequest: { onBeforeRequest: (filter, fn) => ((got.filter = filter), (got.before = fn)) },
      setPermissionRequestHandler: (fn) => (got.request = fn),
      setPermissionCheckHandler: (fn) => (got.check = fn),
      setDevicePermissionHandler: (fn) => (got.device = fn),
      setDisplayMediaRequestHandler: (fn) => (got.display = fn),
      on: (_e, fn) => (got.download = fn),
    }
    return { ses, got }
  }
  const deps = { local: () => LOCAL, resolve: async (h: string) => (h === 'localtest.me' ? ['127.0.0.1'] : ['93.184.216.34']) }
  const decide = (got: ReturnType<typeof fakeSession>['got'], url: string, resourceType: string) =>
    new Promise<boolean>((ok) => got.before!({ url, resourceType }, (r) => ok(r.cancel)))

  it('RP-1: every request on the partition, a subframe or a websocket to loopback cancelled', async () => {
    const { ses, got } = fakeSession()
    installRemoteSession(ses, deps)
    expect(got.filter).toEqual({ urls: ['<all_urls>'] })
    expect(await decide(got, 'http://127.0.0.1:47391/', 'subFrame')).toBe(true)
    expect(await decide(got, 'ws://localhost:7443/ws', 'webSocket')).toBe(true)
    expect(await decide(got, 'http://localtest.me:47391/api', 'xhr')).toBe(true)
    expect(await decide(got, 'file:///etc/passwd', 'mainFrame')).toBe(true)
    expect(await decide(got, 'https://example.com/app.js', 'script')).toBe(false)
  })
  it('RP-4: the mic and clipboard-read are denied; devices, screen share denied; fullscreen allowed', () => {
    const { ses, got } = fakeSession()
    installRemoteSession(ses, deps)
    expect(got.request, 'permission request handler installed').toBeTypeOf('function')
    expect(got.check, 'permission check handler installed').toBeTypeOf('function')
    const ask = (p: string) => {
      let r: boolean | undefined
      got.request!({}, p, (ok) => (r = ok), { requestingUrl: 'https://meet.google.com/x' })
      return r
    }
    expect(ask('media')).toBe(false)
    expect(ask('clipboard-read')).toBe(false)
    expect(ask('notifications')).toBe(false)
    expect(ask('fullscreen')).toBe(true)
    expect(got.check!({}, 'clipboard-read', 'https://example.com', {})).toBe(false)
    expect(got.check!({}, 'media', 'https://example.com', {})).toBe(false)
    expect(got.device!({})).toBe(false)
    let streams: unknown = 'not called'
    got.display!({}, (s) => (streams = s))
    expect(streams).toBeUndefined()
  })
  it('RP-5: a download is cancelled before any file is written', () => {
    const { ses, got } = fakeSession()
    installRemoteSession(ses, deps)
    expect(got.download, 'will-download handler installed').toBeTypeOf('function')
    const ev = { preventDefault: vi.fn() }
    const item = { cancel: vi.fn() }
    got.download!(ev, item)
    expect(ev.preventDefault).toHaveBeenCalled()
    expect(item.cancel).toHaveBeenCalled()
  })
})
