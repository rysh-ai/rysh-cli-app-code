import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { listMcpApps, openMcpApp, type McpApp, type McpAppView } from '../utils/mcpAppsApi';
import { McpAppFrame } from './McpAppFrame';

// MCP-APPS (T3-REST G6): the connected MCP servers' tools that have an interactive UI, and the one open app.
// Opening runs the tool, so the button is there in control mode only. An app's frame runs scripts, and only the
// desktop app's belt (electron/artifactBelt.ts) keeps that frame's own navigations off the network, so apps open in
// the desktop app only; the web and phone UI list them. Names and descriptions are text nodes.

const isDesktop = () => typeof window !== 'undefined' && typeof window.electronAPI !== 'undefined';

export function McpAppsSection() {
  const controlEnabled = useStore((s) => s.controlEnabled);
  const desktop = isDesktop();
  const [apps, setApps] = useState<McpApp[] | null>(null);
  const [view, setView] = useState<McpAppView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    listMcpApps().then(
      (l) => live && setApps(l),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e))
    );
    return () => {
      live = false;
    };
  }, []);

  const open = (a: McpApp) => {
    const name = `${a.server}/${a.tool}`;
    setBusy(name);
    setError(null);
    openMcpApp(a.server, a.tool).then(
      (v) => {
        setView(v);
        setBusy(null);
      },
      (e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setBusy(null);
      }
    );
  };

  return (
    <div data-testid="mcp-apps" className="flex min-h-0 flex-1 flex-col overflow-auto">
      {error && (
        <div role="alert" className="bg-[#3a1f00] px-2 py-1 text-[#ffd7af]">
          {error}
        </div>
      )}
      {!desktop && <div className="px-2 py-1 text-[#808080]">MCP apps open in the rysh desktop app only.</div>}
      {desktop && !controlEnabled && <div className="px-2 py-1 text-[#808080]">Opening an MCP app runs its tool: turn on control mode.</div>}
      <ul className="py-1 font-mono">
        {apps?.map((a) => {
          const name = `${a.server}/${a.tool}`;
          return (
            <li key={name} className="flex items-center gap-2 px-2 py-px">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{name}</span>
                {a.description && <span className="block truncate text-[#808080]">{a.description}</span>}
              </span>
              {desktop && controlEnabled && (
                <button
                  type="button"
                  aria-label={`Open ${name}`}
                  disabled={busy !== null}
                  onClick={() => open(a)}
                  className="shrink-0 rounded border border-[#444] px-2 text-[#d0d0d0] hover:bg-[#2a2a2a] disabled:opacity-50"
                >
                  {busy === name ? 'Opening…' : 'Open'}
                </button>
              )}
            </li>
          );
        })}
        {apps && apps.length === 0 && <li className="px-2 text-[#808080]">no MCP apps: no connected server has a tool with a UI</li>}
      </ul>
      {view && (
        <div className="border-t border-[#333]">
          <div className="flex items-center justify-between px-2 py-1">
            <span className="truncate text-[#bcbcbc]">
              {view.server}/{view.tool}
            </span>
            <button type="button" aria-label="Close the app" onClick={() => setView(null)} className="px-1 text-[#888] hover:text-white">
              {'×'}
            </button>
          </div>
          <McpAppFrame view={view} canCall={controlEnabled} />
        </div>
      )}
    </div>
  );
}
