import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

// Design 119 S1: a new browser that signs in is a PENDING device. It keeps its
// token, shows the one-time code and device id for the owner to approve on the
// host, polls /api/auth/status every 3 s, and opens the app once approved.

type Status = { login_required: boolean; authenticated: boolean; username?: string; pending?: boolean; device_id?: string };
let status: Status;
let loginReply: any;
const statusCalls: number[] = [];

function respond(body: any) {
  return { ok: true, status: 200, json: async () => body } as Response;
}

import { AuthGate } from './AuthGate';
import { getToken, setToken } from './utils/auth';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  statusCalls.length = 0;
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('auth/status')) {
      statusCalls.push(Date.now());
      return respond(status);
    }
    if (url.includes('auth/login')) return respond(loginReply);
    return { ok: false, status: 404, json: async () => ({}) } as Response;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AuthGate pending device', () => {
  it('shows the code after sign-in, polls every 3 s, and opens the app on approval', async () => {
    status = { login_required: true, authenticated: false };
    loginReply = {
      token: 'a.b.c', username: 'halil', pending: true, device_id: 'd-1a2b3c4d', code: '482913',
      code_expires_at: new Date(Date.now() + 600_000).toISOString(),
    };
    const { container } = render(<AuthGate><div>the app</div></AuthGate>);
    await screen.findByRole('button', { name: /sign in/i });
    fireEvent.change(container.querySelector('input[autocomplete="username"]')!, { target: { value: 'halil' } });
    fireEvent.change(container.querySelector('input[autocomplete="current-password"]')!, { target: { value: 's3cret' } });
    // From the sign-in on, the server reports this device pending.
    status = { login_required: true, authenticated: false, pending: true, device_id: 'd-1a2b3c4d' };
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    await screen.findByText('482913');
    expect(screen.getByText('d-1a2b3c4d')).toBeTruthy();
    expect(screen.getByText(/##rysh web devices approve d-1a2b3c4d/)).toBeTruthy();
    expect(screen.queryByText('the app')).toBeNull();

    const before = statusCalls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(statusCalls.length).toBeGreaterThan(before);
    expect(screen.queryByText('the app')).toBeNull();
    expect(getToken()).toBe('a.b.c'); // a pending token is kept, not cleared

    status = { login_required: true, authenticated: true, username: 'halil' };
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(await screen.findByText('the app')).toBeTruthy();
  });

  it('a reload while pending shows the waiting screen without the code, and offers a new sign-in', async () => {
    status = { login_required: true, authenticated: false, pending: true, device_id: 'd-9f8e7d6c' };
    setToken('p.q.r');
    render(<AuthGate><div>the app</div></AuthGate>);
    await screen.findByText('d-9f8e7d6c');
    expect(screen.queryByText('the app')).toBeNull();
    expect(getToken()).toBe('p.q.r');
    fireEvent.click(screen.getByRole('button', { name: /sign in again/i }));
    expect(getToken()).toBe('');
    expect(await screen.findByRole('button', { name: /^sign in$/i })).toBeTruthy();
  });
});
