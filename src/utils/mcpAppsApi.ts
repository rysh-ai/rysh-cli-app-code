import { apiFetch } from './auth';

// MCP-APPS (T3-REST G6, rysh-cli mcp-apps): the connected MCP servers' tools that have an interactive UI (the MCP
// Apps extension). The daemon reads the tool's ui:// document BEFORE it runs the tool, and hands back both; the
// server's credentials stay in the daemon's MCP client.
//   GET  /api/control/mcp-apps       -> {apps:[{server,tool,description?,resource}]} (read, any mode)
//   POST /api/control/mcp-apps/open  {server,tool,args?} -> {app,server,tool,resource,html,input,result} (control mode)
//   POST /api/control/mcp-apps/call  {app,tool,args?} -> {result} (control mode; app = the id the open returned,
//                                    so a call reaches the opened app's own server only)
// Refusals: 403 (no control mode), 409 refused, 404 not found, 503 MCP off, 502 the server failed: {error,message}.

export interface McpApp {
  server: string;
  tool: string;
  description?: string;
  resource: string;
}

export interface McpAppView {
  app: string;
  server: string;
  tool: string;
  resource: string;
  html: string;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
}

export class McpAppsError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const APP_ID = /^[0-9a-f]{32}$/;

async function fail(resp: Response): Promise<McpAppsError> {
  let msg = resp.status === 403 ? 'MCP apps run tools: they need control mode on this session.' : `the daemon answered ${resp.status}`;
  try {
    const j = (await resp.json()) as { message?: unknown };
    if (resp.status !== 403 && typeof j?.message === 'string' && j.message.trim()) msg = j.message.trim().slice(0, 300);
  } catch {
    // keep the status line
  }
  return new McpAppsError(resp.status, msg);
}

const str = (v: unknown): v is string => typeof v === 'string' && v !== '';
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function asApp(v: unknown): McpApp | null {
  if (!obj(v) || !str(v.server) || !str(v.tool) || !str(v.resource)) return null;
  const a: McpApp = { server: v.server, tool: v.tool, resource: v.resource };
  if (str(v.description)) a.description = v.description;
  return a;
}

async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  const resp = await apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!resp.ok) throw await fail(resp);
  const j = (await resp.json()) as unknown;
  if (!obj(j)) throw new McpAppsError(resp.status, 'the daemon answered no object');
  return j;
}

export async function listMcpApps(): Promise<McpApp[]> {
  const resp = await apiFetch('/api/control/mcp-apps');
  if (!resp.ok) throw await fail(resp);
  const j = (await resp.json()) as { apps?: unknown };
  return Array.isArray(j?.apps) ? j.apps.map(asApp).filter((a): a is McpApp => a !== null) : [];
}

export async function openMcpApp(server: string, tool: string, args: Record<string, unknown> = {}): Promise<McpAppView> {
  const v = await post('/api/control/mcp-apps/open', { server, tool, args });
  if (!str(v.app) || !APP_ID.test(v.app) || !str(v.html) || !str(v.resource) || v.server !== server || v.tool !== tool) {
    throw new McpAppsError(200, 'the daemon answered no app for that tool');
  }
  return {
    app: v.app,
    server,
    tool,
    resource: v.resource,
    html: v.html,
    input: obj(v.input) ? v.input : {},
    result: obj(v.result) ? v.result : {},
  };
}

export async function callMcpAppTool(app: string, tool: string, args: unknown = {}): Promise<Record<string, unknown>> {
  const v = await post('/api/control/mcp-apps/call', { app, tool, args: obj(args) ? args : {} });
  return obj(v.result) ? v.result : {};
}
