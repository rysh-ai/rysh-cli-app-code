// WEB-FULL a (sprint 0.2.30, on design 119 S3), R2 (security-lead-rysh-code rows 15700/15715, T2 ledger 1823): the
// relay serves this bundle on its own origin at /relay/<shareId>#t=<one-time ticket>. The page strips the ticket from
// the address, trades it once at /relay-api/<shareId>/exchange for a short session token it keeps in memory only
// (never storage, never the rysh.ai token), and sends every API call as one framed request to
// /relay-api/<shareId>/call with that token. The host answers only its allow-list (reads, an approval answer, a review
// comment) and "not over relay yet" for the rest. The stored in-daemon login token is never sent there. Host strings
// render as text only (the C5-IOS door rule, textOnly()).

import { RouteChooser } from './routeChooser';
import { clearRouteSet, getRouteSet, setRouteSet } from './routeSocket';

export interface RelayMode {
  shareId: string;
  /** Headers for every relayed call: the rysh.ai session the server checks. */
  headers: () => Promise<Record<string, string>>;
  /**
   * The live output socket's subprotocols for one connect; none = no socket. REMOTE-ROUTE b RELAY-WS (16147
   * condition 3): rysh.share.v2 and a one-time 60 s socket ticket asked with the session token, never the token.
   */
  socketProtocols?: () => Promise<string[]>;
}

export interface RelayCall {
  kind: 'http' | 'ws';
  method?: string;
  path?: string;
  action?: string;
  data?: unknown;
}

export interface RelayAnswer {
  id: string;
  status: number;
  body?: unknown;
  error?: string;
}

/** The socket commands the host answers over the relay (its allow-list); others are not sent. */
export const RELAY_WS_ACTIONS = new Set(['diff_files', 'diff_file', 'comment_list', 'comment_add', 'approval_response', 'submit_input']);

let current: RelayMode | null = null;
let seq = 0;

export function setRelayMode(mode: RelayMode): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(mode.shareId)) throw new Error('relay mode: the share id must be one path segment');
  current = mode;
}

export function getRelayMode(): RelayMode | null {
  return current;
}

export function clearRelayMode(): void {
  current = null;
}

/** The relay API base for a share, on the relay's own origin. */
function relayApiRoot(shareId: string): string {
  return `/relay-api/${encodeURIComponent(shareId)}`;
}

/** The owner's relay API for a share. */
export function relayApiUrl(shareId: string): string {
  return `${relayApiRoot(shareId)}/call`;
}

/** WEB-FULL b1: the relay page's live output socket, on its own origin; the token never goes in this URL. */
export function relaySocketUrl(shareId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${relayApiRoot(shareId)}/ws`;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What a relay socket frame becomes for the page: the daemon socket's snapshot or pane_output message. */
export interface RelayShareMessage {
  type: 'snapshot' | 'pane_output';
  data: Obj;
  layout_only?: boolean;
}

/**
 * WEB-FULL b1: one frame of the relay socket, {"type":"output","data":"<the host's share frame as JSON>"}, as the
 * message the daemon socket would send, or null. Only the share's layout (its one tab, as a layout-only snapshot)
 * and per-mode output frames are taken; the merged output frame repeats the per-mode one, and raw, scrollback,
 * presence, focus or anything not wrapped as a share frame is dropped.
 */
export function relayShareMessage(raw: string): RelayShareMessage | null {
  let outer: unknown;
  let frame: unknown;
  try {
    outer = JSON.parse(raw);
    if (!isObj(outer) || outer.type !== 'output' || typeof outer.data !== 'string') return null;
    frame = JSON.parse(outer.data);
  } catch {
    return null;
  }
  if (!isObj(frame)) return null;
  if (frame.type === 'layout') {
    const tab = frame.tab;
    if (!isObj(tab) || typeof tab.id !== 'string' || !tab.id || !Array.isArray(tab.lanes)) return null;
    const active = typeof tab.active_pane_id === 'string' ? tab.active_pane_id : '';
    return { type: 'snapshot', layout_only: true, data: { tabs: [tab], active_tab_id: tab.id, active_pane_id: active } };
  }
  if (frame.type === 'text' && typeof frame.mode === 'string' && /^[a-z]{1,16}$/.test(frame.mode) &&
    typeof frame.pane_id === 'string' && frame.pane_id && typeof frame.text === 'string') {
    return { type: 'pane_output', data: { pane_id: frame.pane_id, mode: frame.mode, text: frame.text } };
  }
  return null;
}

/**
 * WEB-FULL b2: the share's layout frame names one tab (the session's active one); it refreshes that tab of the
 * page's snapshot and leaves the others (read whole from the host's GET /api/layout) as they are.
 */
export function mergeRelayLayout(prev: Obj | null, incoming: Obj): Obj {
  const tabs = Array.isArray(incoming.tabs) ? (incoming.tabs as Obj[]) : [];
  if (!prev || !Array.isArray(prev.tabs) || prev.tabs.length === 0 || tabs.length !== 1) return incoming;
  const tab = tabs[0];
  const old = prev.tabs as Obj[];
  const next = old.some((t) => t.id === tab.id) ? old.map((t) => (t.id === tab.id ? tab : t)) : [...old, tab];
  return { ...prev, tabs: next };
}

/** WEB-FULL b2: the session's whole layout from the host (structural, no mirror tabs), or null. */
export async function relayLayout(): Promise<Obj | null> {
  const answer = await relayCall({ kind: 'http', method: 'GET', path: '/api/layout' });
  const body = answer.body;
  return answer.status === 200 && isObj(body) && Array.isArray(body.tabs) ? body : null;
}

/**
 * WEB-FULL b2: take control of the share for this page's own sign-in (POST /relay-api/<id>/take, the session token as
 * Bearer); true when taken. A 401 ends the relay session.
 */
export async function relayTake(): Promise<boolean> {
  const mode = current;
  if (!mode) return false;
  const res = await fetch(`${relayApiRoot(mode.shareId)}/take`, {
    method: 'POST',
    headers: new Headers(await mode.headers()),
    credentials: 'omit',
  });
  if (res.status === 401) relayEnded();
  return res.ok;
}

/** One framed call to the host; a server refusal (403, 404, 429, 504) comes back as its status. */
export async function relayCall(call: RelayCall): Promise<RelayAnswer> {
  const mode = current;
  if (!mode) throw new Error('relay mode is off');
  const id = `rl-${Date.now().toString(36)}-${++seq}`;
  const headers = new Headers(await mode.headers());
  headers.set('Content-Type', 'application/json');
  const res = await fetch(relayApiUrl(mode.shareId), {
    method: 'POST',
    headers,
    body: JSON.stringify({ id, ...call }),
    credentials: 'omit',
  });
  if (!res.ok) {
    if (res.status === 401) relayEnded();
    return { id, status: res.status, error: `relay: ${res.status}` };
  }
  const answer = (await res.json()) as RelayAnswer;
  return { id, status: answer.status, body: answer.body, error: answer.error };
}

/** apiFetch in relay mode: the call goes framed, the host's status and body come back as a Response. */
export async function relayFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let data: unknown;
  if (typeof init.body === 'string' && init.body) {
    try {
      data = JSON.parse(init.body);
    } catch {
      data = init.body;
    }
  }
  const answer = await relayCall({
    kind: 'http',
    method: (init.method || 'GET').toUpperCase(),
    path: '/' + path.replace(/^\//, ''),
    ...(data === undefined ? {} : { data }),
  });
  const body = answer.body === undefined ? (answer.error ? JSON.stringify({ error: answer.error }) : null) : JSON.stringify(answer.body);
  return new Response(body, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
}

type ReplySink = (msg: { type: string; data?: Record<string, unknown> }) => void;
let replySink: ReplySink | null = null;

/** Where a relayed socket command's answer goes (diffApi's reply handler). */
export function setRelayReplySink(sink: ReplySink): void {
  replySink = sink;
}

/** sendCommand in relay mode: an allowed command goes framed and its answer is delivered as the socket would. */
export function relaySend(action: string, params: Record<string, unknown>): void {
  const requestId = typeof params.request_id === 'string' ? params.request_id : '';
  const fail = (message: string) => {
    if (requestId) replySink?.({ type: action, data: { request_id: requestId, error: 'relay', message } });
  };
  if (!RELAY_WS_ACTIONS.has(action)) {
    fail('not over relay yet');
    return;
  }
  const send = () => relayCall({ kind: 'ws', action, data: params });
  // WEB-FULL b2: a line typed without the take takes control once (this page's own sign-in) and goes again.
  const sendTaking = async () => {
    const answer = await send();
    if (answer.status !== 403 || action !== 'submit_input' || !(await relayTake())) return answer;
    return send();
  };
  sendTaking().then(
    (answer) => {
      if (answer.status !== 200) {
        fail(answer.error || `relay: ${answer.status}`);
        return;
      }
      if (answer.body && typeof answer.body === 'object') replySink?.({ type: action, data: answer.body as Record<string, unknown> });
    },
    (e: unknown) => fail(e instanceof Error ? e.message : String(e)),
  );
}

/**
 * The relay page: /relay/<shareId>#t=<ticket>. The ticket leaves the address bar before it is spent, is traded once
 * for a session token held in this closure only, and relay mode starts with it. No ticket, or a refused trade, leaves
 * relay mode off (false): the caller shows "open the session again from rysh.ai".
 */
export async function relayModeFromLocation(): Promise<boolean> {
  const m = /^\/relay\/([A-Za-z0-9_-]{1,128})\/?$/.exec(window.location.pathname);
  if (!m) return false;
  const shareId = m[1];
  const t = /(?:^#|&)t=([^&]+)/.exec(window.location.hash);
  if (window.location.hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  if (!t) return false;
  let ticket = '';
  try {
    ticket = decodeURIComponent(t[1]);
  } catch {
    return false;
  }
  let token = '';
  try {
    const res = await fetch(`${relayApiRoot(shareId)}/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
      credentials: 'omit',
    });
    if (!res.ok) return false;
    const got = (await res.json()) as { token?: unknown };
    if (typeof got.token === 'string') token = got.token;
  } catch {
    return false;
  }
  if (!token) return false;
  const headers = async () => ({ Authorization: `Bearer ${token}` });
  setRelayMode({
    shareId,
    headers,
    socketProtocols: async () => {
      const res = await fetch(`${relayApiRoot(shareId)}/socket-ticket`, { method: 'POST', headers: await headers(), credentials: 'omit', cache: 'no-store' });
      if (res.status === 401) relayEnded();
      if (!res.ok) throw new Error(`relay socket ticket: ${res.status}`);
      const got = (await res.json()) as { ticket?: unknown };
      if (typeof got.ticket !== 'string' || !/^[A-Za-z0-9._~-]{1,4096}$/.test(got.ticket)) throw new Error('relay socket ticket: bad answer');
      return ['rysh.share.v2', `rysh.ticket.${got.ticket}`];
    },
  });
  return true;
}

/** True on a relay page path, whether or not its ticket was good. */
export function isRelayPath(): boolean {
  return /^\/relay\//.test(window.location.pathname);
}

type EndedSink = () => void;
let endedSink: EndedSink | null = null;

/** Called once when a relayed call gets 401: the relay session is over (expired, signed out, revoked). */
export function onRelayEnded(sink: EndedSink): void {
  endedSink = sink;
}

/** The relay session is over (a 401 on a call, or the relay socket's 4401 close): its routes and key go too. */
export function relayEnded(): void {
  stopRoutes?.();
  endedSink?.();
}

let stopRoutes: (() => void) | null = null;

function unb64url(s: string): Uint8Array | null {
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    return bin.length > 0 ? Uint8Array.from(bin, (c) => c.charCodeAt(0)) : null;
  } catch {
    return null;
  }
}

/**
 * REMOTE-ROUTE b RELAY-WS (design 147): the relay page keeps a route set like any client. With its session token
 * (Authorization only) it reads its share's route key (GET /relay-api/<id>/route, no-store) and sets one route,
 * relay, proven with the host's tag for the page's own nonce (GET /relay-api/<id>/probe?n=) before each dial; its
 * door is the share socket on this origin with a one-time ticket per connect. The key stays in memory (RK-3) and is
 * wiped by the returned stop, by the relay session's end and on pagehide. No key (the host is away, an older host),
 * or a page that is not https: no route set, and the page keeps its plain relay socket.
 */
export async function startRelayRoutes(): Promise<() => void> {
  const mode = current;
  const none = () => {};
  if (!mode?.socketProtocols) return none;
  const root = relayApiRoot(mode.shareId);
  let sessionName = '';
  let key: Uint8Array | null = null;
  try {
    const res = await fetch(`${root}/route`, { method: 'GET', headers: await mode.headers(), credentials: 'omit', cache: 'no-store' });
    if (res.status === 401) relayEnded();
    if (!res.ok) return none;
    const got = (await res.json()) as { share_id?: unknown; session_name?: unknown; route_key?: unknown };
    if (got.share_id !== mode.shareId || typeof got.session_name !== 'string' || !got.session_name || typeof got.route_key !== 'string') return none;
    sessionName = got.session_name;
    key = unb64url(got.route_key);
  } catch {
    return none;
  }
  if (!key || current !== mode) return none;
  const chooser = new RouteChooser({
    sessionName,
    routeKey: key,
    routes: [{ kind: 'relay', base: '' }],
    probe: async (_route, nonce, signal) => {
      const res = await fetch(`${root}/probe?n=${nonce}`, { method: 'GET', headers: await mode.headers(), credentials: 'omit', cache: 'no-store', signal });
      if (res.status === 401) relayEnded();
      if (!res.ok) return null;
      const body = (await res.json()) as { tag?: unknown };
      return typeof body.tag === 'string' && body.tag !== '' ? body.tag : null;
    },
  });
  try {
    setRouteSet({ chooser, doors: { relay: { wsUrl: relaySocketUrl(mode.shareId), protocols: mode.socketProtocols } } });
  } catch {
    chooser.forget();
    return none;
  }
  const unwatch = chooser.watch(window, document);
  const stop = () => {
    unwatch();
    window.removeEventListener('pagehide', stop);
    chooser.forget();
    if (getRouteSet()?.chooser === chooser) clearRouteSet();
    if (stopRoutes === stop) stopRoutes = null;
  };
  window.addEventListener('pagehide', stop);
  stopRoutes = stop;
  return stop;
}
