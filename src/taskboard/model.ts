// TB task board (S2 row TB): the window's mirror of the daemon's task documents (rysh-cli
// internal taskboard, docs/task-board.md). The daemon owns every rule — the atomic claim and the
// claimant-only changes — so this only keeps the newest document per task and decides which buttons
// to offer; a button the daemon would refuse is not drawn, and a refusal is shown in its own words.

export type TaskState = 'open' | 'claimed' | 'offered' | 'done';

export interface TaskEvent {
  at: string;
  by: string;
  op: string;
  to?: string;
}

export interface TaskDoc {
  id: string;
  title: string;
  body: string;
  state: TaskState;
  claimed_by: string;
  offered_to: string;
  /** Who made the offer; only they may withdraw it (rysh-cli cbca4b4e). */
  offered_by?: string;
  created_by: string;
  mentions: string[];
  updated_at: string;
  history: TaskEvent[];
  /** SC-E2: a workspace task's repos (G8); worktree is empty before start and after archive. */
  repos?: TaskRepo[];
  /** Set when the workspace is archived (absent otherwise). */
  archived_at?: string;
  archived_by?: string;
  /** The board column from `##task list --json`; a task_changed frame carries none. */
  status?: string;
}

export interface TaskRepo {
  root: string;
  base?: string;
  branch?: string;
  worktree?: string;
  copied?: string[];
}

/** One task and the store revision it came with (0 = from a list, which carries none). */
export interface Held {
  task: TaskDoc;
  rev: number;
}

export type Board = Record<string, Held>;

export interface TaskChangedFrame {
  task: TaskDoc;
  rev: number;
}

const STATES: readonly TaskState[] = ['open', 'offered', 'claimed', 'done'];
const isTask = (t: unknown): t is TaskDoc =>
  !!t && typeof (t as TaskDoc).id === 'string' && (t as TaskDoc).id !== '' && STATES.includes((t as TaskDoc).state);

/** A task_changed frame: applied unless the board already holds this task at the same or a newer rev. */
export function applyChanged(board: Board, frame: TaskChangedFrame | undefined): Board {
  if (!frame || !isTask(frame.task) || typeof frame.rev !== 'number') return board;
  const held = board[frame.task.id];
  if (held && held.rev >= frame.rev && held.rev > 0) return board;
  return { ...board, [frame.task.id]: { task: frame.task, rev: frame.rev } };
}

/** `##task list --json` (first load, resync after a reconnect): replaces the board. */
export function fromList(_board: Board, tasks: unknown[]): Board {
  const out: Board = {};
  for (const t of tasks) if (isTask(t)) out[t.id] = { task: t, rev: 0 };
  return out;
}

export interface Column {
  state: TaskState;
  label: string;
  tasks: TaskDoc[];
}

const LABELS: Record<TaskState, string> = { open: 'Open', offered: 'Offered', claimed: 'Claimed', done: 'Done' };

/** The board's columns in reading order, newest change first in each. */
export function columns(board: Board): Column[] {
  return STATES.map((state) => ({
    state,
    label: LABELS[state],
    tasks: Object.values(board)
      .map((h) => h.task)
      .filter((t) => t.state === state && !t.repos?.length)
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0)),
  }));
}

export type TaskAction = 'claim' | 'release' | 'handoff' | 'withdraw' | 'done';

/** The verbs `me` (an actor: user:<name> or pane:<id>) may use on this task, per the daemon's rules. */
export function actionsFor(t: TaskDoc, me: string): TaskAction[] {
  if (!me) return [];
  switch (t.state) {
    case 'open':
      return ['claim'];
    case 'offered':
      if (t.offered_to === me) return ['claim'];
      return t.offered_by === me ? ['withdraw'] : [];
    case 'claimed':
      return t.claimed_by === me ? ['release', 'handoff', 'done'] : [];
    default:
      return [];
  }
}
