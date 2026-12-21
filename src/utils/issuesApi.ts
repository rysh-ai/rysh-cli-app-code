import { apiFetch } from './auth';

// ISSUE-BROWSE (rysh-cli issue-browse): one open-issue list across the connected ticket hosts (GitHub, GitLab,
// Forgejo, Azure DevOps) and assign-to-rysh. The workspace reads the hosts with each trigger's --reply-token;
// no token reaches this app.
//   GET  /api/control/issues[?refresh=1]  -> {hosts:[{trigger,source,where,assign,assignee?,refreshing,error?,fetched_at?}],
//                                             issues:[{trigger,source,where,ref,url,title,labels?,assignees?}]} (read, any mode)
//   POST /api/control/issues/assign {trigger,ref} -> {status:"sending",trigger,ref} (control mode only, else 403);
//                                             a workspace refusal is 409 {error}

export interface IssueHost {
  trigger: string;
  source: string;
  where: string;
  assign: boolean;
  assignee?: string;
  refreshing: boolean;
  error?: string;
  fetched_at?: string;
}

export interface Issue {
  trigger: string;
  source: string;
  where: string;
  ref: string;
  url: string;
  title: string;
  labels?: string[];
  assignees?: string[];
}

export interface IssueList {
  hosts: IssueHost[];
  issues: Issue[];
}

export class IssuesError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function fail(resp: Response): Promise<IssuesError> {
  let msg = resp.status === 403 ? 'Assign-to-rysh needs control mode on this session.' : `the daemon answered ${resp.status}`;
  try {
    const j = (await resp.json()) as { error?: unknown };
    if (resp.status !== 403 && typeof j?.error === 'string' && j.error.trim()) msg = j.error.trim().slice(0, 300);
  } catch {
    // keep the status line
  }
  return new IssuesError(resp.status, msg);
}

const str = (v: unknown): v is string => typeof v === 'string';
const strs = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter(str) : undefined);

function asHost(v: unknown): IssueHost | null {
  const h = v as Record<string, unknown> | null;
  if (!h || typeof h !== 'object' || !str(h.trigger) || !h.trigger || !str(h.source)) return null;
  return {
    trigger: h.trigger,
    source: h.source,
    where: str(h.where) ? h.where : '',
    assign: h.assign === true,
    assignee: str(h.assignee) ? h.assignee : undefined,
    refreshing: h.refreshing === true,
    error: str(h.error) && h.error ? h.error : undefined,
    fetched_at: str(h.fetched_at) ? h.fetched_at : undefined,
  };
}

function asIssue(v: unknown): Issue | null {
  const i = v as Record<string, unknown> | null;
  if (!i || typeof i !== 'object' || !str(i.trigger) || !str(i.ref) || !i.ref || !str(i.url) || !str(i.title)) return null;
  return {
    trigger: i.trigger,
    source: str(i.source) ? i.source : '',
    where: str(i.where) ? i.where : '',
    ref: i.ref,
    url: i.url,
    title: i.title,
    labels: strs(i.labels),
    assignees: strs(i.assignees),
  };
}

export async function listIssues(refresh = false): Promise<IssueList> {
  const resp = await apiFetch(refresh ? '/api/control/issues?refresh=1' : '/api/control/issues');
  if (!resp.ok) throw await fail(resp);
  const j = (await resp.json()) as { hosts?: unknown; issues?: unknown };
  const keep = <T,>(v: unknown, f: (x: unknown) => T | null): T[] =>
    Array.isArray(v) ? v.map(f).filter((x): x is T => x !== null) : [];
  return { hosts: keep(j?.hosts, asHost), issues: keep(j?.issues, asIssue) };
}

export async function assignIssue(trigger: string, ref: string): Promise<void> {
  const resp = await apiFetch('/api/control/issues/assign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trigger, ref }),
  });
  if (!resp.ok) throw await fail(resp);
}
