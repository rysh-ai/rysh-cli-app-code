// C5-IOS door (security-lead ledger 536 DB-2): the text-only twin of ansiToHtml / buildOutputHtml / renderDiffHtml.
// Guest strings become React text nodes inside spans whose class and colour come from SGR numbers only, so no guest
// byte is ever parsed as HTML. Used when the mounting page sets textOnly (utils/serverBase).
import React from 'react';
import { collapseCarriageReturns } from './ansi';

const ANSI_COLORS_16 = [
  '#000000', '#e06c75', '#23d18b', '#e5c07b', '#3b8eea', '#d670d6', '#29b8db', '#d4d4d4',
  '#7f848e', '#f14c4c', '#3ee68b', '#f5f543', '#6cb6ff', '#ff8ae0', '#56d6f0', '#ffffff',
];

function xterm256ToHex(n: number): string {
  if (n < 16) return ANSI_COLORS_16[n];
  if (n < 232) {
    n -= 16;
    return '#' + [Math.floor(n / 36) * 51, Math.floor((n % 36) / 6) * 51, (n % 6) * 51].map((c) => c.toString(16).padStart(2, '0')).join('');
  }
  const v = 8 + (n - 232) * 10;
  return '#' + [v, v, v].map((c) => c.toString(16).padStart(2, '0')).join('');
}

const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map((c) => (c & 255).toString(16).padStart(2, '0')).join('');

export interface AnsiSegment {
  text: string;
  className?: string;
  color?: string;
  background?: string;
}

/** Strip every escape sequence ansiToHtml strips, plus any stray ESC, so only printable text is left. */
function plain(s: string): string {
  return s
    .replace(/\x1b\[[0-9;]*[A-HJKSTfhln]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[?][0-9;]*[hlr]/g, '')
    .replace(/\x1b[()][012AB]/g, '')
    .replace(/\x1b[=\\]?/g, '')
    .replace(/\r/g, '');
}

/** Split terminal text into styled segments (SGR codes as in ansiToHtml); every segment's text is plain. */
export function ansiSegments(text: string): AnsiSegment[] {
  if (!text) return [];
  // OSC strings (e.g. hyperlinks) go first so their payload is never shown or parsed.
  const src = text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '');
  const out: AnsiSegment[] = [];
  let fg: string | undefined, bg: string | undefined;
  let bold = false, dim = false, italic = false, underline = false, reverse = false, strike = false;
  const push = (chunk: string) => {
    const t = plain(chunk);
    if (!t) return;
    let eFg = fg, eBg = bg;
    if (reverse) [eFg, eBg] = [eBg || '#1e1e1e', eFg || '#d4d4d4'];
    const cls = [bold && 'ansi-bold', dim && 'ansi-dim', italic && 'ansi-italic', underline && 'ansi-underline', strike && 'ansi-strikethrough']
      .filter(Boolean)
      .join(' ');
    out.push({ text: t, ...(cls ? { className: cls } : {}), ...(eFg ? { color: eFg } : {}), ...(eBg ? { background: eBg } : {}) });
  };
  const re = /\x1b\[([0-9;]*)m/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    push(src.substring(last, m.index));
    last = m.index + m[0].length;
    const ps = m[1] ? m[1].split(';').map(Number) : [0];
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      if (p === 0) { fg = bg = undefined; bold = dim = italic = underline = reverse = strike = false; }
      else if (p === 1) bold = true;
      else if (p === 2) dim = true;
      else if (p === 3) italic = true;
      else if (p === 4) underline = true;
      else if (p === 7) reverse = true;
      else if (p === 9) strike = true;
      else if (p === 22) bold = dim = false;
      else if (p === 23) italic = false;
      else if (p === 24) underline = false;
      else if (p === 27) reverse = false;
      else if (p === 29) strike = false;
      else if (p >= 30 && p <= 37) fg = ANSI_COLORS_16[p - 30];
      else if (p === 39) fg = undefined;
      else if (p >= 40 && p <= 47) bg = ANSI_COLORS_16[p - 40];
      else if (p === 49) bg = undefined;
      else if (p >= 90 && p <= 97) fg = ANSI_COLORS_16[p - 82];
      else if (p >= 100 && p <= 107) bg = ANSI_COLORS_16[p - 92];
      else if (p === 38 || p === 48) {
        let c: string | undefined;
        if (ps[i + 1] === 5 && i + 2 < ps.length) { c = xterm256ToHex(ps[i + 2] & 255); i += 2; }
        else if (ps[i + 1] === 2 && i + 4 < ps.length) { c = hex(ps[i + 2], ps[i + 3], ps[i + 4]); i += 4; }
        if (c) { if (p === 38) fg = c; else bg = c; }
      }
    }
  }
  push(src.substring(last));
  return out;
}

/** One run of terminal text as React spans (text children only). */
export function AnsiText({ text }: { text: string }) {
  return (
    <>
      {ansiSegments(text).map((s, i) =>
        s.className || s.color || s.background ? (
          <span key={i} className={s.className} style={{ color: s.color, background: s.background }}>{s.text}</span>
        ) : (
          <React.Fragment key={i}>{s.text}</React.Fragment>
        )
      )}
    </>
  );
}

/** Pane output as React nodes: buildOutputHtml's lines (carriage returns collapsed, \x02 prompt echo right-aligned). */
export function OutputText({ output }: { output: string }) {
  const lines = output.split('\n');
  return (
    <>
      {lines.map((raw, i) => {
        const line = collapseCarriageReturns(raw);
        const nl = i < lines.length - 1 ? '\n' : '';
        return line.startsWith('\x02') ? (
          <React.Fragment key={i}>
            <div style={{ textAlign: 'right', color: '#5fafff', fontWeight: 'bold' }}><AnsiText text={line.substring(1)} /></div>
            {nl}
          </React.Fragment>
        ) : (
          <React.Fragment key={i}><AnsiText text={line} />{nl}</React.Fragment>
        );
      })}
    </>
  );
}

/** A unified diff as React nodes (renderDiffHtml's colours). */
export function DiffText({ diff }: { diff: string }) {
  const lines = diff.split('\n');
  return (
    <>
      {lines.map((line, i) => {
        const nl = i < lines.length - 1 ? '\n' : '';
        const cls = line.startsWith('+') ? 'text-green-400' : line.startsWith('-') ? 'text-red-400' : undefined;
        return <React.Fragment key={i}>{cls ? <span className={cls}>{line}</span> : line}{nl}</React.Fragment>;
      })}
    </>
  );
}
