// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
const handlers = new Map<string, (...args: any[]) => any>()
const state = vi.hoisted(() => ({ handle: vi.fn(), remove: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: state.handle, removeHandler: state.remove } }))
import { artifactURL, fetchArtifactJSON, registerArtifactHandlers, type DaemonTarget } from './artifactFetch'

// E7-ART ART-7 (tart VM smoke 11-23): the packaged window is a file:// page, so a renderer fetch of the daemon's
// artifact API never reached it. Main reads the API instead, with the control secret it already holds, and hands
// the JSON to the app window over IPC. Synthetic secret only; a failing assertion never prints it.
const FAKE_SECRET = 'fake-control-secret-for-tests-only'
const TARGET: DaemonTarget = { port: 47391, secret: FAKE_SECRET }

function reply(status: number, body: unknown, type = 'application/json; charset=utf-8') {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': type } })
}

describe('artifactURL', () => {
  it('builds the loopback API address for a list and for one artifact', () => {
    expect(artifactURL(47391, 'p-1a2b')).toBe('http://127.0.0.1:47391/api/panes/p-1a2b/artifacts')
    expect(artifactURL(47391, 'p-1a2b', 'smoke.html')).toBe('http://127.0.0.1:47391/api/panes/p-1a2b/artifacts/smoke.html')
  })

  it('refuses a bad pane id, a bad name and a bad port before any request', () => {
    // AF-1 (ledger 563): ids made only of dots would fold the URL onto /api/artifacts with the secret attached.
    for (const id of ['', '.', '..', '...', '../x', 'a/b', 'a b', 'x'.repeat(200), 5 as unknown as string]) {
      expect(() => artifactURL(47391, id)).toThrow()
    }
    for (const name of ['../x.html', 'Bad.html', 'x.htm', '.x.html', 'a/b.html']) {
      expect(() => artifactURL(47391, 'p-1', name)).toThrow()
    }
    for (const port of [0, -1, 70000, 1.5, NaN]) expect(() => artifactURL(port, 'p-1')).toThrow()
  })
})

describe('fetchArtifactJSON', () => {
  it('sends the control secret to the daemon address and returns the JSON', async () => {
    const f = vi.fn(async (..._a: any[]) => reply(200, { name: 'smoke.html', size: 3, html: '<p>' }))
    const r = await fetchArtifactJSON(TARGET, 'p-1', 'smoke.html', f as unknown as typeof fetch)
    expect(r).toEqual({ ok: true, body: { name: 'smoke.html', size: 3, html: '<p>' } })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('http://127.0.0.1:47391/api/panes/p-1/artifacts/smoke.html')
    expect(new Headers(init.headers).get('X-Rysh-Control-Secret') === FAKE_SECRET).toBe(true)
    expect(init.redirect).toBe('error')
  })

  it('sends no secret header when the daemon has none', async () => {
    const f = vi.fn(async (..._a: any[]) => reply(200, { artifacts: [] }))
    await fetchArtifactJSON({ port: 47391, secret: '' }, 'p-1', undefined, f as unknown as typeof fetch)
    expect(new Headers(f.mock.calls[0][1].headers).has('X-Rysh-Control-Secret')).toBe(false)
  })

  it('passes the daemon error text through, never the secret', async () => {
    const f = vi.fn(async () => reply(403, { error: 'denied (the artifact is a symlink)' }))
    const r = await fetchArtifactJSON(TARGET, 'p-1', 'link.html', f as unknown as typeof fetch)
    expect(r).toEqual({ ok: false, error: 'denied (the artifact is a symlink)' })
  })

  it('refuses a reply that is not JSON, and one over the size cap', async () => {
    const html = vi.fn(async () => reply(200, '<script>x</script>', 'text/html'))
    expect((await fetchArtifactJSON(TARGET, 'p-1', undefined, html as unknown as typeof fetch)).ok).toBe(false)
    const big = vi.fn(async () => reply(200, JSON.stringify({ html: 'x'.repeat(41 * 1024 * 1024) })))
    expect((await fetchArtifactJSON(TARGET, 'p-1', 'big.html', big as unknown as typeof fetch)).ok).toBe(false)
  })

  it('refuses an over-cap reply by its Content-Length without reading the body (AF-2)', async () => {
    const text = vi.fn(async () => '{}')
    const body = { getReader: vi.fn() }
    const f = vi.fn(async () => ({
      ok: true, status: 200, body, text,
      headers: new Headers({ 'Content-Type': 'application/json', 'Content-Length': String(41 * 1024 * 1024) }),
    }))
    const r = await fetchArtifactJSON(TARGET, 'p-1', 'big.html', f as unknown as typeof fetch)
    expect(r.ok).toBe(false)
    expect(text).not.toHaveBeenCalled()
    expect(body.getReader).not.toHaveBeenCalled()
  })

  it('stops reading a reply with no Content-Length once it passes the cap (AF-2)', async () => {
    let pulled = 0
    const chunk = new Uint8Array(8 * 1024 * 1024)
    const stream = new ReadableStream<Uint8Array>({
      pull(c) { pulled++; if (pulled > 100) c.close(); else c.enqueue(chunk) },
    })
    const f = vi.fn(async () => new Response(stream, { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const r = await fetchArtifactJSON(TARGET, 'p-1', 'big.html', f as unknown as typeof fetch)
    expect(r.ok).toBe(false)
    expect(pulled).toBeLessThan(10)
  })

  it('answers no daemon when there is no port, without a request', async () => {
    const f = vi.fn()
    const r = await fetchArtifactJSON(null, 'p-1', undefined, f as unknown as typeof fetch)
    expect(r.ok).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })

  it('reports an unreachable daemon as an error, not a throw', async () => {
    const f = vi.fn(async () => { throw new TypeError('fetch failed') })
    const r = await fetchArtifactJSON(TARGET, 'p-1', undefined, f as unknown as typeof fetch)
    expect(r.ok).toBe(false)
  })
})

describe('artifact IPC', () => {
  beforeEach(() => {
    handlers.clear()
    state.handle.mockImplementation((name: string, fn: (...args: any[]) => any) => handlers.set(name, fn))
  })
  function setup(fetchFn: (...a: any[]) => Promise<Response>) {
    const frame = { url: 'file:///app/index.html' }
    const contents = { mainFrame: frame }
    const win = { isDestroyed: () => false, webContents: contents, on: vi.fn() }
    registerArtifactHandlers(win as any, frame.url, () => TARGET, fetchFn as unknown as typeof fetch)
    return { win, event: { sender: contents, senderFrame: frame }, contents, frame }
  }

  it('lists and reads for the main app frame', async () => {
    const f = vi.fn(async (url: string) =>
      url.endsWith('/artifacts') ? reply(200, { artifacts: [{ name: 'a.html', size: 1, mtime: 'm' }] }) : reply(200, { name: 'a.html', size: 1, html: 'x' }))
    const { event } = setup(f)
    expect(await handlers.get('artifact:list')!(event, 'p-1')).toEqual({ ok: true, body: { artifacts: [{ name: 'a.html', size: 1, mtime: 'm' }] } })
    expect(await handlers.get('artifact:get')!(event, 'p-1', 'a.html')).toEqual({ ok: true, body: { name: 'a.html', size: 1, html: 'x' } })
  })

  it('rejects web panes, subframes and navigated windows', async () => {
    const f = vi.fn()
    const { contents, frame } = setup(f)
    for (const event of [{ sender: {}, senderFrame: frame }, { sender: contents, senderFrame: { url: frame.url } }]) {
      expect(() => handlers.get('artifact:list')!(event, 'p-1')).toThrow(/desktop window/)
    }
    frame.url = 'https://evil.invalid/'
    expect(() => handlers.get('artifact:get')!({ sender: contents, senderFrame: frame }, 'p-1', 'a.html')).toThrow()
    expect(f).not.toHaveBeenCalled()
  })

  it('rejects a bad name from the renderer without a request', async () => {
    const f = vi.fn()
    const { event } = setup(f)
    await expect(handlers.get('artifact:get')!(event, 'p-1', '../x.html')).rejects.toThrow()
    await expect(handlers.get('artifact:list')!(event, '..')).rejects.toThrow()
    expect(f).not.toHaveBeenCalled()
  })

  it('removes its handlers when the window closes', () => {
    const { win } = setup(vi.fn())
    const closed = win.on.mock.calls.find((c) => c[0] === 'closed')![1]
    closed()
    expect(state.remove.mock.calls.map((c) => c[0]).sort()).toEqual(['artifact:get', 'artifact:list'])
  })
})
