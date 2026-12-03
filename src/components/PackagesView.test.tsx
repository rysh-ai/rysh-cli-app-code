import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PackagesView } from './PackagesView';
import { useStore } from '../store';

// The skills catalog tab (SKL part 2): browse the registry, install with the
// two-step consent the server enforces, uninstall. The server is the gate
// (control mode, checksum, consent from the verified archive); this view must
// never weaken it: no force, no "verified", untrusted descriptions as text.

type Call = { path: string; method: string; body?: any };
const calls: Call[] = [];
let respond: (c: Call) => { status: number; body: any } | 'network-error';

vi.mock('../utils/auth', () => ({
  apiFetch: async (path: string, init: RequestInit = {}) => {
    const c: Call = { path, method: init.method || 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const r = respond(c);
    if (r === 'network-error') throw new TypeError('Failed to fetch');
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body } as Response;
  },
}));

const helper = {
  name: '@acme/helper',
  latest: '1.0.0',
  type: 'agent',
  description: '<img src=x onerror="alert(1)"> helps with things',
  installed: '',
};

function catalog(rows: any[]) {
  return (c: Call) => {
    if (c.method === 'GET') return { status: 200, body: { packages: rows } };
    return { status: 500, body: { error: 'unexpected' } };
  };
}

beforeEach(() => {
  calls.length = 0;
  act(() => useStore.setState({ controlEnabled: true }));
});

afterEach(() => {
  act(() => useStore.setState({ controlEnabled: false }));
});

describe('PackagesView', () => {
  it('lists the catalog and shows descriptions as plain text', async () => {
    respond = catalog([helper]);
    const { container } = render(<PackagesView />);
    await screen.findByText('@acme/helper');
    expect(calls[0]).toMatchObject({ method: 'GET' });
    expect(calls[0].path).toMatch(/^api\/packages/);
    expect(screen.getByText(/onerror/)).toBeTruthy(); // shown literally
    expect(container.querySelector('img')).toBeNull(); // never rendered as HTML
    expect(container.textContent?.toLowerCase()).not.toContain('verified');
  });

  it('read-only mode shows no install or uninstall buttons', async () => {
    act(() => useStore.setState({ controlEnabled: false }));
    respond = catalog([helper, { ...helper, name: '@acme/old', installed: '0.9.0' }]);
    render(<PackagesView />);
    await screen.findByText('@acme/helper');
    expect(screen.queryByRole('button', { name: /install/i })).toBeNull();
    expect(screen.getByText(/RYSH_WEB_CONTROL/)).toBeTruthy();
  });

  it('installs only after a confirm that names the version, pinned to it', async () => {
    respond = (c) =>
      c.method === 'GET'
        ? { status: 200, body: { packages: [helper] } }
        : { status: 200, body: { installed: { name: '@acme/helper', version: '1.0.0', type: 'agent', next: '##agent spawn helper' } } };
    render(<PackagesView />);
    fireEvent.click(await screen.findByRole('button', { name: /^install$/i }));
    // One click installs nothing (desktop K2): it asks first, naming the version.
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(screen.getByText(/@acme\/helper@1\.0\.0/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /confirm install/i }));
    await screen.findByText(/##agent spawn helper/);
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ spec: '@acme/helper@1.0.0' }]);
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET').length).toBeGreaterThan(1));
  });

  it('asks for consent, binds it to the version the server read, and never sends force', async () => {
    respond = (c) => {
      if (c.method === 'GET') return { status: 200, body: { packages: [helper] } };
      if (!c.body.yes) {
        return {
          status: 409,
          body: { needs_consent: true, sensitive: true, spec: '@acme/helper@1.0.0', version: '1.0.0',
            consent: 'Package @acme/helper (unsigned)\n  env: DEPLOY_TOKEN\n' },
        };
      }
      return { status: 200, body: { installed: { name: '@acme/helper', version: '1.0.0', type: 'agent' } } };
    };
    render(<PackagesView />);
    fireEvent.click(await screen.findByRole('button', { name: /^install$/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm install/i }));
    await screen.findByText(/DEPLOY_TOKEN/);
    expect(screen.getAllByText(/1\.0\.0/).length).toBeGreaterThan(0);
    // Even if the catalog's latest moved meanwhile, the yes goes to what was shown (desktop K1).
    fireEvent.click(screen.getByRole('button', { name: /install anyway/i }));
    await screen.findByText(/Installed @acme\/helper@1\.0\.0/);
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts.map((c) => c.body)).toEqual([{ spec: '@acme/helper@1.0.0' }, { spec: '@acme/helper@1.0.0', yes: true }]);
    for (const p of posts) expect(p.body).not.toHaveProperty('force');
  });

  it('offers no Install anyway without consent text, or once control mode is off', async () => {
    respond = (c) =>
      c.method === 'GET'
        ? { status: 200, body: { packages: [helper] } }
        : { status: 409, body: { needs_consent: true, spec: '@acme/helper@1.0.0', consent: '' } };
    render(<PackagesView />);
    fireEvent.click(await screen.findByRole('button', { name: /^install$/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm install/i }));
    await screen.findByText(/no consent details/i);
    expect(screen.queryByRole('button', { name: /install anyway/i })).toBeNull();
  });

  it('hides a pending consent when control mode turns off', async () => {
    respond = (c) =>
      c.method === 'GET'
        ? { status: 200, body: { packages: [helper] } }
        : { status: 409, body: { needs_consent: true, spec: '@acme/helper@1.0.0', consent: 'env: DEPLOY_TOKEN' } };
    render(<PackagesView />);
    fireEvent.click(await screen.findByRole('button', { name: /^install$/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm install/i }));
    await screen.findByRole('button', { name: /install anyway/i });
    act(() => useStore.setState({ controlEnabled: false }));
    expect(screen.queryByRole('button', { name: /install anyway/i })).toBeNull();
  });

  it('cancelling consent installs nothing', async () => {
    respond = (c) =>
      c.method === 'GET'
        ? { status: 200, body: { packages: [helper] } }
        : { status: 409, body: { needs_consent: true, spec: '@acme/helper@1.0.0', consent: 'env: DEPLOY_TOKEN' } };
    render(<PackagesView />);
    fireEvent.click(await screen.findByRole('button', { name: /^install$/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm install/i }));
    fireEvent.click(await screen.findByRole('button', { name: /cancel/i }));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(screen.queryByText(/DEPLOY_TOKEN/)).toBeNull();
  });

  it('shows the server error for a refused install', async () => {
    respond = (c) =>
      c.method === 'GET'
        ? { status: 200, body: { packages: [helper] } }
        : { status: 422, body: { error: 'checksum mismatch for helper.tar.gz' } };
    render(<PackagesView />);
    fireEvent.click(await screen.findByRole('button', { name: /^install$/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm install/i }));
    await screen.findByText(/checksum mismatch/);
  });

  it('a network failure leaves the buttons usable', async () => {
    respond = (c) => (c.method === 'GET' ? { status: 200, body: { packages: [helper] } } : 'network-error');
    render(<PackagesView />);
    fireEvent.click(await screen.findByRole('button', { name: /^install$/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm install/i }));
    await screen.findByText(/failed to fetch/i);
    expect((screen.getByRole('button', { name: /^install$/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('uninstalls an installed package after a confirm', async () => {
    respond = (c) =>
      c.method === 'GET'
        ? { status: 200, body: { packages: [{ ...helper, installed: '1.0.0' }] } }
        : { status: 200, body: { uninstalled: '@acme/helper' } };
    render(<PackagesView />);
    fireEvent.click(await screen.findByRole('button', { name: /^uninstall$/i }));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /confirm uninstall/i }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === 'api/packages/uninstall')?.body).toEqual({ name: '@acme/helper' }),
    );
  });

  it('searches with the query', async () => {
    respond = catalog([helper]);
    render(<PackagesView />);
    await screen.findByText('@acme/helper');
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'review er' } });
    fireEvent.submit(screen.getByRole('search'));
    await waitFor(() => expect(calls.some((c) => c.path === 'api/packages?q=review%20er')).toBe(true));
  });
});
