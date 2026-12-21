import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { WelcomeScreen } from './WelcomeScreen';
import { useStore } from '../store';

// DESKTOP-REMOTE c4 L-8 (plan out/desktop-remote/c4-plan.md; security-lead-rysh-code 17094): company connect joins
// THIS Mac's daemon to a company; on a remote session the welcome screen does not offer it.

const R = { id: '0123456789abcdef0123456789abcdef', session: 'work', host: 'mini.local' };
let connect: ReturnType<typeof vi.fn>;
let openFile: ReturnType<typeof vi.fn>;

beforeEach(() => {
  connect = vi.fn(async () => ({ success: true }));
  openFile = vi.fn(async () => ({ success: true }));
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    workspace: { getRecent: async () => [], open: async () => {}, select: async () => ({ success: true }) },
    company: { connect, openFile, onStatus: () => () => {}, removeStatusListener: () => {} },
  };
  useStore.setState({ remoteRoute: null });
});
afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  useStore.setState({ remoteRoute: null });
});

describe('WelcomeScreen company connect', () => {
  it('is not offered on a remote session', async () => {
    useStore.setState({ remoteRoute: R });
    await act(async () => {
      render(<WelcomeScreen />);
    });
    expect(screen.queryByText(/Have a company connect code/)).toBeNull();
    expect(screen.queryByRole('button', { name: /choose connect file/i })).toBeNull();
  });
  it('is offered on this Mac (unchanged)', async () => {
    await act(async () => {
      render(<WelcomeScreen />);
    });
    expect(screen.getByText(/Have a company connect code/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /choose connect file/i })).toBeTruthy();
  });
});
