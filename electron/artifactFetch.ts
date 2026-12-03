import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { CONTROL_SECRET_HEADER } from './controlSecret'

// E7-ART ART-7 (tart VM smoke 11-23): the packaged app window is a file:// page, so a renderer fetch of the
// daemon's artifact API (GET /api/panes/:id/artifacts[/:name]) goes to a file:// address, and a fetch to
// http://127.0.0.1:<port> would be cross-origin with no CORS on the daemon. Main reads the API instead, with the
// control secret it already holds (the renderer never gets it), and hands the JSON to the app window's main frame.
// The artifact HTML is still only rendered by the renderer's sandboxed srcdoc frame (artifactDoc.ts).

/** The app's current daemon: its loopback port and control secret ('' = an old daemon that needs none). */
export interface DaemonTarget {
  port: number
  secret: string
}

export type ArtifactReply = { ok: true; body: unknown } | { ok: false; error: string }

const HOST = '127.0.0.1'
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,79}\.html$/
const PANE_RE = /^[A-Za-z0-9._:-]{1,128}$/
// The daemon caps an artifact at 5 MiB; JSON escaping can grow it several times.
const MAX_REPLY = 40 * 1024 * 1024
const TIMEOUT_MS = 15_000

/** The API address for a pane's list (no name) or one artifact. Throws on a bad port, pane id or name. */
export function artifactURL(port: number, paneId: string, name?: string): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('no daemon port')
  if (!isPaneId(paneId)) throw new Error('invalid pane id')
  if (name !== undefined && (typeof name !== 'string' || !NAME_RE.test(name))) throw new Error('invalid artifact name')
  const base = `http://${HOST}:${port}/api/panes/${encodeURIComponent(paneId)}/artifacts`
  return name === undefined ? base : `${base}/${name}`
}

/** One GET of the artifact API. Never throws: an unreachable daemon or a bad reply is { ok: false }. */
export async function fetchArtifactJSON(
  target: DaemonTarget | null, paneId: string, name: string | undefined, fetchFn: typeof fetch = fetch,
): Promise<ArtifactReply> {
  if (!target || !(target.port > 0)) return { ok: false, error: 'No session is open.' }
  let url: string
  try {
    url = artifactURL(target.port, paneId, name)
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (target.secret) headers[CONTROL_SECRET_HEADER] = target.secret
  let res: Response
  try {
    res = await fetchFn(url, { headers, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    return { ok: false, error: 'The session did not answer.' }
  }
  if (!/^application\/json\b/i.test(res.headers.get('Content-Type') ?? '')) return { ok: false, error: `HTTP ${res.status}` }
  const text = await readCapped(res)
  if (text === null) return { ok: false, error: 'The artifact reply is too large.' }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return { ok: false, error: `HTTP ${res.status}` }
  }
  if (!res.ok) {
    const e = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined
    return { ok: false, error: typeof e === 'string' ? e : `HTTP ${res.status}` }
  }
  return { ok: true, body }
}

const HANDLERS = ['artifact:list', 'artifact:get'] as const

// Only the main app frame at the known renderer URL may read artifacts: web panes, child frames (an artifact's
// own srcdoc frame among them) and navigated main windows are rejected.
export function registerArtifactHandlers(
  win: BrowserWindow, rendererURL: string, getTarget: () => DaemonTarget | null, fetchFn: typeof fetch = fetch,
): void {
  const expectedURL = new URL(rendererURL).href
  const allowed = (event: IpcMainInvokeEvent) => {
    if (win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame || event.senderFrame?.url !== expectedURL) {
      throw new Error('Artifacts are only available in the Rysh desktop window.')
    }
  }
  win.on('closed', () => { for (const name of HANDLERS) ipcMain.removeHandler(name) })
  // allowed() throws synchronously; a bad pane id or name rejects the returned promise.
  ipcMain.handle('artifact:list', (event, paneId: unknown) => {
    allowed(event)
    return (async () => fetchArtifactJSON(getTarget(), paneString(paneId), undefined, fetchFn))()
  })
  ipcMain.handle('artifact:get', (event, paneId: unknown, name: unknown) => {
    allowed(event)
    return (async () => {
      if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error('invalid artifact name')
      return fetchArtifactJSON(getTarget(), paneString(paneId), name, fetchFn)
    })()
  })
}

function paneString(v: unknown): string {
  if (!isPaneId(v)) throw new Error('invalid pane id')
  return v
}

// AF-1 (ledger 563): an id made only of dots is a path segment the URL parser folds ("..") onto /api/artifacts.
function isPaneId(v: unknown): v is string {
  return typeof v === 'string' && PANE_RE.test(v) && !/^\.+$/.test(v)
}

// AF-2 (ledger 563): refuse an over-cap reply by its Content-Length before reading, and stop reading a reply
// with no length once it passes the cap. null = too large (or unreadable past the cap).
async function readCapped(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get('Content-Length'))
  if (Number.isFinite(declared) && declared > MAX_REPLY) {
    await res.body?.cancel?.().catch(() => {})
    return null
  }
  if (!res.body) return ''
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_REPLY) {
        await reader.cancel().catch(() => {})
        return null
      }
      parts.push(value)
    }
  } catch {
    return ''
  }
  return Buffer.concat(parts).toString('utf8')
}
