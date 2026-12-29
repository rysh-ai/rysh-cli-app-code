// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { duplexPair } from 'node:stream'
import { connect, TLSSocket } from 'node:tls'
import { WebSocketServer } from 'ws'
import { defaultPost } from './lanDoor'
import { lanUpgrade } from './lanWs'

// LAN-PAIR-POST (founder demo bug 2026-12-21): the lanDoor unit tests fake opts.post, so the real POST never met a
// real TLS door. With agent:false node's own Agent ignored createConnection: the pair POST left the pinned socket and
// went out as plain HTTP on a new connection to the TLS port, so pairing could never work. These tests run the real
// defaultPost and the real ws upgrade on a client TLS socket wired to a real https server through an in-memory
// pair: no port is listened on, so anything that dials its own connection fails instead of reaching the door.

let dir = ''
let server: Server
const seen: { path: string; body: string }[] = []
// A port nothing here listens on: a request that leaves the pinned socket for a new connection gets no door.
const NO_DOOR_PORT = 9

function pinnedSocket(): Promise<TLSSocket> {
  const [client, door] = duplexPair()
  server.emit('connection', door)
  return new Promise((ok, no) => {
    const s = connect({ socket: client, rejectUnauthorized: false, minVersion: 'TLSv1.3' })
    s.once('secureConnect', () => ok(s))
    s.once('error', no)
  })
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'lan-real-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', '/CN=lan-door-test', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' })
  server = createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')), minVersion: 'TLSv1.3' }, (req, res) => {
    let body = ''
    req.on('data', (c: Buffer) => (body += c.toString('utf-8')))
    req.on('end', () => {
      seen.push({ path: req.url ?? '', body })
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'bad_pair_code' }))
    })
  })
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, sock, head) => wss.handleUpgrade(req, sock, head, (ws) => ws.on('message', (d) => ws.send('echo:' + d.toString()))))
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('lan door on a real TLS socket (LAN-PAIR-POST)', () => {
  it('the pair POST goes over the pinned socket and the door answers it', async () => {
    const s = await pinnedSocket()
    const res = await defaultPost(s, { host: '127.0.0.1', port: NO_DOOR_PORT, path: '/api/auth/pair', body: { pair_code: '123456', device_name: 'test' } })
      .catch((e: Error) => ({ status: -1, body: String(e) }))
    s.destroy()
    expect(res).toEqual({ status: 401, body: { error: 'bad_pair_code' } })
    expect(seen.at(-1)).toEqual({ path: '/api/auth/pair', body: JSON.stringify({ pair_code: '123456', device_name: 'test' }) })
  })

  it('the lan websocket upgrades on the pinned socket and carries frames', async () => {
    const s = await pinnedSocket()
    const bridged = await lanUpgrade()(s, `wss://127.0.0.1:${NO_DOOR_PORT}/ws`, ['rysh.v1']).catch(() => null)
    expect(bridged).not.toBeNull()
    const got = await new Promise<string>((ok) => {
      bridged!.onMessage((m: string) => ok(m))
      bridged!.send('hi')
    })
    expect(got).toBe('echo:hi')
    bridged!.close()
  })
})

describe('mac Info.plist (LAN-PAIR-POST)', () => {
  it('says why Rysh uses the local network (macOS asks before a lan door is reached)', () => {
    const yml = readFileSync(resolve(__dirname, '../electron-builder.yml'), 'utf8')
    const mac = yml.slice(yml.indexOf('\nmac:'), yml.indexOf('\n', yml.indexOf('  extraResources:', yml.indexOf('\nmac:'))))
    expect(mac).toMatch(/\n {4}NSLocalNetworkUsageDescription: \S.{20,}/)
  })
})
