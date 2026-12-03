import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PaneBox } from './PaneBox';
import { useStore } from '../store';
import type { PaneSnapshot } from '../types';

// Sprint 0.2.20 G3a: the review panel opens from a "Review" button in the
// title bar of a pane that has a worktree to review (the daemon resolves its
// directory from review.dir, agent.cwd or fleet.worktree meta).

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

vi.mock('./DiffPanel', () => ({
  DiffPanel: ({ paneId, onClose }: { paneId: string; onClose?: () => void }) => (
    <div data-testid="diff-panel">
      review of {paneId}
      <button type="button" onClick={onClose}>
        close panel
      </button>
    </div>
  ),
}));

const paneWith = (meta?: Record<string, string>) =>
  ({ id: 'p1', title: 'claude', flex: 1, mode: 'shell', output: '', status: '', last_command: '', provider_name: '', meta }) as PaneSnapshot;

afterEach(() => {
  act(() => useStore.setState({ snapshot: null }));
});

describe('PaneBox Review', () => {
  it.each([['agent.cwd'], ['review.dir'], ['fleet.worktree']])('a pane with %s offers Review, which opens and closes the panel', (key) => {
    render(<PaneBox pane={paneWith({ [key]: '/w' })} isActive={false} inputMode={'shell' as never} pipelineActive={false} />);
    fireEvent.click(screen.getByRole('button', { name: /^review$/i }));
    expect(screen.getByTestId('diff-panel').textContent).toContain('review of p1');
    fireEvent.click(screen.getByRole('button', { name: /close panel/i }));
    expect(screen.queryByTestId('diff-panel')).not.toBeInTheDocument();
  });

  it('a plain pane has no Review button', () => {
    render(<PaneBox pane={paneWith({})} isActive={false} inputMode={'shell' as never} pipelineActive={false} />);
    expect(screen.queryByRole('button', { name: /^review$/i })).not.toBeInTheDocument();
  });
});

// SC-E4: a pane with a worktree also offers Revert, and it shares the strip with Review.
describe('PaneBox revert (SC-E4)', () => {
  it('offers Revert beside Review; opening Revert closes Review', () => {
    const p = { id: 'p1', title: 'claude', flex: 1, mode: 'shell', output: '', status: '', last_command: '', provider_name: '', meta: { 'agent.cwd': '/w' } } as never;
    render(<PaneBox pane={p} isActive={false} inputMode={'shell' as never} pipelineActive={false} />);
    expect(screen.getByRole('button', { name: 'Revert' })).toBeInTheDocument();
    const noAgent = { id: 'p2', title: 'sh', flex: 1, mode: 'shell', output: '', status: '', last_command: '', provider_name: '' } as never;
    render(<PaneBox pane={noAgent} isActive={false} inputMode={'shell' as never} pipelineActive={false} />);
    expect(screen.getAllByRole('button', { name: 'Revert' })).toHaveLength(1);
  });
});
