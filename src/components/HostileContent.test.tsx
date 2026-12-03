import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ansiToHtml, buildOutputHtml } from '../utils/ansi';
import { renderDiffHtml } from '../utils/diff';

// FL-3 W-1 (security-lead ledger 426, on boat-web's relay PASS): the touch UI vendored on rysh.ai/fleet shows a
// sandbox's files and terminal, and both are attacker-controlled. Everything that reaches the page must be text:
// the file viewer renders text in a <pre> and images only as <img> data URIs; terminal and chat output go through
// ansiToHtml (escape first, then colour spans from numbers only); diffs escape each line. A hostile payload must
// never become an element, an attribute or a script.

configure({ asyncUtilTimeout: 30_000 });
const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../utils/auth', () => ({ apiFetch }));
import { FileBrowser } from './FileBrowser';

const HOSTILE = [
  '<img src=x onerror="window.__pwned=1">',
  '<script>window.__pwned=1</script>',
  '"><svg onload=window.__pwned=1>',
  '<a href="javascript:window.__pwned=1">x</a>',
  '<iframe srcdoc="<script>parent.__pwned=1</script>"></iframe>',
  '&lt;script&gt; already escaped',
];

/** Parse an HTML string the way the components do and list every element and attribute it made. */
function made(html: string) {
  const host = document.createElement('div');
  host.innerHTML = html;
  const tags = [...host.querySelectorAll('*')].map((e) => e.tagName.toLowerCase());
  const attrs = [...host.querySelectorAll('*')].flatMap((e) => [...e.attributes].map((a) => a.name));
  return { tags, attrs, text: host.textContent ?? '' };
}

describe('terminal and chat output (ansiToHtml, buildOutputHtml)', () => {
  it.each(HOSTILE)('stays text: %s', (payload) => {
    for (const html of [ansiToHtml(payload), ansiToHtml(`\x1b[31m${payload}\x1b[0m`), buildOutputHtml(`a\n\x02${payload}\n${payload}`)]) {
      const m = made(html);
      expect(m.tags.every((t) => t === 'span' || t === 'div'), m.tags.join(',')).toBe(true);
      expect(m.attrs.every((a) => a === 'style'), m.attrs.join(',')).toBe(true);
      expect(m.text).toContain(payload);
    }
  });

  it('colour codes cannot carry markup: only numbers become style values', () => {
    const html = ansiToHtml('\x1b[38;2;1;2;3"onmouseover=x;48;5;999mtext\x1b[0m');
    const m = made(html);
    expect(m.attrs.every((a) => a === 'style')).toBe(true);
    expect(html).not.toMatch(/onmouseover=x[^;]*"/);
  });
});

describe('diffs (renderDiffHtml)', () => {
  it.each(HOSTILE)('stays text: %s', (payload) => {
    const m = made(renderDiffHtml(`+${payload}\n-${payload}\n ${payload}`));
    expect(m.tags.every((t) => t === 'span')).toBe(true);
    expect(m.attrs.every((a) => a === 'class')).toBe(true);
  });
});

describe('the file viewer', () => {
  beforeEach(() => apiFetch.mockReset());
  const reply = (...bodies: unknown[]) => {
    for (const body of bodies) apiFetch.mockImplementationOnce(() => Promise.resolve({ json: () => Promise.resolve(body) }));
  };
  const file = (over: Record<string, unknown>) => ({ name: 'evil.txt', kind: 'file', size: 10, mtime_ms: 0, content_class: 'text', mime: 'text/plain', ...over });

  it('a hostile text file is shown as text in a <pre>', async () => {
    const payload = HOSTILE.join('\n');
    reply({ ok: true, root: '/w', path: '', entries: [file({})] }, { ok: true, content_class: 'text', data: payload, offset: 0, length: payload.length, total: payload.length, eof: true });
    render(<FileBrowser paneId="p" onClose={vi.fn()} />);
    fireEvent.click((await screen.findByText('evil.txt')).closest('button') as HTMLElement);
    const pre = await waitFor(() => {
      const el = document.querySelector('pre');
      if (!el || !el.textContent?.includes('onerror')) throw new Error('not yet');
      return el;
    });
    expect(pre.textContent).toContain('<script>window.__pwned=1</script>');
    expect(document.querySelector('script, iframe, svg[onload], img[onerror], a[href^="javascript:"]')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('a hostile mime cannot add attributes to the image', async () => {
    reply(
      { ok: true, root: '/w', path: '', entries: [file({ name: 'evil.png', content_class: 'image', mime: 'image/png' })] },
      { ok: true, content_class: 'image', mime: 'image/png" onerror="window.__pwned=1', data: 'AAAA' },
    );
    render(<FileBrowser paneId="p" onClose={vi.fn()} />);
    fireEvent.click((await screen.findByText('evil.png')).closest('button') as HTMLElement);
    const img = (await screen.findByRole('img')) as HTMLImageElement;
    expect([...img.attributes].map((a) => a.name).sort()).toEqual(['alt', 'class', 'src']);
    expect(img.getAttribute('src')?.startsWith('data:')).toBe(true);
  });
});
