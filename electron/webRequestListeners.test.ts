// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// E7-ART ART-6 (security-lead ledger 488): Electron keeps ONE listener per webRequest event per session, so a second
// onBeforeRequest on the app session would silently replace the subframe belt (artifactBelt.ts), and a second
// onBeforeSendHeaders would replace the control-secret header (controlSecret.ts). Every webRequest listener in
// electron/ is on this allowlist; a new one fails here until its session is checked and the list is changed.

const ALLOWED: Record<string, string[]> = {
  'artifactBelt.ts:onBeforeRequest': ['the app window default session: the subframe belt, the only one'],
  'controlSecret.ts:onBeforeSendHeaders': ['the app window default session: the control secret, the only one'],
  'webPaneManager.ts:onBeforeSendHeaders': ['web pane partition sessions only (session.fromPartition), never the app session'],
  'webPaneRemote.ts:onBeforeRequest': [
    'remote web pane partitions only (persist:remote-<route>-<profile>, installRemoteSession once per session; DESKTOP-REMOTE c3 RP-1, security-lead-rysh-code 17092), never the app session or a local partition',
  ],
}

const SITE = /\.webRequest\s*\.\s*(on[A-Za-z]+)\s*\(/g

export function listenerSites(files: Record<string, string>): string[] {
  const out: string[] = []
  for (const [name, src] of Object.entries(files)) {
    for (const m of src.matchAll(SITE)) out.push(`${name}:${m[1]}`)
  }
  return out.sort()
}

function electronSources(): Record<string, string> {
  const dir = __dirname
  const files: Record<string, string> = {}
  for (const f of readdirSync(dir)) {
    if (f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts')) files[f] = readFileSync(join(dir, f), 'utf8')
  }
  return files
}

describe('webRequest listeners (ART-6)', () => {
  it('electron/ registers exactly the allowlisted listeners, each once', () => {
    expect(listenerSites(electronSources())).toEqual(Object.keys(ALLOWED).sort())
  })

  it('catches a second onBeforeRequest anywhere', () => {
    const planted = {
      'artifactBelt.ts': 'ses.webRequest.onBeforeRequest((d, cb) => cb({}))',
      'other.ts': 'session.defaultSession.webRequest\n  .onBeforeRequest(filter, (d, cb) => cb({}))',
    }
    expect(listenerSites(planted)).toEqual(['artifactBelt.ts:onBeforeRequest', 'other.ts:onBeforeRequest'])
    expect(listenerSites(planted)).not.toEqual(['artifactBelt.ts:onBeforeRequest'])
  })

  it('catches a new event kind', () => {
    expect(listenerSites({ 'x.ts': 'ses.webRequest.onHeadersReceived(cb)' })).toEqual(['x.ts:onHeadersReceived'])
  })
})
