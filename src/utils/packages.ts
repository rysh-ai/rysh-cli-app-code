import { apiFetch } from './auth';

// Client for the rysh web server's skills catalog (/api/packages, SKL). The
// server enforces everything that matters — control mode for install and
// uninstall, the index checksum, consent read from the verified archive — so
// this client only ever sends {spec, yes} and never a force flag.

// SKILL-STORE: the server's verdict on the INSTALLED bytes (design 126; rysh-cli skill-store note). The index never
// carries trust, so a row that is not installed is 'unchecked'.
export type Trust = 'signed' | 'unsigned' | 'unchecked';

export interface PackageRow {
  name: string;
  latest?: string;
  type: string;
  description?: string;
  installed: string; // installed version, '' if not installed
  trust: Trust;
  signer?: string; // key id, only with trust 'signed'
}

const SIGNER = /^[A-Za-z0-9._:-]{1,64}$/;

/** Keep only a verdict in the agreed shape; anything else (an older daemon, an unknown word, signed without a key
 * id) claims nothing and reads as 'unchecked', never as signed. */
/** The verdict in the agreed shape, else 'unchecked' (never a verdict the server did not give). */
function verdictOf(r: any): { trust: Trust; signer?: string } {
  const signer = typeof r?.signer === 'string' && SIGNER.test(r.signer) ? r.signer : undefined;
  const trust: Trust = r?.trust === 'signed' && signer ? 'signed' : r?.trust === 'unsigned' ? 'unsigned' : 'unchecked';
  return { trust, signer: trust === 'signed' ? signer : undefined };
}

function withTrust(r: any): PackageRow {
  return { ...r, ...verdictOf(r) };
}

export interface Installed {
  name: string;
  version: string;
  type: string;
  path?: string;
  next?: string;
  warnings?: string[];
}

export type InstallOutcome =
  | { kind: 'installed'; installed: Installed }
  | { kind: 'consent'; consent: string; spec: string; trust: Trust; signer?: string }
  | { kind: 'error'; error: string };

async function readJSON(resp: Response): Promise<any> {
  try {
    return await resp.json();
  } catch {
    return {};
  }
}

export async function searchPackages(query: string): Promise<PackageRow[]> {
  const q = query.trim();
  const resp = await apiFetch(q ? `api/packages?q=${encodeURIComponent(q)}` : 'api/packages');
  const body = await readJSON(resp);
  if (!resp.ok) throw new Error(body.error || `catalog unavailable (HTTP ${resp.status})`);
  return Array.isArray(body.packages) ? body.packages.map(withTrust) : [];
}

async function post(path: string, payload: Record<string, unknown>): Promise<{ resp: Response; body: any }> {
  const resp = await apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { resp, body: await readJSON(resp) };
}

/** Install a package. Without yes, a sensitive package comes back as 'consent'. */
export async function installPackage(spec: string, yes = false): Promise<InstallOutcome> {
  const { resp, body } = await post('api/packages/install', yes ? { spec, yes: true } : { spec });
  if (resp.status === 409 && body.needs_consent) {
    // The server names the exact name@version its consent text was read from;
    // the yes-install is pinned to it, so consent for one release never
    // installs another published in between.
    // trust/signer: the verdict on the archive being consented to (C-1), same fail-closed shape as rows.
    return { kind: 'consent', consent: String(body.consent || ''), spec: String(body.spec || spec), ...verdictOf(body) };
  }
  if (!resp.ok) return { kind: 'error', error: body.error || `install failed (HTTP ${resp.status})` };
  return { kind: 'installed', installed: body.installed };
}

export async function uninstallPackage(name: string): Promise<string | null> {
  const { resp, body } = await post('api/packages/uninstall', { name });
  return resp.ok ? null : body.error || `uninstall failed (HTTP ${resp.status})`;
}
