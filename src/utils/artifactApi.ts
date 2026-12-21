import { apiFetch } from './auth';
import { remoteResponse, remoteRouteId } from './lanRest';
import { isArtifactName } from './artifactDoc';

// E7-ART: the daemon's artifact API (rysh-cli e7-art) and the `artifact_open` socket push.
//   GET /api/panes/:id/artifacts        -> {artifacts:[{name,size,mtime}]}
//   GET /api/panes/:id/artifacts/:name  -> {name,size,html}   (JSON, never text/html)

export interface ArtifactEntry {
  name: string;
  size: number;
  mtime: string;
}
export interface ArtifactDoc {
  name: string;
  size: number;
  html: string;
}

type Bridged = { ok: true; body: unknown } | { ok: false; error: string };

/** Desktop: main reads the daemon (the packaged window is a file:// page). Browser: apiFetch, as before. */
function bridge(): { list: (p: string) => Promise<Bridged>; get: (p: string, n: string) => Promise<Bridged> } | undefined {
  return typeof window !== 'undefined' ? window.electronAPI?.artifacts : undefined;
}

async function bridged<T>(r: Promise<Bridged>): Promise<T> {
  const v = await r;
  if (!v.ok) throw new Error(v.error);
  return v.body as T;
}

async function getJSON<T>(path: string): Promise<T> {
  return readJSON<T>(await apiFetch(path));
}

async function readJSON<T>(res: Response): Promise<T> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error : `HTTP ${res.status}`;
    throw new Error(err);
  }
  return body as T;
}

/** The pane's artifacts; entries whose name fails the pattern are dropped. */
export async function listArtifacts(paneId: string): Promise<ArtifactEntry[]> {
  const b = bridge();
  // DESKTOP-REMOTE c2: a remote session's artifacts come from its daemon through main, never this Mac's.
  const r = remoteRouteId()
    ? await readJSON<{ artifacts?: unknown }>(await remoteResponse('artifacts', { pane: paneId }))
    : b
    ? await bridged<{ artifacts?: unknown }>(b.list(paneId))
    : await getJSON<{ artifacts?: unknown }>(`/api/panes/${encodeURIComponent(paneId)}/artifacts`);
  const list = Array.isArray(r?.artifacts) ? r.artifacts : [];
  return list
    .filter((a): a is ArtifactEntry => !!a && typeof a === 'object' && isArtifactName((a as ArtifactEntry).name))
    .map((a) => ({ name: a.name, size: Number(a.size) || 0, mtime: typeof a.mtime === 'string' ? a.mtime : '' }));
}

/** One artifact. Throws for an invalid name (never fetched), and when the reply's name is not the one asked for (I-5). */
export async function getArtifact(paneId: string, name: string): Promise<ArtifactDoc> {
  if (!isArtifactName(name)) throw new Error('invalid artifact name');
  const b = bridge();
  const r = remoteRouteId()
    ? await readJSON<Partial<ArtifactDoc>>(await remoteResponse('artifact', { pane: paneId, name }))
    : b
    ? await bridged<Partial<ArtifactDoc>>(b.get(paneId, name))
    : await getJSON<Partial<ArtifactDoc>>(`/api/panes/${encodeURIComponent(paneId)}/artifacts/${name}`);
  if (!r || r.name !== name) throw new Error('the reply is for a different artifact name');
  if (typeof r.html !== 'string') throw new Error('the reply has no html');
  return { name: r.name, size: Number(r.size) || 0, html: r.html };
}

type OpenListener = (paneId: string, name: string) => void;
const listeners = new Set<OpenListener>();

/** Subscribe to valid `artifact_open` pushes. */
export function onArtifactOpen(l: OpenListener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/**
 * Handle a socket message; true when it is an `artifact_open` (claimed even when ignored). A push whose
 * pane id or name is not valid is dropped here and never reaches a panel.
 */
export function handleArtifactMessage(msg: { type: string; data?: Record<string, unknown> }): boolean {
  if (msg.type !== 'artifact_open') return false;
  const paneId = msg.data?.pane_id;
  const name = msg.data?.name;
  if (typeof paneId !== 'string' || !paneId || !isArtifactName(name)) return true;
  for (const l of listeners) l(paneId, name);
  return true;
}
