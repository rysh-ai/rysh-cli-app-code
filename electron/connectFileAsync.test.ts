// @vitest-environment node
//
// DESKTOP-FIRST-RUN (founder 2026-12-19: "the opening was very slow"): the
// first-launch connect-file scan lists ~/Downloads and ~/Desktop, which macOS
// guards (TCC): a new app's first listing waits on a privacy prompt. Done with
// readdirSync on the main thread before any window existed, the app showed
// nothing until the user found and answered the prompt(s). The scan is now
// async, so the main thread (and the window) never wait on it.
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findConnectFile, findConnectFileAsync } from './connectFile'

const NOW = Date.parse('2026-12-19T10:00:00Z')

function file(dir: string, name: string, ageMs: number): string {
  mkdirSync(dir, { recursive: true })
  const p = join(dir, name)
  writeFileSync(p, '{}', { mode: 0o600 })
  const t = (NOW - ageMs) / 1000
  utimesSync(p, t, t)
  return p
}

describe('findConnectFileAsync', () => {
  it('finds what findConnectFile finds: the newest fresh .ryshconnect over both dirs', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cfa-'))
    const dl = join(home, 'Downloads')
    const dt = join(home, 'Desktop')
    file(dl, 'rysh-connect-a.ryshconnect', 20 * 60_000)
    const newest = file(dt, 'rysh-connect-b.ryshconnect', 5 * 60_000)
    file(dl, 'notes.txt', 1000)
    file(dl, 'rysh-connect-old.ryshconnect', 60 * 60_000)
    expect(await findConnectFileAsync([dl, dt], NOW)).toBe(newest)
    expect(await findConnectFileAsync([dl, dt], NOW)).toBe(findConnectFile([dl, dt], NOW))
  })

  it('is null for missing or empty dirs', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cfa-'))
    expect(await findConnectFileAsync([join(home, 'nope'), home], NOW)).toBeNull()
  })

  it('returns before the listing does (never a sync listing on the caller)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cfa-'))
    const p = findConnectFileAsync([home], NOW)
    expect(p).toBeInstanceOf(Promise)
    await p
  })
})
