// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { LanDoorError, type LanRouteInfo } from './lanDoor'
import { LAN_FETCH, registerLanBridge, type LanDoorLike, type LanIpcEvent } from './lanBridge'

// DESKTOP-REMOTE c2 (security-lead-rysh-code 17030): lan:fetch is the ninth lan call. It goes through the same
// trusted check as the other eight; the renderer names a route id and an operation; main builds the request from
// the fixed table and asks the door. The reply is status + parsed json as data (DR-3), and a failure crosses as a
// code only (DR-6).

const ID = 'a'.repeat(32)
const TOKEN_MARK = 'TOKENMARKERb77e'

class Door implements LanDoorLike {
  calls: [string, string, string][] = []
  constructor(private readonly answer: () => Promise<{ status: number; json: unknown }>) {}
  routes(): LanRouteInfo[] {
    return []
  }
  async pair(): Promise<LanRouteInfo> {
    throw new Error('unused')
  }
  async dial(): Promise<unknown> {
    throw new Error('unused')
  }
  forget(): void {}
  request(id: string, method: string, path: string) {
    this.calls.push([id, method, path])
    return this.answer()
  }
}

function rig(answer: () => Promise<{ status: number; json: unknown }> = async () => ({ status: 200, json: { ok: true } })) {
  const door = new Door(answer)
  const handlers = new Map<string, (e: LanIpcEvent, ...a: unknown[]) => unknown>()
  registerLanBridge({ handle: (ch, fn) => void handlers.set(ch, fn) }, door, { trusted: (e) => (e.sender as unknown as { app: boolean }).app })
  const sender = (app: boolean) => ({ id: 1, app, send() {}, once() {}, isDestroyed: () => false }) as never
  const call = async (app: boolean, ...a: unknown[]) => (await handlers.get(LAN_FETCH)!({ sender: sender(app) }, ...a)) as Record<string, unknown>
  return { door, call }
}

describe('lan:fetch', () => {
  it('is refused for an untrusted caller, before anything else', async () => {
    const r = rig()
    expect(await r.call(false, ID, 'archived', {})).toEqual({ ok: false, code: 'not_app_window' })
    expect(r.door.calls).toEqual([])
  })

  it('builds the request from the table and returns status + json', async () => {
    const r = rig()
    expect(await r.call(true, ID, 'archive', { pane: 'p1' })).toEqual({ ok: true, status: 200, json: { ok: true } })
    expect(r.door.calls).toEqual([[ID, 'POST', '/api/control/panes/p1/archive']])
  })

  it('an operation outside the table is not_allowed and never reaches the door', async () => {
    const r = rig()
    for (const [op, args] of [['env', {}], ['archive', { pane: '../x' }], ['usage', { span: 9999 }], ['/api/x', {}]] as const) {
      expect(await r.call(true, ID, op, args)).toEqual({ ok: false, code: 'not_allowed' })
    }
    expect(r.door.calls).toEqual([])
  })

  it('a route id that is not a string is unknown_route and never reaches the door', async () => {
    const r = rig()
    expect(await r.call(true, 7, 'archived', {})).toEqual({ ok: false, code: 'unknown_route' })
    expect(r.door.calls).toEqual([])
  })

  it('DR-6: a door error crosses as its code; any other error as failed; no token text either way', async () => {
    const a = rig(async () => {
      throw new LanDoorError('certificate_changed')
    })
    expect(await a.call(true, ID, 'archived', {})).toEqual({ ok: false, code: 'certificate_changed' })
    const b = rig(async () => {
      throw new Error(`boom ${TOKEN_MARK}`)
    })
    const got = await b.call(true, ID, 'archived', {})
    expect(got).toEqual({ ok: false, code: 'failed' })
    expect(JSON.stringify(got)).not.toContain(TOKEN_MARK)
  })

  it('DR-3: the json is handed on as data, never merged: __proto__ and constructor keys pollute nothing', async () => {
    const hostile = JSON.parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"panes":[]}')
    for (const [op, args] of [
      ['archived', {}],
      ['archive', { pane: 'p' }],
      ['unarchive', { pane: 'p' }],
      ['artifacts', { pane: 'p' }],
      ['artifact', { pane: 'p', name: 'a.html' }],
      ['usage', { span: '24h' }],
    ] as const) {
      const r = rig(async () => ({ status: 200, json: hostile }))
      const got = await r.call(true, ID, op, args)
      expect(got.ok, op).toBe(true)
      expect(Object.keys(got).sort(), op).toEqual(['json', 'ok', 'status'])
      expect(({} as Record<string, unknown>).polluted, op).toBeUndefined()
      expect((Object.prototype as Record<string, unknown>).polluted, op).toBeUndefined()
    }
  })

  it('DR-7: a 401 or 403 is returned as its status after one door call', async () => {
    for (const status of [401, 403]) {
      const r = rig(async () => ({ status, json: { error: 'no' } }))
      expect(await r.call(true, ID, 'archived', {})).toEqual({ ok: true, status, json: { error: 'no' } })
      expect(r.door.calls).toHaveLength(1)
    }
  })
})
