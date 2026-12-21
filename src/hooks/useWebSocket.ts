import { useEffect, useRef } from 'react';
import { useStore, markWebActivated, markWebDeactivated, capTail, MAX_CHAT_TURNS } from '../store';
import { sendCommand } from '../utils/commands';
import { dispatchTaskChanged } from '../taskboard/events';
import { resolveTaskReply } from '../taskboard/client';
import { probeTaskBoard, resetTaskBoard } from '../taskboard/available';
import { resolveCompletionResult } from '../utils/completion';
import { resolveMeetingToken } from '../meeting/daemonToken';
import { resolveMeetingReply } from '../meeting/controls';
import { wsProtocols } from '../utils/auth';
import { resendVisiblePanes } from '../utils/visiblePanes';
import { handleDiffMessage } from '../utils/diffApi';
import { getRelayMode, mergeRelayLayout, relayEnded, relayLayout, relayShareMessage, relaySocketUrl } from '../utils/relayMode';
import type { WorkspaceSnapshot } from '../types';
import { handleArtifactMessage } from '../utils/artifactApi';
import { handleShareMessage, resetSharePresence } from '../utils/sharePresence';
import { handleArtifactCommentsMessage } from '../utils/artifactComments';
import { firstPaneId, maybeProbeTimeline } from '../utils/timeline';
import { addToInbox, removeFromInbox } from '../utils/approvalInbox';
import { showNext } from '../utils/approvals';
import { getServerBase } from '../utils/serverBase';
import { getRouteSet, pickRoute, type RouteDial } from '../utils/routeSocket';
import { lanBridgeSocket } from '../utils/lanBridgeSocket';

/**
 * Manages the WebSocket lifecycle: connect, receive snapshots/approvals,
 * auto-reconnect on close. In Electron, connects to the sidecar port.
 */
export function useWebSocket() {
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Coalesce per-pane output deltas to one store update per animation frame so a
  // bursty stream (e.g. an LLM response) doesn't thrash React.
  const pendingRef = useRef<Record<string, Record<string, string>>>({});
  // Chat-mode deltas are ALSO queued with their turn_id (orchestrator run ID)
  // preserved, so the Ask Rysh transcript can accumulate per-turn entries
  // instead of slicing one capped stream by char offsets. Consecutive chunks of
  // the same turn merge here to keep the queue small under bursty streaming.
  const pendingChatRef = useRef<Record<string, { turnId: string; text: string }[]>>({});
  const rafRef = useRef<number | null>(null);
  const hiddenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let unmounted = false;

    const flushPending = () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      if (hiddenTimerRef.current != null) clearTimeout(hiddenTimerRef.current);
      rafRef.current = null;
      hiddenTimerRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = {};
      const pendingChat = pendingChatRef.current;
      pendingChatRef.current = {};
      const store = useStore.getState();
      for (const paneId in pending) {
        for (const mode in pending[paneId]) {
          store.appendPaneOutput(paneId, mode, pending[paneId][mode]);
        }
      }
      for (const paneId in pendingChat) {
        for (const chunk of pendingChat[paneId]) {
          store.appendChatTurn(paneId, chunk.turnId, chunk.text);
        }
      }
    };

    // Browsers stop running requestAnimationFrame callbacks in a hidden tab, so
    // a flush scheduled only through rAF never ran while the tab was in the
    // background: output from every pane of the session piled up in
    // pendingRef, unbounded, for as long as the tab stayed hidden — hours or
    // days — and then landed in one frame when the tab came back, freezing it.
    // A hidden tab now flushes on a timer instead, and the queue itself is
    // capped as it grows (see the pane_output case).
    const scheduleFlush = () => {
      if (rafRef.current != null || hiddenTimerRef.current != null) return;
      if (document.hidden) hiddenTimerRef.current = setTimeout(flushPending, 500);
      else rafRef.current = requestAnimationFrame(flushPending);
    };
    // A flush queued on rAF just before the tab was hidden would otherwise wait
    // for the tab to come back; a timer queued while hidden should not keep the
    // UI waiting once it is visible again.
    const onVisibility = () => {
      if (rafRef.current == null && hiddenTimerRef.current == null) return;
      flushPending();
    };
    document.addEventListener('visibilitychange', onVisibility);

    // FL-3: the ticket for the next connect to a sandbox relay (one per connect; null = ask for one).
    let relayProtocols: string[] | null = null;
    // REMOTE-ROUTE: the dial for the next connect (null = pick one), and whether the last route socket closed, so
    // the next pick probes again instead of taking the route that just failed.
    let routeDial: RouteDial | null = null;
    let routeFailed = false;
    // REMOTE-ROUTE b RELAY-WS: the relay page's one-time socket ticket for the next connect (null = ask for one).
    let shareProtocols: string[] | null = null;
    // REMOTE-ROUTE b ROUTE-UP: the route socket was closed on purpose to move to a newly proven route.
    let routeUp = false;

    function connect() {
      const sidecarPort = useStore.getState().sidecarPort;
      // DESKTOP-REMOTE (design 147 slice c1): a paired lan door opened from the LAN tab takes the place of the
      // local sidecar; main dials it by route id and frames cross on a channel (lanBridgeSocket).
      const lan = window.electronAPI?.lan;
      const remote = lan ? useStore.getState().remoteRoute : null;
      const routes = window.electronAPI ? null : getRouteSet();
      if (routes && routeDial === null) {
        const again = routeFailed;
        routeFailed = false;
        pickRoute(routes, again).then(
          (d) => {
            if (unmounted) return;
            if (!d) { routeFailed = true; reconnectTimerRef.current = setTimeout(connect, 2000); return; }
            routeDial = d;
            connect();
          },
          () => { if (!unmounted) { routeFailed = true; reconnectTimerRef.current = setTimeout(connect, 2000); } },
        );
        return;
      }
      const server = window.electronAPI || routes ? null : getServerBase();
      if (server && relayProtocols === null) {
        server.protocols().then(
          (p) => { if (unmounted) return; relayProtocols = p; connect(); },
          () => { if (!unmounted) reconnectTimerRef.current = setTimeout(connect, 2000); },
        );
        return;
      }

      // WEB-FULL a: on the relay page there is no daemon socket; calls go framed (relayMode.ts). WEB-FULL b1: live
      // output comes on the relay socket, which carries the share's frames only (relayShareMessage). A route set
      // (REMOTE-ROUTE) takes precedence over relay mode.
      const relay = routes ? null : getRelayMode();
      if (relay && !relay.socketProtocols) return;
      if (relay?.socketProtocols && shareProtocols === null) {
        relay.socketProtocols().then(
          (p) => { if (unmounted) return; shareProtocols = p; connect(); },
          () => { if (!unmounted && getRelayMode()) reconnectTimerRef.current = setTimeout(connect, 2000); },
        );
        return;
      }

      // In Electron, no sidecar port means there's no active session (e.g. after
      // Detach Session). Don't open a doomed browser-mode socket — retry quietly
      // until a workspace is opened and a port is set, then connect to it.
      if (window.electronAPI && !sidecarPort && !remote) {
        reconnectTimerRef.current = setTimeout(connect, 2000);
        return;
      }

      let wsUrl: string;
      let protocols: string[] = [];
      // REMOTE-ROUTE b: the relay page's relay route speaks the share socket's frames, like its plain relay socket;
      // every other socket (lan, the daemon, FL-3) keeps the daemon protocol.
      const dialKind = routes && routeDial ? routeDial.kind : null;
      const share = relay !== null || (dialKind === 'relay' && getRelayMode() !== null);
      if (relay?.socketProtocols && shareProtocols) {
        // WEB-FULL b1, REMOTE-ROUTE b: this connect's one-time socket ticket rides as a subprotocol, never in the URL.
        wsUrl = relaySocketUrl(relay.shareId);
        protocols = shareProtocols;
        shareProtocols = null;
      } else if (lan && remote) {
        // DESKTOP-REMOTE: no URL here; the socket below is the lan bridge channel for this route id.
        wsUrl = '';
      } else if (window.electronAPI && sidecarPort) {
        // Electron mode: connect to sidecar on localhost (content-plane
        // stream). No credential to present: the app's daemons run in control
        // mode — loopback-only, no login — and that is the only kind it talks
        // to over this socket.
        wsUrl = `ws://127.0.0.1:${sidecarPort}/ws?stream=1`;
      } else if (routes && routeDial) {
        // REMOTE-ROUTE: the proven route with its own credential, used for this connect only.
        wsUrl = routeDial.wsUrl;
        protocols = routeDial.protocols;
        routeDial = null;
      } else if (server && relayProtocols) {
        // FL-3: a sandbox's rysh session through the rysh.ai relay, with this connect's one-time ticket.
        wsUrl = server.wsUrl;
        protocols = relayProtocols;
        relayProtocols = null;
      } else {
        // Browser mode: use page origin (content-plane stream).
        //
        // The login JWT lives in localStorage, and a browser cannot set
        // headers on a WebSocket handshake, so it is offered as a
        // subprotocol; never in the URL, where proxies and access logs
        // would record it.
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        wsUrl = `${proto}//${location.host}/ws?stream=1`;
        protocols = wsProtocols();
      }

      const ws = lan && remote
        ? lanBridgeSocket(lan, remote.id)
        : protocols.length > 0 ? new WebSocket(wsUrl, protocols) : new WebSocket(wsUrl);
      const viaRoute = routes !== null;
      // ROUTE-UP: a route of another kind proven by a current choose() (watch() on online or visible) moves the
      // socket at once; the next dial takes that route without probing again.
      const offRouteUp = dialKind && routes?.chooser.subscribe
        ? routes.chooser.subscribe((r) => {
          if (unmounted || r.kind === dialKind || routeUp) return;
          routeUp = true;
          ws.close();
        })
        : null;

      ws.onopen = () => {
        if (unmounted) { ws.close(); return; }
        if (share) {
          // WEB-FULL b2: the session's whole layout (every tab's panes) from the host, framed.
          relayLayout().then(
            (snap) => { if (snap && !unmounted) useStore.getState().setSnapshot(snap as unknown as WorkspaceSnapshot, true); },
            () => {},
          );
        }
        useStore.getState().setConnected(true);
        useStore.getState().setWs(ws);
        // A new connection holds no pane size claims on the daemon — the old
        // ones were released when the previous socket closed. Anything that
        // reported a size has to report it again, or this window silently
        // stops constraining the panes it is showing.
        useStore.getState().bumpWsEpoch();
        // TB: show the Tasks tab only once this daemon answers task_command (hidden until the cli half lands).
        void probeTaskBoard();
        // TL: a new connection may be a different daemon; probe its timeline again on the first snapshot.
        useStore.getState().setTimelineSupported(null);
        // Likewise the visible-pane filter: until this window names its panes
        // again the daemon streams every pane's VT screen to it.
        resendVisiblePanes();
      };

      ws.onmessage = (evt) => {
        try {
          let msg = share ? relayShareMessage(evt.data) : JSON.parse(evt.data);
          if (!msg) return;
          if (share && msg.type === 'snapshot') {
            // WEB-FULL b2: a share layout frame refreshes its own tab of the session's layout.
            const prev = useStore.getState().snapshot as unknown as Record<string, unknown> | null;
            msg = { ...msg, data: mergeRelayLayout(prev, msg.data) };
          }
          // Diff review replies (asker-only, by request_id) and events
          // (G3a, ws-protocol.md §2.12) belong to utils/diffApi.
          if (handleShareMessage(msg)) return;
          if (handleArtifactCommentsMessage(msg)) return;
          if (handleDiffMessage(msg)) return;
          const store = useStore.getState();
          switch (msg.type) {
            case 'snapshot':
              store.setSnapshot(msg.data, msg.layout_only);
              maybeProbeTimeline(firstPaneId(useStore.getState().snapshot));
              break;
            // Seed batches: the server used to send one full snapshot, which on a
            // large workspace could not be written inside the socket's write
            // deadline over a tunnel and left this UI permanently blank. Content
            // now arrives as byte-bounded batches after a layout-only snapshot.
            case 'pane_content':
              if (Array.isArray(msg.data?.panes)) {
                // pane_content is authoritative current content — the connect
                // seed, or the catch-up the server sends when a pane comes on
                // screen (off-screen panes' output is no longer streamed).
                // Output queued here for the same pane but not yet flushed was
                // published before the server read that content, so it is
                // already in it: flushing it after would print it twice.
                for (const p of msg.data.panes) {
                  if (p?.pane_id) delete pendingRef.current[p.pane_id];
                }
                store.applyPaneContentSeed(msg.data.panes);
              }
              break;
            case 'pane_output': {
              const d = msg.data;
              if (d?.pane_id && d?.mode && typeof d.text === 'string' && d.text) {
                if (!pendingRef.current[d.pane_id]) pendingRef.current[d.pane_id] = {};
                // Capped as it accumulates: the store keeps only this tail of
                // a pane's output anyway, so queueing more is pure garbage.
                pendingRef.current[d.pane_id][d.mode] =
                  capTail((pendingRef.current[d.pane_id][d.mode] || '') + d.text);
                // Chat chunks additionally queue turn-tagged for the Ask Rysh
                // per-turn transcript (the flat buffer above still feeds the
                // chat-mode pane view). '' = untagged legacy append.
                if (d.mode === 'chat') {
                  const q = pendingChatRef.current[d.pane_id] || (pendingChatRef.current[d.pane_id] = []);
                  const turnId = typeof d.turn_id === 'string' ? d.turn_id : '';
                  const last = q[q.length - 1];
                  if (last && (turnId === '' || last.turnId === turnId)) last.text = capTail(last.text + d.text);
                  else q.push({ turnId, text: d.text });
                  // The transcript keeps at most MAX_CHAT_TURNS turns per pane.
                  if (q.length > MAX_CHAT_TURNS) q.splice(0, q.length - MAX_CHAT_TURNS);
                }
                scheduleFlush();
              }
              break;
            }
            case 'pane_vt':
              if (msg.data?.pane_id) store.setPaneVT(msg.data.pane_id, msg.data);
              break;
            case 'completion_result':
              // W7: reply to a completion_get this client sent (request/reply
              // over the same socket; correlated by request_id).
              resolveCompletionResult(msg.data || {});
              break;
            case 'meeting_token':
              // Design 043: the daemon's answer to a meeting_token request
              // from a livekit meeting pane. Handed straight to the waiting
              // request — the token is never stored or logged here.
              resolveMeetingToken(msg.data);
              break;
            case 'meeting_reply':
              // MTG-6: the daemon's answer to a meeting panel's lifecycle verb
              // (meeting_command), routed by the meeting id and verb it echoes.
              resolveMeetingReply(msg.data);
              break;
            case 'task_changed':
              // TB task board (rysh-cli docs/ws-protocol.md §2.12): any change by anyone, with the task's rev.
              dispatchTaskChanged(msg.data);
              break;
            case 'task_reply':
              // TB: the daemon's answer to this client's task_command, matched by request_id.
              resolveTaskReply(msg.data);
              break;
            case 'board_result': {
              // The agents board (design 025/028): the answer to a board_get
              // this client sent, for one shell-less board pane. Stored as it
              // arrived — error and threads are mutually exclusive and the view
              // renders whichever came, so nothing is normalised away here.
              const d = msg.data;
              if (d?.pane_id) {
                store.setBoardData({
                  paneId: d.pane_id,
                  board: d.board || '',
                  threads: d.threads,
                  roster: d.roster,
                  stats: d.stats,
                  filtered: d.filtered,
                  withheld: d.withheld,
                  roster_reconciled: d.roster_reconciled,
                  error: d.error,
                  no_recorder: d.no_recorder,
                  fetchedAt: Date.now(),
                });
              }
              break;
            }
            case 'webpane_frame':
              // W12: a server-driven web pane pushed a fresh frame (url/title +
              // JPEG screenshot) for browser-mode rendering.
              if (msg.data?.pane_id) {
                store.setWebPaneFrame({
                  paneId: msg.data.pane_id,
                  url: msg.data.url || '',
                  title: msg.data.title || '',
                  screenshot: msg.data.screenshot || '',
                  sourceWidth: msg.data.source_width || 0,
                  sourceHeight: msg.data.source_height || 0,
                  // Design 120 S1 control lock + watchers; absent from an older server.
                  controller: typeof msg.data.controller === 'string' ? msg.data.controller : undefined,
                  watchers: Array.isArray(msg.data.watchers) ? msg.data.watchers : undefined,
                });
              }
              break;
            case 'webpane_control':
              // Design 120 S1: the answer to this client's own take_control /
              // release — the only way it learns it holds a pane's lock.
              if (msg.data?.pane_id) {
                store.setWebPaneControl(msg.data.pane_id, msg.data.controller || '', msg.data.yours === true);
              }
              break;
            case 'webpane_error':
              // W12 fail-visible: surface server-side web-pane failures in the
              // pane instead of silently showing nothing.
              if (msg.data?.pane_id) {
                store.setWebPaneError(msg.data.pane_id, msg.data.error || 'web pane error');
              }
              break;
            case 'approval_request': {
              // GV: queue it; a second request never replaces the dialog the
              // user is reading (it used to, and the first tool then sat
              // blocked to its timeout with nothing on screen).
              const inbox = addToInbox(store.approvalInbox, msg.data);
              store.setApprovalInbox(inbox);
              if (!store.pendingApproval && inbox.length) {
                store.setPendingApproval(inbox[inbox.length - 1]);
                store.setApprovalError(null);
                store.setMode('approval');
              }
              break;
            }
            case 'clipboard_content':
              // Reply to this client's clipboard_copy (§2.8) — targeted, not a
              // broadcast. The asking component correlates on request_id and
              // ignores anything that is not its own.
              store.setClipboardResult({
                requestId: msg.data?.request_id || '',
                paneId: msg.data?.pane_id || '',
                source: msg.data?.source || '',
                text: msg.data?.text || '',
                truncated: !!msg.data?.truncated,
                err: msg.data?.err || '',
              });
              break;
            case 'approval_error':
              // The server refused an answer (malformed, no pane_id, or a
              // decision it does not recognise). Fail-visible: submitApproval
              // has already closed the dialog, so without this the phone shows
              // "answered" while the tool stays blocked to its timeout.
              store.setApprovalError(msg.data?.error || 'the approval was not delivered');
              break;
            case 'approval_resolved': {
              // Answered anywhere — another client, the TUI, or withdrawn by an
              // interrupt (ws-protocol.md §2). Close this client's dialog only
              // when it is for that request; a later answer would be refused.
              const open = store.pendingApproval;
              const inbox = removeFromInbox(store.approvalInbox, msg.data?.pane_id, msg.data?.request_id);
              if (
                open &&
                open.pane_id === msg.data?.pane_id &&
                open.request.request_id === msg.data?.request_id
              ) {
                showNext(inbox);
              } else {
                store.setApprovalInbox(inbox);
              }
              break;
            }
            case 'agent_list':
              store.setAgentList(msg.data || []);
              break;
            case 'humanoid_list':
              store.setHumanoidList(msg.data || []);
              break;
            // --- Control dashboard frames (design 005 / R1) ---
            // The Go relay in server_control.go has been pushing these since
            // the control plane shipped; before R1 the renderer dropped them.
            case 'control_status':
              store.setControlEnabled(!!msg.data?.control);
              break;
            case 'pairing_list':
              store.setPairingState(msg.data.humanoid_name, {
                pending: msg.data.pending || [],
                allowlist: msg.data.allowlist || [],
              });
              break;
            case 'pairing_request':
              store.addPendingPairing(msg.data);
              break;
            case 'pairing_qr':
              store.setPairingQR(msg.data);
              break;
            case 'pairing_status':
              store.setPairingStatus(msg.data);
              break;
            case 'share_list':
              store.setShareList(msg.data || []);
              break;
            case 'email_list':
              // Response to email_list/email_refresh: an inbox listing (or error)
              // for a humanoid's email view.
              if (msg.data?.humanoid_name) {
                if (msg.data.err) store.setEmailError(msg.data.humanoid_name, msg.data.err);
                else store.setEmailList(msg.data.humanoid_name, msg.data.emails || []);
              }
              break;
            case 'email_detail':
              // Response to email_read: one email's full content (or error).
              if (msg.data?.humanoid_name && msg.data.email) {
                store.setEmailDetail(msg.data.humanoid_name, msg.data.email);
              } else if (msg.data?.humanoid_name && msg.data?.err) {
                store.setEmailError(msg.data.humanoid_name, msg.data.err);
              }
              break;
            case 'email_inbox_changed':
              // New mail arrived. Refresh only if the email client for this
              // humanoid has been opened this session (we have a cached listing),
              // so we don't trigger IMAP fetches for unopened views.
              if (msg.data?.humanoid_name && store.emailList[msg.data.humanoid_name] !== undefined) {
                sendCommand('email_list', { humanoid_name: msg.data.humanoid_name });
              }
              break;
            case 'company_snapshot':
              // The daemon's company follower pushed a fresh snapshot, or answered
              // company_query (design 037).
              if (msg.data?.snapshot) store.setCompanySnapshot(msg.data.snapshot);
              break;
            case 'whatsapp_list':
              if (msg.data?.humanoid_name) {
                if (msg.data.err) store.setWhatsAppError(msg.data.humanoid_name, msg.data.err);
                else store.setWhatsAppList(msg.data.humanoid_name, msg.data.messages || []);
              }
              break;
            case 'whatsapp_detail':
              if (msg.data?.humanoid_name && msg.data.message) {
                store.setWhatsAppDetail(msg.data.humanoid_name, msg.data.message);
              } else if (msg.data?.humanoid_name && msg.data?.err) {
                store.setWhatsAppError(msg.data.humanoid_name, msg.data.err);
              }
              break;
            case 'whatsapp_inbox_changed':
              // New WhatsApp message arrived; refresh only if this humanoid's view
              // has been opened this session.
              if (msg.data?.humanoid_name && store.whatsappList[msg.data.humanoid_name] !== undefined) {
                sendCommand('whatsapp_list', { humanoid_name: msg.data.humanoid_name });
              }
              break;
            case 'pipeline_output':
              if (msg.data?.tab_id && msg.data?.text) {
                store.appendPipelineOutput(msg.data.tab_id, msg.data.text);
              }
              break;
            case 'web_prompt':
              // A prompt was sent to a web pane's AI from outside the chat box
              // (`##mode web ai <prompt>`). Record it as a turn so it shows as a
              // human bubble in the Ask Rysh panel, just like a chat-box prompt.
              if (msg.data?.pane_id && msg.data?.prompt) {
                store.addBrowserPrompt(msg.data.pane_id, msg.data.prompt);
              }
              break;
            case 'web_activate':
              // `##mode new web` enabled web on a pane — switch its display to
              // web mode immediately (deterministic; doesn't wait for the app to
              // notice the snapshot's web_activate_seq bump). markWebActivated
              // opens a grace window so a stale layout-only snapshot arriving
              // right after this push can't clamp the pane back to shell.
              if (msg.data?.pane_id) {
                markWebActivated(msg.data.pane_id);
                // The push carries the binding (profile + url) so the embedded
                // browser can be created/navigated without depending on a snapshot
                // (which can arrive stale, leaving the browser blank).
                store.setWebBinding(msg.data.pane_id, msg.data.profile || '', msg.data.url || '');
                store.setInputMode(msg.data.pane_id, 'web');
              }
              break;
            case 'artifact_open':
              // E7-ART: `##artifact open <name>` — open that pane's artifact viewer. The name is validated
              // in handleArtifactMessage; an invalid one is dropped.
              handleArtifactMessage(msg);
              break;
            case 'web_deactivate':
              // `##mode delete web` disabled web on a pane — drop its display back
              // to shell immediately (deterministic; mirrors web_activate so web
              // display is fully push-driven and never inferred from a snapshot).
              if (msg.data?.pane_id) {
                markWebDeactivated(msg.data.pane_id);
                store.clearWebBinding(msg.data.pane_id);
                store.setInputMode(msg.data.pane_id, 'shell');
                // W12: in browser mode also tear down the pane's server-side
                // browser (the Electron path GCs its native view via syncAlive).
                if (!window.electronAPI) {
                  sendCommand('webpane_close', { pane_id: msg.data.pane_id });
                }
              }
              break;
            case 'import_cookies':
              // `##web import-google-session` extracted a Google login from a
              // real-Chrome jar and sent the cookies here; write them into the
              // profile's persistent session partition so web panes on it carry
              // the Google session (for third-party "Sign in with Google").
              // Profile-scoped, not pane-scoped — no store/display change.
              // DESKTOP-REMOTE c3 R-4: never from a remote daemon (it would write cookies into this Mac's profiles).
              if (remote || useStore.getState().remoteRoute) {
                console.warn('[web] import cookies is not available on a remote session');
                break;
              }
              if (msg.data?.profile && Array.isArray(msg.data?.cookies) && window.electronAPI) {
                window.electronAPI.webPane
                  .importCookies(msg.data.profile, msg.data.cookies)
                  .catch((e: unknown) => console.error('[web] importCookies failed:', e));
              }
              break;
            case 'browser_action': {
              // The AI's browser_action tool requested a DOM action on a web
              // pane. Execute it on the embedded WebContentsView (main process)
              // and reply with browser_result, which the sidecar routes back to
              // the waiting tool. Mirrors the approval_request round trip.
              const d = msg.data;
              const req = d?.request;
              if (d?.pane_id && req?.request_id && req?.action) {
                const reply = (r: { success: boolean; result?: unknown; error?: string; screenshot?: string }) =>
                  sendCommand('browser_result', {
                    pane_id: d.pane_id,
                    request_id: req.request_id,
                    success: r.success,
                    result: r.result ?? null,
                    error: r.error || '',
                    screenshot: r.screenshot || '',
                  });
                if (window.electronAPI) {
                  window.electronAPI.webPane
                    .executeAction(d.pane_id, req.action, req.params || {})
                    .then(reply)
                    .catch((e: unknown) =>
                      reply({ success: false, error: e instanceof Error ? e.message : String(e) })
                    );
                } else {
                  reply({ success: false, error: 'browser actions require the Rysh desktop app' });
                }
              }
              break;
            }
          }
        } catch {
          /* ignore parse errors */
        }
      };

      ws.onclose = (e?: CloseEvent) => {
        offRouteUp?.();
        if (unmounted) return;
        useStore.getState().setConnected(false);
        useStore.getState().setWs(null);
        resetTaskBoard();
        resetSharePresence();
        // WEB-FULL b1: 4401 is the relay session's end (token expiry, sign-out, the share's stop); no reconnect.
        if (share && e?.code === 4401) {
          relayEnded();
          return;
        }
        if (routeUp) {
          routeUp = false;
          connect();
          return;
        }
        // REMOTE-ROUTE: the route under this socket may be gone; the next connect probes again.
        if (viaRoute) routeFailed = true;
        reconnectTimerRef.current = setTimeout(connect, 2000);
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    // In Electron, wait for sidecar port to be set before connecting
    if (window.electronAPI) {
      const checkPort = () => {
        const port = useStore.getState().sidecarPort;
        if (port || useStore.getState().remoteRoute) {
          connect();
        } else {
          setTimeout(checkPort, 200);
        }
      };
      checkPort();
    } else {
      connect();
    }

    return () => {
      unmounted = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      if (hiddenTimerRef.current != null) clearTimeout(hiddenTimerRef.current);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      const ws = useStore.getState().ws;
      if (ws) ws.close();
    };
  }, []);
}
