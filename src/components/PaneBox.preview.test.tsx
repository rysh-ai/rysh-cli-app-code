import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '../store';
import type { PaneSnapshot } from '../types';

// Sprint 0.2.26 PREVIEW a (app half): the pane header's Preview button types ##preview into that pane, and the
// daemon opens the pane's dev-server port in a browser pane (one port: open it; several: list them). The button
// opens no forward itself: a forward and its one-time link belong to the device that asks for them (ledger 1296).

const cmd = vi.hoisted(() => ({ sendCommand: vi.fn() }));
vi.mock('../utils/commands', () => cmd);

import { PaneBox } from './PaneBox';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const pane = (over?: Partial<PaneSnapshot>) =>
  ({ id: 'p1', title: 'dev', flex: 1, mode: 'shell', output: '', status: '', last_command: '', provider_name: '', ...over }) as PaneSnapshot;
const box = (over?: Partial<PaneSnapshot>, inputMode = 'shell') => (
  <PaneBox pane={pane(over)} isActive={false} inputMode={inputMode as never} pipelineActive={false} />
);

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  cmd.sendCommand.mockReset();
  fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  vi.unstubAllGlobals();
  act(() => useStore.setState({ snapshot: null } as never));
});

describe('PaneBox Preview', () => {
  it('types ##preview into this pane and opens no forward', () => {
    render(box());
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(cmd.sendCommand).toHaveBeenCalledWith('submit_input', { text: '##preview', mode: 'rysh', pane_id: 'p1' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a web pane, the agents board and an approval pane have no Preview', () => {
    const { rerender } = render(box({}, 'web'));
    expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull();
    for (const pane_type of ['agents-board', 'approval']) {
      rerender(box({ pane_type }));
      expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull();
    }
  });
});
