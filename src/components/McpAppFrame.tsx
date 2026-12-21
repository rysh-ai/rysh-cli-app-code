import { useEffect, useMemo, useRef, useState } from 'react';
import { callMcpAppTool, type McpAppView } from '../utils/mcpAppsApi';
import { buildMcpAppSrcdoc } from '../utils/mcpAppDoc';

// MCP-APPS (T3-REST G6): one opened MCP App. Its own frame type, separate from the artifact frame (CW-CL-4a):
//   - sandbox="allow-scripts" EXACTLY: scripts run, but the origin is opaque (no allow-same-origin: no cookies,
//     storage or parent DOM) and there are no forms, popups, modals, downloads or top navigation;
//   - the srcdoc carries MCP_APP_CSP first (no network source at all); the desktop belt cancels every subframe
//     request on top, and McpAppsSection opens apps in the desktop app only;
//   - the host bridge (MCP Apps JSON-RPC over postMessage) answers only messages whose source is THIS frame's
//     window, and only these methods: ui/initialize, ui/notifications/initialized (then the tool input and result
//     go to the app), ui/notifications/size-changed, and tools/call. tools/call runs only in control mode and goes
//     to the daemon by the app id of the open, so it reaches the opened app's own server; the app cannot name
//     another. Every other request is -32601. Nothing the app sends is rendered as HTML here.
//   - a second load of the frame means it navigated away from our document: the bridge stops for good.

const PROTOCOL = '2026-01-26';
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 2000;

type Msg = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

const isId = (v: unknown): v is string | number => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function McpAppFrame({ view, canCall }: { view: McpAppView; canCall: boolean }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const loads = useRef(0);
  const [gone, setGone] = useState(false);
  const goneRef = useRef(false);
  const [height, setHeight] = useState(360);
  const live = useRef({ view, canCall });
  live.current = { view, canCall };
  const srcdoc = useMemo(() => buildMcpAppSrcdoc(view.html), [view.html]);

  useEffect(() => {
    goneRef.current = false;
    loads.current = 0;
    setGone(false);
    const frame = frameRef.current;
    const send = (m: Record<string, unknown>) => {
      if (goneRef.current) return;
      frame?.contentWindow?.postMessage({ jsonrpc: '2.0', ...m }, '*');
    };
    const reply = (id: string | number, result: unknown) => send({ id, result });
    const error = (id: string | number, code: number, message: string) => send({ id, error: { code, message } });

    const onMessage = (e: MessageEvent) => {
      const win = frame?.contentWindow;
      if (goneRef.current || !win || e.source !== win || e.origin !== 'null') return;
      const m = e.data as Msg;
      if (!obj(m) || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return;
      const { view: v, canCall: can } = live.current;
      const params = obj(m.params) ? m.params : {};
      if (!isId(m.id)) {
        // Notifications.
        if (m.method === 'ui/notifications/initialized') {
          send({ method: 'ui/notifications/tool-input', params: { arguments: v.input } });
          send({ method: 'ui/notifications/tool-result', params: v.result });
        } else if (m.method === 'ui/notifications/size-changed' && typeof params.height === 'number' && Number.isFinite(params.height)) {
          setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(params.height))));
        }
        return;
      }
      const id = m.id;
      switch (m.method) {
        case 'ui/initialize':
          reply(id, {
            protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL,
            hostInfo: { name: 'rysh', version: '1' },
            hostCapabilities: can ? { serverTools: {} } : {},
            hostContext: { theme: 'dark', displayMode: 'inline' },
          });
          return;
        case 'tools/call': {
          if (!can) {
            error(id, -32000, 'Tool calls from an MCP app need control mode on this session.');
            return;
          }
          if (typeof params.name !== 'string' || !params.name) {
            error(id, -32602, 'tools/call needs a tool name');
            return;
          }
          // The server is never the app's to choose: the call names the app id of this open.
          callMcpAppTool(v.app, params.name, obj(params.arguments) ? params.arguments : {}).then(
            (result) => reply(id, result),
            (err: unknown) => error(id, -32000, err instanceof Error ? err.message : String(err))
          );
          return;
        }
        default:
          error(id, -32601, `method not found: ${m.method.slice(0, 80)}`);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [view.app]);

  const onLoad = () => {
    loads.current += 1;
    if (loads.current > 1) {
      goneRef.current = true;
      setGone(true);
    }
  };

  const name = `${view.server}/${view.tool}`;
  return (
    <div className="flex min-h-0 flex-col">
      {gone && (
        <div role="alert" className="bg-[#3a1f00] px-2 py-1 text-[#ffd7af]">
          The app navigated away from its page; its bridge to rysh is closed. Open it again to use it.
        </div>
      )}
      <iframe
        key={view.app}
        ref={frameRef}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={srcdoc}
        title={name}
        onLoad={onLoad}
        style={{ height }}
        className="w-full border-0 bg-white"
      />
    </div>
  );
}
