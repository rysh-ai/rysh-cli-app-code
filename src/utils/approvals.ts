import { useStore } from '../store';
import { sendCommand } from './commands';
import { removeFromInbox } from './approvalInbox';
import type { PendingApproval } from '../types';

// Answering a gated tool — the ONE path, shared by every surface.
//
// A tool call that needs approval blocks in the orchestrator
// (rysh-shared/agentic/orchestrator.go waitForApproval) until a decision is
// published to `pane.<id>.approval.response`. The `approval_response` ws command
// (rysh-cli/internal/web/server.go) publishes exactly that subject, so any
// client that sends it releases the waiting tool — desktop keyboard, mouse, or
// phone tap alike.
//
// This lives outside the components on purpose: the answer used to exist twice,
// once in useKeyboard's y/Y/n/N handler and once inline in ApprovalOverlay's
// choice list, and a second copy is how one surface quietly stops clearing the
// dialog or starts sending a decision string the server does not know.

/** The decisions the server understands (rysh-shared/msg: ApprovalDecision). */
export type ApprovalDecision =
  | 'yes'
  | 'yes_always'
  | 'no'
  | 'no_with_explanation'
  | 'choice_selected';

/**
 * Answer the pending approval, then close the dialog. No-op when nothing is
 * waiting, so a double-tap (or a key racing a tap) cannot answer twice — the
 * second call finds pendingApproval already null.
 *
 * choiceIdx goes with 'choice_selected' only: the zero-based index into the
 * request's choices, which the ask_user tool turns into the option text (F-47).
 * Pass the option's label as reason, for the pane echo.
 */
export function submitApproval(
  decision: ApprovalDecision,
  reason?: string,
  choiceIdx?: number,
): void {
  const store = useStore.getState();
  if (!store.pendingApproval) return;
  sendCommand('approval_response', {
    pane_id: store.pendingApproval.pane_id,
    request_id: store.pendingApproval.request.request_id,
    decision,
    reason: reason || '',
    ...(decision === 'choice_selected' ? { choice_idx: choiceIdx ?? 0 } : {}),
  });
  showNext(removeFromInbox(store.approvalInbox, store.pendingApproval.pane_id, store.pendingApproval.request.request_id));
}

/**
 * GV (sprint 0.2.21): store the inbox without the request just answered or
 * resolved, and show the next one waiting — or close the dialog when none is.
 */
export function showNext(inbox: PendingApproval[]): void {
  const store = useStore.getState();
  store.setApprovalInbox(inbox);
  const next = inbox[0] ?? null;
  store.setPendingApproval(next);
  if (next) store.setMode('approval');
  else if (store.mode === 'approval' || store.mode === 'reject_reason') store.setMode('normal');
}

/**
 * Show one inbox entry in the approval dialog (the inbox's Answer). Only an
 * entry still in the inbox: one answered meanwhile is gone, and a dialog for it
 * would send an answer the daemon refuses. The entry it replaces stays queued.
 */
export function openApproval(item: PendingApproval): void {
  const store = useStore.getState();
  const held = store.approvalInbox.find(
    (p) => p.pane_id === item.pane_id && p.request.request_id === item.request.request_id,
  );
  if (!held) return;
  store.setPendingApproval(held);
  store.setApprovalError(null);
  store.setMode('approval');
}

/** A plain yes/no approval: no choices to pick from, so a button outside the dialog may answer it. */
export function isYesNoApproval(p: PendingApproval): boolean {
  return !p.request.choices || p.request.choices.length === 0;
}

/**
 * DESKTOP-NOTIFY (sprint 0.2.28): answer one held request from outside the
 * dialog (a notification button), with the same approval_response the dialog
 * sends. Only a yes/no request still in the inbox: one answered meanwhile, here
 * or anywhere, is gone, so a second press answers nothing. Returns whether it
 * answered. The dialog moves on only if it was showing this request.
 */
export function answerApproval(paneId: string, requestId: string, decision: 'yes' | 'no'): boolean {
  const store = useStore.getState();
  const held = store.approvalInbox.find((p) => p.pane_id === paneId && p.request.request_id === requestId);
  if (!held || !isYesNoApproval(held) || (decision !== 'yes' && decision !== 'no')) return false;
  sendCommand('approval_response', { pane_id: paneId, request_id: requestId, decision, reason: '' });
  const inbox = removeFromInbox(store.approvalInbox, paneId, requestId);
  const open = store.pendingApproval;
  if (open && open.pane_id === paneId && open.request.request_id === requestId) showNext(inbox);
  else store.setApprovalInbox(inbox);
  return true;
}
