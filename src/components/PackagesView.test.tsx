import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

  // Sprint 0.2.30 SKILL-STORE app half (rysh-cli branch skill-store 513c14cb, design out/skill-store/design.md):
  // each row carries trust = signed (+ signer key id) | unsigned | unchecked, the verdict on the INSTALLED bytes.
  // The index never carries trust, so a row that is not installed is "checked at install". Anything the view does
  // not recognise claims nothing: it reads as not checked, never as signed.
  it('shows the trust line per row, and claims nothing for an unknown verdict', async () => {
    const row = (name: string, extra: Record<string, unknown>) => ({ ...helper, name, description: '', ...extra });
    respond = catalog([
      row('@acme/signed', { installed: '1.0.0', trust: 'signed', signer: 'k1-3f9a' }),
      row('@acme/plain', { installed: '1.0.0', trust: 'unsigned' }),
      row('@acme/fresh', { trust: 'unchecked' }),
      row('@acme/old-daemon', {}),
      row('@acme/bogus', { installed: '1.0.0', trust: 'verified', signer: 'k1-3f9a' }),
      row('@acme/no-signer', { installed: '1.0.0', trust: 'signed' }),
      row('@acme/odd-signer', { installed: '1.0.0', trust: 'signed', signer: 'k1 <b>x</b>' }),
    ]);
    const { container } = render(<PackagesView />);
    const line = async (name: string) => (await screen.findByText(name)).closest('li')!.textContent || '';
    expect(await line('@acme/signed')).toContain('signed by key k1-3f9a');
    // Exact text of the trust line itself: the row's text also holds the Uninstall button.
    expect(within((await screen.findByText('@acme/plain')).closest('li')!).getByText('unsigned')).toBeTruthy();
    for (const n of ['@acme/fresh', '@acme/old-daemon', '@acme/bogus', '@acme/no-signer', '@acme/odd-signer']) {
      const t = await line(n);
      expect(t).toContain('signature checked at install');
      expect(t).not.toMatch(/signed by/);
    }
    expect(container.textContent?.toLowerCase()).not.toContain('verified');
    expect(container.textContent).not.toContain('<b>');
  });

  it('filters by type, mcp included, without asking the server again', async () => {
    respond = catalog([
      { ...helper, name: '@acme/agent' },
      { ...helper, name: '@acme/files', type: 'mcp' },
      { ...helper, name: '@acme/recipe', type: 'recipe' },
    ]);
    render(<PackagesView />);
    await screen.findByText('@acme/agent');
    const gets = calls.length;
    const filter = screen.getByRole('combobox', { name: 'Type' }) as HTMLSelectElement;
    expect(Array.from(filter.options).map((o) => o.value)).toEqual(['', 'agent', 'loop', 'recipe', 'humanoid', 'mcp']);
    fireEvent.change(filter, { target: { value: 'mcp' } });
    expect(screen.getByText('@acme/files')).toBeTruthy();
    expect(screen.queryByText('@acme/agent')).toBeNull();
    expect(screen.queryByText('@acme/recipe')).toBeNull();
    fireEvent.change(filter, { target: { value: 'loop' } });
    expect(screen.getByText(/No packages of type loop/)).toBeTruthy();
    fireEvent.change(filter, { target: { value: '' } });
    expect(screen.getByText('@acme/recipe')).toBeTruthy();
    expect(calls.length).toBe(gets);
  });

  // security-lead-rysh-code 15722 C-1: the consent box must not read as reassurance. The cli installs an unsigned
  // package; only a broken signature or a change of signer stops it. The consent reply carries the verdict on the
  // archive being consented to (rysh-cli skill-store RED r3); the box shows it, in the same fail-closed shape as rows.
  it('the consent box says an unsigned package still installs, and shows this version verdict when known', async () => {
    const cases: [Record<string, unknown>, string | null][] = [
      [{ trust: 'unsigned' }, 'This version is unsigned.'],
      [{ trust: 'signed', signer: 'k1-3f9a' }, 'This version is signed by key k1-3f9a.'],
      [{}, null],
      [{ trust: 'verified', signer: 'k1-3f9a' }, null],
      [{ trust: 'signed' }, null],
      [{ trust: 'signed', signer: 'k1 <b>x</b>' }, null],
    ];
    for (const [verdict, line] of cases) {
      cleanup();
      respond = (c) =>
        c.method === 'GET'
          ? { status: 200, body: { packages: [{ ...helper, trust: 'unchecked' }] } }
          : { status: 409, body: { needs_consent: true, spec: '@acme/helper@1.0.0', consent: 'env: DEPLOY_TOKEN', ...verdict } };
      const { container } = render(<PackagesView />);
      fireEvent.click(await screen.findByRole('button', { name: /^install$/i }));
      fireEvent.click(screen.getByRole('button', { name: /confirm install/i }));
      await screen.findByText(/DEPLOY_TOKEN/);
      const box = screen.getByText(/asks for sensitive access/).parentElement?.textContent || '';
      expect(box).toContain('An unsigned package still installs; only a broken signature or a change of signer stops it.');
      expect(box).not.toMatch(/Its signature is checked when it installs|Packages are unsigned/);
      if (line) {
        expect(box).toContain(line);
      } else {
        expect(box).not.toMatch(/This version is/);
        expect(box).toContain('This version was not checked.');
      }
      expect(container.textContent?.toLowerCase()).not.toContain('verified');
      expect(container.textContent).not.toContain('<b>');
    }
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
