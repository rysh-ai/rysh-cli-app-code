// Design 119 SS-5 (probe tag) and the route chooser. The client holds the session share's route key (from
// GET /api/me/sessions/:id/route, over rysh.ai TLS to the signed-in owner) and probes its routes in order,
// lan -> relay, each with a fresh 16-byte nonce and 800 ms: a route is taken only when its answer is
// base64url(HMAC-SHA256(route key, "rysh-route-probe/v1" || session name || nonce)) for that nonce, so a
// seen tag cannot be replayed. It probes again on `online`, on the page becoming visible and on a request
// failure; there is no fixed polling.
//
// security-lead 1390 / -rysh-code 15201: RK-2 a matched tag only picks the route; no credential goes to a
// LAN address for the probe (lan routes are https only, the pinned endpoint S2 pairing gives; until S2 there
// are none). RK-3 the key is kept in memory only, never in storage, and forget() wipes it.

export interface Route {
  kind: 'lan' | 'relay';
  /** lan: the endpoint's https origin; relay: unused (rysh.ai is the page's own server). */
  base: string;
}

/** Asks one route for its tag over `nonce`; null when it has none or the answer is not understood. */
export type Probe = (route: Route, nonce: string, signal: AbortSignal) => Promise<string | null>;

export interface ChooserOptions {
  sessionName: string;
  routeKey: Uint8Array;
  routes: Route[];
  probe: Probe;
  timeoutMs?: number;
  subtle?: SubtleCrypto;
  randomBytes?: (n: number) => Uint8Array;
}

const TAG_DOMAIN = 'rysh-route-probe/v1';
const NONCE_BYTES = 16;
const PROBE_MS = 800;

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The tag a host holding `key` answers for `nonce`. */
export async function expectedTag(subtle: SubtleCrypto, key: Uint8Array, sessionName: string, nonce: Uint8Array): Promise<string> {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const enc = new TextEncoder();
  const head = enc.encode(TAG_DOMAIN + sessionName);
  const msg = new Uint8Array(head.length + nonce.length);
  msg.set(head);
  msg.set(nonce, head.length);
  return b64url(new Uint8Array(await subtle.sign('HMAC', k, msg)));
}

async function readTag(res: Response): Promise<string | null> {
  if (!res.ok) return null;
  try {
    const body = (await res.json()) as { tag?: unknown };
    return typeof body.tag === 'string' && body.tag !== '' ? body.tag : null;
  } catch {
    return null;
  }
}

/** The LAN probe: GET <base>/api/route/probe?n=, with no cookie, no header and no referrer (RK-2). */
export function lanProbe(fetchFn: typeof fetch = fetch): Probe {
  return async (route, nonce, signal) => {
    const res = await fetchFn(`${route.base}/api/route/probe?n=${nonce}`, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    });
    return readTag(res);
  };
}

/** The relay probe: rysh.ai asks the host for the owner (GET /api/me/sessions/:id/probe?n=, signed in). */
export function relayProbe(shareID: string, headers: () => Promise<Record<string, string>>, fetchFn: typeof fetch = fetch): Probe {
  return async (_route, nonce, signal) => {
    const res = await fetchFn(`/api/me/sessions/${encodeURIComponent(shareID)}/probe?n=${nonce}`, {
      method: 'GET',
      headers: await headers(),
      cache: 'no-store',
      signal,
    });
    return readTag(res);
  };
}

export class RouteChooser {
  current: Route | null = null;
  private key: Uint8Array | null;
  // Bumped by every choose() and by forget(): a choose() whose generation is no longer current takes nothing
  // (security-lead 15207 LOW-1: a forget() or a newer choose() while a tag check is pending wins).
  private gen = 0;
  private readonly opts: ChooserOptions;
  private readonly listeners = new Set<(route: Route) => void>();

  constructor(opts: ChooserOptions) {
    this.opts = opts;
    this.key = opts.routeKey;
  }

  /** Probes the routes in order and takes the first whose tag matches; null when none does. */
  async choose(): Promise<Route | null> {
    const gen = ++this.gen;
    this.current = null;
    for (const route of [...this.opts.routes]) {
      if (route.kind === 'lan' && !route.base.startsWith('https://')) continue;
      const ok = await this.matches(route);
      if (gen !== this.gen) return null;
      if (ok) {
        this.current = route;
        for (const fn of [...this.listeners]) fn(route);
        return route;
      }
    }
    return null;
  }

  private async matches(route: Route): Promise<boolean> {
    const key = this.key;
    const subtle = this.opts.subtle ?? globalThis.crypto?.subtle;
    if (!key || !subtle) return false;
    const nonce = (this.opts.randomBytes ?? ((n) => globalThis.crypto.getRandomValues(new Uint8Array(n))))(NONCE_BYTES);
    const n = b64url(nonce);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.opts.timeoutMs ?? PROBE_MS);
    try {
      const got = await this.opts.probe(route, n, ctl.signal);
      if (got === null || ctl.signal.aborted || !this.key) return false;
      return got === (await expectedTag(subtle, this.key, this.opts.sessionName, nonce));
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Re-probes on `online` and when the page becomes visible; returns the unsubscribe. */
  watch(win: EventTarget, doc: Document): () => void {
    const again = () => void this.choose();
    const visible = () => {
      if (doc.visibilityState === 'visible') again();
    };
    win.addEventListener('online', again);
    doc.addEventListener('visibilitychange', visible);
    return () => {
      win.removeEventListener('online', again);
      doc.removeEventListener('visibilitychange', visible);
    };
  }

  /**
   * REMOTE-ROUTE b ROUTE-UP: `fn` hears every route a choose() proves while it is still the newest (a stale or
   * forgotten choose() tells nothing). Returns the unsubscribe; forget() drops every listener.
   */
  subscribe(fn: (route: Route) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** A request on the current route failed: probe again. */
  noteFailure(): void {
    void this.choose();
  }

  /** The share ended or the page leaves: wipe the key; nothing is taken after this. */
  forget(): void {
    this.gen++;
    this.key?.fill(0);
    this.key = null;
    this.current = null;
    this.listeners.clear();
  }
}
