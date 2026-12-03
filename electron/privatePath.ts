import type { Stats } from 'fs'
import { homedir } from 'os'
import { win32 } from 'path'

/**
 * WD-2 (0.2.21): "is this file private to the user?" per platform.
 *
 * macOS/Linux: the mode mask the app always used (no group/other bits in `mask`).
 *
 * Windows: Node's mode bits do not reflect the ACL (a normal file reads 0o666), so a mask would refuse every
 * file. There a path counts as private when it is inside the user's profile (os.homedir()), whose default ACL
 * is the user, SYSTEM and Administrators: %APPDATA%, %LOCALAPPDATA% (and its Temp, which tmpdir() returns),
 * Downloads and Desktop all are. UNC and \\?\ device paths never count. Symlinks are refused by each caller's
 * own lstat check, as before. Design: out/e12-wd-windows-desktop-design.md (root), decision 4; security-lead
 * reads it at the release.
 */
export interface PrivacyEnv {
  platform: NodeJS.Platform
  home: string
}

const hostEnv = (): PrivacyEnv => ({ platform: process.platform, home: homedir() })

/** True when `path` is strictly inside the Windows profile `home`. */
export function underProfile(path: string, home: string): boolean {
  if (!home || !win32.isAbsolute(path) || !win32.isAbsolute(home)) return false
  if (/^[\\/]{2}/.test(path) || /^[\\/]{2}/.test(home)) return false
  const rel = win32.relative(win32.resolve(home).toLowerCase(), win32.resolve(path).toLowerCase())
  return rel !== '' && !rel.startsWith('..') && !win32.isAbsolute(rel)
}

/** True when the file at `path` (already lstat'ed into `st`) is private to this user on this platform. */
export function privateMode(st: Pick<Stats, 'mode'>, path: string, mask = 0o077, env: PrivacyEnv = hostEnv()): boolean {
  if (env.platform === 'win32') return underProfile(path, env.home)
  return (st.mode & mask) === 0
}
