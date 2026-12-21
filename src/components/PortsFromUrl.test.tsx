import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// Sprint 0.2.26 PREVIEW a phone leg (security-lead-rysh-code 15452): the phone's token-free entry
// <lan door>/#ports?preview=<port> opens the Ports view with that row pre-selected, on the phone and on the
// desktop. It opens no forward by itself (PortsView is the only place a forward opens, on its own click), and
// the hash is cleared so a reload does not reopen the sheet.

vi.mock('./PortsView', () => ({
  PortsView: ({ preselect }: { preselect?: number | null }) => <div data-testid="ports-view">preselect {String(preselect)}</div>,
}));

import { PortsFromUrl } from './PortsFromUrl';

const go = (hash: string) => window.history.replaceState(null, '', '/' + hash);
afterEach(() => go(''));

describe('PortsFromUrl', () => {
  it('opens the Ports view with the port pre-selected and clears the hash', () => {
    go('#ports?preview=5173');
    render(<PortsFromUrl />);
    expect(screen.getByRole('dialog', { name: 'Ports' })).toBeTruthy();
    expect(screen.getByTestId('ports-view').textContent).toBe('preselect 5173');
    expect(window.location.hash).toBe('');
  });

  it.each(['', '#ports?preview=0x50', '#ports?preview=65536', '#pair=abc&s=x', '#ports?preview=80&url=http://x'])(
    '%j opens nothing and leaves the hash alone',
    (hash) => {
      go(hash);
      render(<PortsFromUrl />);
      expect(screen.queryByRole('dialog', { name: 'Ports' })).toBeNull();
      expect(window.location.hash).toBe(hash);
    },
  );

  it('Close removes the sheet', () => {
    go('#ports?preview=8000');
    render(<PortsFromUrl />);
    fireEvent.click(screen.getByRole('button', { name: 'Close ports' }));
    expect(screen.queryByRole('dialog', { name: 'Ports' })).toBeNull();
  });
});
