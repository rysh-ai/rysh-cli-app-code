import type { PaneSnapshot } from '../types';

// SHARED-PANES A3 (root out/shared-panes/DESIGN.md §8, TG-11): the daemon's live pane meta while a together
// approval is held after the local yes (rysh-cli internal/actors/together_held.go): approval.together = "waiting"
// and approval.together.until (unix millis, the gate's own timeout). Display only.

/** The held request's until (unix millis), or null when nothing is held or its gate has timed out. */
export function paneTogether(pane: Pick<PaneSnapshot, 'meta'>, now: number = Date.now()): number | null {
  const meta = pane.meta;
  if (!meta || meta['approval.together'] !== 'waiting') return null;
  const until = Number(meta['approval.together.until']);
  return Number.isFinite(until) && until > now ? until : null;
}
