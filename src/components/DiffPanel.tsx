import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DiffHunks } from './DiffHunks';
import { MergeSection } from './MergeSection';
import { findPane, useStore } from '../store';
import { useIsMobileUI } from '../mobileUIContext';
import {
  commentAdd,
  commentDelete,
  commentList,
  commentState,
  DiffApiError,
  diffFile,
  diffFiles,
  onDiffEvent,
  reviewApprove,
  reviewPlan,
  reviewSend,
  reviewStack,
  type ApproveReply,
  type DiffFileReply,
  type DiffFilesReply,
  type DiffHunk,
  type DiffLine,
  type ReviewComment,
  type ReviewStack,
} from '../utils/diffApi';

// Sprint 0.2.20 G3a panel part 1: a read-only review of a pane's worktree
// diff over the daemon's diff review API (rysh-cli g3a-diff-review-r).
// - the file list comes with a token; every page of a file is read with it,
//   so a changed worktree answers "stale" and the panel offers Refresh;
// - diff_changed for this pane offers Refresh too (the daemon watches a pane
//   only for 15 min after a read, so window focus re-checks the token; a
//   change only marks stale: the reviewed list is replaced on Refresh only);
// - G3b writes (comment add / resolve / reopen / delete, send to the agent,
//   approve = commit + push + PR with the daemon's token) each wait for an
//   explicit Confirm that says what will happen; Cancel writes nothing.

const ERROR_TEXT: Record<string, string> = {
  not_a_repo: 'This pane is not in a git repository.',
  no_worktree: 'This pane has no worktree to review.',
  pane_gone: 'The pane is closed.',
  path_outside_repo: 'That path is outside the repository.',
  path_not_in_diff: 'That file is no longer in the change list.',
  disabled: 'Review is not available in this daemon.',
  bad_base: 'The review base was not found.',
  timeout: 'The daemon did not answer in time.',
  busy: 'Too many review requests at once; try again in a moment.',
  read_only: 'This viewer is read-only (control mode is off), so nothing was changed.',
};

function errorText(e: unknown): string {
  const code = e instanceof DiffApiError ? e.code : 'error';
  return ERROR_TEXT[code] ?? 'Could not read the diff.';
}

/** A refused write: the daemon's message when it sent one, else our text for its code (never the bare code). */
function writeErrorText(e: unknown): string {
  if (e instanceof DiffApiError && (!e.message || e.message === e.code)) return ERROR_TEXT[e.code] ?? e.code;
  return e instanceof Error && e.message ? e.message : errorText(e);
}

interface OpenFile {
  path: string;
  hunks: DiffHunk[];
  nextCursor?: number;
  binary: boolean;
  tooLarge: boolean;
}

/** A PR URL from the pane meta (agent-settable) is a link only on the GitHub web host. */
function githubLink(url: string, host: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === host;
  } catch {
    return false;
  }
}

const STATUS_CLASS: Record<string, string> = {
  A: 'text-[#87d787]',
  M: 'text-[#d7d787]',
  D: 'text-[#d78787]',
  R: 'text-[#87afd7]',
};

export function DiffPanel({ paneId, onClose }: { paneId: string; onClose?: () => void }) {
  const [list, setList] = useState<DiffFilesReply | null>(null);
  const [listError, setListError] = useState('');
  const [open, setOpen] = useState<OpenFile | null>(null);
  const [fileError, setFileError] = useState('');
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(false);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const openPath = useRef<string | null>(null);
  const reviewedToken = useRef<string | null>(null);
  // G3b writes
  const [confirm, setConfirm] = useState<{ text: string; run: () => Promise<void> } | null>(null);
  const [busy, setBusy] = useState('');
  const [writeError, setWriteError] = useState('');
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState<{ path: string; line: number; side: 'old' | 'new'; body: string; blocking?: boolean } | null>(null);
  // SC-C2: the PR / merge section opens on demand (its pr_status read starts the daemon's GitHub watch).
  const [showMerge, setShowMerge] = useState(false);
  const [approveForm, setApproveForm] = useState<{ title: string; body: string; branch: string; pr_base: string; draft: boolean; parent_pane: string } | null>(null);
  // STACKED-PR: the open reviews this pane can stack on, read when the form opens.
  const [stack, setStack] = useState<ReviewStack | null>(null);
  const [approved, setApproved] = useState<ApproveReply | null>(null);
  const [planHost, setPlanHost] = useState('github.com');
  // review_approve answers once, at the end; if the panel stops waiting the
  // daemon keeps going, so it is never retried: the pane's live meta tells
  // the outcome (session-persist 11-13).
  const meta = useStore((s) => findPane(s.snapshot, paneId)?.meta);
  const approveState = meta?.['review.approve.state'] || '';
  const approveDetail = meta?.['review.approve.detail'] || '';
  const prUrl = meta?.['review.pr_url'] || '';

  const readFile = useCallback(
    async (path: string, token: string, cursor?: number) => {
      setLoading(true);
      setFileError('');
      try {
        const page: DiffFileReply = await diffFile(paneId, path, token, cursor);
        if (openPath.current !== path) return;
        setOpen((prev) => ({
          path,
          hunks: cursor !== undefined && prev?.path === path ? [...prev.hunks, ...page.hunks] : page.hunks,
          nextCursor: page.next_cursor,
          binary: page.binary,
          tooLarge: page.too_large,
        }));
      } catch (e) {
        // stale: the worktree moved; a generic error on a later page usually
        // means the same (the hunk index is past the end): refresh the list.
        if (e instanceof DiffApiError && (e.code === 'stale' || e.code === 'path_not_in_diff' || (e.code === 'error' && cursor !== undefined))) {
          setStale(true);
        } else {
          setFileError(errorText(e));
        }
      } finally {
        setLoading(false);
      }
    },
    [paneId],
  );

  const readList = useCallback(async () => {
    try {
      const l = await diffFiles(paneId);
      reviewedToken.current = l.token;
      setList(l);
      setListError('');
      setStale(false);
      const path = openPath.current;
      if (path && l.files.some((f) => f.path === path)) {
        void readFile(path, l.token);
      } else {
        openPath.current = null;
        setOpen(null);
      }
    } catch (e) {
      setList(null);
      setListError(errorText(e));
    }
  }, [paneId, readFile]);

  // Window focus only CHECKS: a newer worktree marks the panel stale; the
  // list and its token (what approve is bound to) change on Refresh only.
  const checkList = useCallback(async () => {
    if (reviewedToken.current === null) return void readList();
    try {
      const l = await diffFiles(paneId);
      if (l.token !== reviewedToken.current) setStale(true);
    } catch {
      // a failed check changes nothing; Refresh shows the error
    }
  }, [paneId, readList]);

  const readComments = useCallback(async () => {
    try {
      setComments((await commentList(paneId)).comments || []);
    } catch {
      // comments are secondary: the diff stays usable without them
    }
  }, [paneId]);

  useEffect(() => {
    void readList();
    void readComments();
    const off = onDiffEvent((e) => {
      if (e.paneId !== paneId) return;
      if (e.type === 'diff_changed') setStale(true);
      else void readComments();
    });
    const onFocus = () => void checkList();
    window.addEventListener('focus', onFocus);
    return () => {
      off();
      window.removeEventListener('focus', onFocus);
    };
  }, [paneId, readList, checkList, readComments]);

  const choose = (path: string) => {
    if (!list) return;
    openPath.current = path;
    setOpen({ path, hunks: [], binary: false, tooLarge: false });
    void readFile(path, list.token);
  };

  // G3b web half (0.2.21): on the phone one column, the list or one file, 44px tap targets, lines wrap.
  const mobile = useIsMobileUI();
  const [wrap, setWrap] = useState(true);
  const tap = mobile ? ' min-h-[44px]' : '';
  const showList = !mobile || !open;
  const showFile = !mobile || !!open;

  const current = comments.filter((c) => !c.outdated);
  const outdated = comments.filter((c) => c.outdated);
  const openCount = comments.filter((c) => c.state === 'open').length;

  /** Ask first; run only on Confirm. */
  const ask = (text: string, run: () => Promise<void>, busyText = 'Working…') => {
    setWriteError('');
    setNotice('');
    setConfirm({
      text,
      run: async () => {
        setConfirm(null);
        setBusy(busyText);
        try {
          await run();
        } catch (e) {
          setWriteError(writeErrorText(e));
        } finally {
          setBusy('');
          void readComments();
        }
      },
    });
  };

  const onComment = (l: DiffLine) => {
    if (!open) return;
    const side = l.n !== undefined ? 'new' : 'old';
    setDraft({ path: open.path, line: (l.n ?? l.o) as number, side, body: '' });
  };

  const commentActions = (c: ReviewComment) => (
    <>
      {c.state === 'open' ? (
        <button type="button" onClick={() => ask(`Resolve this comment on ${c.path}:${c.line}?`, async () => void (await commentState(paneId, c.id, 'resolved')))} className="ml-2 text-[#87afd7] hover:underline">
          Resolve
        </button>
      ) : c.state === 'resolved' ? (
        <button type="button" onClick={() => ask(`Reopen this comment on ${c.path}:${c.line}?`, async () => void (await commentState(paneId, c.id, 'open')))} className="ml-2 text-[#87afd7] hover:underline">
          Reopen
        </button>
      ) : null}
      <button type="button" onClick={() => ask(`Delete this comment on ${c.path}:${c.line}? It cannot be undone.`, async () => void (await commentDelete(paneId, c.id)))} className="ml-2 text-[#d78787] hover:underline">
        Delete
      </button>
    </>
  );

  return (
    <div
      data-testid="diff-panel"
      className={`flex h-full min-h-0 flex-col bg-[#1a1a1a] text-[12px] text-[#d0d0d0]${mobile ? ' max-w-full overflow-hidden text-[14px]' : ''}`}
    >
      <div className="flex items-center justify-between border-b border-[#333] px-2 py-1">
        <span className="truncate">
          <span className="font-bold">{list?.repo ?? 'Review'}</span>
          {list && (
            <span className="ml-2 text-[#808080]">
              vs {list.base.ref || list.base.sha.slice(0, 7)}
              {list.base.source === 'head' ? ' (working tree only)' : ''}
            </span>
          )}
        </span>
        <button
          type="button"
          aria-label="Close"
          onClick={() => onClose?.()}
          className={`px-1 text-[#888] hover:text-white${mobile ? ' min-h-[44px] min-w-[44px] text-[18px]' : ''}`}
        >
          ×
        </button>
      </div>

      {stale && (
        <div className="flex items-center justify-between bg-[#3a3a00] px-2 py-1 text-[#ffff87]">
          <span>The worktree changed since this was read.</span>
          <button type="button" onClick={() => void readList()} className={`rounded bg-[#5f5f00] px-2 hover:bg-[#7f7f00]${tap}`}>
            Refresh
          </button>
        </div>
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
      {busy && <div className="px-2 py-1 text-[#808080]">{busy}</div>}
      {writeError && <div className="px-2 py-1 text-[#d7875f]">{writeError}</div>}
      {notice && <div className="px-2 py-1 text-[#87d787]">{notice}</div>}
      {approved && (
        <div className="px-2 py-1 text-[#87d787]">
          Committed {approved.commit.slice(0, 7)} on {approved.branch};{' '}
          {/^https:\/\//.test(approved.pr.html_url) ? (
            <a href={approved.pr.html_url} target="_blank" rel="noreferrer" className="underline">
              pull request #{approved.pr.number}
            </a>
          ) : (
            <span>pull request #{approved.pr.number}</span>
          )}
        </div>
      )}

      {listError ? (
        <div className="px-2 py-2 text-[#d7875f]">{listError}</div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {showList && (
          <ul className={mobile ? 'w-full overflow-auto' : 'w-2/5 min-w-[160px] overflow-auto border-r border-[#333]'}>
            {list?.files.map((f) => (
              <li key={f.path}>
                <button
                  type="button"
                  onClick={() => choose(f.path)}
                  className={`flex w-full gap-1 px-2 text-left hover:bg-[#262626] ${mobile ? 'min-h-[44px] items-center py-2' : 'items-baseline py-0.5'} ${open?.path === f.path ? 'bg-[#2a2a3a]' : ''}`}
                >
                  <span className={`w-3 shrink-0 ${STATUS_CLASS[f.status] ?? ''}`}>{f.status}</span>
                  <span className="min-w-0 flex-1 truncate">
                    <span>{f.path}</span>
                    {f.old_path && <span className="text-[#808080]"> ← {f.old_path}</span>}
                  </span>
                  {f.untracked && <span className="text-[10px] text-[#87afd7]">untracked</span>}
                  {f.binary ? (
                    <span className="text-[10px] text-[#808080]">binary</span>
                  ) : (
                    <>
                      <span className="text-[#87d787]">+{f.additions}</span>
                      <span className="text-[#d78787]">−{f.deletions}</span>
                    </>
                  )}
                </button>
              </li>
            ))}
            {list?.truncated && (
              <li className="px-2 py-1 text-[#808080]">{list.omitted ?? 'Some'} more files not shown.</li>
            )}
          </ul>
          )}

          {showFile && (
          <div className="min-w-0 flex-1 overflow-auto">
            {mobile && open && (
              <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-[#333] bg-[#1a1a1a] px-1">
                <button type="button" onClick={() => { openPath.current = null; setOpen(null); }} className="min-h-[44px] px-2 text-[#87afd7]">
                  ← Back to files
                </button>
                <label className="flex min-h-[44px] items-center gap-2 px-2 text-[#bcbcbc]">
                  <input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.target.checked)} />
                  Wrap lines
                </label>
              </div>
            )}
            {fileError && <div className="px-2 py-2 text-[#d7875f]">{fileError}</div>}
            {open && !fileError && (
              <>
                {open.binary ? (
                  <div className="px-2 py-2 text-[#808080]">Binary file: not shown.</div>
                ) : open.tooLarge ? (
                  <div className="px-2 py-2 text-[#808080]">Over 1 MiB: not shown.</div>
                ) : loading && open.hunks.length === 0 ? (
                  <div className="px-2 py-2 text-[#808080]">Loading…</div>
                ) : (
                  <DiffHunks hunks={open.hunks} onComment={onComment} {...(mobile ? { wrap, scrollX: !wrap } : {})} />
                )}
                {open.nextCursor !== undefined && list && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void readFile(open.path, list.token, open.nextCursor)}
                    className={`m-2 rounded bg-[#333] px-2 py-0.5 hover:bg-[#444] disabled:opacity-50${tap}`}
                  >
                    Load more
                  </button>
                )}
                {draft && (
                  <div className="m-2 flex flex-col gap-1">
                    <span className="text-[#808080]">
                      {draft.path}:{draft.line} ({draft.side})
                    </span>
                    <textarea
                      aria-label="Comment"
                      value={draft.body}
                      onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                      rows={3}
                      className="bg-[#111] px-2 py-1 outline-none"
                    />
                    <label className="flex items-center gap-1">
                      <input type="checkbox" checked={!!draft.blocking} onChange={(e) => setDraft({ ...draft, blocking: e.target.checked })} />
                      Blocks merge
                    </label>
                    <span className="flex gap-1">
                      <button
                        type="button"
                        disabled={draft.body.trim() === ''}
                        onClick={() => {
                          const d = draft;
                          ask(d.blocking ? `Add this to ${d.path}:${d.line} as a todo that blocks the merge until it is resolved?` : `Add this comment to ${d.path}:${d.line}?`, async () => {
                            await commentAdd(paneId, { path: d.path, line: d.line, side: d.side, body: d.body, ...(d.blocking ? { blocking: true } : {}) });
                            setDraft(null);
                          });
                        }}
                        className="rounded bg-[#2d4f7c] px-2 text-white disabled:opacity-40"
                      >
                        Add comment
                      </button>
                      <button type="button" onClick={() => setDraft(null)} className="rounded bg-[#333] px-2">
                        Discard
                      </button>
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-[#333] px-2 py-1">
        {openCount > 0 && (
          <button
            type="button"
            onClick={() =>
              ask(`Send ${openCount} open comment${openCount === 1 ? '' : 's'} as one message into the agent in this pane?`, async () => {
                const r = await reviewSend(paneId);
                setNotice(`Sent ${r.sent.length} comment${r.sent.length === 1 ? '' : 's'}` + (r.left.length ? `; ${r.left.length} left open (over the size limit)` : ''));
              })
            }
            className="rounded bg-[#2d4f7c] px-2 text-white hover:bg-[#3d6fac]"
          >
            Send {openCount} open comment{openCount === 1 ? '' : 's'} to the agent
          </button>
        )}
        {/* Not disabled while the meta says running: the meta is agent-settable,
            and the daemon refuses a second approve on its own. */}
        <button
          type="button"
          onClick={() => {
            if (approveForm) {
              setApproveForm(null);
              return;
            }
            setApproveForm({ title: '', body: '', branch: '', pr_base: '', draft: false, parent_pane: '' });
            setStack(null);
            // A failed read leaves a plain approve: no stack to offer.
            reviewStack(paneId).then(setStack, () => setStack(null));
          }}
          className="rounded bg-[#005f00] px-2 text-white hover:bg-[#007f00] disabled:opacity-40"
        >
          Approve…
        </button>
        <button type="button" aria-pressed={showMerge} onClick={() => setShowMerge(!showMerge)} className="rounded bg-[#333] px-2 hover:bg-[#444]">
          Pull request & merge
        </button>
        {approveState === 'running' && <span className="text-[#808080]">Approve is running…</span>}
        {approveState === 'failed' && <span className="text-[#d7875f]">Approve failed: {approveDetail || 'see ##review status'}</span>}
        {approveState === 'done' && !approved && (
          <span className="text-[#87d787]">
            Approved:{' '}
            {githubLink(prUrl, planHost) ? (
              <a href={prUrl} target="_blank" rel="noreferrer" className="underline">
                pull request {approveDetail}
              </a>
            ) : (
              <span>{prUrl || approveDetail || 'pull request opened'}</span>
            )}
          </span>
        )}
      </div>
      {approveForm && (
        <div className="flex flex-col gap-1 border-t border-[#333] px-2 py-1">
          <input aria-label="Title" placeholder="Title (also the commit message)" value={approveForm.title} onChange={(e) => setApproveForm({ ...approveForm, title: e.target.value })} className="bg-[#111] px-2 py-0.5 outline-none" />
          <textarea aria-label="Body" placeholder="Description (optional)" value={approveForm.body} onChange={(e) => setApproveForm({ ...approveForm, body: e.target.value })} rows={2} className="bg-[#111] px-2 py-0.5 outline-none" />
          <span className="flex gap-1">
            <input aria-label="Branch" placeholder="branch (default: current)" value={approveForm.branch} onChange={(e) => setApproveForm({ ...approveForm, branch: e.target.value })} className="min-w-0 flex-1 bg-[#111] px-2 py-0.5 outline-none" />
            <input aria-label="Base" placeholder="PR base (default: review base)" disabled={approveForm.parent_pane !== ''} value={approveForm.parent_pane ? '' : approveForm.pr_base} onChange={(e) => setApproveForm({ ...approveForm, pr_base: e.target.value })} className="min-w-0 flex-1 bg-[#111] px-2 py-0.5 outline-none disabled:opacity-40" />
          </span>
          <label className="flex items-center gap-1">
            Stack on
            <select aria-label="Stack on" value={approveForm.parent_pane} onChange={(e) => setApproveForm({ ...approveForm, parent_pane: e.target.value })} className="min-w-0 flex-1 bg-[#111] px-1 py-0.5 outline-none">
              <option value="">No stack (the PR base above)</option>
              {(stack?.candidates ?? []).map((c) => (
                <option key={c.pane_id} value={c.pane_id}>
                  #{c.pr} {c.branch}
                  {c.name ? ` (${c.name})` : ''}
                </option>
              ))}
            </select>
          </label>
          {stack && (stack.parent || stack.children.length > 0 || stack.line) && (
            <section aria-label="Review stack" className="text-[#a8a8a8]">
              {stack.parent && (
                <div>
                  Stacked on #{stack.parent.pr} {stack.parent.name ?? ''} ({stack.parent.branch})
                </div>
              )}
              {stack.children.length > 0 && <div>Stacked on this: {stack.children.map((c) => `#${c.pr} ${c.name ?? c.branch}`).join(', ')}</div>}
              {stack.line && <div>{stack.line}</div>}
            </section>
          )}
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={approveForm.draft} onChange={(e) => setApproveForm({ ...approveForm, draft: e.target.checked })} />
            Draft
          </label>
          <button
            type="button"
            disabled={approveForm.title.trim() === '' || !list}
            onClick={async () => {
              const f = approveForm;
              const req = {
                title: f.title,
                body: f.body,
                branch: f.branch,
                pr_base: f.parent_pane ? '' : f.pr_base,
                draft: f.draft,
                ...(f.parent_pane ? { parent_pane: f.parent_pane } : {}),
              };
              setWriteError('');
              setNotice('');
              // First the daemon's plan (read-only): what approve would commit and
              // where it would push. The confirm shows it; approve does exactly it.
              let planned;
              try {
                planned = await reviewPlan(paneId, req);
              } catch (e) {
                setWriteError(writeErrorText(e));
                return;
              }
              const p = planned.plan;
              setPlanHost(p.host || 'github.com');
              const where = ` (${p.repo}, directory from ${planned.dir_source || list?.dir_source || 'the pane'})`;
              const what = `${p.files} changed file${p.files === 1 ? '' : 's'}${p.untracked ? `, including ${p.untracked} untracked` : ''}`;
              const target = `${p.remote}${p.host ? ` (${p.host})` : ' (a local path)'}`;
              ask(
                `Commit this worktree${where}: ${what}, push ${p.branch} to ${target} and open a ${f.draft ? 'draft ' : ''}pull request against ${p.base}${p.parent_pr ? `, stacked on #${p.parent_pr}` : ''} on GitHub? ` +
                  `The push uses this machine's git credentials (ssh agent / keychain); the pull request uses the daemon's GitHub token.`,
                async () => {
                  setApproveForm(null);
                  try {
                    // Exactly the confirmed plan: anything changed since answers 'stale'.
                    setApproved(await reviewApprove(paneId, { ...req, plan_token: p.plan_token }));
                  } catch (e) {
                    if (e instanceof DiffApiError && e.code === 'timeout') {
                      setNotice('The daemon is still working on it; the result will show here when it is done.');
                      return;
                    }
                    if (e instanceof DiffApiError && e.code === 'stale') {
                      setStale(true);
                      throw new Error('The worktree changed since the plan; nothing was committed. Refresh and approve again.');
                    }
                    throw e;
                  }
                },
                'Approving: commit, push and pull request (up to 3 minutes)…',
              );
            }}
            className="self-start rounded bg-[#005f00] px-2 text-white disabled:opacity-40"
          >
            Review approve
          </button>
        </div>
      )}

      {showMerge && <MergeSection paneId={paneId} />}

      {comments.length > 0 && (
        <div className="max-h-[35%] overflow-auto border-t border-[#333] px-2 py-1">
          {current.map((c) => (
            <CommentRow key={c.id} c={c} actions={commentActions(c)} />
          ))}
          {outdated.length > 0 && (
            <>
              <div className="mt-1 text-[10px] uppercase text-[#808080]">Outdated</div>
              {outdated.map((c) => (
                <CommentRow key={c.id} c={c} actions={commentActions(c)} />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function CommentRow({ c, actions }: { c: ReviewComment; actions?: React.ReactNode }) {
  return (
    <div className="py-0.5">
      <span className="text-[#808080]">
        {c.path}:{c.line}
        {c.end_line ? `-${c.end_line}` : ''} · {c.author.name} · {c.state}
        {c.via ? ` · via ${c.via}` : ''}
      </span>
      {actions}
      <div className="whitespace-pre-wrap">{c.body}</div>
    </div>
  );
}
