// FL-3 (rr-order-211; security-lead ledger 426 condition FL3-1): the touch web UI renders relayed sandbox data on the
// rysh.ai origin, and that data is attacker-controlled. Every HTML sink must render text (escaped) and every link
// built from data must be http(s) only. Trace of the sinks: out/web-fl3-call-trace-2026-11-19.md (root).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ansiToHtml, buildOutputHtml } from './ansi';
import { renderDiffHtml } from './diff';
import { httpUrl } from './safeUrl';

const HOSTILE = [
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '"><svg onload=alert(1)>',
  "'><iframe src=javascript:alert(1)>",
  '\x1b[31m<b onmouseover=alert(1)>red</b>\x1b[0m',
  '\x1b]8;;javascript:alert(1)\x1b\\click\x1b]8;;\x1b\\',
];

const noLiveTag = (html: string) => {
  expect(html).not.toMatch(/<(img|script|svg|iframe|b|a)\b/i);
  expect(html).not.toMatch(/<[^>]*\son[a-z]+=/i);
};

describe('FL3-1 HTML sinks render hostile text as text', () => {
  it('ansiToHtml escapes tags and attributes; colours come from numbers only', () => {
    for (const h of HOSTILE) noLiveTag(ansiToHtml(h));
    expect(ansiToHtml('\x1b[38;2;1;2;3m<x>')).toContain('&lt;x&gt;');
    expect(ansiToHtml('\x1b[38;2;1;2;3m<x>')).not.toMatch(/style="[^"]*[<>'(][^"]*"/);
  });

  it('buildOutputHtml (pane output) escapes every line', () => {
    for (const h of HOSTILE) noLiveTag(buildOutputHtml(h + '\n> ' + h));
  });

  it('renderDiffHtml escapes every line', () => {
    for (const h of HOSTILE) noLiveTag(renderDiffHtml('+' + h + '\n-' + h + '\n ' + h));
  });
});

describe('FL3-1 links built from data are http(s) only', () => {
  it('httpUrl keeps http and https, drops every other scheme', () => {
    expect(httpUrl('https://discord.com/oauth2/authorize?client_id=1')).toBe('https://discord.com/oauth2/authorize?client_id=1');
    expect(httpUrl('http://localhost:3000/x')).toBe('http://localhost:3000/x');
    for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>', 'vbscript:x', 'file:///etc/passwd', '//evil.example/x', '/relative', '', 'https://user:pw@x.example/']) {
      expect(httpUrl(bad), bad).toBe('');
    }
  });

  it('the two unguarded link sinks now go through httpUrl', () => {
    const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
    expect(src('components/RemoteSetupView.tsx')).toMatch(/httpUrl\(link\.url\)/);
    expect(src('components/WebPaneView.tsx')).toMatch(/httpUrl\(webUrl\)/);
  });
});
