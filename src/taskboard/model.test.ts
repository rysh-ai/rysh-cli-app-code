import { describe, expect, it } from 'vitest';
import { actionsFor, applyChanged, columns, fromList, type TaskDoc } from './model';

// TB (S2, design row TB): the board's state. cli-core's daemon owns the rules (atomic claim, claimant-only
// changes); this model only mirrors the documents and decides which buttons to offer. A task_changed frame
// carries the task's store revision: an older frame never overwrites a newer one.

const t = (over: Partial<TaskDoc>): TaskDoc => ({
  id: 't-1', title: 'Fix login', body: '', state: 'open', claimed_by: '', offered_to: '', created_by: 'user:ana',
  mentions: [], updated_at: '2026-11-13T10:00:00Z', history: [], ...over,
});

describe('applyChanged', () => {
  it('adds a new task and replaces it on a newer rev', () => {
    let s = applyChanged({}, { task: t({}), rev: 1 });
    s = applyChanged(s, { task: t({ state: 'claimed', claimed_by: 'pane:abc' }), rev: 2 });
    expect(s['t-1'].task.state).toBe('claimed');
    expect(s['t-1'].rev).toBe(2);
  });

  it('drops a frame older than (or equal to) the one it holds', () => {
    let s = applyChanged({}, { task: t({ state: 'done' }), rev: 5 });
    s = applyChanged(s, { task: t({ state: 'claimed' }), rev: 4 });
    s = applyChanged(s, { task: t({ state: 'open' }), rev: 5 });
    expect(s['t-1'].task.state).toBe('done');
  });

  it('ignores a malformed frame', () => {
    const s = applyChanged({}, { task: { title: 'x' } as unknown as TaskDoc, rev: 1 });
    expect(s).toEqual({});
  });
});

describe('fromList', () => {
  it('a list (first load or resync) replaces the board; any later event applies', () => {
    const old = applyChanged({}, { task: t({ id: 't-gone' }), rev: 9 });
    let s = fromList(old, [t({ id: 't-1' }), t({ id: 't-2', state: 'done' })]);
    expect(Object.keys(s).sort()).toEqual(['t-1', 't-2']);
    s = applyChanged(s, { task: t({ id: 't-1', state: 'claimed', claimed_by: 'user:ana' }), rev: 1 });
    expect(s['t-1'].task.state).toBe('claimed');
  });
});

describe('columns', () => {
  it('groups by state in board order, newest first', () => {
    const s = fromList({}, [
      t({ id: 'a', updated_at: '2026-11-13T09:00:00Z' }),
      t({ id: 'b', updated_at: '2026-11-13T11:00:00Z' }),
      t({ id: 'c', state: 'offered', offered_to: 'user:ana' }),
      t({ id: 'd', state: 'done' }),
    ]);
    const cols = columns(s);
    expect(cols.map((c) => c.state)).toEqual(['open', 'offered', 'claimed', 'done']);
    expect(cols[0].tasks.map((x) => x.id)).toEqual(['b', 'a']);
    expect(cols[1].tasks.map((x) => x.id)).toEqual(['c']);
  });
});

describe('actionsFor', () => {
  const me = 'user:ana';
  it('open: anyone may claim', () => {
    expect(actionsFor(t({}), me)).toEqual(['claim']);
  });
  it('claimed by me: release, hand off, done; by someone else: nothing', () => {
    expect(actionsFor(t({ state: 'claimed', claimed_by: me }), me)).toEqual(['release', 'handoff', 'done']);
    expect(actionsFor(t({ state: 'claimed', claimed_by: 'pane:x' }), me)).toEqual([]);
  });
  it('offered: only the offeree may claim', () => {
    expect(actionsFor(t({ state: 'offered', offered_to: me }), me)).toEqual(['claim']);
    expect(actionsFor(t({ state: 'offered', offered_to: 'pane:x' }), me)).toEqual([]);
  });
  it('offered by me and not yet claimed: I may withdraw it (cli-core cbca4b4e)', () => {
    expect(actionsFor(t({ state: 'offered', offered_to: 'pane:x', offered_by: me }), me)).toEqual(['withdraw']);
    expect(actionsFor(t({ state: 'offered', offered_to: 'pane:x', offered_by: 'pane:y' }), me)).toEqual([]);
  });
  it('done is final; no actor known: nothing', () => {
    expect(actionsFor(t({ state: 'done', claimed_by: me }), me)).toEqual([]);
    expect(actionsFor(t({}), '')).toEqual([]);
  });
});

describe('useWebSocket wiring', () => {
  it('routes task_changed to the board views and task_reply to the waiting request', async () => {
    const { readFileSync } = await import('fs');
    const src = readFileSync('src/hooks/useWebSocket.ts', 'utf8');
    expect(src).toMatch(/case 'task_changed':\s*\n\s*(\/\/[^\n]*\n\s*)*dispatchTaskChanged\(msg\.data\);/);
    // The Tasks tab stays hidden until this daemon answers (an older daemon ignores task_command).
    expect(src).toMatch(/ws\.onopen = \(\) => \{[\s\S]*?probeTaskBoard\(\);/);
    expect(src).toMatch(/ws\.onclose = \([^)]*\) => \{[\s\S]*?resetTaskBoard\(\);/);
    expect(src).toMatch(/import \{ probeTaskBoard, resetTaskBoard \} from '\.\.\/taskboard\/available';/);
    expect(src).toMatch(/case 'task_reply':\s*\n\s*(\/\/[^\n]*\n\s*)*resolveTaskReply\(msg\.data\);/);
  });
});
