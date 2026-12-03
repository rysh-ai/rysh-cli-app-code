import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { PaneBox } from './PaneBox';
import { useStore } from '../store';
import type { PaneSnapshot, WorkspaceSnapshot } from '../types';
import { costLabel, limitLabel, paneMeter, shortTokens } from '../utils/paneMeter';

// SC-E6 (sprint 0.2.21): the pane title bar shows the live meter the usage ledger writes as meter.* pane meta
// (rysh-cli docs/pane-meter.md): context fill, estimated cost today, budget share and the usage-limit reset.

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function paneWith(meta?: Record<string, string>): PaneSnapshot {
  return { id: 'p1', title: 'claude', flex: 1, mode: 'shell', output: '', status: '', last_command: '', provider_name: '', meta } as PaneSnapshot;
}

function show(meta?: Record<string, string>) {
  const p = paneWith(meta);
  const snapshot = {
    tabs: [{ id: 't', title: 't', active_pane_id: 'p1', lanes: [{ id: 'l', flex: 1, active_pane_id: 'p1', pane_groups: [{ id: 'g', active_pane_id: 'p1', panes: [p] }] }] }],
    active_tab_id: 't',
    active_pane_id: 'p1',
  } as WorkspaceSnapshot;
  act(() => {
    useStore.setState({ snapshot, connected: true, ws: { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket });
  });
  return render(<PaneBox pane={p} isActive={false} inputMode={'shell' as never} pipelineActive={false} />);
}

afterEach(() => {
  vi.useRealTimers();
  act(() => {
    useStore.setState({ snapshot: null, connected: false, ws: null });
  });
});

describe('PaneBox meter (SC-E6)', () => {
  it('shows context bar, cost today, budget and the limit reset', () => {
    // The clock is pinned before the reset: with the real clock this test turned red once 11-19 21:05Z passed
    // (release 11-20: the label then says 'reset time passed', as it should).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 10, 19, 18, 0));
    const reset = Date.UTC(2026, 10, 19, 21, 5);
    show({
      'meter.context_tokens': '150000',
      'meter.context_window': '200000',
      'meter.context_pct': '75',
      'meter.tokens_today': '900000',
      'meter.cost_today_micro_usd': '4210000',
      'meter.budget_tokens': '1000000',
      'meter.budget_pct': '90',
      usage_limit: 'claude',
      'usage_limit.reset_at': String(reset),
    });
    expect(screen.getByText('ctx 75%')).toBeInTheDocument();
    expect(screen.getByTestId('pane-meter-bar').style.width).toBe('75%');
    expect(screen.getByText('$4.21 today')).toBeInTheDocument();
    const budget = screen.getByText('budget 90%');
    expect(budget.className).toContain('text-[#ffaf5f]');
    const limit = screen.getByText(/^limit reached; resets /);
    expect(limit.getAttribute('title')).toContain(new Date(reset).toISOString());
  });

  it('no meter keys: nothing is drawn', () => {
    show({ attention: 'idle' });
    expect(screen.queryByTestId('pane-meter')).toBeNull();
  });

  it('context without a known window shows the token count; a limit with no reset says so', () => {
    show({ 'meter.context_tokens': '156000', usage_limit: 'codex' });
    expect(screen.getByText('ctx 156k')).toBeInTheDocument();
    expect(screen.queryByTestId('pane-meter-bar')).toBeNull();
    expect(screen.getByText('limit reached; reset time unknown')).toBeInTheDocument();
  });

  it('budget under 80% is not a warning', () => {
    show({ 'meter.budget_pct': '79' });
    expect(screen.getByText('budget 79%').className).not.toContain('text-[#ffaf5f]');
  });
});

describe('paneMeter parsing', () => {
  it('empty or non-numeric values count as not known', () => {
    expect(paneMeter({ 'meter.context_pct': '', 'meter.cost_today_micro_usd': '1.5', 'meter.budget_pct': '-3', 'usage_limit.reset_at': 'soon' })).toEqual({
      contextPct: undefined, contextTokens: undefined, costUsd: undefined, budgetPct: undefined, limitVendor: undefined, limitResetAt: undefined,
    });
    expect(paneMeter(undefined).costUsd).toBeUndefined();
  });

  it('a bar never draws past 100% even if the value does', () => {
    show({ 'meter.context_pct': '130' });
    expect(screen.getByTestId('pane-meter-bar').style.width).toBe('100%');
  });

  it('formats', () => {
    expect(shortTokens(999)).toBe('999');
    expect(shortTokens(1234)).toBe('1.2k');
    expect(shortTokens(156000)).toBe('156k');
    expect(shortTokens(2_500_000)).toBe('2.5M');
    expect(costLabel(0)).toBe('$0.00 today');
    expect(costLabel(0.004)).toBe('<$0.01 today');
    expect(costLabel(0.01)).toBe('$0.01 today');
    expect(limitLabel({})).toBe('');
    expect(limitLabel({ limitVendor: 'claude', limitResetAt: 1000 }, 2000)).toBe('limit reached; reset time passed');
  });

  it('malformed values are not known, never NaN or 0 (cases from desktop e12-sc-e6-meter)', () => {
    for (const bad of ['abc', '-5', '1.5', '1'.repeat(30), '', ' 5', '5 ', '1e3']) {
      const m = paneMeter({ 'meter.context_pct': bad, 'meter.cost_today_micro_usd': bad, 'meter.budget_pct': bad, 'meter.context_tokens': bad, 'usage_limit.reset_at': bad });
      expect([m.contextPct, m.costUsd, m.budgetPct, m.contextTokens, m.limitResetAt], bad).toEqual([undefined, undefined, undefined, undefined, undefined]);
    }
  });

  it('budget_pct may exceed 100 and is shown as is', () => {
    show({ 'meter.budget_pct': '135' });
    expect(screen.getByText('budget 135%')).toBeInTheDocument();
  });
});
