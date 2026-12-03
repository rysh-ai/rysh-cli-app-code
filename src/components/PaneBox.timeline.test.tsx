import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PaneBox } from './PaneBox';
import { useStore } from '../store';
import type { PaneSnapshot } from '../types';

// Sprint 0.2.21 TL: the Timeline button shows only when this connection's daemon answered the timeline probe
// (store.timelineSupported === true; utils/timeline.ts). Unknown (null) or an older daemon (false): no button.

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

vi.mock('./TimelinePanel', () => ({
  TimelinePanel: ({ paneId, onClose }: { paneId: string; onClose?: () => void }) => (
    <div data-testid="timeline-panel">
      timeline of {paneId}
      <button type="button" onClick={onClose}>
        close timeline
      </button>
    </div>
  ),
}));
vi.mock('./DiffPanel', () => ({
  DiffPanel: ({ paneId }: { paneId: string }) => <div data-testid="diff-panel">review of {paneId}</div>,
}));

const pane = (meta?: Record<string, string>) =>
  ({ id: 'p1', title: 'claude', flex: 1, mode: 'shell', output: '', status: '', last_command: '', provider_name: '', meta }) as PaneSnapshot;
const box = (meta?: Record<string, string>) => <PaneBox pane={pane(meta)} isActive={false} inputMode={'shell' as never} pipelineActive={false} />;

afterEach(() => {
  act(() => useStore.setState({ snapshot: null, timelineSupported: null } as never));
});

describe('PaneBox Timeline', () => {
  it.each([[null], [false]])('no Timeline button while support is %s', (v) => {
    act(() => useStore.setState({ timelineSupported: v } as never));
    render(box());
    expect(screen.queryByRole('button', { name: /^timeline$/i })).not.toBeInTheDocument();
  });

  it('with support, Timeline opens and closes the panel for this pane', () => {
    act(() => useStore.setState({ timelineSupported: true } as never));
    render(box());
    fireEvent.click(screen.getByRole('button', { name: /^timeline$/i }));
    expect(screen.getByTestId('timeline-panel').textContent).toContain('timeline of p1');
    fireEvent.click(screen.getByRole('button', { name: /close timeline/i }));
    expect(screen.queryByTestId('timeline-panel')).not.toBeInTheDocument();
  });

  it('Timeline and Review share the strip: opening one closes the other', () => {
    act(() => useStore.setState({ timelineSupported: true } as never));
    render(box({ 'agent.cwd': '/w' }));
    fireEvent.click(screen.getByRole('button', { name: /^review$/i }));
    expect(screen.getByTestId('diff-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^timeline$/i }));
    expect(screen.queryByTestId('diff-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('timeline-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^review$/i }));
    expect(screen.queryByTestId('timeline-panel')).not.toBeInTheDocument();
  });
});
