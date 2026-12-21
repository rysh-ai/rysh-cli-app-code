import { getRelayMode } from './relayMode';

// FL-3 (rr-order-211; boat-web out/boat-web-fl3-design.md; security-lead ledger 426): when rysh.ai's /fleet page mounts
// this bundle for a sandbox's rysh session, it sets a server base first. HTTP calls (apiFetch) then go under `http`,
// the relay's /api/v1/workspaces/:ws/sandboxes/:id/web/, and the socket dials `wsUrl` with `protocols()`: a fresh
// one-time ticket on every connect, so a reconnect re-checks the owner. Without a server base the bundle behaves as
// before (page origin, /ws).
export interface ServerBase {
  http: string;
  wsUrl: string;
  protocols: () => Promise<string[]>;
  /** Headers for HTTP calls under `http`: the rysh.ai session the relay checks on every call (B-1). */
  httpHeaders?: () => Promise<Record<string, string>>;
  /** C5-IOS door (security-lead ledger 536 DB-2): render guest strings as text nodes only (no HTML string sinks, no
   *  data:, blob: or object URL from guest bytes). */
  textOnly?: boolean;
}

let current: ServerBase | null = null;

export function setServerBase(base: ServerBase): void {
  if (!base.http.startsWith('/') || !base.http.endsWith('/')) throw new Error('server base http must be an absolute path ending in /');
  if (!/^wss?:\/\//.test(base.wsUrl)) throw new Error('server base wsUrl must be ws(s)://');
  current = base;
}

export function getServerBase(): ServerBase | null {
  return current;
}

export function clearServerBase(): void {
  current = null;
}

/** The /fleet page sets window.__RYSH_SERVER_BASE__ before loading the bundle; main.tsx calls this before rendering. */
export function serverBaseFromWindow(): void {
  const w = window as { __RYSH_SERVER_BASE__?: ServerBase };
  if (w.__RYSH_SERVER_BASE__) setServerBase(w.__RYSH_SERVER_BASE__);
}

/** C5-IOS door (DB-2): true when the page that mounted the bundle asked for text-only rendering. */
export function textOnly(): boolean {
  // WEB-FULL a: the relay page shares rysh.ai's origin, so host strings render as text only there too.
  return current?.textOnly === true || getRelayMode() !== null;
}
