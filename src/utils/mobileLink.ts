import type { TabSnapshot } from '../types';
import { findPaneInTab } from '../components/Body';

export type MobileLink = { tabId: string; paneId: string; review: boolean };

// PHONE-REVIEW (rysh-mobile design out/rysh-mobile-phone-review-design.md R2, R3): the rysh phone app opens
// /mobile?pane=<id>[&review=1] from a push. No id from a URL is trusted: the pane must be id-shaped AND in the current
// snapshot; review is honoured only as the literal 1.
const PANE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The pane a /mobile link names, with its tab, or null when the link names none of this snapshot's panes. */
export function readMobileLink(search: string, tabs: TabSnapshot[]): MobileLink | null {
  const q = new URLSearchParams(search);
  const paneId = q.get('pane') ?? '';
  if (!PANE_ID.test(paneId)) return null;
  const tab = tabs.find((t) => findPaneInTab(t, paneId));
  if (!tab) return null;
  return { tabId: tab.id, paneId, review: q.get('review') === '1' };
}
