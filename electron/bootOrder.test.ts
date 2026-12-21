// @vitest-environment node
//
// DESKTOP-FIRST-RUN (founder 2026-12-19: "the opening was very slow"): the app
// created its window only after the whole boot — the first-launch connect-file
// scan (a TCC prompt for ~/Downloads and ~/Desktop on a new install) and the
// daemon start with its health wait — so a first launch showed nothing for
// that whole time. The window now comes first and the boot runs behind it.
// main.ts cannot be loaded outside Electron, so this reads its source: in the
// ready handler the window is created before the first daemon start and the
// connect-file scan, and no sync folder listing is left on that path.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** main.ts without its comments (block, JSDoc and // line comments), so a comment never satisfies a check. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => {
      const lc = l.search(/(^|[^:])\/\//)
      return lc >= 0 ? l.slice(0, lc) : l
    })
    .join('\n')
}

const code = stripComments(readFileSync(join(__dirname, 'main.ts'), 'utf-8'))
const ready = code.slice(code.indexOf('app.whenReady().then(async () => {'))

describe('boot order in the ready handler', () => {
  it('creates the main window before the first daemon start', () => {
    const win = ready.indexOf('mainWindow = createWindow()')
    const start = ready.indexOf('adoptOrStart(')
    expect(win).toBeGreaterThan(0)
    expect(start).toBeGreaterThan(win)
  })

  it('scans for a connect file only after the window exists, and async', () => {
    const win = ready.indexOf('mainWindow = createWindow()')
    expect(ready.includes('findConnectFile(')).toBe(false)
    const scan = ready.indexOf('findConnectFileAsync(')
    expect(scan).toBeGreaterThan(win)
  })

  it('tells the renderer when the boot is done (get-workspace waits for it)', () => {
    expect(ready).toMatch(/whenBooted:\s*\(\)\s*=>/)
  })
})
