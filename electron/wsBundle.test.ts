// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'electron-vite'

// LAN-WS-MASK (founder demo bug 2026-12-21): LAN Open showed no panes. The main build bundles ws (no node_modules
// are packed), and vite's production build replaced ws's optional peer dep bufferutil with an empty object, so
// require('bufferutil') did not throw and every client frame of 48+ bytes called bufferUtil.mask (undefined):
// ws.send threw, lan:send answered failed, the renderer redialled every 2 s. Unit tests fake the ws factory, so this
// builds a small ws entry with the real main-process build config and sends a 64-byte frame through the bundle, in a
// node without http.websocketMask, as in Electron 41 (node 24), so ws takes its bufferutil path.

const root = resolve(__dirname, '..')
// Inside the app tree, so the entry resolves ws from the app's own node_modules; removed after the test.
const dir = mkdtempSync(join(root, '.ws-bundle-test-'))

afterAll(() => rmSync(dir, { recursive: true, force: true }))

const ENTRY = `import WebSocket, { WebSocketServer } from 'ws'
import { createServer } from 'node:http'
import { duplexPair } from 'node:stream'
const [client, door] = duplexPair()
const server = createServer()
const wss = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, sock, head) => wss.handleUpgrade(req, sock, head, (ws) => ws.on('message', (d) => { ws.send('echo:' + d.toString()); })))
server.emit('connection', door)
const ws = new WebSocket('ws://lan-door.test/ws', { createConnection: () => client, perMessageDeflate: false })
const timer = setTimeout(() => { console.log('TIMEOUT'); process.exit(3) }, 5000)
ws.on('open', () => { try { ws.send('x'.repeat(64)) } catch (e) { console.log('SEND THREW ' + e.message); process.exit(2) } })
ws.on('message', (d) => { console.log(d.toString()); clearTimeout(timer); process.exit(0) })
ws.on('error', (e) => { console.log('ERROR ' + e.message); process.exit(4) })
`

describe('ws inside the built main bundle (LAN-WS-MASK)', () => {
  it('a 64-byte frame goes out on a node without http.websocketMask', async () => {
    writeFileSync(join(dir, 'entry.ts'), ENTRY)
    writeFileSync(join(dir, 'no-ws-mask.cjs'), "delete require('http').websocketMask\ndelete require('http').websocketUnmask\n")
    // The real main-process build config, only the entry and outDir changed (electron-vite builds from a file).
    writeFileSync(join(dir, 'electron.vite.config.ts'), `import config from ${JSON.stringify(join(root, 'electron.vite.config.ts'))}
const main = config.main
export default { main: { ...main, build: { ...main.build, outDir: ${JSON.stringify(join(dir, 'out'))}, lib: { entry: ${JSON.stringify(join(dir, 'entry.ts'))} } } } }
`)
    await build({ configFile: join(dir, 'electron.vite.config.ts'), root, logLevel: 'silent' })
    const out = readdirSync(join(dir, 'out')).find((f) => /\.(c?m?js)$/.test(f))!
    expect(readFileSync(join(dir, 'out', out), 'utf8')).toContain('WebSocketServer')
    let stdout = ''
    try {
      stdout = execFileSync(process.execPath, ['--require', join(dir, 'no-ws-mask.cjs'), join(dir, 'out', out)], { encoding: 'utf8', timeout: 15000 })
    } catch (e) {
      stdout = String((e as { stdout?: string }).stdout ?? e)
    }
    expect(stdout.trim()).toBe('echo:' + 'x'.repeat(64))
  }, 60000)
})
