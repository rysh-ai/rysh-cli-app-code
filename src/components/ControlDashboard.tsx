import React, { useEffect, useRef } from 'react';
import { useStore } from '../store';
import { sendCommand, sendControlStatus } from '../utils/commands';
import { ChannelsView } from './ChannelsView';
import { PairingsView } from './PairingsView';
import { HumanoidsView } from './HumanoidsView';
import { PackagesView } from './PackagesView';
import { UsageHistoryView } from './UsageHistoryView';
import { EmailThreadsView } from './EmailThreadsView';
import { TeamInsightsView } from './TeamInsightsView';
import { DevicesView } from './DevicesView';
import { PortsView } from './PortsView';
import { IssuesView } from './IssuesView';
import { LanDoorView } from './LanDoorView';
import { TaskBoard } from '../taskboard/TaskBoard';
import { useTaskBoardReady } from '../taskboard/available';
import type { DashboardTab } from '../types';

/**
 * WS5 control dashboard shell (design 005 §4.7): a slide-over hosting the
 * Channels (DB1), Pairings (DB2), and Humanoids (DB3) tabs. Views are visible
 * in read-only mode too; mutating buttons only render when the server reports
 * control mode enabled (DB4) — and the server independently rejects mutations
 * when it isn't.
 */

const TABS: { id: DashboardTab; label: string }[] = [
  { id: 'channels', label: 'Channels' },
  { id: 'pairings', label: 'Pairings' },
  { id: 'humanoids', label: 'Humanoids' },
  // TB task board (S2): workspace-wide, like the three above (desktop 11-13).
  { id: 'tasks', label: 'Tasks' },
  { id: 'packages', label: 'Packages' },
  // E6-HIST H-4 (design 096): this machine's agent usage (desktop bridge, else the web route).
  { id: 'usage', label: 'Usage' },
  // EM-CONV b: e-mail threads per customer, drafts wait for the human yes.
  { id: 'email', label: 'E-mail' },
  // TEAM-INSIGHTS: the workspace's members by week (server insights, through the local rysh; admins only).
  { id: 'insights', label: 'Team' },
  // Design 119 S1: browsers and phones signed in to the web UI.
  { id: 'devices', label: 'Devices' },
  // Design 120 S2: ports the panes listen on; a forward opens only here (ledger 1296).
  { id: 'ports', label: 'Ports' },
  // ISSUE-BROWSE: open issues of the connected ticket hosts, with assign-to-rysh in control mode.
  { id: 'issues', label: 'Issues' },
  // Design 147 LAN-DOOR intake: pair with another machine's lan door (desktop app only).
  { id: 'lan', label: 'LAN' },
];

export const ControlDashboard = React.memo(function ControlDashboard() {
  const showDashboard = useStore((s) => s.showDashboard);
  const toggleDashboard = useStore((s) => s.toggleDashboard);
  const dashboardTab = useStore((s) => s.dashboardTab);
  const setDashboardTab = useStore((s) => s.setDashboardTab);
  const controlEnabled = useStore((s) => s.controlEnabled);
  const connected = useStore((s) => s.connected);
  // TB: no Tasks tab until this daemon answers task_command (an older daemon ignores it).
  const tasksReady = useTaskBoardReady((s) => s.ready);

  // Refresh the roster (which carries live ChannelStatus) while open.
  useEffect(() => {
    if (!showDashboard || !connected) return;
    sendControlStatus();
    sendCommand('humanoid_list');
    const timer = setInterval(() => sendCommand('humanoid_list'), 3000);
    return () => clearInterval(timer);
  }, [showDashboard, connected]);

  // CTL-CLOSE: Escape closes the panel, unless it was typed in a pane outside it (a terminal keeps its Escape).
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showDashboard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const at = document.activeElement;
      if (at && at !== document.body && !panelRef.current?.contains(at)) return;
      toggleDashboard();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showDashboard, toggleDashboard]);

  if (!showDashboard) return null;

  return (
    <div
      ref={panelRef}
      // CTL-LAYOUT (founder bug 12-21): grows with a wide window (560-960 px), never past the screen edge.
      // CTL-CLOSE: titlebar-no-drag, or on macOS the window drag strip above takes the clicks on the header (the X).
      className="titlebar-no-drag fixed top-0 right-0 h-full z-[210] flex flex-col w-[clamp(560px,45vw,960px)] max-w-[100vw]"
      style={{ backgroundColor: '#252525', borderLeft: '2px solid #00d7d7' }}
    >
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-3 border-b border-[#333] shrink-0">
        <h2 className="text-[#ffffaf] font-bold text-[15px]">rysh control</h2>
        <span
          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
            controlEnabled ? 'bg-[#005f00] text-[#87ff87]' : 'bg-[#333] text-[#808080]'
          }`}
          title={
            controlEnabled
              ? 'Control mode enabled (RYSH_WEB_CONTROL) — mutations allowed, loopback bind'
              : 'Read-only — start the web server with RYSH_WEB_CONTROL=1 to enable controls'
          }
        >
          {controlEnabled ? 'control' : 'read-only'}
        </span>
        <span className="flex-1" />
        <button
          onClick={toggleDashboard}
          aria-label="Close control panel"
          className="text-[#888] hover:text-[#fff] text-[18px] leading-none px-1 transition-colors"
        >
          &times;
        </button>
      </div>

      {/* Tabs: wrap onto more rows, so every tab stays reachable at any panel width (CTL-LAYOUT). */}
      <div className="flex flex-wrap items-center gap-1 px-3 py-2 border-b border-[#333] shrink-0">
        {TABS.filter((tab) => (tab.id !== 'tasks' || tasksReady) && (tab.id !== 'lan' || !!window.electronAPI?.lan)).map((tab) => (
          <button
            key={tab.id}
            onClick={() => setDashboardTab(tab.id)}
            className={`px-3 py-1 rounded text-[12px] whitespace-nowrap transition-colors ${
              dashboardTab === tab.id
                ? 'bg-[#5f5f87] text-[#ffffaf] font-bold'
                : 'text-[#8a8a8a] hover:text-[#bbb] hover:bg-[#2a2a2a]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Active view */}
      <div className="flex-1 min-h-0 overflow-auto px-3 py-3">
        {dashboardTab === 'channels' && <ChannelsView />}
        {dashboardTab === 'pairings' && <PairingsView />}
        {dashboardTab === 'humanoids' && <HumanoidsView />}
        {dashboardTab === 'tasks' && tasksReady && <TaskBoard />}
        {dashboardTab === 'packages' && <PackagesView />}
        {dashboardTab === 'usage' && <UsageHistoryView />}
        {dashboardTab === 'email' && <EmailThreadsView />}
        {dashboardTab === 'insights' && <TeamInsightsView />}
        {dashboardTab === 'devices' && <DevicesView />}
        {dashboardTab === 'ports' && <PortsView />}
        {dashboardTab === 'issues' && <IssuesView />}
        {dashboardTab === 'lan' && <LanDoorView />}
      </div>
    </div>
  );
});
