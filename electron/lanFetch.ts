/**
 * DESKTOP-REMOTE c2 (design 147 slice c2; security-lead-rysh-code 17030, T2 3486): the REST calls a remote
 * session needs. The renderer names an operation and its arguments; main builds the request from this table and
 * nothing else, so no renderer string becomes a path, method, header or body. Anything outside it is null.
 */

export interface LanFetchRequest {
  method: 'GET' | 'POST'
  path: string
}

const PANE_RE = /^[A-Za-z0-9_-]{1,64}$/
// The artifact name pattern of src/utils/artifactDoc.ts isArtifactName (rysh-cli e7-art).
const ARTIFACT_RE = /^[a-z0-9][a-z0-9._-]{0,79}\.html$/

const pane = (a: Record<string, unknown>): string | null => (typeof a.pane === 'string' && PANE_RE.test(a.pane) ? a.pane : null)

export function lanFetchRequest(op: unknown, args: unknown): LanFetchRequest | null {
  if (typeof op !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) return null
  const a = args as Record<string, unknown>
  switch (op) {
    case 'archived':
      return { method: 'GET', path: '/api/control/archived' }
    case 'archive':
    case 'unarchive': {
      const p = pane(a)
      return p ? { method: 'POST', path: `/api/control/panes/${p}/${op}` } : null
    }
    case 'artifacts': {
      const p = pane(a)
      return p ? { method: 'GET', path: `/api/panes/${p}/artifacts` } : null
    }
    case 'artifact': {
      const p = pane(a)
      const n = typeof a.name === 'string' && ARTIFACT_RE.test(a.name) ? a.name : null
      return p && n ? { method: 'GET', path: `/api/panes/${p}/artifacts/${n}` } : null
    }
    case 'usage': {
      if (a.span === '24h') return { method: 'GET', path: '/api/control/usage-history?hours=24' }
      const d = a.span
      return typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 400 ? { method: 'GET', path: `/api/control/usage-history?days=${d}` } : null
    }
    default:
      return null
  }
}
