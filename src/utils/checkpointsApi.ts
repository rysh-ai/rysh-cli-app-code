import { apiFetch } from './auth';
import { getServerBase } from './serverBase';

// SC-E4 (rysh-cli channels-sc-e4-revert 093c1297, docs/checkpoints-and-hooks.md "One-click revert"): a pane's
// checkpoints, newest first (n = 1), and a restore to one of them. The restore runs the pane's own ##checkpoint
// command, so it is the same restore as typed in the pane: the files it replaces are saved first as the new #1
// (restore 1 undoes it), and the pane's agent is told what was put back. Restore needs control mode.

export interface Checkpoint {
  n: number;
  seq: number;
  label: string;
  time: string;
  commit: string;
}

export interface RestoreReceipt {
  restored_to: number | string;
  restored_commit: string;
  safety_checkpoint?: number | string;
  files: string[];
  agent_told: boolean;
  agent_note?: string;
}

export class CheckpointError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function readError(resp: Response): Promise<CheckpointError> {
  let msg = `the daemon answered ${resp.status}`;
  try {
    const j = (await resp.json()) as { error?: unknown };
    if (typeof j?.error === 'string' && j.error.trim()) msg = j.error.trim();
  } catch {
    // keep the status line
  }
  return new CheckpointError(resp.status, msg);
}

const panePath = (paneId: string) => `/api/control/panes/${encodeURIComponent(paneId)}/checkpoints`;

export async function controlEnabled(): Promise<boolean> {
  // FL-3: under rysh.ai's /fleet/ the sandbox relay serves only its allow-list; revert stays off there.
  if (getServerBase()) return false;
  try {
    const resp = await apiFetch('/api/control/status');
    if (!resp.ok) return false;
    const j = (await resp.json()) as { control?: unknown };
    return j?.control === true;
  } catch {
    return false;
  }
}

export async function listCheckpoints(paneId: string): Promise<Checkpoint[]> {
  const resp = await apiFetch(panePath(paneId));
  if (!resp.ok) throw await readError(resp);
  const j = (await resp.json()) as unknown;
  if (!Array.isArray(j)) return [];
  return j.filter((c): c is Checkpoint => !!c && Number.isInteger((c as Checkpoint).n) && (c as Checkpoint).n >= 1);
}

export async function restoreCheckpoint(paneId: string, n: number): Promise<RestoreReceipt> {
  if (!Number.isInteger(n) || n < 1) throw new CheckpointError(400, 'checkpoint number must be 1 or more');
  const resp = await apiFetch(`${panePath(paneId)}/${n}/restore`, { method: 'POST' });
  if (!resp.ok) throw await readError(resp);
  const j = (await resp.json()) as RestoreReceipt;
  return { ...j, files: Array.isArray(j?.files) ? j.files.map(String) : [] };
}
