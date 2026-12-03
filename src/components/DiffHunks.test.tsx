import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DiffHunks } from './DiffHunks';
import type { DiffHunk } from '../utils/diffApi';

// Sprint 0.2.20 G3a panel part 1: one file's hunks, read-only. The text comes
// from the agent's worktree, so it is rendered as text nodes only (never as
// HTML); the daemon has already replaced control characters except tab.

const hunk: DiffHunk = {
  header: '@@ -1,3 +1,3 @@ func main()',
  old_start: 1,
  old_lines: 3,
  new_start: 1,
  new_lines: 3,
  lines: [
    { k: ' ', o: 1, n: 1, t: 'package main' },
    { k: '-', o: 2, t: 'old <b>line</b>' },
    { k: '+', n: 2, t: 'new <img src=x onerror=alert(1)> line' },
    { k: ' ', o: 3, n: 3, t: '\tindented' },
  ],
};

describe('DiffHunks', () => {
  it('shows each hunk header and every line with its old/new numbers', () => {
    render(<DiffHunks hunks={[hunk]} />);
    expect(screen.getByText('@@ -1,3 +1,3 @@ func main()')).toBeInTheDocument();
    const rows = screen.getAllByTestId('diff-line');
    expect(rows).toHaveLength(4);
    expect(rows[1].getAttribute('data-kind')).toBe('del');
    expect(rows[2].getAttribute('data-kind')).toBe('add');
    expect(rows[0].getAttribute('data-kind')).toBe('ctx');
    expect(rows[1].textContent).toContain('2');
    expect(rows[2].textContent).toContain('2');
  });

  it('renders worktree text as text, never as HTML', () => {
    const { container } = render(<DiffHunks hunks={[hunk]} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText('new <img src=x onerror=alert(1)> line')).toBeInTheDocument();
    expect(screen.getByText('old <b>line</b>')).toBeInTheDocument();
  });

  it('keeps tabs and leading spaces (pre-wrapped)', () => {
    render(<DiffHunks hunks={[hunk]} />);
    const el = screen.getByText((_, node) => node?.textContent === '\tindented' && node.tagName === 'SPAN');
    expect(el.className).toContain('whitespace-pre');
  });

  it('nothing to show is an explicit empty state', () => {
    render(<DiffHunks hunks={[]} />);
    expect(screen.getByText(/no changes/i)).toBeInTheDocument();
  });
});
