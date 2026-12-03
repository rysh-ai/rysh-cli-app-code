import { sendCommand } from '../utils/commands';
import { useStore } from '../store';
import type { TaskDoc } from './model';

// TB: the board's request/reply over the daemon's command channel, the board_get/board_result shape
// (asked of cli-core 11-13; rysh-cli cli-core-tb-task-board):
//
//   → {type:"command", data:{action:"task_command", params:{request_id, verb, id?, title?, body?, to?, note?, filter?}}}
//   ← {type:"task_reply", data:{request_id, tasks?, task?, error?, noop?}}
//
// A reply is matched by request_id alone. An error is the daemon's own sentence ("already claimed by
// pane:…", "offered to …") and is shown as it came; noop means the caller already held the task.

export const TASK_COMMAND_ACTION = 'task_command';
const TIMEOUT_MS = 30000;

export type TaskVerb =
  | 'list' | 'show' | 'add' | 'claim' | 'release' | 'handoff' | 'withdraw' | 'done'
  // SC-E2 workspace verbs: the daemon runs them only for the desktop app's private door.
  | 'new' | 'start' | 'archive' | 'restore';
const VERBS: ReadonlySet<string> = new Set([
  'list', 'show', 'add', 'claim', 'release', 'handoff', 'withdraw', 'done', 'new', 'start', 'archive', 'restore',
]);

export interface TaskReply {
  request_id?: string;
  tasks?: TaskDoc[];
  task?: TaskDoc;
  error?: string;
  /** The caller already held it (a second window of the same owner): nothing changed. */
  noop?: boolean;
  /** A workspace verb's output lines (SC-E2). */
  lines?: string[];
}

interface Pending {
  resolve: (r: TaskReply) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, Pending>();
let seq = 0;

/** Sends one ##task verb and resolves with the daemon's reply (rejects with its error text). */
export function sendTaskCommand(verb: TaskVerb, params: Record<string, string>): Promise<TaskReply> {
  if (!VERBS.has(verb)) return Promise.reject(new Error(`${verb} is not a task board verb.`));
  const ws = useStore.getState().ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Not connected to the rysh daemon.'));
  seq += 1;
  const requestId = `tb-${Date.now().toString(36)}-${seq}`;
  const promise = new Promise<TaskReply>((resolve, reject) => {
    pending.set(requestId, {
      resolve,
      reject,
      timer: setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('The rysh daemon did not answer the task board.'));
      }, TIMEOUT_MS),
    });
  });
  sendCommand(TASK_COMMAND_ACTION, { request_id: requestId, verb, ...params });
  return promise;
}

/** Routes a `task_reply` frame to the request waiting for it. Called from useWebSocket. */
export function resolveTaskReply(data: TaskReply | undefined): void {
  if (!data?.request_id) return;
  const p = pending.get(data.request_id);
  if (!p) return;
  pending.delete(data.request_id);
  clearTimeout(p.timer);
  // A refusal is still an answer: fromDaemon tells it apart from a timeout or a closed socket.
  if (data.error) p.reject(Object.assign(new Error(data.error), { fromDaemon: true }));
  else p.resolve(data);
}
