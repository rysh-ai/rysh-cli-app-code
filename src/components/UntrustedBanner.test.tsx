import { afterEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { UntrustedBanner } from './UntrustedBanner';
import { useStore } from '../store';
import type { WorkspaceSnapshot } from '../types';

// Sprint 0.2.20 (desktop review S1 known gap): the desktop and web UI run
// only the daemon, so a workspace whose config files are not trusted (WT-3)
// was never announced there. The daemon now says so in the snapshot
// (contract out/desktop-untrusted-notice-contract.md: workspace_untrusted,
// workspace_trust_why); the app shows one line saying how to review and trust.

function seed(extra: Partial<WorkspaceSnapshot>) {
  act(() =>
    useStore.setState({
      snapshot: { tabs: [], active_tab_id: '', active_pane_id: '', ...extra } as WorkspaceSnapshot,
    }),
  );
}

afterEach(() => {
  act(() => useStore.setState({ snapshot: null }));
});

describe('UntrustedBanner', () => {
  it('says the workspace is not trusted, why, and the commands to review and trust it', () => {
    seed({ workspace_untrusted: true, workspace_trust_why: 'rysh.config.yaml changed since it was trusted' });
    render(<UntrustedBanner />);
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('Workspace not trusted');
    expect(banner.textContent).toContain('rysh.config.yaml changed since it was trusted');
    expect(banner.textContent).toContain('##ws trust status');
    expect(banner.textContent).toContain('##ws trust');
    expect(banner.textContent).not.toContain('##ws status');
  });

  it('shows nothing when the workspace is trusted, or the daemon does not say', () => {
    seed({});
    const { container, rerender } = render(<UntrustedBanner />);
    expect(container.textContent).toBe('');
    seed({ workspace_untrusted: false });
    rerender(<UntrustedBanner />);
    expect(container.textContent).toBe('');
  });

  it('goes away once the next snapshot says trusted', () => {
    seed({ workspace_untrusted: true });
    render(<UntrustedBanner />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    seed({});
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('can be dismissed for this session', () => {
    seed({ workspace_untrusted: true });
    render(<UntrustedBanner />);
    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows a reason without one as the plain line', () => {
    seed({ workspace_untrusted: true });
    render(<UntrustedBanner />);
    expect(screen.getByRole('status').textContent).toMatch(/Workspace not trusted\. /);
  });
});
