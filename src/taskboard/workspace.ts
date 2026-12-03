import type { Board, TaskDoc } from './model';

// SC-E2 (out/surpass-e2-design.md decisions 1, 5, 6): a task with repos is a workspace (rysh-cli docs/task-board.md
// "A task as a workspace"). The daemon decides every rule; this picks the column and the buttons it would accept.

export type WorkspaceStatus = 'backlog' | 'in_progress' | 'in_review' | 'done' | 'archived';
export type WorkspaceAction = 'start' | 'archive' | 'restore';

export const isWorkspace = (t: TaskDoc): boolean => (t.repos?.length ?? 0) > 0;

/** The column: from the document, with the list's in_review kept only while the task is still claimed. */
export function statusOf(t: TaskDoc): WorkspaceStatus {
  if (t.archived_at) return 'archived';
  if (t.state === 'done') return 'done';
  if (t.state === 'claimed') return t.status === 'in_review' ? 'in_review' : 'in_progress';
  return 'backlog';
}

const ORDER: { status: WorkspaceStatus; label: string }[] = [
  { status: 'backlog', label: 'Backlog' },
  { status: 'in_progress', label: 'In progress' },
  { status: 'in_review', label: 'In review' },
  { status: 'done', label: 'Done' },
  { status: 'archived', label: 'Archived' },
];

export interface WorkspaceColumn {
  status: WorkspaceStatus;
  label: string;
  tasks: TaskDoc[];
}

export function workspaceColumns(board: Board): WorkspaceColumn[] {
  const ws = Object.values(board)
    .map((h) => h.task)
    .filter(isWorkspace)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
  return ORDER.map((c) => ({ ...c, tasks: ws.filter((t) => statusOf(t) === c.status) }));
}

const started = (t: TaskDoc) => (t.repos ?? []).some((r) => !!r.worktree);

/** The holder starts, archives and restores; once a task is done anyone may archive or restore it. */
export function workspaceActionsFor(t: TaskDoc, me: string): WorkspaceAction[] {
  if (!me || !isWorkspace(t)) return [];
  const mayAct = (t.state === 'claimed' && t.claimed_by === me) || t.state === 'done';
  if (!mayAct) return [];
  if (t.archived_at) return ['restore'];
  if (started(t)) return ['archive'];
  return t.state === 'claimed' ? ['start'] : [];
}

/** "app · task/t-1" per repo: the repo's folder and its branch. */
export function repoLine(r: NonNullable<TaskDoc['repos']>[number]): string {
  const name = r.root.split(/[\\/]/).filter(Boolean).pop() ?? r.root;
  return r.branch ? `${name} · ${r.branch}` : name;
}
