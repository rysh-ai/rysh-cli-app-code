import type { PaneSnapshot } from '../types';

// "Needs you" from the daemon's live pane meta (rysh-cli internal/domain/
// pane_attention.go): attention = "needs_you" is the only value; the reason
// is approval | question | prompt | usage-limit; since is unix millis. The
// keys are live-only, so a restarted daemon never reports a stale one.
// Sprint 0.2.19 W5 / review R1: the app used to read only attention_count /
// attention_category, which the daemon never sets.

const NEEDS_YOU = 'needs_you';

export interface NeedsYou {
  reason: string;
  since: number;
}

export function paneNeedsYou(pane: Pick<PaneSnapshot, 'meta'>): NeedsYou | null {
  const meta = pane.meta;
  if (!meta || meta['attention'] !== NEEDS_YOU) return null;
  const since = Number(meta['attention.since']);
  return { reason: meta['attention.reason'] || '', since: Number.isFinite(since) ? since : 0 };
}

export interface PaneAttention {
  count: number;
  category: string | undefined;
  needsYou: boolean;
}

/** What the pane title, its lane and its tab show: the older counter plus needs-you. */
export function paneAttention(pane: Pick<PaneSnapshot, 'meta' | 'attention_count' | 'attention_category'>): PaneAttention {
  const ny = paneNeedsYou(pane);
  const older = pane.attention_count && pane.attention_count > 0 ? pane.attention_count : 0;
  if (!ny) return { count: older, category: older ? pane.attention_category : undefined, needsYou: false };
  return { count: older + 1, category: ny.reason || 'needs-you', needsYou: true };
}
