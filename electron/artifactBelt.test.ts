// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { installSubframeBelt, shouldCancelRequest, type BeltDetails } from './artifactBelt'

// E7-ART I-3 (out/e7-art-design.md): the app window loads no subframes, so on its session every request that a
// subframe makes (an artifact srcdoc frame) is cancelled before it reaches the network or the daemon port, where
// controlSecret.ts would attach the control secret by webContentsId. The app UI's own requests still pass.

const APP = 7
const DAEMON = 'http://127.0.0.1:41234/api/panes/p1/artifacts'
const main = { parent: null, frameTreeNodeId: 1 }
const sub = { parent: main, frameTreeNodeId: 2 }
const appWc = { mainFrame: main }
const d = (over: Partial<BeltDetails>): BeltDetails => ({ url: DAEMON, webContentsId: APP, webContents: appWc, resourceType: 'xhr', frame: main, ...over })

describe('shouldCancelRequest', () => {
  it('cancels a subframe fetch to the daemon port', () => {
    expect(shouldCancelRequest(d({ frame: sub }), APP)).toBe(true)
  })
  it.each(['xhr', 'image', 'script', 'stylesheet', 'font', 'media', 'webSocket', 'ping', 'other'] as const)(
    'cancels a subframe %s request',
    (resourceType) => {
      expect(shouldCancelRequest(d({ frame: sub, resourceType, url: 'https://evil.example/x' }), APP)).toBe(true)
    }
  )
  it('cancels a subframe navigation (a clicked link in the artifact, ART-3)', () => {
    expect(shouldCancelRequest(d({ resourceType: 'subFrame', frame: sub, url: 'https://evil.example/' }), APP)).toBe(true)
    // the frame reported for a subframe navigation may be the parent; the type alone decides
    expect(shouldCancelRequest(d({ resourceType: 'subFrame', frame: main, url: 'https://evil.example/' }), APP)).toBe(true)
  })
  it('cancels a request of the app window whose frame is unknown or gone (fail closed)', () => {
    expect(shouldCancelRequest(d({ frame: null }), APP)).toBe(true)
    expect(shouldCancelRequest(d({ frame: undefined }), APP)).toBe(true)
  })
  it('cancels a top-less frame that is not the window main frame (e.g. a fenced frame)', () => {
    expect(shouldCancelRequest(d({ frame: { parent: null, frameTreeNodeId: 9 } }), APP)).toBe(true)
  })
  it('allows the main-frame navigation', () => {
    expect(shouldCancelRequest(d({ resourceType: 'mainFrame', frame: null, url: 'http://127.0.0.1:41234/' }), APP)).toBe(false)
    expect(shouldCancelRequest(d({ resourceType: 'mainFrame', frame: main, url: 'file:///app/index.html' }), APP)).toBe(false)
  })
  it.each(['xhr', 'script', 'stylesheet', 'image', 'font', 'webSocket', 'other'] as const)('allows a main-frame %s request', (resourceType) => {
    expect(shouldCancelRequest(d({ resourceType, url: 'ws://127.0.0.1:41234/ws' }), APP)).toBe(false)
  })
  it('falls back to parent === null when the webContents main frame is not given', () => {
    expect(shouldCancelRequest(d({ webContents: undefined }), APP)).toBe(false)
    expect(shouldCancelRequest(d({ webContents: undefined, frame: sub }), APP)).toBe(true)
  })
  it('leaves requests of other webContents and of no webContents alone', () => {
    expect(shouldCancelRequest(d({ webContentsId: 99, frame: sub }), APP)).toBe(false)
    expect(shouldCancelRequest(d({ webContentsId: undefined, frame: undefined }), APP)).toBe(false)
  })
  it('does nothing while there is no app window', () => {
    expect(shouldCancelRequest(d({ frame: sub }), null)).toBe(false)
  })
})

describe('installSubframeBelt', () => {
  type L = (details: BeltDetails, cb: (r: { cancel?: boolean }) => void) => void
  const fakeSession = () => {
    const listeners: L[] = []
    return { listeners, webRequest: { onBeforeRequest: (l: L) => void listeners.push(l) } }
  }
  const run = (l: L, det: BeltDetails) => {
    let res: { cancel?: boolean } | undefined
    l(det, (r) => (res = r))
    return res
  }

  it('installs one listener that cancels a subframe request and passes a main-frame one', () => {
    const ses = fakeSession()
    installSubframeBelt(ses, () => APP)
    expect(ses.listeners.length).toBe(1)
    expect(run(ses.listeners[0], d({ frame: sub }))).toEqual({ cancel: true })
    expect(run(ses.listeners[0], d({}))).toEqual({ cancel: false })
  })
  it('reads the app window id per request', () => {
    const ses = fakeSession()
    let id: number | null = null
    installSubframeBelt(ses, () => id)
    expect(run(ses.listeners[0], d({ frame: sub }))).toEqual({ cancel: false })
    id = APP
    expect(run(ses.listeners[0], d({ frame: sub }))).toEqual({ cancel: true })
  })
  it('fails closed for the app window when the decision throws', () => {
    const ses = fakeSession()
    installSubframeBelt(ses, () => APP)
    const throwing = { ...d({}) } as BeltDetails
    Object.defineProperty(throwing, 'frame', { get: () => { throw new Error('gone') } })
    expect(run(ses.listeners[0], throwing)).toEqual({ cancel: true })
  })
})
