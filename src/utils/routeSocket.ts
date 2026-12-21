import type { Route } from './routeChooser';

// REMOTE-ROUTE (T3-REST gap G7, design 147; founder 11-29: no Tailscale). A page that knows more than one way to
// reach its session (a paired LAN endpoint and the rysh.ai relay) sets a route set before the socket connects. On
// every connect the socket dials the route the chooser proved with the session's route key (lan first, then relay;
// design 119 SS-5), with that route's own door:
//  - each door brings its own credential, asked fresh on every connect, and it only ever goes to that door's
//    socket: the lan credential never reaches the relay and the relay ticket never reaches a LAN address;
//  - a lan socket URL is derived from the proven https origin only (wss://<host>/ws?stream=1), so the lan
//    credential goes to the endpoint that answered the probe and nowhere else;
//  - after a socket closes the next connect probes again, so a dead route is left for the one that works now.
// The panes stay in the store across a switch; the new socket's layout snapshot and content batches re-seed them.
// Nothing sets a route set yet (dark until slice b: the desktop LAN door and the relay socket, 0.2.31).

/** The part of RouteChooser the socket uses. */
export interface RouteSource {
  current: Route | null;
  choose(): Promise<Route | null>;
  /** ROUTE-UP: hears each route a current choose() proves; returns the unsubscribe. */
  subscribe?(fn: (route: Route) => void): () => void;
}

export interface RouteDoors {
  /** lan: the credential for a paired endpoint; the URL comes from the proven route. */
  lan?: { protocols: () => Promise<string[]> };
  /** relay: rysh.ai's socket for this session and a one-time ticket per connect. */
  relay?: { wsUrl: string; protocols: () => Promise<string[]> };
}

export interface RouteSet {
  chooser: RouteSource;
  doors: RouteDoors;
}

export interface RouteDial {
  kind: Route['kind'];
  wsUrl: string;
  protocols: string[];
}

let current: RouteSet | null = null;

export function setRouteSet(set: RouteSet): void {
  if (set.doors.relay && !set.doors.relay.wsUrl.startsWith('wss://')) throw new Error('relay door wsUrl must be wss://');
  current = set;
}

export function getRouteSet(): RouteSet | null {
  return current;
}

export function clearRouteSet(): void {
  current = null;
}

/** The socket URL of a lan route: its https origin as wss, nothing else of the base; null for anything else. */
export function routeWsUrl(route: Route): string | null {
  if (route.kind !== 'lan') return null;
  let u: URL;
  try {
    u = new URL(route.base);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '') return null;
  return `wss://${u.host}/ws?stream=1`;
}

/** The dial for the next connect: the proven route (probed again when `again`), its URL and its own credential. */
export async function pickRoute(set: RouteSet, again: boolean): Promise<RouteDial | null> {
  const route = again || !set.chooser.current ? await set.chooser.choose() : set.chooser.current;
  if (!route) return null;
  if (route.kind === 'lan') {
    const wsUrl = routeWsUrl(route);
    if (!wsUrl || !set.doors.lan) return null;
    return { kind: 'lan', wsUrl, protocols: await set.doors.lan.protocols() };
  }
  if (!set.doors.relay) return null;
  return { kind: 'relay', wsUrl: set.doors.relay.wsUrl, protocols: await set.doors.relay.protocols() };
}
