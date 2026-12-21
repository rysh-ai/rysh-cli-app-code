// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// DESKTOP-REMOTE c4 (plan out/desktop-remote/c4-plan.md; security-lead-rysh-code 17094): what main.ts must do on a
// remote session, checked on its source, since main.ts itself is not unit-testable (it runs app.whenReady).
// L-4: nothing on the lan path can signal or start a process.

const dir = __dirname
const read = (f: string) => readFileSync(join(dir, f), 'utf8')
const main = read('main.ts')

/** The text of a top-level function of main.ts, from its header to the closing brace at column 0. */
function body(header: RegExp): string {
  const m = header.exec(main)
  if (!m) return ''
  const end = main.indexOf('\n}\n', m.index)
  return end < 0 ? '' : main.slice(m.index, end)
}

/** True when `guard` occurs in `text` before `act` (both must be there). */
const before = (text: string, guard: RegExp, act: string) => {
  const g = text.search(guard)
  const a = text.indexOf(act)
  return g >= 0 && a >= 0 && g < a
}

describe('L-4: the lan path signals and starts no process', () => {
  const files = [...readdirSync(dir).filter((f) => /^lan[A-Za-z]*\.ts$/.test(f) && !f.endsWith('.test.ts')), 'remoteSession.ts']
  it('lists the lan files it checks', () => {
    expect(files).toEqual(expect.arrayContaining(['lanBridge.ts', 'lanDoor.ts', 'remoteSession.ts']))
  })
  for (const f of files) {
    it(`${f}: no kill, child_process, spawn or exec`, () => {
      const src = read(f)
      expect(src).not.toMatch(/process\.kill|\.kill\(/)
      expect(src).not.toMatch(/child_process/)
      expect(src).not.toMatch(/\bspawn(Sync)?\(/)
      expect(src).not.toMatch(/(?<![.\w])exec(File|Sync|FileSync)?\(/)
    })
  }
})

describe('main.ts on a remote session', () => {
  it('L-1: keeps a RemoteSessions record, fed by the lan bridge onActive and onForget, and watches the app window (LC-2)', () => {
    expect(main).toMatch(/new RemoteSessions\(\)/)
    expect(main).toMatch(/onActive:\s*\(/)
    expect(main).toMatch(/forgetRoute\(/)
    expect(main).toMatch(/remoteSessions\.watch\(/)
  })
  it('L-2: restartDaemon asks first, before it stops anything', () => {
    expect(before(body(/async function restartDaemon\(/), /refusedOnRemote\('restart'\)/, 'sidecarManager.stop()')).toBe(true)
  })
  it('L-3: detachSession leaves the remote session before it can detach this Mac sidecar', () => {
    const b = body(/function detachSession\(/)
    expect(before(b, /leaveRemote\(/, 'sidecarManager.detach()')).toBe(true)
  })
  it('L-8: both company connect callbacks ask first', () => {
    const line = (k: string) => main.split('\n').find((l) => l.includes(`${k}:`)) ?? ''
    expect(line('onConnectCompany')).toMatch(/refusedOnRemote\('company'\)/)
    expect(line('onConnectCompanyFile')).toMatch(/refusedOnRemote\('company'\)/)
  })
  it('L-4: Quit closes every lan channel before the local sidecar shutdown', () => {
    const q = main.slice(main.indexOf("app.on('before-quit'"))
    expect(before(q, /lanBridge\.closeAll\(\)/, 'sidecarManager.shutdown()')).toBe(true)
  })
  it('L-7: an explicit local open or close leaves the remote session first', () => {
    expect(before(body(/async function openWorkspaceWithPicker\(/), /leaveRemote\(/, 'openWorkspace(')).toBe(true)
    expect(body(/async function closeWorkspace\(/)).toMatch(/leaveRemote\(/)
  })

  it('C4-1 (17100): a connect link or file from outside the app (open-url, argv, .ryshconnect) leaves a remote session before it claims', () => {
    expect(before(body(/async function handleConnectTarget\(/), /leaveRemote\(/, 'runConnect(')).toBe(true)
  })

  it('L-5: the title follows the record (remoteTitle) and is re-asserted on page-title-updated', () => {
    expect(main).toMatch(/remoteTitle\(/)
    expect(main).toMatch(/remoteSessions\.onChange\(/)
  })
})
