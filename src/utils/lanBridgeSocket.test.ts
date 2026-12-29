import { beforeEach, describe, expect, it } from 'vitest';
import type { LanAPI, LanReply } from '../../electron/lanApi';
import { lanBridgeSocket } from './lanBridgeSocket';

// Design 147 slice c1 DESKTOP-REMOTE: a WebSocket-shaped socket over the main-process lan door. The renderer names a
// route id only (L-4); frames cross on numbered channels, and this socket hears its own channel and nothing else.

type Call = { name: string; args: unknown[] };
let calls: Call[];
let frameCbs: ((ch: number, f: string) => void)[];
let closedCbs: ((ch: number, code: number) => void)[];
let dialResolve: (r: LanReply) => void;
let sendReply: LanReply;

function fakeLan(): LanAPI {
  // DESKTOP-REMOTE c4: the preload lan surface gains active + onLeave; this fake never uses them.
  return {
    routes: async () => ({ ok: true, routes: [] }),
    pair: async () => ({ ok: false, code: 'failed' }),
    dial: (id: string) => {
      calls.push({ name: 'dial', args: [id] });
      return new Promise<LanReply>((res) => { dialResolve = res; });
    },
    send: async (ch: number, f: string) => { calls.push({ name: 'send', args: [ch, f] }); return sendReply; },
    close: async (ch: number) => { calls.push({ name: 'close', args: [ch] }); return { ok: true }; },
    forget: async () => ({ ok: true }),
    fetch: async () => ({ ok: false, code: 'not_allowed' }),
    onFrame: (cb) => { frameCbs.push(cb); return () => { frameCbs = frameCbs.filter((c) => c !== cb); }; },
    onClosed: (cb) => { closedCbs.push(cb); return () => { closedCbs = closedCbs.filter((c) => c !== cb); }; },
    active: async () => ({ ok: true }),
    onLeave: () => () => {},
  } as LanAPI;
}

const frame = (ch: number, f: string) => frameCbs.slice().forEach((cb) => cb(ch, f));
const closed = (ch: number, code: number) => closedCbs.slice().forEach((cb) => cb(ch, code));
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  calls = [];
  frameCbs = [];
  closedCbs = [];
  sendReply = { ok: true };
});

describe('lanBridgeSocket', () => {
  it('dials the route by id and opens with the channel the bridge gave', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    const opened: number[] = [];
    s.onopen = () => opened.push(s.readyState);
    expect(s.readyState).toBe(WebSocket.CONNECTING);
    expect(calls).toEqual([{ name: 'dial', args: ['r1'] }]);
    dialResolve({ ok: true, channel: 7 });
    await tick();
    expect(opened).toEqual([WebSocket.OPEN]);
    expect(s.readyState).toBe(WebSocket.OPEN);
  });

  it('delivers only its own channel, including frames that came before the dial reply', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    const got: string[] = [];
    s.onmessage = (e) => got.push(String(e.data));
    frame(7, 'early');
    frame(8, 'other-early');
    dialResolve({ ok: true, channel: 7 });
    await tick();
    frame(7, 'a');
    frame(9, 'not-mine');
    expect(got).toEqual(['early', 'a']);
  });

  // LOW 16986 (c5): early frames are held per channel, so a busy sibling channel cannot crowd out this socket's first
  // frames before the dial reply names its channel.
  it('a busy sibling channel before the dial reply does not crowd out its own early frames', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    const got: string[] = [];
    s.onmessage = (e) => got.push(e.data);
    for (let i = 0; i < 300; i++) frame(3, `sib${i}`);
    frame(7, 'a');
    frame(7, 'b');
    dialResolve({ ok: true, channel: 7 });
    await tick();
    expect(got).toEqual(['a', 'b']);
  });

  it('many sibling channels before the dial reply do not crowd out its own early frames', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    const got: string[] = [];
    s.onmessage = (e) => got.push(e.data);
    for (let c = 100; c < 140; c++) for (let i = 0; i < 10; i++) frame(c, `c${c}-${i}`);
    frame(7, 'a');
    dialResolve({ ok: true, channel: 7 });
    await tick();
    expect(got).toEqual(['a']);
  });

  it('a failed dial errors and closes, and never opens', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    const ev: string[] = [];
    s.onopen = () => ev.push('open');
    s.onerror = () => ev.push('error');
    s.onclose = (e) => ev.push(`close:${e.code}`);
    dialResolve({ ok: false, code: 'pin_mismatch' });
    await tick();
    expect(ev).toEqual(['error', 'close:1006']);
    expect(s.readyState).toBe(WebSocket.CLOSED);
    expect(frameCbs.length + closedCbs.length).toBe(0);
  });

  it('close before the dial reply closes the channel it later gets, and never opens', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    const ev: string[] = [];
    s.onopen = () => ev.push('open');
    s.onclose = () => ev.push('close');
    s.close();
    expect(s.readyState).toBe(WebSocket.CLOSED);
    dialResolve({ ok: true, channel: 4 });
    await tick();
    expect(ev).toEqual(['close']);
    expect(calls).toContainEqual({ name: 'close', args: [4] });
  });

  it('send goes on its channel; close closes the channel once and fires onclose once', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    let closes = 0;
    s.onclose = () => closes++;
    dialResolve({ ok: true, channel: 3 });
    await tick();
    s.send('{"type":"x"}');
    s.close();
    s.close();
    closed(3, 1000);
    await tick();
    expect(calls.filter((c) => c.name === 'send')).toEqual([{ name: 'send', args: [3, '{"type":"x"}'] }]);
    expect(calls.filter((c) => c.name === 'close')).toEqual([{ name: 'close', args: [3] }]);
    expect(closes).toBe(1);
    expect(frameCbs.length + closedCbs.length).toBe(0);
  });

  it('the main side closing its channel closes the socket with that code; other channels do not', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    const codes: number[] = [];
    s.onclose = (e) => codes.push(e.code);
    dialResolve({ ok: true, channel: 5 });
    await tick();
    closed(6, 1000);
    expect(codes).toEqual([]);
    closed(5, 4401);
    expect(codes).toEqual([4401]);
    expect(s.readyState).toBe(WebSocket.CLOSED);
  });

  it('send while connecting throws, after close it is dropped', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    expect(() => s.send('x')).toThrow();
    dialResolve({ ok: true, channel: 2 });
    await tick();
    s.close();
    s.send('late');
    expect(calls.filter((c) => c.name === 'send')).toEqual([]);
  });

  it('a refused send closes the socket', async () => {
    const s = lanBridgeSocket(fakeLan(), 'r1');
    let closes = 0;
    s.onclose = () => closes++;
    dialResolve({ ok: true, channel: 2 });
    await tick();
    sendReply = { ok: false, code: 'frame_too_large' };
    s.send('big');
    await tick();
    expect(closes).toBe(1);
    expect(s.readyState).toBe(WebSocket.CLOSED);
  });
});
