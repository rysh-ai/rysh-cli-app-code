import { describe, expect, it } from 'vitest';
import { addToInbox, inboxRows, INBOX_CAP, removeFromInbox } from './approvalInbox';
import type { PendingApproval, WorkspaceSnapshot } from '../types';

// Sprint 0.2.21 S2 GV (approvals inbox, desktop half): every approval waiting
// on this user in one list. The renderer used to hold ONE pending approval, so
// a second approval_request replaced the first and the first tool sat blocked
// until its timeout with nothing on screen.

const req = (id: string, pane = 'pane-1', description = `Run step ${id}`): PendingApproval => ({
  pane_id: pane,
  request: { request_id: id, orchestrator_id: 'orc', tool_call_id: 'call', type: 'bash', description, choices: [] },
});

function snap(panes: { id: string; title: string; meta?: Record<string, string> }[]): WorkspaceSnapshot {
  return {
    tabs: [
      {
        id: 't1',
        title: 'tab one',
        active_pane_id: '',
        lanes: [{ id: 'l1', pane_groups: [{ id: 'g1', panes }] }],
      },
    ],
    active_tab_id: 't1',
    active_pane_id: '',
  } as unknown as WorkspaceSnapshot;
}

const needsApproval = (since = '1000') => ({ attention: 'needs_you', 'attention.reason': 'approval', 'attention.since': since });

describe('addToInbox', () => {
  it('appends a new request in arrival order', () => {
    expect(addToInbox(addToInbox([], req('a')), req('b')).map((p) => p.request.request_id)).toEqual(['a', 'b']);
  });

  it('keeps one entry per pane and request id (a repeat replaces in place)', () => {
    const list = addToInbox(addToInbox([req('a'), req('b')], req('a', 'pane-1', 'newer')), req('a', 'pane-2'));
    expect(list.map((p) => `${p.pane_id}/${p.request.request_id}`)).toEqual(['pane-1/a', 'pane-1/b', 'pane-2/a']);
    expect(list[0].request.description).toBe('newer');
  });

  it('drops a request with no id (it could never be matched or answered)', () => {
    expect(addToInbox([], req(''))).toEqual([]);
  });

  it(`holds at most ${INBOX_CAP}, dropping the oldest`, () => {
    let list: PendingApproval[] = [];
    for (let i = 0; i < INBOX_CAP + 5; i++) list = addToInbox(list, req(`r${i}`));
    expect(list).toHaveLength(INBOX_CAP);
    expect(list[0].request.request_id).toBe('r5');
  });
});

describe('removeFromInbox', () => {
  it('removes only the matching pane and request id', () => {
    const list = [req('a'), req('a', 'pane-2'), req('b')];
    expect(removeFromInbox(list, 'pane-1', 'a').map((p) => `${p.pane_id}/${p.request.request_id}`)).toEqual(['pane-2/a', 'pane-1/b']);
  });

  it('returns the same list when nothing matches', () => {
    const list = [req('a')];
    expect(removeFromInbox(list, 'pane-1', 'zz')).toBe(list);
  });
});

describe('inboxRows', () => {
  it('lists every held request as answerable, with its pane title', () => {
    const rows = inboxRows(snap([{ id: 'pane-1', title: 'builder' }]), [req('a')]);
    expect(rows).toEqual([
      { key: 'req:pane-1/a', paneId: 'pane-1', paneTitle: 'builder', text: 'Run step a', approval: req('a') },
    ]);
  });

  it('lists a pane the daemon marks as waiting for approval even with no request in hand (sent before this client connected)', () => {
    const rows = inboxRows(snap([{ id: 'pane-9', title: 'deployer', meta: needsApproval() }]), []);
    expect(rows).toEqual([{ key: 'pane:pane-9', paneId: 'pane-9', paneTitle: 'deployer', text: 'Waiting for approval in the pane' }]);
  });

  it('does not list a pane twice when its request is already held', () => {
    const rows = inboxRows(snap([{ id: 'pane-1', title: 'builder', meta: needsApproval() }]), [req('a')]);
    expect(rows.map((r) => r.key)).toEqual(['req:pane-1/a']);
  });

  it('leaves out other needs-you reasons (questions and prompts are answered in the pane)', () => {
    const rows = inboxRows(
      snap([{ id: 'pane-3', title: 'q', meta: { attention: 'needs_you', 'attention.reason': 'question' } }]),
      [],
    );
    expect(rows).toEqual([]);
  });

  it('keeps a held request whose pane is not in the snapshot, titled by its id', () => {
    const rows = inboxRows(null, [req('a', 'pane-gone')]);
    expect(rows[0]).toMatchObject({ paneId: 'pane-gone', paneTitle: 'pane-gone' });
  });

  it('shows a one-line description, cut at 160 characters', () => {
    const long = 'x'.repeat(300);
    const rows = inboxRows(null, [req('a', 'pane-1', `first line\n${long}`)]);
    expect(rows[0].text).toBe(`first line ${long}`.slice(0, 159) + '…');
  });
});
