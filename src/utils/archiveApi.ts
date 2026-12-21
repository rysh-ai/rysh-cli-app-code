import { apiFetch } from './auth';
import { remoteResponse, remoteRouteId } from './lanRest';

// ARCH (rysh-cli company-infra-arch 938f398b): archive / unarchive a pane (an agent chat). An archived pane is
// hidden from the pane list and the TUI, keeps running with its meta, and unarchive shows it again.
//   GET  /api/control/archived                -> {panes:[{id,name,tab,program,archived_at}]} (read, any mode)
//   POST /api/control/panes/:pane/archive     -> {id,archived,archived_at} (control mode only, else 403)
//   POST /api/control/panes/:pane/unarchive   -> the same; a refusal is 409 {error}

export interface ArchivedPane {
  id: string;
  name: string;
  tab: string;
  program: string;
  archived_at: string;
}

export class ArchiveError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function fail(resp: Response): Promise<ArchiveError> {
  let msg = resp.status === 403 ? 'Archiving needs control mode on this session.' : `the daemon answered ${resp.status}`;
  try {
    const j = (await resp.json()) as { error?: unknown };
    if (resp.status !== 403 && typeof j?.error === 'string' && j.error.trim()) msg = j.error.trim().slice(0, 300);
  } catch {
    // keep the status line
  }
  return new ArchiveError(resp.status, msg);
}

export async function listArchived(): Promise<ArchivedPane[]> {
  const resp = remoteRouteId() ? await remoteResponse('archived', {}) : await apiFetch('/api/control/archived');
  if (!resp.ok) throw await fail(resp);
  const j = (await resp.json()) as { panes?: unknown };
  return Array.isArray(j?.panes)
    ? j.panes.filter((p): p is ArchivedPane => !!p && typeof (p as ArchivedPane).id === 'string' && (p as ArchivedPane).id !== '')
    : [];
}

async function post(paneId: string, verb: 'archive' | 'unarchive'): Promise<void> {
  // DESKTOP-REMOTE c2: on a remote session through main, once (C2-5: never retried).
  const resp = remoteRouteId()
    ? await remoteResponse(verb, { pane: paneId })
    : await apiFetch(`/api/control/panes/${encodeURIComponent(paneId)}/${verb}`, { method: 'POST' });
  if (!resp.ok) throw await fail(resp);
}

export const archivePane = (paneId: string) => post(paneId, 'archive');
export const unarchivePane = (paneId: string) => post(paneId, 'unarchive');
