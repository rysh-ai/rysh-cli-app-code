// @vitest-environment node
//
// WD (sprint 0.2.21): the Windows unsigned-beta packaging config. Design:
// out/e12-wd-windows-desktop-design.md (root). These pins keep the beta per-user (no admin prompt),
// unsigned without Wine on the Mac, carrying exactly one sidecar, and off the auto-update feed.
import { existsSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '../..')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const config = yaml.load(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')) as any

describe('electron-builder.yml win', () => {
  it('builds an NSIS installer and a zip, x64 only', () => {
    const targets = config.win.target.map((t: { target: string; arch: string[] }) => [t.target, t.arch])
    expect(targets).toEqual([['nsis', ['x64']], ['zip', ['x64']]])
    expect(config.win.artifactName).toBe('${productName}-${version}-win-${arch}.${ext}')
  })

  it('is unsigned and needs no Wine: signAndEditExecutable is false', () => {
    expect(config.win.signAndEditExecutable).toBe(false)
  })

  it('uses the existing icon.ico', () => {
    expect(config.win.icon).toBe('resources/icon.ico')
    expect(existsSync(join(ROOT, config.win.icon))).toBe(true)
  })

  it('ships exactly one sidecar, the Windows one, under the name sidecar.ts resolves', () => {
    const sidecars = config.win.extraResources.filter((r: { from: string }) => r.from.startsWith('sidecar/'))
    expect(sidecars).toEqual([{ from: 'sidecar/rysh-win-x64.exe', to: 'sidecar/rysh-win-x64.exe' }])
    expect(config.win.extraResources.some((r: { from: string }) => r.from.includes('.rysh'))).toBe(false)
  })

  it('installs per user (no admin prompt), one click', () => {
    expect(config.nsis.oneClick).toBe(true)
    expect(config.nsis.perMachine).toBe(false)
    expect(config.nsis.artifactName).toBe('${productName}-${version}-win-${arch}-setup.${ext}')
  })

  it('the top-level publish stays the generic R2 feed (the build script holds back latest.yml for win)', () => {
    expect(config.publish.provider).toBe('generic')
    expect(config.win.publish).toBeUndefined()
  })
})
