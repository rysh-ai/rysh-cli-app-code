// @vitest-environment node
//
// DESKTOP-FIRST-RUN (founder 2026-12-19): the daemon, and so every pane shell,
// gets the user's login shell and login PATH, not launchd's minimal GUI env.
// No test prints a PATH value; values are compared with toBe only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const st = vi.hoisted(() => ({
  appData: '',
  home: '',
  spawns: [] as { env: Record<string, string | undefined> }[],
  login: null as null | { shell: string; path: string; source: 'login' | 'fallback' },
  packaged: true,
}))

vi.mock('electron', () => ({
  app: {
    getPath: (k: string) => (k === 'home' ? st.home : k === 'appData' ? st.appData : join(st.appData, k)),
    get isPackaged() {
      return st.packaged
    },
    getAppPath: () => '/nonexistent',
  },
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('child_process', async (orig) => {
  const real = (await orig()) as typeof import('child_process')
  return {
    ...real,
    spawn: vi.fn((_cmd: string, _args: string[], opts: { env: Record<string, string | undefined> }) => {
      st.spawns.push({ env: opts.env })
      const cp = new EventEmitter() as EventEmitter & Record<string, unknown>
      cp.pid = 999_998
      cp.stdout = new EventEmitter()
      cp.stderr = new EventEmitter()
      cp.unref = () => {}
      return cp
    }),
  }
})
vi.mock('./loginEnv', async (orig) => {
  const real = (await orig()) as typeof import('./loginEnv')
  return { ...real, loginEnvOnce: () => Promise.resolve(st.login) }
})

import { SidecarManager } from './sidecar'

beforeEach(() => {
  st.appData = mkdtempSync(join(tmpdir(), 'le-appdata-'))
  st.home = mkdtempSync(join(tmpdir(), 'le-home-'))
  st.spawns = []
  st.packaged = true
  for (const k of ['log', 'error', 'warn', 'info'] as const) vi.spyOn(console, k).mockImplementation(() => {})
  const P = SidecarManager.prototype as unknown as Record<string, unknown>
  vi.spyOn(P as never, 'killStaleSidecars' as never).mockResolvedValue(undefined as never)
  vi.spyOn(P as never, 'findFreePort' as never).mockResolvedValue(41235 as never)
  vi.spyOn(P as never, 'resolveBinaryPath' as never).mockReturnValue('/nonexistent/rysh' as never)
  vi.spyOn(P as never, 'resolveNatsBroker' as never).mockResolvedValue({ natsPort: null, natsDataDir: null } as never)
  vi.spyOn(P as never, 'waitForHealthy' as never).mockResolvedValue(undefined as never)
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('start(): the daemon gets the login shell and login PATH', () => {
  it('spawns the daemon with SHELL and PATH from the resolved login env', async () => {
    st.login = { shell: '/bin/zsh', path: '/opt/homebrew/bin:/Users/u/.local/bin:/usr/bin:/bin', source: 'login' }
    const m = new SidecarManager(0)
    m.setWorkingDirectory(mkdtempSync(join(tmpdir(), 'le-ws-')))
    await m.start()
    const env = st.spawns[0].env
    expect(env.SHELL).toBe('/bin/zsh')
    expect(env.PATH?.startsWith('/opt/homebrew/bin:/Users/u/.local/bin:/usr/bin:/bin')).toBe(true)
  })

  it('keeps the inherited env when nothing was resolved (Windows)', async () => {
    st.login = null
    const m = new SidecarManager(0)
    m.setWorkingDirectory(mkdtempSync(join(tmpdir(), 'le-ws-')))
    await m.start()
    expect(st.spawns[0].env.PATH).toBe(process.env.PATH)
  })

  it('does not resolve in a dev (unpackaged) run, which a terminal started with the login env', async () => {
    st.packaged = false
    st.login = { shell: '/bin/zsh', path: '/opt/homebrew/bin', source: 'login' }
    const m = new SidecarManager(0)
    m.setWorkingDirectory(mkdtempSync(join(tmpdir(), 'le-ws-')))
    await m.start()
    expect(st.spawns[0].env.PATH).toBe(process.env.PATH)
  })
})
