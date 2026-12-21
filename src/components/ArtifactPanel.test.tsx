import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// E7-ART viewer (out/e7-art-design.md I-1, I-5; security-lead ledger 488 ART-4): the artifact renders only in an
// <iframe sandbox="" srcdoc>; the name is shown as text; a bad name from the socket is ignored; a reply whose
// name differs from the one asked for is an error.

const apiFetch = vi.fn();
vi.mock('../utils/auth', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

import { ArtifactPanel } from './ArtifactPanel';
import { PaneBox } from './PaneBox';
import { handleArtifactMessage } from '../utils/artifactApi';
import { useStore } from '../store';
import { MobileUIContext } from '../mobileUIContext';
import type { PaneSnapshot } from '../types';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const json = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) }) as Response;

const EVIL_TITLE = '<title><img src=x onerror=alert(1)></title>';

let docs: Record<string, { name: string; size: number; html: string }>;
beforeEach(() => {
  docs = {
    'report.html': { name: 'report.html', size: 10, html: `<html><head>${EVIL_TITLE}</head><body><p>hi</p><script>parent.x=1</script></body></html>` },
  };
  apiFetch.mockImplementation(async (path: string) => {
    const m = /^\/api\/panes\/([^/]+)\/artifacts(?:\/(.+))?$/.exec(path);
    if (!m) return json({ error: 'no' }, 404);
    if (!m[2]) return json({ artifacts: [{ name: 'report.html', size: 10, mtime: '2026-11-22T17:00:00Z' }, { name: 'other.html', size: 3, mtime: '2026-11-22T17:00:00Z' }] });
    const d = docs[decodeURIComponent(m[2])];
    return d ? json(d) : json({ error: 'not found' }, 404);
  });
});
afterEach(() => {
  apiFetch.mockReset();
  act(() => useStore.setState({ snapshot: null } as never));
});

const frame = () => document.querySelector('iframe');

describe('ArtifactPanel', () => {
  it('lists the pane artifacts by name, as text', async () => {
    render(<ArtifactPanel paneId="p1" />);
    expect(await screen.findByRole('button', { name: 'report.html' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'other.html' })).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/api/panes/p1/artifacts');
  });

  it('renders the opened artifact in an iframe with sandbox="" exactly, no-referrer and srcdoc (I-1)', async () => {
    render(<ArtifactPanel paneId="p1" name="report.html" />);
    await waitFor(() => expect(frame()).not.toBeNull());
    const f = frame()!;
    expect(f.getAttribute('sandbox')).toBe('');
    expect(f.hasAttribute('allow')).toBe(false); // jsdom has no HTMLIFrameElement.sandbox token list
    expect(f.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(f.getAttribute('title')).toBe('report.html');
    const srcdoc = f.getAttribute('srcdoc') ?? '';
    expect(srcdoc.startsWith('<!doctype html>')).toBe(true);
    expect(srcdoc).toContain('Content-Security-Policy');
    expect(srcdoc).toContain('<p>hi</p>');
    // the script stays in the document but cannot run: no allow-scripts token
    expect(srcdoc).toContain('<script>');
    expect(f.getAttribute('src')).toBeNull();
    expect(apiFetch).toHaveBeenCalledWith('/api/panes/p1/artifacts/report.html');
  });

  it('a markup <title> never reaches the DOM outside srcdoc (ART-4)', async () => {
    render(<ArtifactPanel paneId="p1" name="report.html" />);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(document.querySelectorAll('img').length).toBe(0);
    expect(document.querySelectorAll('title').length).toBe(0);
    // Everything outside the iframe's srcdoc attribute: no trace of the artifact markup.
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('iframe').forEach((n) => n.removeAttribute('srcdoc'));
    expect(clone.innerHTML).not.toContain('onerror');
    expect(clone.textContent).not.toContain('onerror');
  });

  it('opens an artifact clicked in the list', async () => {
    render(<ArtifactPanel paneId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'report.html' }));
    await waitFor(() => expect(frame()?.getAttribute('title')).toBe('report.html'));
  });

  it('a reply whose name differs from the requested one is an error, nothing is rendered (I-5)', async () => {
    docs['report.html'] = { name: 'other.html', size: 1, html: '<p>swapped</p>' };
    render(<ArtifactPanel paneId="p1" name="report.html" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/name/i);
    expect(frame()).toBeNull();
  });

  it('a requested name that fails the pattern is never fetched', async () => {
    render(<ArtifactPanel paneId="p1" name="../x.html" />);
    await screen.findByRole('button', { name: 'report.html' });
    expect(apiFetch).not.toHaveBeenCalledWith(expect.stringContaining('x.html'));
    expect(frame()).toBeNull();
  });

  it('list entries with an invalid name are not shown', async () => {
    apiFetch.mockImplementation(async () => json({ artifacts: [{ name: '<b>x</b>.html', size: 1, mtime: '' }, { name: 'ok.html', size: 1, mtime: '' }] }));
    render(<ArtifactPanel paneId="p1" />);
    expect(await screen.findByRole('button', { name: 'ok.html' })).toBeInTheDocument();
    expect(screen.queryByText(/<b>/)).not.toBeInTheDocument();
    expect(document.querySelectorAll('b').length).toBe(0);
  });
});

// T3-7: on a phone the artifact gets the full width: the list stacks above the frame, with touch-size rows.
describe('ArtifactPanel in the phone UI', () => {
  const mobile = (ui: JSX.Element) => <MobileUIContext.Provider value={true}>{ui}</MobileUIContext.Provider>;

  it('stacks the list above a full-width frame', async () => {
    render(mobile(<ArtifactPanel paneId="p1" name="report.html" />));
    await waitFor(() => expect(frame()).not.toBeNull());
    const body = screen.getByTestId('artifact-body');
    expect(body.className).toMatch(/\bflex-col\b/);
    const list = body.querySelector('ul')!;
    expect(list.className).not.toMatch(/w-\[30%\]/);
    expect(list.className).toMatch(/\bw-full\b/);
    expect(frame()!.parentElement!.className).toMatch(/\bw-full\b/);
  });

  it('gives list rows a 44px touch target', async () => {
    render(mobile(<ArtifactPanel paneId="p1" />));
    const row = await screen.findByRole('button', { name: 'report.html' });
    expect(row.className).toMatch(/min-h-\[44px\]/);
  });

  it('keeps the desktop layout outside the phone UI', async () => {
    render(<ArtifactPanel paneId="p1" name="report.html" />);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(screen.getByTestId('artifact-body').className).not.toMatch(/\bflex-col\b/);
  });
});

const pane = { id: 'p1', title: 'claude', flex: 1, mode: 'shell', output: '', status: '', last_command: '', provider_name: '' } as PaneSnapshot;
const box = () => <PaneBox pane={pane} isActive={false} inputMode={'shell' as never} pipelineActive={false} />;

describe('artifact_open from the socket', () => {
  it('opens the panel on that artifact for that pane', async () => {
    render(box());
    act(() => {
      expect(handleArtifactMessage({ type: 'artifact_open', data: { pane_id: 'p1', name: 'report.html' } })).toBe(true);
    });
    await waitFor(() => expect(frame()?.getAttribute('title')).toBe('report.html'));
    expect(frame()!.getAttribute('sandbox')).toBe('');
  });

  it.each(['../x.html', 'X.html', 'a/b.html', '', 'report.htm'])('ignores a bad name %j', async (name) => {
    render(box());
    act(() => {
      handleArtifactMessage({ type: 'artifact_open', data: { pane_id: 'p1', name } });
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(frame()).toBeNull();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('ignores a message for another pane', async () => {
    render(box());
    act(() => {
      handleArtifactMessage({ type: 'artifact_open', data: { pane_id: 'p2', name: 'report.html' } });
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(frame()).toBeNull();
  });

  it('is not claimed for other message types', () => {
    expect(handleArtifactMessage({ type: 'web_activate', data: { pane_id: 'p1' } })).toBe(false);
  });
});

// MCP-APPS (T3-REST G6): the panel's second view lists the MCP Apps; an app renders in its own frame type
// (McpAppFrame, sandbox="allow-scripts"), never in the artifact frame, which keeps sandbox="" (CW-CL-4a).
describe('ArtifactPanel MCP apps view', () => {
  it('switches to the MCP apps list and back to the artifacts', async () => {
    apiFetch.mockImplementation(async (path: string) =>
      path === '/api/control/mcp-apps'
        ? json({ apps: [{ server: 'charts', tool: 'show_chart', resource: 'ui://charts/main' }] })
        : json({ artifacts: [{ name: 'report.html', size: 10, mtime: '2026-11-22T17:00:00Z' }] })
    );
    render(<ArtifactPanel paneId="p1" />);
    expect(await screen.findByText('report.html')).toBeTruthy();
    const tab = screen.getByRole('button', { name: /mcp apps/i });
    expect(tab.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(tab);
    expect(await screen.findByText('charts/show_chart')).toBeTruthy();
    expect(tab.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('report.html')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^artifacts$/i }));
    expect(await screen.findByText('report.html')).toBeTruthy();
  });
});
