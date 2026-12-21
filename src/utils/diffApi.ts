import { sendCommand } from './commands';
import { setRelayReplySink } from './relayMode';
import type { LedgerEntryFields } from './books';

// The renderer's side of the daemon's read-only diff review API (G3a part 1;
// rysh-cli docs/ws-protocol.md §2.12 / §3.15). Same socket: every request
// carries a request_id, and the reply goes to this client only, echoing it.
// A request without a request_id gets no reply, so none is ever sent without
// one. The five writes (G3b, rysh-cli g3b-review-writes, out/g3b-api.md) are
// at the end; the panel asks for an explicit confirm before each.

export const DIFF_TIMEOUT_MS = 10_000;
/** review_approve commits, pushes and opens a PR: the daemon may take up to 3 minutes. */
export const APPROVE_TIMEOUT_MS = 200_000;

export interface DiffFileEntry {
  path: string;
  old_path?: string;
  status: 'A' | 'M' | 'D' | 'R';
  untracked?: boolean;
  binary: boolean;
  additions: number;
  deletions: number;
}

export interface DiffFilesReply {
  repo: string;
  /** Where the daemon took the pane's directory from: review.dir | agent.cwd | fleet.worktree | shell | startup. */
  dir_source?: string;
  base: { ref: string; source: string; sha: string };
  head: { sha: string; dirty: boolean };
  token: string;
  files: DiffFileEntry[];
  truncated: boolean;
  omitted?: number;
}

export interface DiffLine {
  k: ' ' | '-' | '+';
  o?: number;
  n?: number;
  t: string;
}

export interface DiffHunk {
  header: string;
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  lines: DiffLine[];
}

export interface DiffFileReply {
  path: string;
  binary: boolean;
  too_large: boolean;
  token: string;
  next_cursor?: number;
  hunks: DiffHunk[];
}

export interface ReviewComment {
  id: string;
  path: string;
  side: 'old' | 'new';
  line: number;
  end_line?: number;
  body: string;
  author: { kind: 'user' | 'agent'; name: string };
  created_at: number;
  state: 'open' | 'resolved' | 'sent';
  anchor_sha: string;
  outdated: boolean;
  /** Provenance for the human, not authentication: 'web' or '##review from pane <id>'. */
  via?: string;
  state_by?: string;
  state_at?: number;
  /** SC-C2: a merge-blocking todo; open and sent both block, only resolved clears it. path is '' for a whole-change todo. */
  blocking?: boolean;
}

export interface CommentListReply {
  comments: ReviewComment[];
}

/** A refused request: the daemon's code (stale, not_a_repo, ...) or "timeout". */
export class DiffApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DiffApiError';
  }
}

// pane_timeline (TL) and company_write (CC2-1) share this queue: the daemon counts them with the review requests.
// SC-C2 adds the PR and merge replies.
const REPLY_TYPE_LIST = [
  'diff_files', 'diff_file', 'comment_list', 'comment_add', 'comment_state', 'comment_delete', 'review_send', 'review_plan', 'review_approve',
  'review_stack',
  'pane_timeline', 'company_write',
  'pr_status', 'pr_conflicts', 'conflict_send', 'merge_plan', 'merge_approve', 'merge_records',
  'ci_send',
  'share_control', 'share_follow',
  'artifact_publish',
] as const;
type ReplyType = (typeof REPLY_TYPE_LIST)[number];
const REPLY_TYPES = new Set<string>(REPLY_TYPE_LIST);

interface Pending {
  type: ReplyType;
  resolve: (data: Record<string, unknown>) => void;
  reject: (e: DiffApiError) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, Pending>();
let seq = 0;
// The daemon answers 'busy' past 4 of this client's review requests in
// flight; keep at most 4 out and send the rest as earlier ones answer.
const MAX_IN_FLIGHT = 4;
let inFlight = 0;
const waiting: (() => void)[] = [];
function release() {
  inFlight--;
  const next = waiting.shift();
  if (next) next();
}
const prefix = Math.random().toString(36).slice(2, 8);

function request<T>(type: ReplyType, params: Record<string, unknown>, timeoutMs = DIFF_TIMEOUT_MS): Promise<T> {
  const requestId = `dr-${prefix}-${++seq}`;
  return new Promise<T>((resolve, reject) => {
    const go = () => {
      inFlight++;
      const timer = setTimeout(() => {
        if (!pending.delete(requestId)) return;
        release();
        reject(new DiffApiError('timeout', `no ${type} reply within ${timeoutMs / 1000} s`));
      }, timeoutMs);
      pending.set(requestId, { type, resolve: resolve as (d: Record<string, unknown>) => void, reject, timer });
      sendCommand(type, { request_id: requestId, ...params });
    };
    if (inFlight < MAX_IN_FLIGHT) go();
    else waiting.push(go);
  });
}

export function diffFiles(paneId: string): Promise<DiffFilesReply> {
  return request('diff_files', { pane_id: paneId });
}

/** One page of a file's hunks. The token from diff_files is always sent, so a changed worktree answers "stale". */
export function diffFile(paneId: string, path: string, token: string, cursor?: number): Promise<DiffFileReply> {
  return request('diff_file', { pane_id: paneId, path, token, ...(cursor !== undefined ? { cursor } : {}) });
}

export function commentList(paneId: string, path?: string): Promise<CommentListReply> {
  return request('comment_list', { pane_id: paneId, ...(path ? { path } : {}) });
}

export interface CompanyWriteReply {
  ok: true;
  /** the grant used: enquiry.update or order.status */
  permission?: string;
  /** RFC 3339; when that grant lapses */
  expires_at?: string;
  /** the server's JSON for the changed record */
  result?: Record<string, unknown>;
}

/**
 * The daemon reads the key's own permissions and makes one write to the server, each with its own budget, and
 * answers within 20 s; wait a little longer than that.
 */
export const COMPANY_WRITE_TIMEOUT_MS = 25_000;

/** CC2-1: one write on the connect key's existing grants (needs control mode). The note goes only when given. */
export function companyWrite(kind: 'enquiry' | 'order', id: string, status: string, ownerNote?: string): Promise<CompanyWriteReply> {
  return request('company_write', { kind, id, status, ...(ownerNote !== undefined ? { owner_note: ownerNote } : {}) }, COMPANY_WRITE_TIMEOUT_MS);
}

/**
 * CC2-3: the daemon gives a receipt upload 70 s (server call 60 s); wait a little longer than that. A Books
 * write is never re-sent: a timeout may still have saved it (contract out/e12-cc2-3-books-writes-contract.md).
 */
export const RECEIPT_WRITE_TIMEOUT_MS = 75_000;

/** CC2-3: add a Books entry (no id) or change one (id + only the changed fields), on the key's ledger.write. */
export function booksEntryWrite(entry: Partial<LedgerEntryFields>, id?: string): Promise<CompanyWriteReply> {
  return request('company_write', { kind: 'ledger_entry', ...(id ? { id } : {}), entry }, COMPANY_WRITE_TIMEOUT_MS);
}

/** CC2-3: attach one receipt file (base64 of its bytes) to an entry, on the key's receipt.write. */
export function booksReceiptAttach(entryId: string, fileName: string, dataB64: string): Promise<CompanyWriteReply> {
  return request('company_write', { kind: 'receipt', id: entryId, file_name: fileName, data_b64: dataB64 }, RECEIPT_WRITE_TIMEOUT_MS);
}

export interface DiffEvent {
  type: 'diff_changed' | 'comments_changed' | 'timeline_changed' | 'pr_changed';
  paneId: string;
}

const listeners = new Set<(e: DiffEvent) => void>();

export function onDiffEvent(listener: (e: DiffEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Called by the socket for every message; true when it was a diff reply or event this module consumed. */
export function handleDiffMessage(msg: { type: string; data?: Record<string, unknown> }): boolean {
  const data = msg.data || {};
  if (msg.type === 'diff_changed' || msg.type === 'comments_changed' || msg.type === 'timeline_changed' || msg.type === 'pr_changed') {
    const paneId = typeof data.pane_id === 'string' ? data.pane_id : '';
    if (paneId) for (const l of listeners) l({ type: msg.type, paneId });
    return true;
  }
  if (!REPLY_TYPES.has(msg.type)) return false;
  const id = typeof data.request_id === 'string' ? data.request_id : '';
  const p = pending.get(id);
  if (!p || p.type !== msg.type) return false;
  pending.delete(id);
  clearTimeout(p.timer);
  release();
  if (typeof data.error === 'string' && data.error) {
    p.reject(new DiffApiError(data.error, typeof data.message === 'string' && data.message ? data.message : data.error));
  } else {
    p.resolve(data);
  }
  return true;
}

// WEB-FULL a: a relayed command's answer arrives here as a socket reply would.
setRelayReplySink((msg) => {
  handleDiffMessage(msg);
});

// ---- pane timeline (TL) -------------------------------------------------------
// rysh-cli session-persist-tl-daemon (out/tl-daemon-spec.md, docs/ws-protocol.md §2.13 / §3.16): a pane's turns,
// tool calls, approvals, subagents and attention, read-only, one line each (at most 300 characters, never output
// or file contents). Fetch on open, then on timeline_changed with the last next_since.

export interface TimelineEvent {
  id: string;
  /** unix ms */
  at: number;
  /** prompt | reply | tool_call | tool_result | approval | subagent_start | attention (others may be added) */
  kind: string;
  /** claude (the transcript) | rysh (the daemon's own events) */
  source: string;
  /** 'main' or a subagent id */
  agent: string;
  tool?: string;
  call_id?: string;
  summary?: string;
  /** tool_result: true = the call failed */
  error?: boolean;
  decision?: string;
  by?: string;
}

export interface PaneTimelineReply {
  pane_id: string;
  source: string;
  session?: string;
  events: TimelineEvent[];
  next_since: number;
  note?: string;
  /** a Boat pane: the remote host whose daemon answered */
  via?: string;
}

/** The pane's events at or after `since` (unix ms); the daemon keeps the newest `limit` (default 500, max 2000). */
export function paneTimeline(paneId: string, since = 0, limit?: number): Promise<PaneTimelineReply> {
  return request('pane_timeline', { pane_id: paneId, since, ...(limit !== undefined ? { limit } : {}) });
}

// ---- writes (G3b) ------------------------------------------------------------

/** A line comment, or (SC-C2) a todo: `blocking` holds back the merge; a todo may leave out path, line and side (the whole change). */
export type NewComment =
  | { path: string; line: number; end_line?: number; side: 'old' | 'new'; body: string; blocking?: boolean }
  | { body: string; blocking: true; path?: undefined; line?: undefined; end_line?: undefined; side?: undefined };

export function commentAdd(paneId: string, c: NewComment): Promise<ReviewComment> {
  const params: Record<string, unknown> = { pane_id: paneId };
  for (const [k, v] of Object.entries(c)) if (v !== undefined && !(k === 'blocking' && v === false)) params[k] = v;
  return request('comment_add', params);
}

export function commentState(paneId: string, id: string, state: 'open' | 'resolved'): Promise<{ id: string; state: string }> {
  return request('comment_state', { pane_id: paneId, id, state });
}

export function commentDelete(paneId: string, id: string): Promise<{ id: string; deleted: boolean }> {
  return request('comment_delete', { pane_id: paneId, id });
}

/** Sends the open comments (or ids) into the agent as one message; marks them sent. */
export function reviewSend(paneId: string, ids?: string[]): Promise<{ sent: string[]; left: string[] }> {
  return request('review_send', { pane_id: paneId, ...(ids ? { ids } : {}) });
}

export interface PlanRequest {
  title: string;
  body?: string;
  branch?: string;
  pr_base?: string;
  draft?: boolean;
  /** STACKED-PR: stack the PR on that pane's open review; the daemon sets the base to its branch. */
  parent_pane?: string;
}

/** What approve would do, as the daemon computed it (review_plan, read-only). */
export interface ApprovePlan {
  repo: string;
  /** Host of the push URL; '' for a local path. */
  host: string;
  remote: string;
  branch: string;
  /** The PR base. */
  base: string;
  head: string;
  files: number;
  untracked: number;
  /** The PR this one is stacked on (absent: none). */
  parent_pr?: number;
  plan_token: string;
}

export interface PlanReply {
  plan: ApprovePlan;
  dir_source?: string;
}

export interface ApproveRequest extends PlanRequest {
  /** The plan_token of the review_plan the user confirmed: approve does exactly that plan ('stale' otherwise). */
  plan_token: string;
}

export interface ApproveReply {
  commit: string;
  committed: boolean;
  remote: string;
  branch: string;
  base: string;
  pr: { number: number; html_url: string };
  repo?: string;
  dir_source?: string;
  parent_pr?: number;
}

function planParams(paneId: string, a: PlanRequest): Record<string, unknown> {
  const params: Record<string, unknown> = { pane_id: paneId, title: a.title };
  for (const k of ['body', 'branch', 'pr_base', 'draft', 'parent_pane'] as const) if (a[k] !== undefined && a[k] !== '') params[k] = a[k];
  return params;
}

/** Read-only: what approve would commit, where it would push, and the plan_token to confirm. */
export function reviewPlan(paneId: string, a: PlanRequest): Promise<PlanReply> {
  return request('review_plan', planParams(paneId, a));
}

/** Commits exactly the confirmed plan, pushes it and opens a GitHub PR with the daemon's token. */
export function reviewApprove(paneId: string, a: ApproveRequest): Promise<ApproveReply> {
  return request('review_approve', { ...planParams(paneId, a), plan_token: a.plan_token }, APPROVE_TIMEOUT_MS);
}

/** One open review in a stack (STACKED-PR), from the daemon's approve stamps. */
export interface ReviewStackEntry {
  pane_id: string;
  name?: string;
  pr: number;
  branch: string;
  repo: string;
}

/** review_stack: the open reviews this pane can stack on, the one it is stacked on, the ones on it, its last stack line. */
export interface ReviewStack {
  candidates: ReviewStackEntry[];
  parent?: ReviewStackEntry;
  children: ReviewStackEntry[];
  line?: string;
}

/** Read-only: where this pane's review sits in its stack. */
export function reviewStack(paneId: string): Promise<ReviewStack> {
  return request('review_stack', { pane_id: paneId });
}

// ---- PR, conflicts and the policy-gated merge (SC-C2) ---------------------------
// rysh-cli founder-tools-sc-c2 (docs/ws-protocol.md §2.12 / §3.15, out/surpass-c2-design.md). pr_status starts
// the daemon's PR watch (15 min, GitHub read every 60 s, pr_changed on a change); the merge is plan -> confirm ->
// merge_approve with the plan_token, and the gate is the daemon's and fails closed.

export type CheckState = 'queued' | 'running' | 'success' | 'failure' | 'cancelled' | 'skipped' | 'neutral';

export interface PRInfo {
  number: number;
  /** sent only when https on the API's host; the panel checks again */
  html_url?: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  base: string;
  head_sha: string;
  mergeable: 'clean' | 'conflict' | 'blocked' | 'unknown';
  behind_by: number;
}

export interface ChecksSummary {
  total: number;
  pass: number;
  fail: number;
  pending: number;
}

export interface PRStatusReply {
  /** null: no PR yet */
  pr: PRInfo | null;
  /** id: a GitHub check run's id; only a check run has a job log, a legacy status has no id (CI-LOOP) */
  checks: { name: string; state: CheckState; html_url?: string; finished_at?: number; id?: number }[];
  checks_summary: ChecksSummary;
  /** the checks could not be read: never a pass */
  checks_error?: string;
  /** CI-LOOP: failed-check logs sent to this pane's agent; absent on a daemon without ci_send */
  ci_fix?: CIFixState;
  /** unix ms */
  fetched_at: number;
}

export interface PRConflictsReply {
  base_sha: string;
  /** false: the local base is not GitHub's PR base (the daemon never fetches), so the list may be old */
  base_fresh: boolean;
  files: { path: string; kind: 'content' | 'delete' | 'rename' }[];
}

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export interface GateReason {
  /** checks_failing, checks_pending, checks_unknown, todos_open, conflict, behind_base, draft, pr_closed, head_moved, github_blocked, policy_denied, policy_unreadable */
  code: string;
  text: string;
}

export interface Gate {
  ok: boolean;
  reasons: GateReason[];
}

export interface MergePlanReply {
  plan_token: string;
  pr: { number: number; head_sha: string };
  method: MergeMethod;
  gate: Gate;
  policy: {
    source: string;
    hash: string;
    rules: { deny: boolean; methods: string[] | null; require_checks: string[] | null; allow_no_checks: boolean; require_up_to_date: boolean; ci_autofix?: boolean; ci_max_tries?: number };
    last_merge_hash?: string;
    /** the policy differs from the one of the repository's last merge (security-lead G3-4): shown before Confirm */
    changed_since_last_merge: boolean;
  };
}

export interface MergeApproveReply {
  merged: boolean;
  merge_sha?: string;
  record_id?: string;
  /** the merge happened but its record was not written */
  record_error?: string;
}

export interface MergeRecord {
  id: string;
  repo: string;
  pr: number;
  head_sha: string;
  method: string;
  /** unix ms */
  at: number;
  /** a record, not an authentication */
  by: { door: string; pane: string; name: string };
  gate: Gate;
  checks_summary: ChecksSummary;
  todos_open: number;
  policy: { source: string; hash: string };
  result: 'merged' | 'refused' | 'error';
  merge_sha?: string;
  error?: string;
}

/** merge_approve waits on GitHub; the daemon answers within its own budget. */
export const MERGE_TIMEOUT_MS = 60_000;

export function prStatus(paneId: string): Promise<PRStatusReply> {
  return request('pr_status', { pane_id: paneId });
}

export function prConflicts(paneId: string): Promise<PRConflictsReply> {
  return request('pr_conflicts', { pane_id: paneId });
}

/** Sends the agent one note naming the conflicting files (needs control mode). */
export function conflictSend(paneId: string): Promise<{ sent: boolean; files: number }> {
  return request('conflict_send', { pane_id: paneId });
}

/** CI-LOOP (sprint 0.2.26): tries per pane, capped by merge.ci_max_tries; auto only under policy merge.ci_autofix. */
export interface CIFixState {
  tries: number;
  max_tries: number;
  auto: boolean;
}

/** Sends the agent the tail of one failed check run's log, framed as untrusted notes (needs control mode). */
export function ciSend(paneId: string, checkId: number): Promise<{ sent: boolean; check: string; tries: number; max_tries: number }> {
  return request('ci_send', { pane_id: paneId, check_id: checkId });
}

/** Read-only: the gate and the plan_token to confirm. */
export function mergePlan(paneId: string, method: MergeMethod = 'merge'): Promise<MergePlanReply> {
  return request('merge_plan', { pane_id: paneId, method });
}

/** Merges exactly the confirmed plan; only the owner's own app door may (owner_door_only otherwise). */
export function mergeApprove(paneId: string, planToken: string, method: MergeMethod): Promise<MergeApproveReply> {
  return request('merge_approve', { pane_id: paneId, plan_token: planToken, method }, MERGE_TIMEOUT_MS);
}

export function mergeRecords(paneId: string): Promise<{ repo: string; records: MergeRecord[] }> {
  return request('merge_records', { pane_id: paneId });
}

// ---- shared pane: control and follow (SC-C4 part E) ------------------------------
// The app's own daemon relays the server (part C, channels; contract accepted 11-20). share_presence is a broadcast
// handled in sharePresence.ts; these two are requests answered to the asker only.

/** Hand control of a shared pane to a user (the sharer gives it; the holder hands it back to the sharer). */
export function shareControl(paneId: string, toUserId: string): Promise<{ controller_user_id: string }> {
  return request('share_control', { pane_id: paneId, to_user_id: toUserId });
}

/** Follow (or stop following) the sharer's focus: moves this viewer's own view only. */
export function shareFollow(paneId: string, on: boolean): Promise<{ following: boolean }> {
  return request('share_follow', { pane_id: paneId, on });
}

// ---- artifact links (CW-N1, root out/cw-n1-design.md A.4; security-lead ledger 1174) ----------------------------
// Answered to the asker only (CW-2): the page link is in this one reply and nowhere else. The daemon makes one
// server call (20 s); wait a little longer.
export const ARTIFACT_PUBLISH_TIMEOUT_MS = 25_000;

export interface ArtifactPublishReply {
  url: string;
  link_id: string;
  /** RFC 3339 */
  expires_at: string;
}

/** Publish one artifact of a shared pane as a view-only link. */
export function artifactPublish(
  paneId: string,
  name: string,
  ttlSeconds: number,
  comments: boolean,
  label: string,
): Promise<ArtifactPublishReply> {
  return request(
    'artifact_publish',
    { pane_id: paneId, name, ttl_seconds: ttlSeconds, comments, ...(label ? { label } : {}) },
    ARTIFACT_PUBLISH_TIMEOUT_MS,
  );
}
