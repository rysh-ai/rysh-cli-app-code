import { describe, expect, it } from 'vitest';
import { paneTogether } from './paneTogether';

// SHARED-PANES A3 (root out/shared-panes/DESIGN.md §8, TG-11): only the exact value counts, and a request past
// its gate's timeout is not held.

const NOW = 1_800_000_000_000;

describe('paneTogether', () => {
  it('waiting with a future until: held until then', () => {
    expect(paneTogether({ meta: { 'approval.together': 'waiting', 'approval.together.until': String(NOW + 60_000) } }, NOW)).toBe(NOW + 60_000);
  });

  it('nothing held: no meta, another value, or no meta at all', () => {
    expect(paneTogether({ meta: {} }, NOW)).toBeNull();
    expect(paneTogether({ meta: { 'approval.together': 'yes', 'approval.together.until': String(NOW + 60_000) } }, NOW)).toBeNull();
    expect(paneTogether({}, NOW)).toBeNull();
  });

  it('past its until, or an until that is not a number: not held', () => {
    expect(paneTogether({ meta: { 'approval.together': 'waiting', 'approval.together.until': String(NOW - 1) } }, NOW)).toBeNull();
    expect(paneTogether({ meta: { 'approval.together': 'waiting', 'approval.together.until': 'soon' } }, NOW)).toBeNull();
    expect(paneTogether({ meta: { 'approval.together': 'waiting' } }, NOW)).toBeNull();
  });
});
