import { apiFetch } from './auth';

// Client for the rysh web server's skills catalog (/api/packages, SKL). The
// server enforces everything that matters — control mode for install and
// uninstall, the index checksum, consent read from the verified archive — so
// this client only ever sends {spec, yes} and never a force flag.

export interface PackageRow {
  name: string;
  latest?: string;
  type: string;
  description?: string;
  installed: string; // installed version, '' if not installed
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
  | { kind: 'consent'; consent: string; spec: string }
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
  return Array.isArray(body.packages) ? body.packages : [];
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
    return { kind: 'consent', consent: String(body.consent || ''), spec: String(body.spec || spec) };
  }
  if (!resp.ok) return { kind: 'error', error: body.error || `install failed (HTTP ${resp.status})` };
  return { kind: 'installed', installed: body.installed };
}

export async function uninstallPackage(name: string): Promise<string | null> {
  const { resp, body } = await post('api/packages/uninstall', { name });
  return resp.ok ? null : body.error || `uninstall failed (HTTP ${resp.status})`;
}
