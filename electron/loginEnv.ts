/**
 * The user's login shell and login PATH, for the daemon and so for every pane.
 *
 * DESKTOP-FIRST-RUN (founder 2026-12-19): an app started from Finder/Dock gets
 * launchd's minimal environment — PATH=/usr/bin:/bin:/usr/sbin:/sbin and often
 * no SHELL. The daemon inherited that, so rysh-cli started panes as /bin/bash
 * (its fallback when SHELL is unset) and brew, claude and anything else the
 * user's profile puts on PATH (/opt/homebrew/bin, ~/.local/bin, …) were "not
 * found" — while the same commands worked in Terminal.
 *
 * So, once per app run: the shell comes from the user database (what Terminal
 * starts), and the PATH from running that shell as an interactive login shell
 * (`-ilc`), the way VS Code and fix-path do. Only SHELL and PATH are taken —
 * nothing else the profile exports reaches the daemon this way (a pane shell
 * reads the profile itself). Values are never logged.
 *
 * Never blocks for long: the probe has a 5 s cap, stdin closed, and the
 * resolving marker set so an rc file can skip slow or interactive work (tmux
 * auto-attach, prompts). On any failure the PATH is the inherited one plus the
 * usual tool dirs that exist.
 */
import { execFile, type ExecFileOptionsWithStringEncoding } from 'child_process'
import { existsSync } from 'fs'
import { homedir, userInfo } from 'os'
import { join } from 'path'

export const LOGIN_ENV_TIMEOUT_MS = 5000

/** Set in the probe's env so an rc file can tell it is not a real session. */
export const RESOLVING_ENV = 'RYSH_RESOLVING_ENVIRONMENT'

const MARKER = '__RYSH_LOGIN_PATH_7f3c__'

export interface LoginEnv {
  shell: string
  /** The PATH for the daemon; null only if there is none at all. */
  path: string | null
  source: 'login' | 'fallback'
}

/**
 * The shell Terminal would start: the user database entry, then $SHELL, then
 * the platform default. Only an absolute path that exists. null on Windows,
 * where panes pick their shell another way.
 */
export function loginShell(o: {
  platform: NodeJS.Platform
  userShell: string | null | undefined
  envShell: string | undefined
  exists: (p: string) => boolean
}): string | null {
  if (o.platform === 'win32') return null
  for (const s of [o.userShell, o.envShell]) {
    const t = (s ?? '').trim()
    if (t.startsWith('/') && o.exists(t)) return t
  }
  return o.platform === 'darwin' && o.exists('/bin/zsh') ? '/bin/zsh' : '/bin/sh'
}

/** The probe's flags and script. printenv, not $PATH, so fish (a list) prints it the same way. */
export function probeArgs(): [string, string] {
  return ['-ilc', `echo ${MARKER}; /usr/bin/printenv PATH; echo ${MARKER}`]
}

/** The one line between the two markers, its absolute entries only (LE-1); null if none. */
export function parseProbeOutput(out: string, marker: string = MARKER): string | null {
  const lines = out.split(/\r?\n/)
  const a = lines.indexOf(marker)
  const b = a < 0 ? -1 : lines.indexOf(marker, a + 1)
  if (a < 0 || b !== a + 2) return null
  const v = lines[a + 1].trim()
  if (v.includes('\0')) return null
  return mergePath(v, '') || null
}

/** Dirs a profile usually adds, in the order Homebrew and the claude installer use. */
function usualDirs(home: string): string[] {
  return ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', join(home, '.local', 'bin')]
}

/** The inherited PATH plus the usual tool dirs that exist, each once. */
export function fallbackPath(inherited: string | undefined, home: string, exists: (p: string) => boolean): string {
  return mergePath(inherited ?? '', usualDirs(home).filter(exists).join(':'))
}

/**
 * first, then the entries of second that first lacks. Only absolute entries:
 * an empty, "." or relative one would make every pane run programs from its
 * current directory (security-lead-rysh-code LE-1, row 17093).
 */
function mergePath(first: string, second: string): string {
  const out: string[] = []
  for (const d of [...first.split(':'), ...second.split(':')]) {
    if (d.startsWith('/') && !out.includes(d)) out.push(d)
  }
  return out.join(':')
}

/** env with SHELL and PATH from the login env; the inherited PATH's other dirs stay, after. */
export function applyLoginEnv(env: NodeJS.ProcessEnv, login: LoginEnv | null): NodeJS.ProcessEnv {
  if (!login) return env
  const out: NodeJS.ProcessEnv = { ...env, SHELL: login.shell }
  if (login.path) out.PATH = mergePath(login.path, env.PATH ?? '')
  return out
}

function runProbe(shell: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof execFile> | undefined
    const timer = setTimeout(() => {
      // The probe leads its own process group (detached), so this reaches what
      // a hung rc file started too — and only that group: its id is our child's pid.
      const pid = child?.pid
      if (pid) {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {
          child?.kill('SIGKILL')
        }
      }
      resolve(null)
    }, timeoutMs)
    // execFile hands its options to spawn, which takes detached; @types/node leaves it off ExecFileOptions,
    // so a typed variable (not an object literal) keeps the string-encoding overload.
    const opts: ExecFileOptionsWithStringEncoding & { detached: boolean } = {
      env: { ...env, [RESOLVING_ENV]: '1' },
      encoding: 'utf8',
      maxBuffer: 1 << 20,
      detached: true,
    }
    try {
      child = execFile(shell, probeArgs(), opts, (err, stdout) => {
        clearTimeout(timer)
        resolve(err ? null : parseProbeOutput(stdout))
      })
      child.stdin?.end()
    } catch {
      clearTimeout(timer)
      resolve(null)
    }
  })
}

export async function resolveLoginEnv(o: {
  shell: string
  home: string
  env: NodeJS.ProcessEnv
  timeoutMs?: number
  exists?: (p: string) => boolean
}): Promise<LoginEnv> {
  const path = await runProbe(o.shell, o.env, o.timeoutMs ?? LOGIN_ENV_TIMEOUT_MS)
  if (path) return { shell: o.shell, path, source: 'login' }
  return { shell: o.shell, path: fallbackPath(o.env.PATH, o.home, o.exists ?? existsSync), source: 'fallback' }
}

let once: Promise<LoginEnv | null> | null = null

/**
 * The login env for this app run, resolved on first call (main starts it at
 * ready, in parallel with the window) and shared by every daemon start.
 */
export function loginEnvOnce(): Promise<LoginEnv | null> {
  if (!once) {
    once = (async () => {
      let userShell: string | null = null
      try {
        userShell = userInfo().shell
      } catch {
        // no user database entry: $SHELL or the default below
      }
      const shell = loginShell({ platform: process.platform, userShell, envShell: process.env.SHELL, exists: existsSync })
      if (!shell) return null
      const t0 = Date.now()
      const got = await resolveLoginEnv({ shell, home: homedir(), env: process.env })
      console.log(`[login-env] shell=${shell} PATH from ${got.source} (${Date.now() - t0} ms)`)
      return got
    })()
  }
  return once
}
