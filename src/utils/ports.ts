import { apiFetch } from './auth';

// Client for the web UI's local ports (design 120 S2, /api/ports). The server
// is the gate: policy browser.port_forward and the ports scope. A forward
// opens only here, on the device that will use it (security-lead ledger
// 1296); its one-time link comes back only in the reply that opened it.

export interface PortRow {
  port: number;
  addr: string;
  pane: string;
  pid: number;
  command: string;
  url: string;
  forwardable: boolean;
}

export interface ForwardRow {
  id: string;
  port: number;
  listen_port: number;
  pane: string;
  device?: string;
  created?: string;
  url?: string;
}

export interface PortsListing {
  ports: PortRow[];
  forwards: ForwardRow[];
  forwardAllowed: boolean;
}

async function readJSON(resp: Response): Promise<any> {
  try {
    return await resp.json();
  } catch {
    return {};
  }
}

async function post(path: string, body: unknown): Promise<any> {
  const resp = await apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const out = await readJSON(resp);
  if (!resp.ok) throw new Error(out?.error || `request failed (${resp.status})`);
  return out;
}

export async function listPorts(): Promise<PortsListing> {
  const resp = await apiFetch('api/ports');
  const out = await readJSON(resp);
  if (!resp.ok) throw new Error(out?.error || `request failed (${resp.status})`);
  return {
    ports: Array.isArray(out?.ports) ? out.ports : [],
    forwards: Array.isArray(out?.forwards) ? out.forwards : [],
    forwardAllowed: out?.forward_allowed === true,
  };
}

export async function openForward(port: number): Promise<ForwardRow> {
  const out = await post('api/ports/forward', { port });
  return out?.forward || {};
}

export function closeForward(id: string): Promise<any> {
  return post('api/ports/close', { id });
}

// forwardLink returns the one-time link only when it is an http(s) URL, so a
// reply can never put another scheme into an href.
export function forwardLink(f: ForwardRow): string {
  const u = f.url || '';
  return /^https?:\/\//i.test(u) ? u : '';
}
