import type { LanAPI } from '../../electron/lanApi';

/**
 * Design 147 slice c1 DESKTOP-REMOTE: a WebSocket-shaped socket over the main-process lan door, so useWebSocket can
 * drive a rysh daemon on another machine exactly as it drives the local sidecar. The renderer names a route id only
 * (L-4): main dials the pinned TLS socket, holds the token, and hands back a numbered channel. This socket hears its
 * own channel and nothing else. Frames that arrive before the dial reply names the channel are held per channel until
 * it does; the rest are dropped then. Closing before the reply closes the channel the reply brings.
 */

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;
// Held frames before the dial reply: the daemon's first snapshot and seed batches come in this window. Held per channel
// (LOW 16986), so a busy sibling channel cannot crowd out ours; at most MAX_EARLY_CHANNELS channels are held, and a
// new one evicts the oldest (ours is the newest channel main opens).
const MAX_EARLY = 256;
const MAX_EARLY_CHANNELS = 16;

type Handler<E> = ((ev: E) => void) | null;

class LanBridgeSocket {
  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSING = CLOSING;
  readonly CLOSED = CLOSED;
  readonly url = '';
  readonly protocol = '';
  readyState = CONNECTING;
  onopen: Handler<Event> = null;
  onmessage: Handler<{ data: string }> = null;
  onclose: Handler<{ code: number; reason: string; wasClean: boolean }> = null;
  onerror: Handler<Event> = null;

  private channel: number | null = null;
  private early = new Map<number, string[]>();
  private offFrame: () => void;
  private offClosed: () => void;

  constructor(private lan: LanAPI, routeId: string) {
    this.offFrame = lan.onFrame((ch, data) => {
      if (this.readyState === CLOSED) return;
      if (this.channel === null) {
        let held = this.early.get(ch);
        if (!held) {
          if (this.early.size >= MAX_EARLY_CHANNELS) this.early.delete(this.early.keys().next().value as number);
          held = [];
          this.early.set(ch, held);
        }
        if (held.length < MAX_EARLY) held.push(data);
        return;
      }
      if (ch === this.channel && this.readyState === OPEN) this.onmessage?.({ data });
    });
    this.offClosed = lan.onClosed((ch, code) => {
      if (ch === this.channel) this.finish(code);
    });
    lan.dial(routeId).then(
      (r) => {
        const ch = r.ok && typeof r.channel === 'number' ? r.channel : null;
        if (this.readyState === CLOSED) {
          // Closed before the reply: the channel main opened for us is closed, never used.
          if (ch !== null) void lan.close(ch);
          return;
        }
        if (ch === null) {
          this.onerror?.(new Event('error'));
          this.finish(1006);
          return;
        }
        this.channel = ch;
        this.readyState = OPEN;
        const held = this.early.get(ch) ?? [];
        this.early = new Map();
        this.onopen?.(new Event('open'));
        for (const data of held) {
          if (this.readyState !== OPEN) break;
          this.onmessage?.({ data });
        }
      },
      () => {
        if (this.readyState === CLOSED) return;
        this.onerror?.(new Event('error'));
        this.finish(1006);
      },
    );
  }

  send(data: string): void {
    if (this.readyState === CONNECTING) throw new Error('InvalidStateError: the lan socket is still connecting');
    if (this.readyState !== OPEN || this.channel === null) return;
    this.lan.send(this.channel, data).then(
      (r) => { if (!r.ok) this.close(); },
      () => this.close(),
    );
  }

  close(): void {
    if (this.readyState === CLOSING || this.readyState === CLOSED) return;
    const ch = this.channel;
    this.readyState = CLOSING;
    if (ch !== null) void this.lan.close(ch);
    this.finish(1000);
  }

  private finish(code: number): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.early = new Map();
    this.offFrame();
    this.offClosed();
    this.onclose?.({ code, reason: '', wasClean: code === 1000 });
  }
}

export function lanBridgeSocket(lan: LanAPI, routeId: string): WebSocket {
  return new LanBridgeSocket(lan, routeId) as unknown as WebSocket;
}
