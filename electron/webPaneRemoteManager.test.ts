// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// DESKTOP-REMOTE c3 (plan out/desktop-remote/c3-plan.md; security-lead-rysh-code 17070): WebPaneManager and the
// browser_action executor on a REMOTE pane (created with opts.remote = <route id>). Main is the gate: R-1 on create,
// navigate, will-navigate, will-redirect and popups; R-3 its own partition per route, with the remote guards and
// never meetingPermissions (RP-4); RP-5 file choosers intercepted over CDP; R-2 / RP-3 paste; RP-6 verbs. A local
// pane (no opts.remote) is unchanged.

const ROUTE = '0123456789abcdef0123456789abcdef'

const state = vi.hoisted(() => ({
  sessions: new Map<string, any>(),
  views: [] as any[],
  clip: { formats: ['text/plain'] as string[], text: 'MINE', html: '<i>MINE</i>', rtf: '' },
}))

function noop(): any {
  const target = function () {}
  const p: any = new Proxy(target, { get: (_t, k) => (k === 'then' ? undefined : p), apply: () => p })
  return p
}

/** A recording stand-in for a WebContentsView's webContents; anything else is a no-op. */
function fakeContents() {
  const listeners = new Map<string, ((...a: any[]) => void)[]>()
  let url = ''
  let attached = false
  const wc: any = {
    loads: [] as string[],
    loadURL: vi.fn(async (u: string) => {
      wc.loads.push(u)
      url = u
    }),
    getURL: () => url,
    getTitle: () => '',
    isLoading: () => false,
    isDestroyed: () => false,
    isFocused: () => false,
    on: (e: string, fn: (...a: any[]) => void) => {
      if (!listeners.has(e)) listeners.set(e, [])
      listeners.get(e)!.push(fn)
      return wc
    },
    removeListener: () => wc,
    emit: (e: string, ...a: any[]) => (listeners.get(e) ?? []).forEach((f) => f(...a)),
    setWindowOpenHandler: (fn: any) => (wc.openHandler = fn),
    paste: vi.fn(),
    focus: () => {},
    navigationHistory: { canGoBack: () => false, canGoForward: () => false, clear: () => {} },
    debugger: {
      isAttached: () => attached,
      attach: () => (attached = true),
      sendCommand: vi.fn(async () => ({})),
      on: () => {},
    },
    executeJavaScript: vi.fn(async () => true),
  }
  return new Proxy(wc, { get: (t, k) => (k in t ? t[k] : k === 'then' ? undefined : noop()) })
}

vi.mock('electron', () => {
  function fakeSession(name: string) {
    const s: any = {
      name,
      before: undefined as any,
      request: undefined as any,
      requestInstalls: 0,
      clearStorageData: vi.fn(async () => {}),
      setUserAgent: () => {},
      webRequest: { onBeforeSendHeaders: () => {}, onBeforeRequest: (_f: unknown, fn: any) => (s.before = fn) },
      cookies: { set: async () => {} },
      setPermissionRequestHandler: (fn: any) => {
        s.requestInstalls++
        s.request = fn
      },
      setPermissionCheckHandler: (fn: any) => (s.check = fn),
      setDisplayMediaRequestHandler: () => {},
      setDevicePermissionHandler: () => {},
      on: () => {},
    }
    return s
  }
  class WebContentsView {
    webContents = fakeContents()
    session: any
    constructor(o: any) {
      this.session = o?.webPreferences?.session
      state.views.push(this)
    }
    setBounds() {}
    setVisible() {}
  }
  return {
    BrowserWindow: class {},
    WebContentsView,
    desktopCapturer: { getSources: async () => [] },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    webContents: { fromFrame: () => undefined },
    clipboard: {
      availableFormats: vi.fn(() => state.clip.formats),
      readText: vi.fn(() => state.clip.text),
      readHTML: vi.fn(() => state.clip.html),
      readRTF: vi.fn(() => state.clip.rtf),
      write: vi.fn(),
      writeText: vi.fn(),
    },
    session: {
      fromPartition: (name: string) => {
        if (!state.sessions.has(name)) state.sessions.set(name, fakeSession(name))
        return state.sessions.get(name)
      },
    },
  }
})

if (!process.versions.chrome) Object.defineProperty(process.versions, 'chrome', { value: '140.0.0.0' })

const electron = await import('electron')
const { WebPaneManager } = await import('./webPaneManager')
const { executeBrowserAction } = await import('./webPaneExecutor')

function manager() {
  const win = { contentView: { addChildView: () => {}, removeChildView: () => {} }, isDestroyed: () => false }
  const m = new WebPaneManager(win as never)
  const statuses: any[] = []
  m.onStatusUpdate((s) => statuses.push(s))
  return { m, statuses }
}
const wcOf = (m: any, id: string) => m.panes.get(id)?.view.webContents
const settle = () => new Promise((ok) => setTimeout(ok, 30))

beforeEach(() => {
  state.sessions.clear()
  state.views.length = 0
  state.clip = { formats: ['text/plain'], text: 'MINE', html: '<i>MINE</i>', rtf: '' }
  vi.mocked(electron.clipboard.write).mockClear()
  vi.mocked(electron.clipboard.writeText).mockClear()
  vi.mocked(electron.clipboard.readText).mockClear()
})

describe('R-3 + RP-4: a remote pane lives in its own partition with the remote guards', () => {
  it('persist:remote-<route>-<profile>, never this Mac profile; requests guarded; no permission but fullscreen', async () => {
    const { m } = manager()
    m.create('p', 'https://example.com', 'work', undefined, { remote: ROUTE })
    await settle()
    expect([...state.sessions.keys()]).toEqual([`persist:remote-${ROUTE}-work`])
    const s = state.sessions.get(`persist:remote-${ROUTE}-work`)
    expect(s.before, 'RP-1 onBeforeRequest on the remote partition').toBeTypeOf('function')
    expect(wcOf(m, 'p').loads).toContain('https://example.com')
    expect(m.remoteOf('p')).toBe(ROUTE)
    let mic: boolean | undefined
    s.request({}, 'media', (ok: boolean) => (mic = ok), { requestingUrl: 'https://example.com', mediaTypes: ['audio'] })
    expect(mic).toBe(false)
  })
  it('a remote MEETING pane gets no mic either: meetingPermissions is not installed there', async () => {
    const { m } = manager()
    m.create('mtg', 'https://meet.google.com/abc-defg-hij', 'work', undefined, { meeting: true, remote: ROUTE })
    await settle()
    const s = state.sessions.get(`persist:remote-${ROUTE}-work`)
    expect(s?.requestInstalls).toBe(1)
    let mic: boolean | undefined
    s.request(wcOf(m, 'mtg'), 'media', (ok: boolean) => (mic = ok), { requestingUrl: 'https://meet.google.com/abc-defg-hij', mediaTypes: ['audio', 'video'] })
    expect(mic).toBe(false)
  })
  it('a pane moving from local to remote is rebuilt in the remote partition, not re-shown', async () => {
    const { m } = manager()
    m.create('p', 'https://example.com', 'work')
    m.create('p', 'https://example.com', 'work', undefined, { remote: ROUTE })
    await settle()
    expect(state.views).toHaveLength(2)
    expect(state.views[1].session.name).toBe(`persist:remote-${ROUTE}-work`)
    expect(m.remoteOf('p')).toBe(ROUTE)
  })
  it('a bad route id creates nothing', async () => {
    const { m } = manager()
    m.create('p', 'https://example.com', 'work', undefined, { remote: 'not-a-route' })
    await settle()
    expect(state.views).toHaveLength(0)
    expect(m.remoteOf('p')).toBeNull()
  })
  it('Forget clears that route own partitions only', async () => {
    const { m } = manager()
    m.create('a', 'https://example.com', 'work', undefined, { remote: ROUTE })
    m.create('b', 'https://example.com', 'work')
    await settle()
    await m.forgetRemote(ROUTE)
    expect(state.sessions.has(`persist:remote-${ROUTE}-work`), 'the remote partition exists').toBe(true)
    expect(state.sessions.get(`persist:remote-${ROUTE}-work`)?.clearStorageData).toHaveBeenCalled()
    expect(state.sessions.get('persist:work').clearStorageData).not.toHaveBeenCalled()
  })
})

describe('R-1 in main: what a remote pane loads', () => {
  it('create with file:// loads nothing of it and says why', async () => {
    const { m, statuses } = manager()
    m.create('p', 'file:///etc/passwd', 'work', undefined, { remote: ROUTE })
    await settle()
    expect(wcOf(m, 'p')?.loads ?? []).not.toContain('file:///etc/passwd')
    expect(statuses.some((s) => /not available on a remote session/.test(s.loadError?.description ?? ''))).toBe(true)
  })
  it('navigate to this Mac loopback is refused', async () => {
    const { m } = manager()
    m.create('p', 'https://example.com', 'work', undefined, { remote: ROUTE })
    await settle()
    m.navigate('p', 'http://localhost:3000/')
    await settle()
    expect(wcOf(m, 'p').loads).not.toContain('http://localhost:3000/')
  })
  it('will-navigate and will-redirect to loopback are prevented; to a public page they are not', async () => {
    const { m } = manager()
    m.create('p', 'https://example.com', 'work', undefined, { remote: ROUTE })
    await settle()
    const wc = wcOf(m, 'p')
    for (const ev of ['will-navigate', 'will-redirect']) {
      const bad = { url: 'http://127.0.0.1:47391/', isMainFrame: true, preventDefault: vi.fn() }
      wc.emit(ev, bad)
      expect(bad.preventDefault, ev).toHaveBeenCalled()
      const good = { url: 'https://example.org/', isMainFrame: true, preventDefault: vi.fn() }
      wc.emit(ev, good)
      expect(good.preventDefault, ev).not.toHaveBeenCalled()
    }
  })
  it('a popup to file:// or loopback is denied and never loaded', async () => {
    const { m } = manager()
    m.create('p', 'https://example.com', 'work', undefined, { remote: ROUTE })
    await settle()
    const wc = wcOf(m, 'p')
    for (const disposition of ['new-window', 'foreground-tab']) {
      expect(wc.openHandler({ url: 'file:///etc/passwd', disposition })).toEqual({ action: 'deny' })
      expect(wc.openHandler({ url: 'http://localhost:7443/', disposition })).toEqual({ action: 'deny' })
    }
    await settle()
    expect(wc.loads).not.toContain('file:///etc/passwd')
    expect(wc.loads).not.toContain('http://localhost:7443/')
  })
  it('PW-1: a remote pane opens no child window: an R-1 popup loads in the pane itself, a refused one nowhere', async () => {
    const { m } = manager()
    m.create('p', 'https://example.com', 'work', undefined, { remote: ROUTE })
    await settle()
    const wc = wcOf(m, 'p')
    for (const disposition of ['new-window', 'other', 'foreground-tab', 'background-tab']) {
      const url = `https://accounts.example.com/${disposition}`
      expect(wc.openHandler({ url, disposition }), disposition).toEqual({ action: 'deny' })
      await settle()
      expect(wc.loads, disposition).toContain(url)
    }
    expect(wc.openHandler({ url: 'http://127.0.0.1:47391/', disposition: 'new-window' })).toEqual({ action: 'deny' })
    await settle()
    expect(wc.loads).not.toContain('http://127.0.0.1:47391/')
  })
  it('PW-1: a LOCAL pane keeps its sign-in popups (new-window opens a child window)', async () => {
    const { m } = manager()
    m.create('l', 'https://example.com', 'work')
    await settle()
    expect(wcOf(m, 'l').openHandler({ url: 'https://accounts.example.com/', disposition: 'new-window' }).action).toBe('allow')
  })
  it('RP-5: a remote pane intercepts file choosers over CDP; a local pane does not', async () => {
    const { m } = manager()
    m.create('r', 'https://example.com', 'work', undefined, { remote: ROUTE })
    m.create('l', 'https://example.com', 'home')
    await settle()
    const cmds = (id: string) => wcOf(m, id).debugger.sendCommand.mock.calls.map((c: any[]) => c[0])
    expect(cmds('r')).toContain('Page.setInterceptFileChooserDialog')
    expect(wcOf(m, 'r').debugger.sendCommand.mock.calls.find((c: any[]) => c[0] === 'Page.setInterceptFileChooserDialog')?.[1]).toEqual({ enabled: true })
    expect(cmds('l')).not.toContain('Page.setInterceptFileChooserDialog')
  })
  it('a LOCAL pane is unchanged: its own partition, file:// still loads, will-navigate to localhost not prevented', async () => {
    const { m } = manager()
    m.create('l', 'file:///tmp/report.html', 'work')
    await settle()
    expect([...state.sessions.keys()]).toEqual(['persist:work'])
    expect(wcOf(m, 'l').loads).toContain('file:///tmp/report.html')
    expect(m.remoteOf('l')).toBeNull()
    const ev = { url: 'http://localhost:3000/', isMainFrame: true, preventDefault: vi.fn() }
    wcOf(m, 'l').emit('will-navigate', ev)
    expect(ev.preventDefault).not.toHaveBeenCalled()
  })
})

describe('the executor on a remote pane (R-2, RP-3, RP-6)', () => {
  async function remotePane() {
    const { m } = manager()
    m.create('p', 'https://example.com', 'work', undefined, { remote: ROUTE })
    await settle()
    return m
  }
  it('paste with no text is refused and this Mac clipboard is never read', async () => {
    const m = await remotePane()
    const r = await executeBrowserAction(m, 'p', 'paste', {})
    expect(r.success).toBe(false)
    expect(r.error ?? '').toMatch(/not available on a remote session/)
    expect(wcOf(m, 'p').paste).not.toHaveBeenCalled()
    expect(electron.clipboard.readText).not.toHaveBeenCalled()
  })
  it('paste with text seeds the clipboard, pastes, and restores what was there', async () => {
    const m = await remotePane()
    const r = await executeBrowserAction(m, 'p', 'paste', { text: 'hello' })
    expect(r.success).toBe(true)
    expect(wcOf(m, 'p').paste).toHaveBeenCalled()
    const writes = vi.mocked(electron.clipboard.write).mock.calls.map((c) => c[0])
    expect(writes.at(-1)).toEqual({ text: 'MINE', html: '<i>MINE</i>', rtf: '' })
  })
  it('paste is refused while the clipboard holds an image or files, and nothing is written', async () => {
    const m = await remotePane()
    for (const formats of [['image/png'], ['text/plain', 'text/uri-list']]) {
      state.clip.formats = formats
      const r = await executeBrowserAction(m, 'p', 'paste', { text: 'hello' })
      expect(r.success, formats.join()).toBe(false)
    }
    expect(electron.clipboard.write).not.toHaveBeenCalled()
    expect(electron.clipboard.writeText).not.toHaveBeenCalled()
    expect(wcOf(m, 'p').paste).not.toHaveBeenCalled()
  })
  it('press_key Cmd+V is refused before any key is sent', async () => {
    const m = await remotePane()
    const before = wcOf(m, 'p').debugger.sendCommand.mock.calls.length
    const r = await executeBrowserAction(m, 'p', 'press_key', { key: 'v', modifiers: ['meta'] })
    expect(r.error ?? '').toMatch(/not available on a remote session/)
    expect(wcOf(m, 'p').debugger.sendCommand.mock.calls.length).toBe(before)
  })
  it('navigate to loopback is refused', async () => {
    const m = await remotePane()
    const r = await executeBrowserAction(m, 'p', 'navigate', { url: 'http://localhost:3000/' })
    expect(r.error ?? '').toMatch(/not available on a remote session/)
    expect(wcOf(m, 'p').loads).not.toContain('http://localhost:3000/')
  })
  it('an unknown verb is refused as remote', async () => {
    const m = await remotePane()
    const r = await executeBrowserAction(m, 'p', 'download', { url: 'https://example.com/a.zip' })
    expect(r.error ?? '').toMatch(/not available on a remote session/)
  })
  it('a LOCAL paste with no text is unchanged (pastes this Mac clipboard)', async () => {
    const { m } = manager()
    m.create('l', 'https://example.com', 'work')
    await settle()
    const r = await executeBrowserAction(m, 'l', 'paste', {})
    expect(r.success).toBe(true)
    expect(wcOf(m, 'l').paste).toHaveBeenCalled()
  })
})
