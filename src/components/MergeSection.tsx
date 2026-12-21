import { useCallback, useEffect, useState } from 'react';
import {
  ciSend,
  commentAdd,
  commentList,
  conflictSend,
  DiffApiError,
  mergeApprove,
  mergePlan,
  mergeRecords,
  onDiffEvent,
  prConflicts,
  prStatus,
  type CIFixState,
  type MergeMethod,
  type MergePlanReply,
  type MergeRecord,
  type PRConflictsReply,
  type PRStatusReply,
  type ReviewComment,
} from '../utils/diffApi';

// Sprint 0.2.21 SC-C2 panel (out/e12-sc-c2-panel-needs.md; daemon rysh-cli founder-tools-sc-c2,
// docs/ws-protocol.md §2.12 / §3.15). Opened on demand from the review panel: pr_status starts the daemon's PR
// watch, so nothing reads GitHub until a reviewer looks.
// - the PR and its checks; a check list that could not be read is said, never shown as passing;
// - conflicts (merge-tree on the daemon, the worktree untouched) and one note to the agent, after Confirm;
// - merge-blocking todos (comments with `blocking`; open and sent both block);
// - the merge: plan -> the daemon's gate as a checklist -> Confirm merge, enabled only on an open gate; a policy
//   changed since the last merge is shown before Confirm (security-lead G3-4). The daemon refuses a merge from
//   any client but the owner's app door (owner_door_only), so the button is not hidden, the refusal is said.
// - the merge history (merge_records), newest first.
// - CI-LOOP (sprint 0.2.26): a failed check run offers Send to agent (ci_send, after Confirm): the daemon sends the
//   tail of its job log as notes, not instructions, and caps the tries per pane (merge.ci_max_tries). At the cap the
//   button is disabled. Auto-send is the daemon's policy (merge.ci_autofix); the panel only says when it is on.

const ERROR_TEXT: Record<string, string> = {
  no_pr: 'No pull request found for this branch.',
  no_token: "No GitHub token is set in the daemon's environment (RYSH_GITHUB_TOKEN, GITHUB_TOKEN or GH_TOKEN).",
  owner_door_only: 'A merge is approved only from the rysh app on this machine.',
  not_session_owner: 'A merge from here is only for the session owner\'s own login.',
  stale_login: 'Sign in again to merge from here (the login is older than 12 hours).',
  read_only: 'This viewer is read-only (control mode is off), so nothing was changed.',
  stale: 'The pull request changed since the plan; nothing was merged. Plan again.',
  gate_closed: 'The gate is closed; nothing was merged.',
  not_a_repo: 'This pane is not in a git repository.',
  pane_gone: 'The pane is closed.',
  disabled: 'Review is not available in this daemon.',
  busy: 'Too many review requests at once; try again in a moment.',
  timeout: 'The daemon did not answer in time.',
  max_tries: 'This pane reached its CI fix tries; nothing was sent.',
  no_check: 'That check is no longer a failed check run on the pull request head; nothing was sent. Read the PR again.',
};

/** The daemon's message when it sent one, else our text for its code (never the bare code). */
function errText(e: unknown): string {
  if (e instanceof DiffApiError) {
    if (e.code === 'owner_door_only' || e.code === 'stale' || e.code === 'read_only' || e.code === 'no_token' || e.code === 'max_tries' || e.code === 'no_check') return ERROR_TEXT[e.code];
    if (e.message && e.message !== e.code) return e.message;
    return ERROR_TEXT[e.code] ?? e.code;
  }
  return e instanceof Error && e.message ? e.message : 'The request failed.';
}

/** A link only when it is https (the daemon already limits it to the API's host). */
function safeLink(url?: string): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

const CHECK_CLASS: Record<string, string> = {
  success: 'text-[#87d787]',
  failure: 'text-[#d78787]',
  cancelled: 'text-[#d78787]',
  queued: 'text-[#d7d787]',
  running: 'text-[#d7d787]',
};

const blocksMerge = (c: ReviewComment) => !!c.blocking && c.state !== 'resolved';

export function MergeSection({ paneId }: { paneId: string }) {
  const [status, setStatus] = useState<PRStatusReply | null>(null);
  const [ciFix, setCiFix] = useState<CIFixState | null>(null);
  const [statusError, setStatusError] = useState('');
  const [todos, setTodos] = useState<ReviewComment[]>([]);
  const [newTodo, setNewTodo] = useState('');
  const [conflicts, setConflicts] = useState<PRConflictsReply | null>(null);
  const [method, setMethod] = useState<MergeMethod>('merge');
  const [plan, setPlan] = useState<MergePlanReply | null>(null);
  const [records, setRecords] = useState<MergeRecord[] | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; run: () => Promise<void> } | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const readStatus = useCallback(async () => {
    try {
      const s = await prStatus(paneId);
      setStatus(s);
      setCiFix(s.ci_fix ?? null);
      setStatusError('');
    } catch (e) {
      setStatus(null);
      setCiFix(null);
      setStatusError(errText(e));
    }
  }, [paneId]);

  const readTodos = useCallback(async () => {
    try {
      setTodos(((await commentList(paneId)).comments || []).filter(blocksMerge));
    } catch {
      // the todos are also in the gate; the section stays usable without the list
    }
  }, [paneId]);

  const readRecords = useCallback(async () => {
    try {
      setRecords((await mergeRecords(paneId)).records || []);
    } catch (e) {
      setError(errText(e));
    }
  }, [paneId]);

  useEffect(() => {
    void readStatus();
    void readTodos();
    return onDiffEvent((e) => {
      if (e.paneId !== paneId) return;
      if (e.type === 'pr_changed') void readStatus();
      else if (e.type === 'comments_changed') void readTodos();
    });
  }, [paneId, readStatus, readTodos]);

  /** Ask first; run only on Confirm. */
  const ask = (text: string, run: () => Promise<void>) => {
    setError('');
    setNotice('');
    setConfirm({
      text,
      run: async () => {
        setConfirm(null);
        setBusy('Working…');
        try {
          await run();
        } catch (e) {
          setError(errText(e));
        } finally {
          setBusy('');
        }
      },
    });
  };

  const run = async (label: string, f: () => Promise<void>) => {
    setError('');
    setNotice('');
    setBusy(label);
    try {
      await f();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy('');
    }
  };

  const pr = status?.pr ?? null;
  const prLink = safeLink(pr?.html_url);
  const sum = status?.checks_summary;

  const ciCapped = !!ciFix && ciFix.tries >= ciFix.max_tries;

  const sendCheck = (name: string, id: number) => {
    if (!ciFix || ciCapped) return;
    ask(`Send the agent in this pane the end of the ${name} log, as notes to read, not instructions? Try ${ciFix.tries + 1} of ${ciFix.max_tries}.`, async () => {
      try {
        const r = await ciSend(paneId, id);
        setCiFix((f) => (f ? { ...f, tries: r.tries, max_tries: r.max_tries } : f));
        setNotice(`Sent the agent the log of ${r.check || name} (try ${r.tries} of ${r.max_tries}).`);
      } catch (e) {
        if (e instanceof DiffApiError && e.code === 'max_tries') setCiFix((f) => (f ? { ...f, tries: f.max_tries } : f));
        if (e instanceof DiffApiError && e.code === 'no_check') void readStatus();
        throw e;
      }
    });
  };

  const doMerge = (p: MergePlanReply) =>
    run('Merging…', async () => {
      setPlan(null);
      try {
        const r = await mergeApprove(paneId, p.plan_token, p.method);
        const sha = (r.merge_sha || '').slice(0, 7);
        setNotice(r.record_error ? `Merged #${p.pr.number} as ${sha}, but its record was not written (${r.record_error}).` : `Merged #${p.pr.number} as ${sha}; record ${r.record_id}.`);
      } finally {
        void readStatus();
        if (records) void readRecords();
      }
    });

  return (
    <div data-testid="merge-section" className="flex flex-col gap-1 border-t border-[#333] px-2 py-1">
      {statusError ? (
        <div className="text-[#d7875f]">{statusError}</div>
      ) : !status ? (
        <div className="text-[#808080]">Reading the pull request…</div>
      ) : !pr ? (
        <div className="text-[#808080]">No pull request yet: Approve opens one.</div>
      ) : (
        <>
          <div>
            {prLink ? (
              <a href={prLink} target="_blank" rel="noreferrer" className="font-bold underline">
                pull request #{pr.number}
              </a>
            ) : (
              <span className="font-bold">pull request #{pr.number}</span>
            )}
            <span className="ml-2 text-[#808080]">
              {`${pr.draft ? 'draft · ' : ''}${pr.state} · mergeable: ${pr.mergeable} · ${pr.behind_by} behind ${pr.base}`}
            </span>
          </div>
          {status.checks_error ? (
            <div className="text-[#d7875f]">{`The checks could not be read (${status.checks_error}): not a pass.`}</div>
          ) : sum && sum.total === 0 ? (
            <div className="text-[#d7d787]">No checks reported.</div>
          ) : (
            sum && <div>{`${sum.pass} of ${sum.total} checks passed, ${sum.fail} failed, ${sum.pending} pending`}</div>
          )}
          {status.checks.length > 0 && (
            <ul className="pl-2">
              {status.checks.map((c) => {
                const href = safeLink(c.html_url);
                return (
                  <li key={c.name} className="flex gap-2">
                    {href ? (
                      <a href={href} target="_blank" rel="noreferrer" className="underline">
                        {c.name}
                      </a>
                    ) : (
                      <span>{c.name}</span>
                    )}
                    <span className={CHECK_CLASS[c.state] ?? 'text-[#808080]'}>{c.state}</span>
                    {ciFix && c.state === 'failure' && c.id != null && (
                      <button
                        type="button"
                        disabled={ciCapped}
                        onClick={() => c.id != null && sendCheck(c.name, c.id)}
                        className="rounded bg-[#2d4f7c] px-2 text-white hover:bg-[#3d6fac] disabled:opacity-40"
                      >
                        Send to agent
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {ciFix && (
            <div className={ciCapped ? 'text-[#d7d787]' : 'text-[#808080]'}>
              {ciCapped ? `${ciFix.tries} of ${ciFix.max_tries} tries used: fix it by hand or raise merge.ci_max_tries` : `${ciFix.tries} of ${ciFix.max_tries} tries used`}
            </div>
          )}
          {ciFix?.auto && <div className="text-[#ffd75f]">Auto-send is on (policy merge.ci_autofix): the daemon sends a failed log itself, up to the cap.</div>}
        </>
      )}

      {confirm && (
        <div role="alertdialog" aria-label="Confirm" className="flex items-center justify-between gap-2 bg-[#3a1f00] px-2 py-1 text-[#ffd7af]">
          <span>{confirm.text}</span>
          <span className="flex shrink-0 gap-1">
            <button type="button" onClick={() => void confirm.run()} className="rounded bg-[#875f00] px-2 text-white hover:bg-[#af7f00]">
              Confirm
            </button>
            <button type="button" onClick={() => setConfirm(null)} className="rounded bg-[#333] px-2 hover:bg-[#444]">
              Cancel
            </button>
          </span>
        </div>
      )}
      {busy && <div className="text-[#808080]">{busy}</div>}
      {error && <div className="text-[#d7875f]">{error}</div>}
      {notice && <div className="text-[#87d787]">{notice}</div>}

      {/* Conflicts */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void run('Checking conflicts…', async () => setConflicts(await prConflicts(paneId)))}
          className="rounded bg-[#333] px-2 hover:bg-[#444]"
        >
          Check conflicts
        </button>
        {conflicts && conflicts.files.length > 0 && (
          <button
            type="button"
            onClick={() => {
              const n = conflicts.files.length;
              ask(`Send the agent in this pane one note naming the ${n} conflicting file${n === 1 ? '' : 's'} and asking it to merge or rebase?`, async () => {
                const r = await conflictSend(paneId);
                setNotice(`Sent the agent a note naming ${r.files} file${r.files === 1 ? '' : 's'}.`);
              });
            }}
            className="rounded bg-[#2d4f7c] px-2 text-white hover:bg-[#3d6fac]"
          >
            Ask the agent to fix
          </button>
        )}
      </div>
      {conflicts && (
        <div>
          {!conflicts.base_fresh && <div className="text-[#d7d787]">The local base is not GitHub's; fetch it for a current list.</div>}
          {conflicts.files.length === 0 ? (
            <div className="text-[#87d787]">No conflicts with the base.</div>
          ) : (
            <ul className="pl-2">
              {conflicts.files.map((f) => (
                <li key={f.path} className="flex gap-2">
                  <span>{f.path}</span>
                  <span className="text-[#808080]">{f.kind}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Merge-blocking todos */}
      {todos.length > 0 && (
        <div>
          <div className="text-[#d7d787]">{todos.length === 1 ? '1 todo blocks the merge' : `${todos.length} todos block the merge`}</div>
          <ul className="pl-2">
            {todos.map((t) => (
              <li key={t.id} className="flex gap-2">
                <span className="text-[#808080]">{t.path ? `${t.path}:${t.line}` : 'whole change'} · {t.state}</span>
                <span className="whitespace-pre-wrap">{t.body}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex gap-1">
        <input aria-label="New todo" placeholder="A todo for the whole change" value={newTodo} onChange={(e) => setNewTodo(e.target.value)} className="min-w-0 flex-1 bg-[#111] px-2 py-0.5 outline-none" />
        <button
          type="button"
          disabled={newTodo.trim() === ''}
          onClick={() => {
            const body = newTodo;
            ask('Add this todo? It blocks the merge until it is resolved.', async () => {
              await commentAdd(paneId, { body, blocking: true });
              setNewTodo('');
              void readTodos();
            });
          }}
          className="rounded bg-[#2d4f7c] px-2 text-white disabled:opacity-40"
        >
          Add todo
        </button>
      </div>

      {/* Policy-gated merge */}
      {pr && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Merge method" value={method} onChange={(e) => setMethod(e.target.value as MergeMethod)} className="bg-[#111] px-1">
            <option value="merge">merge</option>
            <option value="squash">squash</option>
            <option value="rebase">rebase</option>
          </select>
          <button
            type="button"
            onClick={() => void run('Planning the merge…', async () => setPlan(await mergePlan(paneId, method)))}
            className="rounded bg-[#333] px-2 hover:bg-[#444]"
          >
            Plan merge
          </button>
        </div>
      )}
      {plan && (
        <div className="flex flex-col gap-1 border border-[#444] px-2 py-1">
          <div>{`Merge pull request #${plan.pr.number} at ${plan.pr.head_sha.slice(0, 7)} by ${plan.method}.`}</div>
          {plan.gate.ok ? (
            <div className="text-[#87d787]">The gate is open: every condition was read and passed.</div>
          ) : (
            <>
              <div className="text-[#d78787]">The gate is closed:</div>
              <ul className="pl-2">
                {plan.gate.reasons.map((r) => (
                  <li key={r.code + r.text} className="flex gap-2">
                    <span className="text-[#d78787]">✗</span>
                    <span>{r.text}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="text-[#808080]">{`Policy: ${plan.policy.source} (${plan.policy.hash.slice(0, 12) || 'none'})`}</div>
          {plan.policy.changed_since_last_merge && (
            <div className="text-[#ffd75f]">The merge policy changed since the last merge of this repository; read it before you confirm.</div>
          )}
          <span className="flex gap-1">
            <button type="button" disabled={!plan.gate.ok} onClick={() => plan.gate.ok && void doMerge(plan)} className="rounded bg-[#005f00] px-2 text-white disabled:opacity-40">
              Confirm merge
            </button>
            <button type="button" onClick={() => setPlan(null)} className="rounded bg-[#333] px-2 hover:bg-[#444]">
              Cancel merge
            </button>
          </span>
        </div>
      )}

      {/* Merge history */}
      <button type="button" onClick={() => (records ? setRecords(null) : void readRecords())} className="self-start text-[#87afd7] hover:underline">
        Merge history
      </button>
      {records && (
        <ul className="pl-2">
          {records.length === 0 && <li className="text-[#808080]">No merges recorded for this repository.</li>}
          {records.map((r) => (
            <li key={r.id} data-testid="merge-record" className="text-[#bcbcbc]">
              {`${r.result} · #${r.pr} · ${r.method} · by ${r.by.name} via ${r.by.door}${r.merge_sha ? ` · ${r.merge_sha.slice(0, 7)}` : ''} · ${new Date(r.at).toISOString().slice(0, 16).replace('T', ' ')}Z`}
              {r.gate.reasons.length > 0 && <span className="text-[#808080]">{` · gate: ${r.gate.reasons.map((x) => x.code).join(', ')}`}</span>}
              {r.error && <span className="text-[#d7875f]">{` · ${r.error}`}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
