import { describe, expect, it } from 'vitest';
import { readMobileLink } from './mobileLink';
import type { TabSnapshot } from '../types';

// PHONE-REVIEW (rysh-mobile design out/rysh-mobile-phone-review-design.md R2, R3): the rysh phone app opens
// /mobile?pane=<id>[&review=1] from a push. No id from a URL is trusted: the pane must be id-shaped AND in the current
// snapshot; review is honoured only as the literal 1.
const tab = (id: string, panes: string[]): TabSnapshot =>
  ({
    id,
    title: id,
    active_pane_id: panes[0],
    lanes: [{ id: `${id}-l`, flex: 1, active_pane_id: panes[0], pane_groups: [{ id: `${id}-g`, active_pane_id: panes[0], panes: panes.map((p) => ({ id: p, title: p, flex: 1, mode: 'prompt', output: '', status: 'idle', last_command: '', provider_name: '' })) }] }],
  }) as unknown as TabSnapshot;
const TABS = [tab('t1', ['pane-1']), tab('t2', ['pane-2', 'pane_3'])];

describe('readMobileLink', () => {
  it('a pane in the snapshot opens with its tab', () => {
    expect(readMobileLink('?pane=pane-2', TABS)).toEqual({ tabId: 't2', paneId: 'pane-2', review: false });
    expect(readMobileLink('?pane=pane_3&review=1', TABS)).toEqual({ tabId: 't2', paneId: 'pane_3', review: true });
  });

  it.each([['?review=1&pane=pane-1&review=true', true]])('review only as the literal 1 (%s)', (q) => {
    expect(readMobileLink('?pane=pane-1&review=true', TABS)).toEqual({ tabId: 't1', paneId: 'pane-1', review: false });
    expect(readMobileLink('?pane=pane-1&review=yes', TABS)?.review).toBe(false);
    expect(readMobileLink(q, TABS)?.paneId).toBe('pane-1');
  });

  it.each([[''], ['?'], ['?review=1'], ['?pane='], ['?pane=pane-9'], ['?pane=../pane-1'], ['?pane=pane-1%2F'], ['?pane=pane%2D1x'], [`?pane=${'a'.repeat(65)}`], ['?pane=pane-1/x']])(
    'nothing for %s',
    (q) => {
      expect(readMobileLink(q, TABS)).toBeNull();
    },
  );

  it('nothing before a snapshot', () => {
    expect(readMobileLink('?pane=pane-1', [])).toBeNull();
  });
});
