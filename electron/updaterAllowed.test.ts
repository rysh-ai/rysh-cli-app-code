// @vitest-environment node
//
// WIN-DESK (G10 run 20261208T015257Z, 12-08): the unsigned Windows beta (WD,
// electron-builder.yml win: signAndEditExecutable false) started electron-updater
// on first launch and fetched packages.rysh.ai/desktop/latest.yml (404,
// ERR_UPDATER_CHANNEL_FILE_NOT_FOUND). U-3: no auto-update for unsigned
// artifacts. The only guard was that latest.yml is never published, which is a
// server-side absence, not a rule in the app. updaterAllowed is that rule.
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { updaterAllowed } from './updateLocation'

describe('updaterAllowed', () => {
  it('never runs the updater on Windows (unsigned beta, U-3)', () => {
    expect(updaterAllowed('win32', false)).toBe(false)
  })
  it('never runs the updater in dev', () => {
    expect(updaterAllowed('darwin', true)).toBe(false)
    expect(updaterAllowed('linux', true)).toBe(false)
  })
  it('keeps the updater on macOS and Linux production builds', () => {
    expect(updaterAllowed('darwin', false)).toBe(true)
    expect(updaterAllowed('linux', false)).toBe(true)
  })
  it('main starts the updater only through updaterAllowed', () => {
    const main = readFileSync(resolve(__dirname, 'main.ts'), 'utf8')
    expect(main).toMatch(/if \(updaterAllowed\(process\.platform, is\.dev\)\) \{\s*autoUpdateManager = new AutoUpdateManager/)
    expect(main.match(/new AutoUpdateManager\(/g)?.length).toBe(1)
  })
})
