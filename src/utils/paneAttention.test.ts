import { describe, expect, it } from 'vitest';
import { paneAttention, paneNeedsYou } from './paneAttention';
import type { PaneSnapshot } from '../types';

// Sprint 0.2.19 W5 / review R1: the app showed no "needs you" at all. It read
// attention_count / attention_category, which the daemon never sets; the
// daemon says it in the pane's live meta (rysh-cli internal/domain/
// pane_attention.go): attention = "needs_you" (the only value),
// attention.reason = approval | question | prompt | usage-limit,
// attention.since = unix millis.

const pane = (meta?: Record<string, string>, extra: Partial<PaneSnapshot> = {}) =>
  ({ id: 'p1', title: 'claude', meta, ...extra }) as PaneSnapshot;

describe('paneNeedsYou', () => {
  it('reads the daemon meta: reason and since', () => {
    expect(paneNeedsYou(pane({ attention: 'needs_you', 'attention.reason': 'approval', 'attention.since': '1763030000000' }))).toEqual({
      reason: 'approval',
      since: 1763030000000,
    });
  });

  it('only the exact value counts', () => {
    expect(paneNeedsYou(pane({ attention: 'needs-you', 'attention.reason': 'approval' }))).toBeNull();
    expect(paneNeedsYou(pane({ attention: 'NEEDS_YOU' }))).toBeNull();
    expect(paneNeedsYou(pane({ 'attention.reason': 'approval' }))).toBeNull();
    expect(paneNeedsYou(pane(undefined))).toBeNull();
  });

  it('keeps an unknown or missing reason as "" and a bad since as 0', () => {
    expect(paneNeedsYou(pane({ attention: 'needs_you' }))).toEqual({ reason: '', since: 0 });
    expect(paneNeedsYou(pane({ attention: 'needs_you', 'attention.since': 'soon' }))).toEqual({ reason: '', since: 0 });
  });
});

describe('paneAttention (what the pane title, lane and tab show)', () => {
  it('needs-you counts as one item, with a category per reason', () => {
    expect(paneAttention(pane({ attention: 'needs_you', 'attention.reason': 'approval' }))).toEqual({ count: 1, category: 'approval', needsYou: true });
    expect(paneAttention(pane({ attention: 'needs_you', 'attention.reason': 'question' }))).toEqual({ count: 1, category: 'question', needsYou: true });
    expect(paneAttention(pane({ attention: 'needs_you', 'attention.reason': 'prompt' }))).toEqual({ count: 1, category: 'prompt', needsYou: true });
    expect(paneAttention(pane({ attention: 'needs_you', 'attention.reason': 'usage-limit' }))).toEqual({ count: 1, category: 'usage-limit', needsYou: true });
  });

  it('keeps the older attention_count / attention_category when set, and adds needs-you to it', () => {
    expect(paneAttention(pane(undefined, { attention_count: 3, attention_category: 'slack' }))).toEqual({ count: 3, category: 'slack', needsYou: false });
    expect(paneAttention(pane({ attention: 'needs_you', 'attention.reason': 'approval' }, { attention_count: 2, attention_category: 'email' }))).toEqual({
      count: 3,
      category: 'approval',
      needsYou: true,
    });
  });

  it('nothing pending is count 0', () => {
    expect(paneAttention(pane({}))).toEqual({ count: 0, category: undefined, needsYou: false });
  });
});
