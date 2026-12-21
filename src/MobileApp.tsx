import { useEffect, useState } from 'react';
import { NotifyToggle, PaneReplyFromUrl } from './push/PushControls';
import { useWebBridge } from './hooks/useWebBridge';
import { useWebSocket } from './hooks/useWebSocket';
import { useVisualViewport } from './hooks/useVisualViewport';
import { ModeTabBar } from './components/ModeTabBar';
import { FileBrowser } from './components/FileBrowser';
import { ApprovalOverlay } from './components/ApprovalOverlay';
import { ApprovalsInbox } from './components/ApprovalsInbox';
import { PaneCopyButton } from './components/PaneCopyButton';
import { useStore } from './store';
import { sendCommand } from './utils/commands';
import { PaneBox } from './components/PaneBox';
import { MobileUIContext } from './mobileUIContext';
import {
  rehydratePane,
  resolveOutput,
  buildConversationMessages,
  findPaneInTab,
} from './components/Body';
import type { TabSnapshot, PaneSnapshot, InputMode } from './types';
import { UntrustedBanner } from './components/UntrustedBanner';
import { TaskBoard } from './taskboard/TaskBoard';
import { PortsFromUrl } from './components/PortsFromUrl';
import { MergeSection } from './components/MergeSection';
import { PaneModelPicker } from './components/PaneModelPicker';
import { ArchivedPanes } from './components/ArchivedPanes';
import { archivePane } from './utils/archiveApi';
import { readMobileLink } from './utils/mobileLink';
import type { WorkspaceAction } from './taskboard/workspace';

// C5-REMOTE W4 (cli-core + security-lead ledger 484, 11-22): from the phone, a task workspace can be made (new) and
// archived; start, restore and PR merge stay on the desktop app. The daemon enforces it; the phone shows only these.
const PHONE_WORKSPACE_ACTIONS: readonly WorkspaceAction[] = ['archive'];

// MobileApp — the small-screen UI served at /mobile/.
//
// A phone can't usefully render the desktop's column/stack layout, so instead of
// squeezing every pane onto one screen this is a three-level drill-down:
//
//   Tabs  ─tap→  Panes (in that tab)  ─tap→  Pane (full-screen)
//
// It reuses the exact same data plane as the desktop web UI: useWebSocket() opens
// the one content-plane socket (full snapshot + per-pane deltas), and the pane
// screen renders the shared <PaneBox> via the same rehydrate/resolve helpers that
// Body.tsx uses. Selecting a tab/pane also focuses it on the daemon so input,
// snapshots and raw-mode key routing all line up.

type View = 'tabs' | 'panes' | 'pane' | 'tasks';

function paneLabel(p: PaneSnapshot): string {
  return p.given_name || p.title || p.id.slice(0, 8);
}

function modeLabel(m: InputMode): string {
  switch (m) {
    case 'shell':
      return 'Shell';
    case 'prompt':
      return 'AI';
    case 'rysh':
      return 'Rysh';
    case 'chat':
      return 'Chat';
    case 'external':
      return 'External';
    case 'web':
      return 'Web';
    default:
      return m || 'Shell';
  }
}

// C5-REMOTE W2: a built-in AI run is stopped by Ctrl+C on the desktop (PaneInput agenticInFlight), and a phone
// keyboard has no Ctrl. Same test as PaneInput: the daemon stamps "[agentic] <phase>"; done/error means finished.
function agenticRunning(p: PaneSnapshot): boolean {
  const status = p.status || '';
  return status.includes('[agentic]') && !status.includes('done') && !status.includes('error');
}

function countPanes(tab: TabSnapshot): number {
  let n = 0;
  for (const lane of tab.lanes || [])
    for (const g of lane.pane_groups || []) n += (g.panes || []).length;
  return n;
}

function TopBar({
  title,
  subtitle,
  onBack,
  connected,
  actions,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  connected: boolean;
  actions?: React.ReactNode;
}) {
  return (
    <div className="shrink-0 flex items-center gap-2 h-12 px-3 bg-[#222] border-b border-[#333] select-none">
      {onBack ? (
        <button
          onClick={onBack}
          className="text-[#9a9aaf] hover:text-white active:text-white text-[26px] leading-none px-2 -ml-2"
          aria-label="Back"
        >
          {'‹'}
        </button>
      ) : (
        <span className="text-[#00d7d7] font-bold text-[15px] px-1">rysh</span>
      )}
      <span className="flex-1 min-w-0">
        <span className="block font-bold text-[14px] text-white truncate leading-tight">{title}</span>
        {subtitle && <span className="block text-[11px] text-[#808080] truncate leading-tight">{subtitle}</span>}
      </span>
      {actions}
      <span
        className={`w-2.5 h-2.5 rounded-full shrink-0 ${connected ? 'bg-[#00d75f]' : 'bg-[#ff5f5f]'}`}
        title={connected ? 'connected' : 'disconnected'}
      />
    </div>
  );
}

function Row({
  active,
  activeColor,
  title,
  subtitle,
  badge,
  onClick,
}: {
  active: boolean;
  activeColor: string;
  title: string;
  subtitle?: string;
  badge?: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="w-full flex items-center gap-3 px-4 py-3.5 border-b border-[#2a2a2a] text-left active:bg-[#2a2a2a]"
    >
      <span className={`w-1.5 h-9 rounded shrink-0 ${active ? activeColor : 'bg-transparent'}`} />
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-2">
          {badge && <span className="text-[10px] text-[#808080] shrink-0 font-mono">{badge}</span>}
          <span className="text-[15px] text-white truncate">{title}</span>
        </span>
        {subtitle && <span className="block text-[12px] text-[#808080] truncate">{subtitle}</span>}
      </span>
      <span className="text-[#666] text-[20px] shrink-0">{'›'}</span>
    </button>
  );
}

export default function MobileApp() {
  // Soft-keyboard avoidance (rysh-mobile's KeyboardAvoidingView, web analog):
  // size the screen to the VISUAL viewport, not 100vh. When the keyboard
  // opens, visualViewport.height shrinks → the pane view shrinks above the
  // keyboard → usePaneResize re-fits the PTY, so an interactive app (claude)
  // redraws with its input line visible instead of hidden under the keyboard.
  const { height: vvHeight } = useVisualViewport();
  const screenStyle = { height: vvHeight > 0 ? `${vvHeight}px` : '100vh' };
  return (
    <>
      {/* An untrusted workspace (rysh-cli WT-3) says so on every screen: the
          phone runs only the daemon, like the desktop (sprint 0.2.20). It is a
          block in the page above the screen, not a fixed layer: on a phone its
          text wraps to several lines, and as a layer it covered the first tab
          row so tab 1 could not be tapped (CW-E10, 11-28). */}
      <div className="flex flex-col w-screen overflow-hidden" style={screenStyle}>
        <UntrustedBanner />
        <div className="flex-1 min-h-0">
          <MobileScreens />
        </div>
      </div>
      {/* A gated tool blocks the agent until someone answers it, and the phone
          is often the surface that is actually to hand. The overlay sits
          OUTSIDE the drill-down so an approval is answerable from the tab list
          or the pane list — not only after navigating to the pane that raised
          it, which is a request nobody answers. Same component the desktop
          mounts (App.tsx), so both surfaces answer through one path. */}
      <ApprovalOverlay />
      <ApprovalsInbox />
      {/* W5: "agent needs you" notifications in this browser, and the reply a click opens. */}
      <NotifyToggle />
      <PaneReplyFromUrl />
      {/* PREVIEW a: the phone entry #ports?preview=<port> (token-free; the phone opens its own forward). */}
      <PortsFromUrl />
    </>
  );
}

function MobileScreens() {
  // W9 /api/env in browser mode (capabilities, incl. W5 push); a no-op in Electron.
  useWebBridge();
  useWebSocket();

  const snapshot = useStore((s) => s.snapshot);
  const connected = useStore((s) => s.connected);
  const paneContent = useStore((s) => s.paneContent);
  const paneVT = useStore((s) => s.paneVT);
  const paneInputModes = useStore((s) => s.paneInputModes);
  const pipelineOutputs = useStore((s) => s.pipelineOutputs);
  const effectiveActiveID = useStore((s) => s.getEffectiveActivePaneID());
  const getInputMode = (id: string): InputMode => paneInputModes[id] || 'shell';

  const [view, setView] = useState<View>('tabs');
  const [selectedTabId, setSelectedTabId] = useState('');
  const [selectedPaneId, setSelectedPaneId] = useState('');
  // PHONE-REVIEW (rysh-mobile design R2): a /mobile?pane=<id>[&review=1] link from the phone app opens that pane (and its
  // Review strip) once, when the first snapshot holding it arrives; the query is then dropped so a reload does not
  // reopen it. reviewFromLink names the pane whose strip opens; it is cleared when another pane is opened.
  const [linkDone, setLinkDone] = useState(false);
  const [reviewFromLink, setReviewFromLink] = useState('');
  // File browser overlay (pane screen 📁 button), keyed off the open pane.
  const [showFiles, setShowFiles] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [archiveProblem, setArchiveProblem] = useState('');
  const setInputMode = useStore((s) => s.setInputMode);

  // Every screen fills the column MobileApp sizes to the visual viewport.

  const tabs = snapshot?.tabs || [];
  const workspaces = snapshot?.workspaces || [];
  const activeWorkspace = snapshot?.active_workspace ?? 0;
  const selectedTab = tabs.find((t) => t.id === selectedTabId) || null;

  // Keep navigation valid as snapshots arrive: if the selected tab/pane vanishes
  // (closed elsewhere, workspace switch), fall back to the nearest valid level
  // instead of rendering a dead screen.
  useEffect(() => {
    if (view === 'panes' && selectedTabId && !tabs.some((t) => t.id === selectedTabId)) {
      setView('tabs');
    } else if (view === 'pane') {
      const t = tabs.find((x) => x.id === selectedTabId);
      if (!t) setView('tabs');
      else if (!findPaneInTab(t, selectedPaneId)) setView('panes');
    }
  }, [snapshot, view, selectedTabId, selectedPaneId, tabs]);

  useEffect(() => {
    if (linkDone || !snapshot) return;
    setLinkDone(true);
    const link = readMobileLink(window.location.search, tabs);
    if (window.location.search) window.history.replaceState(window.history.state, '', window.location.pathname);
    if (!link) return;
    // As openPane: line up the daemon's tab and pane, so input goes to the pane on screen.
    const idx = tabs.findIndex((x) => x.id === link.tabId);
    if (idx >= 0) sendCommand('focus_tab_index', { index: idx });
    sendCommand('focus_pane_by_id', { id: link.paneId });
    useStore.getState().focusPane(link.paneId);
    setSelectedTabId(link.tabId);
    setSelectedPaneId(link.paneId);
    setReviewFromLink(link.review ? link.paneId : '');
    setView('pane');
  }, [linkDone, snapshot, tabs]);

  function openTab(t: TabSnapshot) {
    const idx = tabs.findIndex((x) => x.id === t.id);
    if (idx >= 0) sendCommand('focus_tab_index', { index: idx });
    setSelectedTabId(t.id);
    setView('panes');
  }

  function openPane(paneId: string) {
    // Line up the daemon's active tab first, then focus the pane — so submit_input,
    // snapshots and raw-mode keystrokes all target this pane.
    const idx = tabs.findIndex((x) => x.id === selectedTabId);
    if (idx >= 0) sendCommand('focus_tab_index', { index: idx });
    sendCommand('focus_pane_by_id', { id: paneId });
    // Tapping a pane names it outright, so claim focus here rather than waiting
    // on the daemon — and last, so it also closes the follow window that
    // focus_tab_index just armed (this tap is the newer, more specific intent).
    useStore.getState().focusPane(paneId);
    setSelectedPaneId(paneId);
    setReviewFromLink('');
    setShowFiles(false);
    setView('pane');
  }

  if (!snapshot) {
    return (
      <div className="flex flex-col h-full w-full bg-[#1e1e1e] text-[#d4d4d4]">
        <TopBar title="rysh" connected={connected} />
        <div className="flex-1 flex items-center justify-center text-[#666] text-[14px]">
          {connected ? 'Loading workspace…' : 'Connecting to rysh…'}
        </div>
      </div>
    );
  }

  // ── Tasks and task workspaces ────────────────────────────────────────────
  if (view === 'tasks') {
    return (
      <div className="flex flex-col h-full w-full bg-[#1e1e1e] text-[#d4d4d4] overflow-hidden">
        <TopBar title="Tasks" onBack={() => setView('tabs')} connected={connected} />
        <div className="flex-1 min-h-0 overflow-y-auto">
          <MobileUIContext.Provider value>
            <TaskBoard workspaceActions={PHONE_WORKSPACE_ACTIONS} />
          </MobileUIContext.Provider>
        </div>
      </div>
    );
  }

  // ── Pane screen ──────────────────────────────────────────────────────────
  if (view === 'pane' && selectedTab) {
    const found = findPaneInTab(selectedTab, selectedPaneId);
    return (
      <div
        className="flex flex-col h-full w-full bg-[#1e1e1e] text-[#d4d4d4] overflow-hidden"
      >
        <TopBar
          title={found ? paneLabel(found) : 'pane'}
          subtitle={selectedTab.title}
          onBack={() => {
            setShowFiles(false);
            setShowMerge(false);
            setView('panes');
          }}
          connected={connected}
          actions={
            found ? (
              <>
                {/* Out of the pane, onto this device — the direction a phone
                    cannot get any other way (no mouse selection, no scrollback). */}
                {agenticRunning(found) && (
                  <button
                    type="button"
                    onClick={() => sendCommand('agentic_cancel', { pane_id: found.id })}
                    className="text-[13px] px-2 py-0.5 rounded bg-[#5f1e1e] border border-[#ff5f5f] text-white active:bg-[#7a2a2a]"
                    aria-label="Stop the AI run"
                  >
                    Stop
                  </button>
                )}
                <PaneCopyButton pane={found} inputMode={getInputMode(found.id)} />
                {/* ARCH: hide this pane (agent chat) from the lists; it keeps running and Unarchive brings it back. */}
                <button
                  type="button"
                  onClick={() => {
                    setArchiveProblem('');
                    archivePane(found.id).then(
                      () => { setShowFiles(false); setShowMerge(false); setView('panes'); },
                      (e: unknown) => setArchiveProblem(e instanceof Error ? e.message : 'That did not go through.'),
                    );
                  }}
                  className="text-[13px] px-2 py-0.5 rounded bg-[#333] border border-[#555] active:bg-[#444]"
                  aria-label="Archive this pane"
                >
                  Archive
                </button>
                {/* C5-REMOTE: the pane's pull request and the C2 merge gate, the desktop's own MergeSection.
                    The daemon decides whether this door may merge (owner_door_only until cli-core widens it). */}
                <button
                  type="button"
                  onClick={() => setShowMerge((v) => !v)}
                  className="text-[13px] px-2 py-0.5 rounded bg-[#333] border border-[#555] active:bg-[#444]"
                  aria-label="Pull request"
                  aria-pressed={showMerge}
                >
                  PR
                </button>
                <button
                  type="button"
                  onClick={() => setShowFiles(true)}
                  className="text-[18px] px-1.5 py-0.5 rounded bg-[#333] border border-[#555] active:bg-[#444]"
                  aria-label="Browse files"
                >
                  📁
                </button>
              </>
            ) : undefined
          }
        />
        {found && (
          <ModeTabBar
            active={getInputMode(found.id)}
            onChange={(m) => setInputMode(found.id, m)}
            enabledModes={found.enabled_modes}
          />
        )}
        {archiveProblem && <p role="alert" className="px-2 py-1 text-[13px] text-[#ff8787]">{archiveProblem}</p>}
        {found && <PaneModelPicker pane={found} models={snapshot?.llm_models} />}
        {found && showMerge && (
          <section aria-label="Pull request and merge" className="max-h-[60vh] overflow-auto border-b border-[#333] p-2">
            <MergeSection paneId={found.id} />
          </section>
        )}
        {found && showFiles && (
          <FileBrowser paneId={found.id} onClose={() => setShowFiles(false)} />
        )}
        <div className="flex-1 min-h-0 flex flex-col p-1">
          {found ? (
            (() => {
              const rp = rehydratePane(found, paneContent[found.id], paneVT[found.id]);
              const inputMode = getInputMode(rp.id);
              const pipelineActive = !!selectedTab.pipeline_active && rp.id === effectiveActiveID;
              const pipelineOut =
                (selectedTab.pipeline_output || '') + (pipelineOutputs[selectedTab.id] || '');
              const output = resolveOutput(rp, inputMode, pipelineActive, pipelineOut);
              const conv = buildConversationMessages(rp, inputMode);
              const paneForBox = output !== rp.output ? { ...rp, output } : rp;
              return (
                // Phone-only adjustments in shared components (PaneInput's
                // >=16px font against iOS focus-zoom).
                <MobileUIContext.Provider value>
                  <PaneBox
                    pane={paneForBox}
                    isActive
                    inputMode={inputMode}
                    pipelineActive={pipelineActive}
                    conversationMessages={conv}
                    initialReviewOpen={reviewFromLink === rp.id}
                  />
                </MobileUIContext.Provider>
              );
            })()
          ) : (
            <div className="flex-1 flex items-center justify-center text-[#666]">pane not found</div>
          )}
        </div>
      </div>
    );
  }

  // ── Panes list ───────────────────────────────────────────────────────────
  if (view === 'panes' && selectedTab) {
    return (
      <div className="flex flex-col h-full w-full bg-[#1e1e1e] text-[#d4d4d4] overflow-hidden">
        <TopBar
          title={selectedTab.title || 'tab'}
          subtitle={`${countPanes(selectedTab)} panes`}
          onBack={() => setView('tabs')}
          connected={connected}
        />
        <div className="flex-1 overflow-y-auto">
          {(selectedTab.lanes || []).map((lane, li) => (
            <div key={lane.id}>
              <div className="px-4 pt-3 pb-1 text-[11px] uppercase tracking-wide text-[#6a6a8a] select-none">
                {lane.name || `column ${li + 1}`}
              </div>
              {(lane.pane_groups || []).map((g) =>
                (g.panes || []).map((p, pos) => {
                  const total = (g.panes || []).length;
                  return (
                    <Row
                      key={p.id}
                      active={p.id === effectiveActiveID}
                      activeColor="bg-[#00d75f]"
                      title={paneLabel(p)}
                      subtitle={`${modeLabel(getInputMode(p.id))} · ${p.status || 'idle'}`}
                      badge={total > 1 ? `[${pos + 1}/${total}]` : undefined}
                      onClick={() => openPane(p.id)}
                    />
                  );
                })
              )}
            </div>
          ))}
          <button
            onClick={() => {
              const idx = tabs.findIndex((x) => x.id === selectedTabId);
              if (idx >= 0) sendCommand('focus_tab_index', { index: idx });
              sendCommand('create_pane');
            }}
            className="w-full px-4 py-3 text-left text-[13px] text-[#666] active:bg-[#2a2a2a] border-b border-dashed border-[#333]"
          >
            + new pane
          </button>
        </div>
      </div>
    );
  }

  // ── Tabs list (default) ──────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full w-full bg-[#1e1e1e] text-[#d4d4d4] overflow-hidden">
      <TopBar title="Tabs" connected={connected} />
      <div className="flex-1 overflow-y-auto">
        {/* C5-REMOTE W1: the desktop Header's workspace switcher, on the phone: same list (snapshot.workspaces) and
            the same switch_workspace command. */}
        {workspaces.length > 1 && (
          <div role="group" aria-label="Workspaces" className="border-b border-[#333]">
            {workspaces.map((name, i) => (
              <Row
                key={`ws-${i}`}
                active={i === activeWorkspace}
                activeColor="bg-[#d7af00]"
                title={name}
                subtitle={i === activeWorkspace ? 'workspace (open)' : 'workspace'}
                onClick={() => {
                  if (i !== activeWorkspace) sendCommand('switch_workspace', { index: i });
                }}
              />
            ))}
          </div>
        )}
        {tabs.map((t) => {
          const n = countPanes(t);
          return (
            <Row
              key={t.id}
              active={t.id === snapshot.active_tab_id}
              activeColor="bg-[#00d7d7]"
              title={t.title || 'tab'}
              subtitle={`${n} pane${n === 1 ? '' : 's'}`}
              onClick={() => openTab(t)}
            />
          );
        })}
        <button
          onClick={() => sendCommand('create_tab')}
          className="w-full px-4 py-3 text-left text-[13px] text-[#666] active:bg-[#2a2a2a] border-b border-dashed border-[#333]"
        >
          + new tab
        </button>
        <Row active={false} activeColor="" title="Tasks and workspaces" subtitle="new, archive, claim" onClick={() => setView('tasks')} />
        <ArchivedPanes />
      </div>
    </div>
  );
}
