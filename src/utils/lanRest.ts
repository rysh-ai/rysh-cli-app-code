import { useStore } from '../store';
import { lanSay } from './lanLink';

// DESKTOP-REMOTE c2 (design 147 slice c2; security-lead-rysh-code 17030, T2 3486): on a remote session the
// renderer reads the remote daemon through main by route id and an operation (electronAPI.lan.fetch); main builds
// the request (electron/lanFetch.ts). Everything else that would reach this Mac's daemon is closed while a remote
// route is open (DR-5, root out/desktop-remote/c2-dr5-list.md).

export const REMOTE_NOT_AVAILABLE = 'not available on a remote session';

export type RemoteOp = 'archived' | 'archive' | 'unarchive' | 'artifacts' | 'artifact' | 'usage';

/** The open remote route's id on the desktop app, or null (the local session, or the browser build). */
export function remoteRouteId(): string | null {
  if (typeof window === 'undefined' || !window.electronAPI?.lan) return null;
  return useStore.getState().remoteRoute?.id ?? null;
}

/** True while a remote session is open: local-daemon reaches stay closed. */
export function remoteFetchBlocked(): boolean {
  return remoteRouteId() !== null;
}

/** One remote REST operation: status + the parsed JSON (data only, DR-3). Throws the readable lan code on failure. */
export async function remoteOp(op: RemoteOp, args: Record<string, unknown>): Promise<{ status: number; json: unknown }> {
  const id = remoteRouteId();
  const lan = typeof window !== 'undefined' ? window.electronAPI?.lan : undefined;
  if (!id || !lan) throw new Error(REMOTE_NOT_AVAILABLE);
  const r = (await lan.fetch(id, op, args)) as { ok: boolean; code?: unknown; status?: unknown; json?: unknown };
  if (!r || r.ok !== true) throw new Error(lanSay(typeof r?.code === 'string' ? r.code : 'failed'));
  const status = typeof r.status === 'number' ? r.status : 0;
  return { status, json: r.json ?? null };
}

/** remoteOp as a Response, so the callers' status and JSON handling is the same for both paths. */
export async function remoteResponse(op: RemoteOp, args: Record<string, unknown>): Promise<Response> {
  const { status, json } = await remoteOp(op, args);
  const s = status >= 200 && status <= 599 ? status : 502;
  const empty = s === 204 || s === 205 || s === 304;
  return new Response(empty ? null : JSON.stringify(json), { status: s, headers: { 'content-type': 'application/json' } });
}

/** What apiFetch answers on a remote session for a path that has no remote operation. */
export function remoteNotAvailable(): Response {
  return new Response(JSON.stringify({ error: REMOTE_NOT_AVAILABLE }), { status: 501, headers: { 'content-type': 'application/json' } });
}
