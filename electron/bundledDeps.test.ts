// @vitest-environment node
//
// H-33 run31 (12-11): the v0.2.30 desktop app died at launch on Linux and macOS
// alike: "Cannot find package 'ws' imported from app.asar/dist/electron/main.js".
// externalizeDepsPlugin leaves every package.json dependency as a bare import, and
// electron-builder.yml packs no node_modules ("!node_modules/**/*"), so a
// dependency the main process imports must be in the main build's exclude list
// (bundled into main.js). ws (LAN-DOOR, 0f22c5b) was not. The preload build has
// no exclude list, so preload code may import no dependency at all.
import { readdirSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')
const deps = Object.keys(JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).dependencies ?? {})
const viteConfig = readFileSync(resolve(root, 'electron.vite.config.ts'), 'utf8')
const builderYml = readFileSync(resolve(root, 'electron-builder.yml'), 'utf8')

function mainBundled(): string[] {
  const main = viteConfig.slice(viteConfig.indexOf('main: {'), viteConfig.indexOf('preload: {'))
  const m = main.match(/externalizeDepsPlugin\(\{\s*exclude:\s*\[([^\]]*)\]/)
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : []
}

// package name of every bare import in the electron/ sources (tests excluded)
function importedDeps(files: string[]): string[] {
  const names = new Set<string>()
  for (const f of files) {
    const src = readFileSync(f, 'utf8')
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^import\s+|\brequire\s*\(\s*)['"]([^'"./][^'"]*)['"]/gm)) {
      const p = m[1].split('/')
      names.add(p[0].startsWith('@') ? `${p[0]}/${p[1]}` : p[0])
    }
  }
  return [...names].filter((n) => deps.includes(n)).sort()
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  )
}

describe('main-process dependencies ship inside main.js', () => {
  const all = sources(resolve(root, 'electron'))
  const preload = all.filter((f) => /[/\\]preload\.ts$/.test(f))

  it('electron-builder still packs no node_modules (the reason for this test)', () => {
    expect(builderYml).toMatch(/^ {2}- "!node_modules\/\*\*\/\*"$/m)
  })
  it('sees the main-process imports (ws, electron-updater)', () => {
    expect(importedDeps(all)).toEqual(expect.arrayContaining(['electron-updater', 'ws']))
  })
  it('every dependency the main process imports is bundled into main.js', () => {
    expect(importedDeps(all).filter((d) => !mainBundled().includes(d))).toEqual([])
  })
  it('preload imports no dependency (its build bundles none)', () => {
    expect(preload.length).toBe(1)
    expect(importedDeps(preload)).toEqual([])
  })
})
