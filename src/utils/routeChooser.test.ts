import { createHmac, webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectedTag, lanProbe, relayProbe, RouteChooser, type Probe, type Route } from './routeChooser';

// Design 119 SS-5 (probe tag) and the route chooser: lan -> relay, 800 ms per probe, a route only when its
// tag for the client's own fresh nonce matches HMAC(route key, "rysh-route-probe/v1" || session || nonce).
// Re-probe on `online`, `visibilitychange` and a request failure; no fixed polling. security-lead 1390
// RK-2: a tag match only picks the route, and no credential goes to a LAN address for it. RK-3: the key
// stays in memory.

const subtle = webcrypto.subtle as unknown as SubtleCrypto;
const key = new Uint8Array(32).fill(7);
const lan: Route = { kind: 'lan', base: 'https://192.168.1.20:8443' };
const relay: Route = { kind: 'relay', base: '' };

function b64url(b: Uint8Array | Buffer): string {
  return Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function tagFor(k: Uint8Array, session: string, nonceB64: string): string {
  const nonce = Buffer.from(nonceB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return b64url(createHmac('sha256', Buffer.from(k)).update('rysh-route-probe/v1').update(session).update(nonce).digest());
}

// A host that holds `k` (or a look-alike that does not), per route kind; never = no answer.
function hosts(answers: Partial<Record<Route['kind'], Uint8Array | 'never' | 'wrong'>>) {
  const calls: { kind: Route['kind']; nonce: string }[] = [];
  const probe: Probe = (route, nonce, signal) => {
    calls.push({ kind: route.kind, nonce });
    const a = answers[route.kind];
    if (a === 'never') {
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    if (a === 'wrong') return Promise.resolve(tagFor(new Uint8Array(32).fill(9), 'laptop', nonce));
    if (!a) return Promise.resolve(null);
    return Promise.resolve(tagFor(a, 'laptop', nonce));
  };
  return { probe, calls };
}

function chooser(probe: Probe, routes: Route[] = [lan, relay]) {
  return new RouteChooser({ sessionName: 'laptop', routeKey: key, routes, probe, subtle });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('route probe tag', () => {
  it('is the design HMAC over the session name and the nonce', async () => {
    const nonce = new Uint8Array(Buffer.from('0123456789abcdef'));
    expect(await expectedTag(subtle, key, 'laptop', nonce)).toBe(tagFor(key, 'laptop', b64url(nonce)));
    expect(await expectedTag(subtle, key, 'desktop', nonce)).not.toBe(tagFor(key, 'laptop', b64url(nonce)));
  });
});

describe('RouteChooser', () => {
  it('takes lan first when its tag matches', async () => {
    const h = hosts({ lan: key, relay: key });
    const c = chooser(h.probe);
    expect(await c.choose()).toEqual(lan);
    expect(c.current).toEqual(lan);
    expect(h.calls.map((x) => x.kind)).toEqual(['lan']);
  });

  it('does not take a route whose tag is wrong, and falls back to the relay', async () => {
    const h = hosts({ lan: 'wrong', relay: key });
    expect(await chooser(h.probe).choose()).toEqual(relay);
    expect(h.calls.map((x) => x.kind)).toEqual(['lan', 'relay']);
  });

  it('takes nothing when no route answers with the right tag', async () => {
    const h = hosts({ lan: 'wrong', relay: 'wrong' });
    const c = chooser(h.probe);
    expect(await c.choose()).toBeNull();
    expect(c.current).toBeNull();
  });

  it('gives a probe 800 ms, then moves on', async () => {
    vi.useFakeTimers();
    const h = hosts({ lan: 'never', relay: key });
    const p = chooser(h.probe).choose();
    await vi.advanceTimersByTimeAsync(799);
    expect(h.calls.map((x) => x.kind)).toEqual(['lan']);
    await vi.advanceTimersByTimeAsync(2);
    expect(await p).toEqual(relay);
  });

  it('sends a fresh 16-byte base64url nonce on every probe', async () => {
    const h = hosts({ lan: 'wrong', relay: 'wrong' });
    const c = chooser(h.probe);
    await c.choose();
    await c.choose();
    const nonces = h.calls.map((x) => x.nonce);
    expect(nonces).toHaveLength(4);
    expect(new Set(nonces).size).toBe(4);
    for (const n of nonces) {
      expect(n).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(Buffer.from(n.replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toHaveLength(16);
    }
  });

  it('probes again on online, on the page becoming visible and on a request failure, and never on a timer', async () => {
    vi.useFakeTimers();
    const h = hosts({ lan: key });
    const c = chooser(h.probe, [lan]);
    await c.choose();
    const stop = c.watch(window, document);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.calls).toHaveLength(1);

    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(2);

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(3);

    c.noteFailure();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(4);

    stop();
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(4);
  });

  it('never takes a lan route that is not https (R-5: only a pinned TLS endpoint from pairing)', async () => {
    const h = hosts({ lan: key, relay: key });
    const plain: Route = { kind: 'lan', base: 'http://192.168.1.20:8080' };
    expect(await chooser(h.probe, [plain, relay]).choose()).toEqual(relay);
    expect(h.calls.map((x) => x.kind)).toEqual(['relay']);
  });

  it('keeps the route key in memory only, and wipes it on forget', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const mine = new Uint8Array(32).fill(5);
    const h = hosts({ lan: mine });
    const c = new RouteChooser({ sessionName: 'laptop', routeKey: mine, routes: [lan], probe: h.probe, subtle });
    expect(await c.choose()).toEqual(lan);
    expect(setItem).not.toHaveBeenCalled();
    c.forget();
    expect(Array.from(mine).every((b) => b === 0)).toBe(true);
    expect(c.current).toBeNull();
    expect(await c.choose()).toBeNull();
  });
});

// security-lead 15207 LOW-1: forget() or a newer choose() while a probe's tag is still being checked
// (subtle.sign pending) must win; the older choose() then takes nothing.
function heldSubtle() {
  const held: (() => void)[] = [];
  const s = {
    importKey: subtle.importKey.bind(subtle),
    sign: (...a: Parameters<SubtleCrypto['sign']>) =>
      new Promise<ArrayBuffer>((res) => held.push(() => void subtle.sign(...a).then(res))),
  } as unknown as SubtleCrypto;
  return { s, pending: () => held.length, release: () => held.splice(0).forEach((r) => r()) };
}

async function until(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 0));
  expect(cond()).toBe(true);
}

describe('RouteChooser generation (LOW-1)', () => {
  it('takes nothing when forget() comes while the tag is being checked', async () => {
    const held = heldSubtle();
    const c = new RouteChooser({ sessionName: 'laptop', routeKey: new Uint8Array(key), routes: [lan], probe: hosts({ lan: key }).probe, subtle: held.s });
    const p = c.choose();
    await until(() => held.pending() === 1);
    c.forget();
    held.release();
    expect(await p).toBeNull();
    expect(c.current).toBeNull();
  });

  it('lets only the newest choose() set the route', async () => {
    const held = heldSubtle();
    const routes = [lan, relay];
    const c = new RouteChooser({ sessionName: 'laptop', routeKey: new Uint8Array(key), routes, probe: hosts({ lan: key, relay: key }).probe, subtle: held.s });
    const older = c.choose();
    await until(() => held.pending() === 1);
    routes.splice(0, 1); // the lan route went away; the newer choose() sees only the relay
    const newer = c.choose();
    await until(() => held.pending() === 2);
    held.release();
    expect(await newer).toEqual(relay);
    expect(await older).toBeNull();
    expect(c.current).toEqual(relay);
  });
});

describe('probes', () => {
  it('sends a LAN probe with no credential of any kind (RK-2)', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ tag: 't' }), { status: 200 }));
    const tag = await lanProbe(fetchFn as unknown as typeof fetch)(lan, 'AAAAAAAAAAAAAAAAAAAAAA', new AbortController().signal);
    expect(tag).toBe('t');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://192.168.1.20:8443/api/route/probe?n=AAAAAAAAAAAAAAAAAAAAAA');
    expect(init.credentials).toBe('omit');
    expect(init.headers).toBeUndefined();
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('error');
    expect(init.referrerPolicy).toBe('no-referrer');
  });

  it('asks rysh.ai for the relay tag of the owner share, signed in', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ tag: 'r' }), { status: 200 }));
    const probe = relayProbe('share/1', async () => ({ Authorization: 'Bearer x' }), fetchFn as unknown as typeof fetch);
    expect(await probe(relay, 'AAAAAAAAAAAAAAAAAAAAAA', new AbortController().signal)).toBe('r');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/me/sessions/share%2F1/probe?n=AAAAAAAAAAAAAAAAAAAAAA');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer x');
  });

  it('reads a refused or garbled answer as no tag', async () => {
    for (const r of [new Response('{}', { status: 404 }), new Response('not json', { status: 200 }), new Response('{"tag":3}', { status: 200 })]) {
      const fetchFn = vi.fn(async () => r);
      expect(await lanProbe(fetchFn as unknown as typeof fetch)(lan, 'AAAAAAAAAAAAAAAAAAAAAA', new AbortController().signal)).toBeNull();
    }
  });
});
