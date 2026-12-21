import { ConnectStatusToast } from './components/ConnectStatusToast';
import { NotifyToggle, PaneReplyFromUrl } from './push/PushControls';
import { useEffect } from 'react';
import { useWebSocket } from './hooks/useWebSocket';
import { useKeyboard } from './hooks/useKeyboard';
import { useElectronBridge } from './hooks/useElectronBridge';
import { useNeedsYouNotify } from './hooks/useNeedsYouNotify';
import { useWebBridge } from './hooks/useWebBridge';
import { useClipboard } from './hooks/useClipboard';
import { useStore } from './store';
import { Header } from './components/Header';
import { TabBar, useTabBarVertical } from './components/TabBar';
import { Body } from './components/Body';
import { Footer } from './components/Footer';
import { ModeOverlay } from './components/ModeOverlay';
import { ApprovalOverlay } from './components/ApprovalOverlay';
import { ApprovalsInbox } from './components/ApprovalsInbox';
import { ConnectionStatus } from './components/ConnectionStatus';
import { AgentPanel } from './components/AgentPanel';
import { HumanoidPanel } from './components/HumanoidPanel';
import { SharePanel } from './components/SharePanel';
import { ContextMenu } from './components/ContextMenu';
import { WelcomeScreen } from './components/WelcomeScreen';
import { ControlDashboard } from './components/ControlDashboard';
import { PortsFromUrl } from './components/PortsFromUrl';
import { UntrustedBanner } from './components/UntrustedBanner';

export default function App() {
  useElectronBridge();
  useNeedsYouNotify();
  useWebBridge();
  useWebSocket();
  useKeyboard();
  useClipboard();

  const showAgentPanel = useStore((s) => s.showAgentPanel);
  const showHumanoidPanel = useStore((s) => s.showHumanoidPanel);
  const showSharePanel = useStore((s) => s.showSharePanel);
  // Empty state: no workspace loaded (fresh instance, Close Workspace, or
  // Detach). No daemon runs here — the welcome screen is the whole UI. In a
  // plain browser (no electronAPI) there is no workspace concept; skip it.
  const workspacePath = useStore((s) => s.workspacePath);
  const workspaceBooting = useStore((s) => s.workspaceBooting);
  const showWelcome = !!window.electronAPI && !workspacePath;

  // Vertical tab bar (rysh-cli 408a9a8): the tab strip leaves the header and
  // becomes a column on the left edge of the body. It sits INSIDE the body row
  // rather than beside <Header>, so the panes' measured width — which is what
  // usePaneResize claims as the PTY size and what WebPaneView hands the native
  // web views as bounds — shrinks by the column automatically.
  const tabBarVertical = useTabBarVertical();

  // GC native web views: a WebContentsView is kept alive only while its pane
  // still has web enabled (a profile bound). Cycling input modes preserves the
  // binding (and the live page), so cycling web→shell→…→web re-attaches the same
  // page; ##mode delete web or closing the pane drops the binding and tears it down.
  const snapshot = useStore((s) => s.snapshot);
  useEffect(() => {
    if (!window.electronAPI || !snapshot) return;
    const keep: string[] = [];
    for (const tab of snapshot.tabs || [])
      for (const lane of tab.lanes || [])
        for (const g of lane.pane_groups || [])
          for (const p of g.panes || [])
            // A web meeting pane (design 043) holds a native view too, bound by
            // its meeting.* meta rather than a web profile.
            if (p.web_profile || (p.pane_type === 'meeting' && p.meta?.['meeting.kind'] === 'web')) keep.push(p.id);
    window.electronAPI.webPane.syncAlive(keep);
  }, [snapshot]);

  if (showWelcome && workspaceBooting) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#1e1e1e] text-sm text-gray-400" role="status">
        Starting rysh…
      </div>
    );
  }

  if (showWelcome) {
    return <WelcomeScreen />;
  }

  return (
    <div id="app" className="flex flex-col h-screen w-screen">
      <Header />
      <UntrustedBanner />
      <div className="flex-1 flex overflow-hidden relative">
        {tabBarVertical && <TabBar orientation="vertical" />}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          <Body />
        </div>
        {showAgentPanel && <AgentPanel />}
        {showHumanoidPanel && <HumanoidPanel />}
        {showSharePanel && <SharePanel />}
      </div>
      <Footer />
      <ConnectionStatus />
      <ModeOverlay />
      <ApprovalOverlay />
      <ApprovalsInbox />
      {/* W5: "agent needs you" notifications in this browser, and the reply a click opens. */}
      <NotifyToggle />
      <PaneReplyFromUrl />
      <PortsFromUrl />
      <ConnectStatusToast />
      <ContextMenu />
      <ControlDashboard />
    </div>
  );
}
