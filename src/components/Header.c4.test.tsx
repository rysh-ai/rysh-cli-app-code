import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Header } from './Header';
import { useStore } from '../store';

// DESKTOP-REMOTE c4 L-2 / L-3 (plan out/desktop-remote/c4-plan.md; security-lead-rysh-code 17094): on a remote
// session the header offers no Restart Daemon (it would restart THIS Mac's daemon), and Detach leaves the remote
// session only. On a local session both are unchanged.

vi.mock('../utils/commands', () => ({ sendCommand: () => {} }));
vi.mock('@livekit/components-react', () => ({
  LiveKitRoom: () => null,
  RoomAudioRenderer: () => null,
  TrackToggle: () => null,
  DisconnectButton: () => null,
  useParticipants: () => [],
  useDataChannel: () => ({}),
}));

const R = { id: '0123456789abcdef0123456789abcdef', session: 'work', host: 'mini.local' };
let api: { restartDaemon: ReturnType<typeof vi.fn>; detachSession: ReturnType<typeof vi.fn>; reloadApp: ReturnType<typeof vi.fn>; lan: { active: ReturnType<typeof vi.fn> } };

beforeEach(() => {
  api = {
    restartDaemon: vi.fn(async () => ({ success: true })),
    detachSession: vi.fn(async () => ({ success: true })),
    reloadApp: vi.fn(),
    lan: { active: vi.fn(async () => ({ ok: true })) },
  };
  (window as unknown as { electronAPI: unknown }).electronAPI = api;
  useStore.setState({ remoteRoute: null, ws: null });
});
afterEach(() => {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  useStore.setState({ remoteRoute: null, ws: null });
});

describe('Header on a remote session', () => {
  it('shows no Restart Daemon button', () => {
    useStore.setState({ remoteRoute: R });
    render(<Header />);
    expect(screen.queryByTitle(/^Restart daemon/)).toBeNull();
  });
  it('Detach leaves the remote session and never detaches this Mac daemon', async () => {
    useStore.setState({ remoteRoute: R });
    render(<Header />);
    await act(async () => {
      fireEvent.click(screen.getByTitle(/^(Detach session|Leave)/));
    });
    expect(api.detachSession).not.toHaveBeenCalled();
    expect(useStore.getState().remoteRoute).toBeNull();
  });
});

describe('Header on a local session (unchanged)', () => {
  it('offers Restart Daemon and Detach, and they call main', async () => {
    render(<Header />);
    await act(async () => {
      fireEvent.click(screen.getByTitle(/^Restart daemon/));
    });
    expect(api.restartDaemon).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByTitle(/^Detach session/));
    });
    expect(api.detachSession).toHaveBeenCalledTimes(1);
  });
});
