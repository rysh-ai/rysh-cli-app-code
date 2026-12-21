// @vitest-environment node
//
// DESKTOP-FIRST-RUN (founder 2026-12-19): a Finder-launched app gets launchd's
// minimal environment (PATH=/usr/bin:/bin:/usr/sbin:/sbin, often no SHELL), and
// the daemon handed that to every pane: panes ran /bin/bash (3.2) and neither
// brew nor claude was found. The app now resolves the user's login shell (user
// database) and that shell's login PATH once, and hands both to the daemon.
// No test prints a PATH value; values are compared with toBe/toEqual only.
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  LOGIN_ENV_TIMEOUT_MS,
  applyLoginEnv,
  fallbackPath,
  loginShell,
  parseProbeOutput,
  probeArgs,
  resolveLoginEnv,
} from './loginEnv'

const GUI_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

describe('loginShell', () => {
  const exists = (p: string) => ['/bin/zsh', '/opt/homebrew/bin/fish', '/bin/bash'].includes(p)

  it('takes the shell from the user database over $SHELL', () => {
    expect(loginShell({ platform: 'darwin', userShell: '/bin/zsh', envShell: '/bin/bash', exists })).toBe('/bin/zsh')
  })
  it('uses $SHELL when the user database has none', () => {
    expect(loginShell({ platform: 'darwin', userShell: '', envShell: '/opt/homebrew/bin/fish', exists })).toBe(
      '/opt/homebrew/bin/fish'
    )
  })
  it('defaults to /bin/zsh on macOS when neither is set (the GUI-launch case)', () => {
    expect(loginShell({ platform: 'darwin', userShell: '', envShell: undefined, exists })).toBe('/bin/zsh')
  })
  it('never takes a relative or missing shell', () => {
    expect(loginShell({ platform: 'darwin', userShell: 'zsh', envShell: '/nope/sh', exists })).toBe('/bin/zsh')
  })
  it('has nothing to resolve on Windows', () => {
    expect(loginShell({ platform: 'win32', userShell: '', envShell: undefined, exists })).toBeNull()
  })
})

describe('parseProbeOutput', () => {
  it('reads PATH between the markers and ignores rc-file noise around it', () => {
    const [, script] = probeArgs()
    const marker = script.match(/echo (\S+);/)![1]
    const out = `Last login: today\nwelcome!\n${marker}\n/opt/homebrew/bin:/usr/bin:/bin\n${marker}\nbye\n`
    expect(parseProbeOutput(out, marker)).toBe('/opt/homebrew/bin:/usr/bin:/bin')
  })
  it('refuses output without both markers, an empty value or a multi-line value', () => {
    expect(parseProbeOutput('/usr/bin\n', 'M')).toBeNull()
    expect(parseProbeOutput('M\n\nM\n', 'M')).toBeNull()
    expect(parseProbeOutput('M\n/a\n/b\nM\n', 'M')).toBeNull()
    expect(parseProbeOutput('M\nnot-a-path\nM\n', 'M')).toBeNull()
  })
})

describe('probeArgs', () => {
  it('runs the shell as an interactive login shell and prints PATH by printenv (any shell)', () => {
    const [flags, script] = probeArgs()
    expect(flags).toBe('-ilc')
    expect(script).toContain('/usr/bin/printenv PATH')
  })
})

describe('fallbackPath', () => {
  it('adds the usual tool dirs that exist after the GUI PATH, once each', () => {
    const home = mkdtempSync(join(tmpdir(), 'le-home-'))
    mkdirSync(join(home, '.local', 'bin'), { recursive: true })
    const exists = (p: string) => p === '/opt/homebrew/bin' || p === join(home, '.local', 'bin') || p === '/usr/bin'
    expect(fallbackPath(GUI_PATH, home, exists)).toBe(`${GUI_PATH}:/opt/homebrew/bin:${join(home, '.local', 'bin')}`)
  })
})

describe('applyLoginEnv', () => {
  it('sets SHELL and PATH and keeps the GUI dirs the login PATH lacks', () => {
    const env = applyLoginEnv(
      { PATH: GUI_PATH, HOME: '/h' },
      { shell: '/bin/zsh', path: '/opt/homebrew/bin:/usr/bin:/bin', source: 'login' }
    )
    expect(env.SHELL).toBe('/bin/zsh')
    expect(env.PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin')
    expect(env.HOME).toBe('/h')
  })
  it('drops PATH entries that are not absolute — ".", empty, relative (security-lead LE-1, row 17093)', () => {
    const env = applyLoginEnv(
      { PATH: 'tools:/usr/bin:/bin' },
      { shell: '/bin/zsh', path: '.:/opt/homebrew/bin::bin:/usr/bin', source: 'login' }
    )
    expect(env.PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin')
  })
  it('never takes a probe PATH with no absolute entry', () => {
    expect(parseProbeOutput('M\n.:bin/x\nM\n', 'M')).toBeNull()
    expect(parseProbeOutput('M\n.:/usr/bin\nM\n', 'M')).toBe('/usr/bin')
  })
  it('leaves the env alone when nothing was resolved (Windows)', () => {
    const base = { PATH: GUI_PATH }
    expect(applyLoginEnv(base, null)).toEqual(base)
  })
})

describe('resolveLoginEnv', () => {
  function fakeShell(body: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'le-sh-'))
    const p = join(dir, 'fakesh')
    writeFileSync(p, `#!/bin/sh\n${body}\n`)
    chmodSync(p, 0o755)
    return p
  }

  it('returns the login PATH the shell prints, run with stdin closed and the resolving marker set', async () => {
    // The fake shell checks what a real rc file could check, then answers like a login shell.
    const sh = fakeShell(
      'test "$1" = -ilc || exit 9\n' +
        'test "$RYSH_RESOLVING_ENVIRONMENT" = 1 || exit 8\n' +
        'read -r x && exit 7\n' +
        'echo "motd noise"\n' +
        'PATH=/opt/homebrew/bin:/usr/bin:/bin; export PATH\n' +
        'eval "$2"'
    )
    const got = await resolveLoginEnv({ shell: sh, home: '/nonexistent', env: { PATH: GUI_PATH } })
    expect(got).toEqual({ shell: sh, path: '/opt/homebrew/bin:/usr/bin:/bin', source: 'login' })
  })

  it('falls back (never hangs) when the shell does not answer within the cap', async () => {
    const sh = fakeShell('sleep 30')
    const t0 = Date.now()
    const got = await resolveLoginEnv({ shell: sh, home: '/nonexistent', env: { PATH: GUI_PATH }, timeoutMs: 300 })
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(got.source).toBe('fallback')
    expect(got.path?.startsWith(GUI_PATH)).toBe(true)
  })

  it('falls back when the shell fails', async () => {
    const got = await resolveLoginEnv({ shell: fakeShell('exit 3'), home: '/nonexistent', env: { PATH: GUI_PATH } })
    expect(got.source).toBe('fallback')
  })

  it('caps the default wait at 5 s', () => {
    expect(LOGIN_ENV_TIMEOUT_MS).toBe(5000)
  })
})
