import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShareHeader } from './ShareHeader';
import { handleShareMessage, resetSharePresence } from '../utils/sharePresence';

// Sprint 0.2.21 SC-C4 part E (out/surpass-c4-design.md §E; security-lead ledger 436): the PaneBox header of a shared
// pane. The data comes from the app's own daemon (part C, channels), never the server: broadcast share_presence
// {pane_id, share_id, viewers[{user_id,name,surface,following,controlling,typing}], guests, controller_user_id?,
// sharer_user_id, me_user_id}; commands share_control {pane_id, to_user_id} and share_follow {pane_id, on}
// (contract accepted by channels and boat-web 11-20). controller_user_id is ABSENT on a view-only share. The sharer
// sees "watching: A, B" and Give control to… (only while the sharer holds control); a viewer sees Follow and who is
// in control; whoever holds control can hand it back. Giving control waits for an explicit Confirm.

const api = vi.hoisted(() => ({ shareControl: vi.fn(), shareFollow: vi.fn() }));
vi.mock('../utils/diffApi', async (orig) => ({
  ...(await orig<typeof import('../utils/diffApi')>()),
  shareControl: (...a: unknown[]) => api.shareControl(...a),
  shareFollow: (...a: unknown[]) => api.shareFollow(...a),
}));

import { DiffApiError } from '../utils/diffApi';

const SHARER = 'u-sharer';
const ANA = 'u-ana';
const BO = 'u-bo';
const viewer = (user_id: string, name: string, more: Record<string, unknown> = {}) => ({ user_id, name, surface: 'web', following: false, controlling: false, typing: false, ...more });
const presence = (more: Record<string, unknown> = {}) => ({
  pane_id: 'p1',
  share_id: 's1',
  viewers: [viewer(ANA, 'Ana'), viewer(BO, 'Bo', { surface: 'desktop' })],
  guests: 0,
  controller_user_id: SHARER,
  sharer_user_id: SHARER,
  me_user_id: SHARER,
  ...more,
});
const push = (data: Record<string, unknown>) => act(() => void handleShareMessage({ type: 'share_presence', data }));

beforeEach(() => {
  api.shareControl.mockResolvedValue({ controller_user_id: ANA });
  api.shareFollow.mockResolvedValue({ following: true });
});
afterEach(() => {
  api.shareControl.mockReset();
  api.shareFollow.mockReset();
  resetSharePresence();
});

describe('presence routing', () => {
  it('share_presence is consumed; other messages are not', () => {
    expect(handleShareMessage({ type: 'share_presence', data: presence() })).toBe(true);
    expect(handleShareMessage({ type: 'pane_vt', data: {} })).toBe(false);
  });

  it('nothing is drawn for a pane without presence', () => {
    const { container } = render(<ShareHeader paneId="p1" />);
    expect(container.textContent).toBe('');
  });
});

describe('the sharer', () => {
  it('sees who is watching, with guests as a count only', () => {
    render(<ShareHeader paneId="p1" />);
    push(presence({ guests: 2 }));
    expect(screen.getByText('watching: Ana, Bo + 2 guests')).toBeTruthy();
  });

  it('gives control to a viewer only after Confirm', async () => {
    render(<ShareHeader paneId="p1" />);
    push(presence());
    fireEvent.change(screen.getByLabelText('Give control to'), { target: { value: BO } });
    expect(api.shareControl).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog', { name: 'Confirm' }).textContent).toMatch(/Let Bo type into this pane\?/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.shareControl).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Give control to'), { target: { value: BO } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.shareControl).toHaveBeenCalledWith('p1', BO));
  });

  it('lists only viewers who are not the sharer', () => {
    render(<ShareHeader paneId="p1" />);
    push(presence({ viewers: [viewer(SHARER, 'Me', { surface: 'desktop' }), viewer(ANA, 'Ana')] }));
    const opts = Array.from((screen.getByLabelText('Give control to') as HTMLSelectElement).options).map((o) => o.value).filter(Boolean);
    expect(opts).toEqual([ANA]);
  });

  it('while a viewer holds control: no Give control to, the holder is named, and Take back', async () => {
    render(<ShareHeader paneId="p1" />);
    push(presence({ controller_user_id: ANA, viewers: [viewer(ANA, 'Ana', { controlling: true }), viewer(BO, 'Bo')] }));
    expect(screen.queryByLabelText('Give control to')).toBeNull();
    expect(screen.getByText('Ana is in control')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Take back control' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.shareControl).toHaveBeenCalledWith('p1', SHARER));
  });

  it('a view-only share (no controller_user_id) offers no control at all', () => {
    render(<ShareHeader paneId="p1" />);
    const p = presence();
    delete (p as Record<string, unknown>).controller_user_id;
    push(p);
    expect(screen.getByText('watching: Ana, Bo')).toBeTruthy();
    expect(screen.queryByLabelText('Give control to')).toBeNull();
    expect(screen.getByText('view only')).toBeTruthy();
  });
});

describe('a viewer', () => {
  it('sees who is in control and a Follow switch that sends share_follow', async () => {
    render(<ShareHeader paneId="p1" />);
    push(presence({ me_user_id: ANA }));
    expect(screen.getByText('in control: the sharer')).toBeTruthy();
    expect(screen.queryByLabelText('Give control to')).toBeNull();
    const follow = screen.getByRole('checkbox', { name: 'Follow' }) as HTMLInputElement;
    expect(follow.checked).toBe(false);
    fireEvent.click(follow);
    await waitFor(() => expect(api.shareFollow).toHaveBeenCalledWith('p1', true));
  });

  it('the Follow switch reflects its own viewer entry', () => {
    render(<ShareHeader paneId="p1" />);
    push(presence({ me_user_id: ANA, viewers: [viewer(ANA, 'Ana', { following: true }), viewer(BO, 'Bo')] }));
    expect((screen.getByRole('checkbox', { name: 'Follow' }) as HTMLInputElement).checked).toBe(true);
  });

  it('holding control: "You are in control" and Hand back (to the sharer), after Confirm', async () => {
    render(<ShareHeader paneId="p1" />);
    push(presence({ me_user_id: ANA, controller_user_id: ANA }));
    expect(screen.getByText('You are in control')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hand back control' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.shareControl).toHaveBeenCalledWith('p1', SHARER));
  });
});

describe('refusals are said in words', () => {
  it.each([
    ['forbidden', /Only the sharer can give control/],
    ['conflict', /view only or no longer active/],
    ['not_found', /no longer visible/],
    ['bad_request', /cannot take control/],
    ['read_only', /read-only/],
  ])('%s', async (code, shown) => {
    api.shareControl.mockRejectedValue(new DiffApiError(code, code));
    render(<ShareHeader paneId="p1" />);
    push(presence());
    fireEvent.change(screen.getByLabelText('Give control to'), { target: { value: ANA } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText(shown)).toBeTruthy();
  });
});

describe('names stay text', () => {
  it('a hostile display name is shown as text, never markup', () => {
    render(<ShareHeader paneId="p1" />);
    push(presence({ viewers: [viewer(ANA, '<img src=x onerror=alert(1)>')] }));
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText(/watching: <img src=x onerror=alert\(1\)>/)).toBeTruthy();
  });
});

describe("part C as built (channels 08ded02f): pane_ids, and me_user_id empty until the daemon knows its user", () => {
  it('presence is found under every pane id it names (mirror panes too)', () => {
    render(<ShareHeader paneId="mirror:s1:p9" />);
    push(presence({ pane_id: 'p1', pane_ids: ['p1', 'mirror:s1:p9'], me_user_id: ANA }));
    expect(screen.getByRole('checkbox', { name: 'Follow' })).toBeTruthy();
  });

  it('me empty on a local (shared) pane: this session is the sharer', () => {
    render(<ShareHeader paneId="p1" />);
    push(presence({ me_user_id: '' }));
    expect(screen.getByText('watching: Ana, Bo')).toBeTruthy();
    expect(screen.getByLabelText('Give control to')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Follow' })).toBeNull();
  });

  it('me empty on a mirror pane: a viewer; in control only when the pane says it controls this share', async () => {
    const { rerender } = render(<ShareHeader paneId="mirror:s1:p9" />);
    push(presence({ pane_id: 'p1', pane_ids: ['mirror:s1:p9'], me_user_id: '', controller_user_id: ANA }));
    expect(screen.getByText('in control: Ana')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hand back control' })).toBeNull();
    rerender(<ShareHeader paneId="mirror:s1:p9" controllingShareId="s1" />);
    expect(screen.getByText('You are in control')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hand back control' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.shareControl).toHaveBeenCalledWith('mirror:s1:p9', SHARER));
  });
});

describe('approve together (SHARED-PANES A3, TG-11)', () => {
  it('shows waiting for the second approver', () => {
    render(<ShareHeader paneId="p1" togetherUntil={Date.now() + 60_000} />);
    push(presence({ guests: 1 }));
    const line = screen.getByTestId('together-waiting');
    // the sharer asked and the controller is excluded at create (TG-7): the viewers who may answer, guests never named
    expect(line.textContent).toBe('waiting for a second approver: Ana, Bo');
  });

  it('names neither the sharer nor the controller', () => {
    render(<ShareHeader paneId="p1" togetherUntil={Date.now() + 60_000} />);
    push(presence({ controller_user_id: ANA, viewers: [viewer(SHARER, 'Me'), viewer(ANA, 'Ana', { controlling: true }), viewer(BO, 'Bo')] }));
    expect(screen.getByTestId('together-waiting').textContent).toBe('waiting for a second approver: Bo');
  });

  it('says so when no one watching may answer', () => {
    render(<ShareHeader paneId="p1" togetherUntil={Date.now() + 60_000} />);
    push(presence({ viewers: [], guests: 2 }));
    expect(screen.getByTestId('together-waiting').textContent).toBe('waiting for a second approver: no one watching can answer');
  });

  it('shows nothing when nothing is held, or once the gate has timed out', () => {
    const { rerender } = render(<ShareHeader paneId="p1" />);
    push(presence());
    expect(screen.queryByTestId('together-waiting')).toBeNull();
    rerender(<ShareHeader paneId="p1" togetherUntil={Date.now() - 1} />);
    expect(screen.queryByTestId('together-waiting')).toBeNull();
  });

  it('goes away by itself at its until', () => {
    vi.useFakeTimers();
    try {
      render(<ShareHeader paneId="p1" togetherUntil={Date.now() + 1_000} />);
      push(presence());
      expect(screen.getByTestId('together-waiting')).toBeTruthy();
      act(() => void vi.advanceTimersByTime(1_001));
      expect(screen.queryByTestId('together-waiting')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
