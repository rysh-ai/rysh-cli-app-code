import WebSocket from 'ws'
import type { BridgedSocket } from './lanBridge'
import { LanDoorError, type TlsSocketLike } from './lanDoor'

/**
 * Design 147 LAN-DOOR app b2b: the WebSocket client the lan door hands a pin-checked TLS socket to
 * (LanDoorOptions.upgrade; security-lead-rysh-code 16164 N-2, 16193). Client only, on that very socket
 * (createConnection returns it, so no second connection is made and the pin holds); no compression, a payload cap,
 * a handshake timeout, no redirects. The token rides in the subprotocol list and is never logged: a failure
 * becomes connect_failed with no text of its own, and nothing here writes to the console.
 */

/** The largest frame taken from a lan door (a full screen of a big pane fits well inside). */
export const LAN_WS_MAX_PAYLOAD = 16 * 1024 * 1024
/** How long the upgrade may take on the pinned socket. */
export const LAN_WS_HANDSHAKE_MS = 10_000

export interface WsClientOptions {
  perMessageDeflate: false
  maxPayload: number
  handshakeTimeout: number
  followRedirects: false
  createConnection: () => TlsSocketLike
}

/** The part of a ws client the adapter uses. */
export interface WsLike {
  readonly readyState: number
  send(data: string): void
  close(): void
  terminate(): void
  on(ev: 'open', fn: () => void): unknown
  on(ev: 'message', fn: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): unknown
  on(ev: 'close', fn: (code: number) => void): unknown
  on(ev: 'error', fn: (err: Error) => void): unknown
  on(ev: 'unexpected-response', fn: () => void): unknown
}

export type WsFactory = (url: string, protocols: string[], opts: WsClientOptions) => WsLike

const OPEN = 1

const defaultFactory: WsFactory = (url, protocols, opts) =>
  new WebSocket(url, protocols, opts as unknown as WebSocket.ClientOptions) as unknown as WsLike

function text(data: Buffer | ArrayBuffer | Buffer[]): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf-8')
  return Buffer.from(data as ArrayBuffer).toString('utf-8')
}

/**
 * The upgrade function for LanDoorOptions: resolves with a BridgedSocket once the server accepts the upgrade,
 * rejects with connect_failed (and destroys the socket) on any error, refusal or close before that.
 */
export function lanUpgrade(make: WsFactory = defaultFactory) {
  return (socket: TlsSocketLike, url: string, protocols: string[]): Promise<BridgedSocket> =>
    new Promise((resolve, reject) => {
      let settled = false
      let ws: WsLike
      const fail = () => {
        if (settled) return
        settled = true
        try {
          ws?.terminate()
        } catch {
          /* not open */
        }
        socket.destroy()
        reject(new LanDoorError('connect_failed'))
      }
      try {
        ws = make(url, protocols, {
          perMessageDeflate: false,
          maxPayload: LAN_WS_MAX_PAYLOAD,
          handshakeTimeout: LAN_WS_HANDSHAKE_MS,
          followRedirects: false,
          createConnection: () => socket,
        })
      } catch {
        fail()
        return
      }
      const onMessage: ((d: string) => void)[] = []
      const onClose: ((c: number) => void)[] = []
      ws.on('error', () => fail())
      ws.on('unexpected-response', () => fail())
      ws.on('message', (data, isBinary) => {
        if (isBinary) return
        const s = text(data)
        for (const fn of onMessage) fn(s)
      })
      ws.on('close', (code) => {
        if (!settled) {
          fail()
          return
        }
        for (const fn of onClose) fn(code)
      })
      ws.on('open', () => {
        if (settled) return
        settled = true
        resolve({
          // A send on a closing socket throws, so the bridge answers failed rather than ok.
          send: (d) => {
            if (ws.readyState !== OPEN) throw new Error('closed')
            ws.send(d)
          },
          close: () => ws.close(),
          onMessage: (fn) => void onMessage.push(fn),
          onClose: (fn) => void onClose.push(fn),
        })
      })
    })
}
