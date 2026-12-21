// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { REMOTE_ACTION_REFUSED, RemoteSessions, cleanTitlePart, remoteTitle, type RemoteRouteInfo } from './remoteSession'

// DESKTOP-REMOTE c4 (plan out/desktop-remote/c4-plan.md; security-lead-rysh-code 17094): main's own record of the
// remote session each app window shows, the title it gives that window, and what it refuses there.

const A: RemoteRouteInfo = { id: '0123456789abcdef0123456789abcdef', session: 'work', host: 'mini.local' }
const B: RemoteRouteInfo = { id: 'fedcba9876543210fedcba9876543210', session: 'home', host: '192.168.1.30' }

/** A webContents stand-in: records listeners; emit() fires them. */
function contents(id: number) {
  const on = new Map<string, ((...a: any[]) => void)[]>()
  return {
    id,
    on(e: string, fn: (...a: any[]) => void) {
      if (!on.has(e)) on.set(e, [])
      on.get(e)!.push(fn)
      return this
    },
    emit(e: string, ...a: any[]) {
      for (const fn of on.get(e) ?? []) fn(...a)
    },
  }
}

describe('LC-1: title parts', () => {
  it('drops every Unicode Cc and Cf character', () => {
    expect(cleanTitlePart('work​')).toBe('work')
    expect(cleanTitlePart('⁦evil⁩')).toBe('evil')
    expect(cleanTitlePart('a‮b‍c﻿')).toBe('abc')
    expect(cleanTitlePart('\u0007bell\n\t\u007f\u0085')).toBe('bell')
    expect(cleanTitlePart('­soft؜᠎')).toBe('soft')
  })
  it('caps at 64 characters and turns a non-string into an empty string', () => {
    expect(cleanTitlePart('x'.repeat(200))).toHaveLength(64)
    expect(cleanTitlePart(undefined)).toBe('')
    expect(cleanTitlePart(42)).toBe('')
    expect(cleanTitlePart({ toString: () => 'evil' })).toBe('')
  })
  it('keeps ordinary letters, digits, spaces and punctuation, including non-Latin ones', () => {
    expect(cleanTitlePart('Ayşe Çelik mini-2.local')).toBe('Ayşe Çelik mini-2.local')
    expect(cleanTitlePart('工作')).toBe('工作')
  })
})

describe('L-5: the window title', () => {
  it('"<session> on <host>", with the instance label in front when there is one', () => {
    expect(remoteTitle(null, A)).toBe('work on mini.local')
    expect(remoteTitle('', A)).toBe('work on mini.local')
    expect(remoteTitle('2', A)).toBe('Rysh — 2 — work on mini.local')
  })
  it('null when there is no remote session', () => {
    expect(remoteTitle(null, null)).toBeNull()
    expect(remoteTitle('2', null)).toBeNull()
  })
  it('cleans both parts and never shows an empty one', () => {
    expect(remoteTitle(null, { ...A, session: 'w‮ork', host: 'mini⁦.local' })).toBe('work on mini.local')
    expect(remoteTitle(null, { ...A, session: '​', host: 'h' })).toBe('? on h')
  })
})

describe('the refusals', () => {
  it('each says it is not available on a remote session', () => {
    for (const k of ['restart', 'detach', 'company'] as const) {
      expect(REMOTE_ACTION_REFUSED[k], k).toMatch(/not available on a remote session/)
    }
  })
})

describe('L-1 + LC-3: one record per app window', () => {
  it('set / get per window; another window is untouched', () => {
    const s = new RemoteSessions()
    s.set(1, A)
    expect(s.get(1)).toEqual(A)
    expect(s.get(2)).toBeNull()
    s.set(2, B)
    expect(s.get(1)).toEqual(A)
    s.set(1, null)
    expect(s.get(1)).toBeNull()
    expect(s.get(2)).toEqual(B)
  })
  it('keeps its own copy (a later change to the object passed in does not reach it)', () => {
    const s = new RemoteSessions()
    const r = { ...A }
    s.set(1, r)
    r.session = 'changed'
    expect(s.get(1)?.session).toBe('work')
  })
  it('tells onChange every change, and only changes', () => {
    const s = new RemoteSessions()
    const seen: [number, RemoteRouteInfo | null][] = []
    s.onChange((w, r) => seen.push([w, r]))
    s.set(1, A)
    s.set(1, A)
    s.set(1, null)
    s.set(1, null)
    expect(seen).toEqual([[1, A], [1, null]])
  })
  it('forgetting a route clears every window on it and no other', () => {
    const s = new RemoteSessions()
    s.set(1, A)
    s.set(2, A)
    s.set(3, B)
    s.forgetRoute(A.id)
    expect([s.get(1), s.get(2), s.get(3)]).toEqual([null, null, B])
  })
})

describe('LC-2: a reload, crash or navigation of the window clears its record', () => {
  const setup = () => {
    const s = new RemoteSessions()
    const wc = contents(7)
    s.watch(wc)
    s.set(7, A)
    s.set(8, B)
    return { s, wc }
  }
  it('main-frame navigation (a reload too), in the details-object form', () => {
    const { s, wc } = setup()
    wc.emit('did-start-navigation', { url: 'file:///app/index.html', isMainFrame: true, isSameDocument: false })
    expect(s.get(7)).toBeNull()
    expect(s.get(8)).toEqual(B)
  })
  it('main-frame navigation in the positional form (event, url, isInPlace, isMainFrame)', () => {
    const { s, wc } = setup()
    wc.emit('did-start-navigation', {}, 'file:///app/index.html', false, true)
    expect(s.get(7)).toBeNull()
  })
  it('a same-document or subframe navigation keeps it', () => {
    const { s, wc } = setup()
    wc.emit('did-start-navigation', { url: 'file:///app/index.html#x', isMainFrame: true, isSameDocument: true })
    wc.emit('did-start-navigation', { url: 'https://example.com/', isMainFrame: false, isSameDocument: false })
    wc.emit('did-start-navigation', {}, 'file:///app/index.html#y', true, true)
    expect(s.get(7)).toEqual(A)
  })
  it('a renderer crash clears it', () => {
    const { s, wc } = setup()
    wc.emit('render-process-gone', {}, { reason: 'crashed' })
    expect(s.get(7)).toBeNull()
  })
  it('a destroyed window clears it, and onChange hears of it', () => {
    const { s, wc } = setup()
    const seen = vi.fn()
    s.onChange(seen)
    wc.emit('destroyed')
    expect(s.get(7)).toBeNull()
    expect(seen).toHaveBeenCalledWith(7, null)
  })
  it('watching the same window twice adds one set of listeners', () => {
    const s = new RemoteSessions()
    const wc = contents(9)
    const on = vi.spyOn(wc, 'on')
    s.watch(wc)
    const once = on.mock.calls.length
    s.watch(wc)
    expect(once).toBeGreaterThan(0)
    expect(on.mock.calls.length).toBe(once)
  })
})
