import { useCallback, useEffect, useState } from 'react';
import { sendTaskCommand, type TaskVerb } from './client';
import { onTaskChanged } from './events';
import { actionsFor, applyChanged, columns, fromList, type Board, type TaskAction, type TaskDoc } from './model';
import { repoLine, workspaceActionsFor, workspaceColumns, type WorkspaceAction } from './workspace';
import { useIsMobileUI } from '../mobileUIContext';

// TB task board view (S2 row TB): Open / Offered / Claimed / Done for this session. Loads with
// `##task list`, then follows task_changed frames; every button sends the same ##task verb the
// terminal does, and the daemon decides (an atomic claim: of two clicks, one wins and the other sees
// "already claimed by …").

const BUTTON: Record<TaskAction, string> = {
  claim: 'Claim', release: 'Release', handoff: 'Hand off', withdraw: 'Withdraw', done: 'Done',
};

/** The window acts as the session owner (cli-core 11-13): 'mine' = held by or offered to user:owner. */
export const WINDOW_ACTOR = 'user:owner';

interface Props {
  /** This window's actor; empty = read-only. */
  me?: string;
  /** Workspace buttons this door may send; absent = all. C5-REMOTE: the phone gets new + archive only (cli-core
   *  11-22: start, restore and PR merge stay on the desktop app's owner door). */
  workspaceActions?: readonly WorkspaceAction[];
}

export function TaskBoard({ me = WINDOW_ACTOR, workspaceActions }: Props) {
  const phone = useIsMobileUI();
  const [board, setBoard] = useState<Board>({});
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [draft, setDraft] = useState('');
  const [wsDraft, setWsDraft] = useState('');
  const [lines, setLines] = useState<string[]>([]);

  const run = useCallback(async (verb: TaskVerb, params: Record<string, string>) => {
    setError('');
    setNote('');
    setLines([]);
    try {
      const r = await sendTaskCommand(verb, params);
      if (r.lines?.length) setLines(r.lines);
      if (r.noop) setNote('This task is already yours.');
      if (r.task) setBoard((b) => applyChanged(b, { task: r.task!, rev: 0 }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    let live = true;
    sendTaskCommand('list', {})
      .then((r) => live && setBoard((b) => fromList(b, r.tasks ?? [])))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    const off = onTaskChanged((f) => setBoard((b) => applyChanged(b, f)));
    return () => {
      live = false;
      off();
    };
  }, []);

  const add = () => {
    const title = draft.trim();
    if (!title) return;
    setDraft('');
    void run('add', { title });
  };

  const newWorkspace = () => {
    const title = wsDraft.trim();
    if (!title) return;
    setWsDraft('');
    void run('new', { title });
  };
  const wsCols = workspaceColumns(board);

  return (
    <div className="flex h-full flex-col gap-3 p-3 text-sm">
      <div className="flex gap-2">
        <input
          aria-label="New workspace"
          value={wsDraft}
          onChange={(e) => setWsDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && newWorkspace()}
          placeholder="New workspace: a worktree, its pane and setup"
          className="flex-1 rounded border border-gray-700 bg-gray-900 px-2 py-1"
        />
        <button type="button" onClick={newWorkspace} className="rounded bg-blue-600 px-3 py-1 text-white">New workspace</button>
      </div>
      <div className="flex gap-2">
        <input
          aria-label="New task"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          placeholder="New task, @name to mention"
          className="flex-1 rounded border border-gray-700 bg-gray-900 px-2 py-1"
        />
        <button type="button" onClick={add} className="rounded bg-blue-600 px-3 py-1 text-white">Add</button>
      </div>
      {error && <p role="alert" className="text-red-400">{error}</p>}
      {note && <p role="status" className="text-gray-300">{note}</p>}
      {lines.length > 0 && (
        <pre aria-label="Last workspace command" className="whitespace-pre-wrap rounded bg-gray-950 p-2 text-xs text-gray-300">{lines.join('\n')}</pre>
      )}
      {wsCols.some((c) => c.tasks.length > 0) && (
        <div className={phone ? 'flex flex-col gap-3' : 'grid grid-cols-5 gap-3'}>
          {wsCols.map((col) => (
            <section key={col.status} aria-label={col.label} className="flex flex-col gap-2">
              <h3 className="font-semibold text-gray-300">{col.label} <span className="text-gray-500">{col.tasks.length}</span></h3>
              {col.tasks.map((t) => (
                <WorkspaceCard
                  key={t.id}
                  task={t}
                  actions={workspaceActionsFor(t, me).filter((a) => !workspaceActions || workspaceActions.includes(a))}
                  run={run}
                />
              ))}
            </section>
          ))}
        </div>
      )}
      <div className={phone ? 'flex flex-1 flex-col gap-3 overflow-auto' : 'grid flex-1 grid-cols-2 gap-3 overflow-auto'}>
        {columns(board).map((col) => (
          <section key={col.state} aria-label={col.label} className="flex flex-col gap-2">
            <h3 className="font-semibold text-gray-300">{col.label} <span className="text-gray-500">{col.tasks.length}</span></h3>
            {col.tasks.map((t) => (
              <TaskCard key={t.id} task={t} actions={actionsFor(t, me)} run={run} />
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

function TaskCard({ task, actions, run }: { task: TaskDoc; actions: TaskAction[]; run: (v: TaskVerb, p: Record<string, string>) => Promise<void> }) {
  const [handing, setHanding] = useState(false);
  const [to, setTo] = useState('');
  const who = task.state === 'offered' ? (task.offered_to ? `offered to ${task.offered_to}` : '') : task.claimed_by;
  return (
    <article className="rounded border border-gray-700 bg-gray-900 p-2">
      <div className="text-gray-100">{task.title}</div>
      {who && <div className="text-xs text-gray-400">{who}</div>}
      <div className="mt-2 flex flex-wrap gap-1">
        {actions.map((a) => (
          <button
            key={a}
            type="button"
            className="rounded border border-gray-600 px-2 py-0.5 text-xs"
            onClick={() => (a === 'handoff' ? setHanding((h) => !h) : void run(a, { id: task.id }))}
          >
            {BUTTON[a]}
          </button>
        ))}
      </div>
      {handing && (
        <div className="mt-2 flex gap-1">
          <input
            aria-label="Hand off to"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="@name or pane:<id>"
            className="flex-1 rounded border border-gray-700 bg-gray-950 px-1 text-xs"
          />
          <button
            type="button"
            className="rounded bg-blue-600 px-2 text-xs text-white"
            onClick={() => {
              if (!to.trim()) return;
              setHanding(false);
              void run('handoff', { id: task.id, to: to.trim() });
            }}
          >
            Send
          </button>
        </div>
      )}
    </article>
  );
}

const WS_BUTTON: Record<WorkspaceAction, string> = { start: 'Start', archive: 'Archive', restore: 'Restore' };

function WorkspaceCard({ task, actions, run }: { task: TaskDoc; actions: WorkspaceAction[]; run: (v: TaskVerb, p: Record<string, string>) => Promise<void> }) {
  return (
    <article className="rounded border border-gray-700 bg-gray-900 p-2">
      <div className="text-gray-100">{task.title}</div>
      {(task.repos ?? []).map((r) => (
        <div key={r.root} className="text-xs text-gray-400">{repoLine(r)}</div>
      ))}
      {task.claimed_by && <div className="text-xs text-gray-500">{task.claimed_by}</div>}
      <div className="mt-2 flex flex-wrap gap-1">
        {actions.map((a) => (
          <button key={a} type="button" className="rounded border border-gray-600 px-2 py-0.5 text-xs" onClick={() => void run(a, { id: task.id })}>
            {WS_BUTTON[a]}
          </button>
        ))}
      </div>
    </article>
  );
}
