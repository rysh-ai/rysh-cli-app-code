import { describe, expect, it } from 'vitest';
import { hasMeter, limitLabel, paneMeter, windowText } from './paneMeter';

// USAGE-BAR (design 129): a codex pane's subscription window reading, before any hit. The daemon writes
// usage_limit.pct / usage_limit.window / usage_limit.window_reset_at / usage_limit.read_at as live meta.
// A reading is never a hit: usage_limit (the vendor of a hit) stays unset.

const now = Date.UTC(2026, 11, 3, 12, 0, 0);

function meta(o: Record<string, string> = {}): Record<string, string> {
  return {
    'usage_limit.pct': '62',
    'usage_limit.window': '5h',
    'usage_limit.window_reset_at': String(now + 2 * 3600_000),
    'usage_limit.read_at': String(now - 60_000),
    ...o,
  };
}

describe('usage window reading (USAGE-BAR)', () => {
  it('parses the window keys', () => {
    expect(paneMeter(meta())).toMatchObject({ windowPct: 62, windowLabel: '5h', windowResetAt: now + 2 * 3600_000 });
  });

  it('a reading is not a hit', () => {
    const m = paneMeter(meta());
    expect(m.limitVendor).toBeUndefined();
    expect(limitLabel(m, now)).toBe('');
  });

  it('drops a malformed or out-of-range percent', () => {
    for (const pct of ['101', '-1', '6.5', 'abc', '']) {
      expect(paneMeter(meta({ 'usage_limit.pct': pct })).windowPct).toBeUndefined();
    }
  });

  it('keeps only a short plain window label', () => {
    expect(paneMeter(meta({ 'usage_limit.window': '<b>x</b>' })).windowLabel).toBeUndefined();
    expect(paneMeter(meta({ 'usage_limit.window': 'wk' })).windowLabel).toBe('wk');
    // LOW-1 (security-lead 15459): [0-9a-z]{1,4}, dropped, never stripped
    for (const bad of ['5H', '5hour', '5 h', 'w-k', '']) {
      expect(paneMeter(meta({ 'usage_limit.window': bad })).windowLabel).toBeUndefined();
    }
    expect(windowText(paneMeter(meta({ 'usage_limit.window': '5H' })), now)).toBe('');
  });

  it('hasMeter counts a reading alone', () => {
    expect(hasMeter(paneMeter(meta()))).toBe(true);
    expect(hasMeter(paneMeter({}))).toBe(false);
  });

  it('windowText shows window, percent and reset', () => {
    expect(windowText(paneMeter(meta()), now)).toMatch(/^5h 62%; resets \S/);
  });

  it('windowText is empty when unknown or the reset has passed', () => {
    expect(windowText(paneMeter({}), now)).toBe('');
    expect(windowText(paneMeter(meta({ 'usage_limit.pct': 'abc' })), now)).toBe('');
    expect(windowText(paneMeter(meta({ 'usage_limit.window_reset_at': String(now - 1) })), now)).toBe('');
  });
});
