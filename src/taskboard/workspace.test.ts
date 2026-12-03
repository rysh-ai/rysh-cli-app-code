import { describe, expect, it } from 'vitest';
import { columns, type TaskDoc } from './model';
import { statusOf, workspaceActionsFor, workspaceColumns } from './workspace';

// SC-E2 (out/surpass-e2-design.md decisions 1, 5, 6): a task with repos is a workspace. Its column comes from the
// daemon's status when a list gave one, else from the document itself (a task_changed frame carries no status).

const t = (over: Partial<TaskDoc>): TaskDoc => ({
  id: 't-1', title: 'Fix login', body: '', state: 'open', claimed_by: '', offered_to: '', created_by: 'user:owner',
  mentions: [], updated_at: '2026-11-19T10:00:00Z', history: [], ...over,
});
const repo = { root: '/w/app', branch: 'task/t-1', worktree: '/w/app/.rysh/worktrees/task-t-1', base: 'origin/main' };

describe('statusOf', () => {
  it('maps the document to the five columns', () => {
    expect(statusOf(t({}))).toBe('backlog');
    expect(statusOf(t({ state: 'offered' }))).toBe('backlog');
    expect(statusOf(t({ state: 'claimed' }))).toBe('in_progress');
    expect(statusOf(t({ state: 'claimed', status: 'in_review' }))).toBe('in_review');
    expect(statusOf(t({ state: 'done' }))).toBe('done');
    expect(statusOf(t({ state: 'done', archived_at: '2026-11-19T11:00:00Z' }))).toBe('archived');
  });

  it('a frame that ends the review or archives wins over a stale list status', () => {
    expect(statusOf(t({ state: 'done', status: 'in_review' }))).toBe('done');
    expect(statusOf(t({ state: 'claimed', status: 'archived' }))).toBe('in_progress');
  });
});

describe('workspaceColumns', () => {
  it('holds only tasks with repos, and the plain columns no longer show them', () => {
    const board = {
      a: { task: t({ id: 'a', state: 'claimed', claimed_by: 'user:owner', repos: [repo] }), rev: 1 },
      b: { task: t({ id: 'b' }), rev: 1 },
    };
    const ws = workspaceColumns(board);
    expect(ws.map((c) => c.label)).toEqual(['Backlog', 'In progress', 'In review', 'Done', 'Archived']);
    expect(ws.find((c) => c.status === 'in_progress')!.tasks.map((x) => x.id)).toEqual(['a']);
    expect(columns(board).flatMap((c) => c.tasks.map((x) => x.id))).toEqual(['b']);
  });
});

describe('workspaceActionsFor', () => {
  const me = 'user:owner';
  it('start before the worktrees exist, archive after, restore once archived', () => {
    const notStarted = t({ state: 'claimed', claimed_by: me, repos: [{ root: '/w/app' }] });
    expect(workspaceActionsFor(notStarted, me)).toEqual(['start']);
    const started = t({ state: 'claimed', claimed_by: me, repos: [repo] });
    expect(workspaceActionsFor(started, me)).toEqual(['archive']);
    const archived = t({ state: 'claimed', claimed_by: me, archived_at: '2026-11-19T11:00:00Z', repos: [{ ...repo, worktree: '' }] });
    expect(workspaceActionsFor(archived, me)).toEqual(['restore']);
  });

  it('nothing for a task someone else holds; archive for anyone once done', () => {
    expect(workspaceActionsFor(t({ state: 'claimed', claimed_by: 'pane:p1', repos: [repo] }), me)).toEqual([]);
    expect(workspaceActionsFor(t({ state: 'done', repos: [repo] }), me)).toEqual(['archive']);
    expect(workspaceActionsFor(t({ state: 'done', repos: [repo] }), '')).toEqual([]);
  });
});
