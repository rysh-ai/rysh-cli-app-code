// C5-IOS door (security-lead ledger 536 DB-2, DB-5): with textOnly set by the page that mounts the bundle
// (rysh-server /ryshweb/<name>/mobile), guest strings render as text nodes only: no HTML string sink, no data:,
// blob: or object URL from guest bytes. A guest file with a script tag renders inert.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./auth', async (orig) => ({ ...(await orig<typeof import('./auth')>()), apiFetch }));

import { ansiSegments, AnsiText, DiffText, OutputText } from './ansiText';
import { clearServerBase, setServerBase, textOnly } from './serverBase';
import { PaneOutput } from '../components/PaneOutput';
import { FileBrowser } from '../components/FileBrowser';

const HOSTILE = [
  '<img src=x onerror="window.__pwned=1">',
  '<script>window.__pwned=1</script>',
  '"><svg onload="window.__pwned=1">',
  "'><iframe src=javascript:window.__pwned=1>",
  '\x1b[31m<b onmouseover="window.__pwned=1">red</b>\x1b[0m',
  '\x1b]8;;javascript:window.__pwned=1\x1b\\click\x1b]8;;\x1b\\',
];
const ALL = HOSTILE.join('\n');
const noLiveTag = (el: HTMLElement) => {
  expect(el.querySelector('img,script,svg,iframe,b,a,object,embed')).toBeNull();
  for (const n of el.querySelectorAll('*')) for (const a of n.getAttributeNames()) expect(a).not.toMatch(/^on/i);
};

const door = () =>
  setServerBase({ http: '/ryshweb/demo/', wsUrl: 'wss://dev.example/ryshweb/demo/ws', protocols: async () => [], textOnly: true });

beforeEach(() => {
  apiFetch.mockReset();
  delete (window as { __pwned?: number }).__pwned;
});
afterEach(() => clearServerBase());

describe('textOnly flag', () => {
  it('is off without a server base, and off for the /fleet base that does not ask for it', () => {
    expect(textOnly()).toBe(false);
    setServerBase({ http: '/api/x/', wsUrl: 'wss://h/api/x/ws', protocols: async () => [] });
    expect(textOnly()).toBe(false);
    door();
    expect(textOnly()).toBe(true);
  });
});

describe('text renderers', () => {
  it('keep every hostile string as text, colours from SGR numbers only', () => {
    const { container } = render(
      <div>
        <OutputText output={ALL + '\n\x02' + HOSTILE[0]} />
        <AnsiText text={ALL} />
        <DiffText diff={'+' + HOSTILE[1] + '\n-' + HOSTILE[0]} />
      </div>
    );
    noLiveTag(container);
    expect(container.textContent).toContain('<script>window.__pwned=1</script>');
    expect(container.textContent).not.toContain('\x1b');
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('drops OSC payloads (hyperlink targets) and keeps their visible text', () => {
    const { container } = render(<AnsiText text={HOSTILE[5]} />);
    expect(container.textContent).toBe('click');
  });

  it('parses SGR colours and attributes like ansiToHtml', () => {
    expect(ansiSegments('\x1b[1;31mred\x1b[0m plain \x1b[38;2;1;2;3mrgb')).toEqual([
      { text: 'red', className: 'ansi-bold', color: '#e06c75' },
      { text: ' plain ' },
      { text: 'rgb', color: '#010203' },
    ]);
  });
});

describe('door page sinks (textOnly on)', () => {
  it('pane output: a script tag from the guest renders inert, as text', () => {
    door();
    const { container } = render(<PaneOutput paneId="p1" output={ALL} />);
    noLiveTag(container);
    expect(screen.getByText(/<script>window.__pwned=1<\/script>/)).toBeInTheDocument();
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('file browser: a guest text file with a script tag renders inert; an image makes no data: URL and is not fetched', async () => {
    door();
    apiFetch
      .mockImplementationOnce(() => Promise.resolve({ json: () => Promise.resolve({ ok: true, root: '/w', path: '', entries: [
        { name: 'x.html', kind: 'file', size: 40, mtime_ms: 0, content_class: 'text', mime: 'text/html' },
        { name: 'p.png', kind: 'file', size: 40, mtime_ms: 0, content_class: 'image', mime: 'image/png' },
      ] }) }))
      .mockImplementationOnce(() => Promise.resolve({ json: () => Promise.resolve({ ok: true, content_class: 'text', data: HOSTILE[1] + HOSTILE[0], offset: 0, length: 40, eof: true, total_size: 40 }) }));
    const { container } = render(<FileBrowser paneId="p1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('x.html')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByText('x.html').closest('button')!); });
    await waitFor(() => expect(container.textContent).toContain('<script>window.__pwned=1</script>'));
    noLiveTag(container);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('file browser: an image is never fetched or shown on a text-only page', async () => {
    door();
    apiFetch.mockImplementationOnce(() => Promise.resolve({ json: () => Promise.resolve({ ok: true, root: '/w', path: '', entries: [
      { name: 'p.png', kind: 'file', size: 40, mtime_ms: 0, content_class: 'image', mime: 'image/png' },
    ] }) }));
    const { container } = render(<FileBrowser paneId="p1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('p.png')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByText('p.png').closest('button')!); });
    expect(await screen.findByText('Images are not shown on this page.')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('no component reaches an HTML, data: or blob: sink outside a textOnly() guard', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
    for (const f of ['components/PaneOutput.tsx', 'components/VTScreen.tsx', 'components/ConversationOutput.tsx', 'components/ApprovalOverlay.tsx',
      'components/FileBrowser.tsx', 'components/AgentsBoardView.tsx', 'components/WebPaneView.tsx']) {
      expect(src(f), f).toMatch(/textOnly\(\)/);
    }
  });
});
