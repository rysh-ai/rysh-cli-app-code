import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RevertPanel } from './RevertPanel';

// SC-E4 (rysh-cli channels-sc-e4-revert 093c1297): the pane's checkpoints with a Revert per entry, only in control
// mode; a revert asks once, then shows the files put back and the agent note; refusals in the daemon's words.

const LIST = [
  { n: 1, seq: 7, label: 'turn start (claude prompt)', time: '2026-11-19T19:00:00Z', commit: 'aaaaaaaaaaaa' },
  { n: 2, seq: 6, label: '<img src=x onerror=alert(1)>', time: '2026-11-19T18:50:00Z', commit: 'bbbbbbbbbbbb' },
];

let control = true;
const calls: string[] = [];
function stubFetch(over: Record<string, () => Response> = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url).replace(/^.*?\/api\//, '/api/');
    calls.push(`${init?.method || 'GET'} ${u}`);
    if (over[u]) return over[u]();
    if (u === '/api/control/status') return new Response(JSON.stringify({ control, session: 's' }));
    if (u === '/api/control/panes/p%201/checkpoints') return new Response(JSON.stringify(LIST));
    if (u === '/api/control/panes/p%201/checkpoints/2/restore')
      return new Response(JSON.stringify({ restored_to: 2, restored_commit: 'bbbbbbbbbbbb', safety_checkpoint: 1, files: ['src/a.ts', '<b>x</b>.md'], agent_told: true, agent_note: 'told claude: files reverted to #2' }));
    return new Response('{}', { status: 404 });
  }));
}

beforeEach(() => {
  control = true;
  calls.length = 0;
  stubFetch();
});
afterEach(() => vi.unstubAllGlobals());

describe('RevertPanel (SC-E4)', () => {
  it('lists checkpoints newest first, as text', async () => {
    const { container } = render(<RevertPanel paneId="p 1" onClose={() => {}} />);
    expect(await screen.findByText('turn start (claude prompt)')).toBeInTheDocument();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('#1');
  });

  it('control mode: Revert asks once, restores, and shows files + agent note', async () => {
    render(<RevertPanel paneId="p 1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revert to #2' }));
    expect(calls.some((c) => c.startsWith('POST'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, revert' }));
    const done = await screen.findByRole('status');
    expect(done).toHaveTextContent('Reverted to #2 (bbbbbbbb).');
    expect(done).toHaveTextContent('src/a.ts');
    expect(done).toHaveTextContent('<b>x</b>.md');
    expect(done).toHaveTextContent('Agent: told claude: files reverted to #2');
    expect(done).toHaveTextContent('revert #1 to undo this');
    expect(calls).toContain('POST /api/control/panes/p%201/checkpoints/2/restore');
    await waitFor(() => expect(calls.filter((c) => c === 'GET /api/control/panes/p%201/checkpoints').length).toBe(2));
  });

  it('Cancel sends nothing', async () => {
    render(<RevertPanel paneId="p 1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revert to #1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(calls.some((c) => c.startsWith('POST'))).toBe(false);
    expect(screen.getByRole('button', { name: 'Revert to #1' })).toBeInTheDocument();
  });

  it('not in control mode: no Revert buttons, says read-only', async () => {
    control = false;
    render(<RevertPanel paneId="p 1" onClose={() => {}} />);
    expect(await screen.findByText(/not in control mode/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revert to/ })).toBeNull();
  });

  it('a refused restore (409) shows the daemon words', async () => {
    stubFetch({ '/api/control/panes/p%201/checkpoints/2/restore': () => new Response(JSON.stringify({ error: 'the working tree has a merge in progress' }), { status: 409 }) });
    render(<RevertPanel paneId="p 1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revert to #2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, revert' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('the working tree has a merge in progress');
  });

  it('no checkpoints yet says so', async () => {
    stubFetch({ '/api/control/panes/p%201/checkpoints': () => new Response('[]') });
    render(<RevertPanel paneId="p 1" onClose={() => {}} />);
    expect(await screen.findByText(/No checkpoints for this pane yet/)).toBeInTheDocument();
  });
});
