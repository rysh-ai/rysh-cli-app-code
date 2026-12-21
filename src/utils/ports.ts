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

// previewPortFromHash reads the token-free phone entry #ports?preview=<port> (PREVIEW a, security-lead-rysh-code
// 15452). Only a plain decimal 1-65535 and nothing else in the hash counts; anything else is ignored (null). The
// port only pre-selects a row in the Ports view: the forward still opens on this device's own click.
export function previewPortFromHash(hash: string): number | null {
  const m = /^#ports\?preview=([1-9][0-9]{0,4})$/.exec(hash);
  if (!m) return null;
  const port = Number(m[1]);
  return port <= 65535 ? port : null;
}

export interface PreviewQR {
  url: string;
  png: string;
}

// previewQR asks the daemon for the "open on phone" QR of one pane port (PREVIEW a, 15452): GET
// api/ports/preview-qr?port=N. The reply counts only when url is exactly https://<host[:port]>/#ports?preview=N
// for this port (no path, no other parameter, so no token can ride in it) and png is a PNG data URI; anything
// else is null. A 404 with no reason (an older daemon) is 'no-door'; any other refusal throws its reason. The phone opens its own forward.
export async function previewQR(port: number): Promise<PreviewQR | null | 'no-door'> {
  const resp = await apiFetch(`api/ports/preview-qr?port=${port}`);
  const out = await readJSON(resp);
  // The daemon also answers 404 for a port that left the pane list, with its reason; an older daemon has no body.
  if (resp.status === 404 && !out?.error) return 'no-door';
  if (!resp.ok) throw new Error(out?.error || `request failed (${resp.status})`);
  const url = typeof out?.url === 'string' ? out.url : '';
  const png = typeof out?.png === 'string' ? out.png : '';
  const m = /^https:\/\/[A-Za-z0-9.\-[\]:]+\/#ports\?preview=([1-9][0-9]{0,4})$/.exec(url);
  if (!m || Number(m[1]) !== port) return null;
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(png)) return null;
  return { url, png };
}
