import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskDoc } from './model';

// TB board view: loads the list, follows task_changed frames, offers only the buttons the daemon will accept,
// and shows the daemon's refusal in its own words (e.g. "already claimed by pane:abc").
const send = vi.fn();
vi.mock('./client', () => ({ sendTaskCommand: (...a: unknown[]) => send(...a) }));
import { dispatchTaskChanged } from './events';
import { TaskBoard } from './TaskBoard';

const t = (over: Partial<TaskDoc>): TaskDoc => ({
  id: 't-1', title: 'Fix login', body: '', state: 'open', claimed_by: '', offered_to: '', created_by: 'user:ana',
  mentions: [], updated_at: '2026-11-13T10:00:00Z', history: [], ...over,
});

describe('TaskBoard', () => {
  beforeEach(() => {
    send.mockReset();
    send.mockImplementation(async (verb: string) =>
      verb === 'list' ? { tasks: [t({}), t({ id: 't-2', title: 'Ship docs', state: 'claimed', claimed_by: 'user:ana' })] } : {});
  });

  it('loads the list and draws one column per state', async () => {
    render(<TaskBoard me="user:ana" />);
    expect(send).toHaveBeenCalledWith('list', {});
    const open = await screen.findByRole('region', { name: 'Open' });
    expect(await within(open).findByText('Fix login')).toBeInTheDocument();
    const claimed = screen.getByRole('region', { name: 'Claimed' });
    expect(within(claimed).getByText('Ship docs')).toBeInTheDocument();
    expect(within(claimed).getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('claim sends the verb; a refusal shows the daemon text', async () => {
    send.mockImplementation(async (verb: string) => {
      if (verb === 'list') return { tasks: [t({})] };
      throw new Error('already claimed by pane:abc');
    });
    render(<TaskBoard me="user:ana" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Claim' }));
    expect(send).toHaveBeenCalledWith('claim', { id: 't-1' });
    expect(await screen.findByRole('alert')).toHaveTextContent('already claimed by pane:abc');
  });

  it('follows task_changed frames, ignoring older revisions', async () => {
    render(<TaskBoard me="user:ana" />);
    await screen.findByText('Fix login');
    act(() => dispatchTaskChanged({ task: t({ state: 'claimed', claimed_by: 'pane:abc' }), rev: 3 }));
    const claimed = screen.getByRole('region', { name: 'Claimed' });
    await waitFor(() => expect(within(claimed).getByText('Fix login')).toBeInTheDocument());
    expect(within(claimed).getByText('pane:abc')).toBeInTheDocument();
    act(() => dispatchTaskChanged({ task: t({ state: 'open' }), rev: 2 }));
    expect(within(screen.getByRole('region', { name: 'Claimed' })).getByText('Fix login')).toBeInTheDocument();
  });

  it('adds a task and hands one off to an @actor', async () => {
    render(<TaskBoard me="user:ana" />);
    await screen.findByText('Ship docs');
    fireEvent.change(screen.getByLabelText('New task'), { target: { value: 'Write tests @reviewer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(send).toHaveBeenCalledWith('add', { title: 'Write tests @reviewer' });
    const claimed = screen.getByRole('region', { name: 'Claimed' });
    fireEvent.click(within(claimed).getByRole('button', { name: 'Hand off' }));
    fireEvent.change(within(claimed).getByLabelText('Hand off to'), { target: { value: '@reviewer' } });
    fireEvent.click(within(claimed).getByRole('button', { name: 'Send' }));
    expect(send).toHaveBeenCalledWith('handoff', { id: 't-2', to: '@reviewer' });
  });

  it('a claim of a task already mine says so, not as an error', async () => {
    send.mockImplementation(async (verb: string) =>
      verb === 'list' ? { tasks: [t({})] } : { task: t({ state: 'claimed', claimed_by: 'user:ana' }), noop: true });
    render(<TaskBoard me="user:ana" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Claim' }));
    expect(await screen.findByRole('status')).toHaveTextContent('This task is already yours.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the offerer can withdraw an offer not yet claimed, and sees who it is offered to', async () => {
    send.mockImplementation(async (verb: string) =>
      verb === 'list' ? { tasks: [t({ state: 'offered', offered_to: 'user:typo', offered_by: 'user:ana' })] } : {});
    render(<TaskBoard me="user:ana" />);
    const offered = await screen.findByRole('region', { name: 'Offered' });
    expect(within(offered).getByText('offered to user:typo')).toBeInTheDocument();
    fireEvent.click(within(offered).getByRole('button', { name: 'Withdraw' }));
    expect(send).toHaveBeenCalledWith('withdraw', { id: 't-1' });
  });
});

// SC-E2: the workspace section.
describe('TaskBoard workspaces', () => {
  const repo = { root: '/w/app', branch: 'task/t-9', worktree: '/w/app/.rysh/worktrees/task-t-9', base: 'origin/main' };
  beforeEach(() => {
    send.mockReset();
    send.mockImplementation(async (verb: string) => {
      if (verb === 'list') return { tasks: [t({ id: 't-9', title: 'Login bug', state: 'claimed', claimed_by: 'user:owner', repos: [repo], status: 'in_progress' })] };
      if (verb === 'archive') return { lines: ['app: worktree removed, branch task/t-9 kept'] };
      if (verb === 'new') throw new Error('owner_door_only: new runs only from the desktop app on this machine');
      return {};
    });
  });

  it('shows the workspace in its column with its branch, and archives it', async () => {
    render(<TaskBoard me="user:owner" />);
    const col = await screen.findByRole('region', { name: 'In progress' });
    expect(within(col).getByText('Login bug')).toBeInTheDocument();
    expect(within(col).getByText('app · task/t-9')).toBeInTheDocument();
    fireEvent.click(within(col).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith('archive', { id: 't-9' }));
    expect(await screen.findByText('app: worktree removed, branch task/t-9 kept')).toBeInTheDocument();
  });

  it('New workspace sends one new verb with the title and shows a refusal as it came', async () => {
    render(<TaskBoard me="user:owner" />);
    await screen.findByRole('region', { name: 'In progress' });
    fireEvent.change(screen.getByLabelText('New workspace'), { target: { value: 'Fix the login page' } });
    fireEvent.click(screen.getByRole('button', { name: 'New workspace' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith('new', { title: 'Fix the login page' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('owner_door_only');
  });
});

// C5-REMOTE W4 (cli-core + security-lead ledger 484): the phone's door may send new + archive only; start,
// restore and PR merge stay on the desktop app. The board shows only the buttons that door may send.
describe('TaskBoard on a door with a workspace allow-list (the phone)', () => {
  const started = { root: '/w/app', branch: 'task/t-9', worktree: '/w/app/.rysh/worktrees/task-t-9', base: 'origin/main' };
  const notStarted = { root: '/w/app', branch: 'task/t-8', worktree: '', base: 'origin/main' };
  beforeEach(() => {
    send.mockReset();
    send.mockImplementation(async (verb: string) =>
      verb === 'list'
        ? { tasks: [
            t({ id: 't-9', title: 'Started one', state: 'claimed', claimed_by: 'user:owner', repos: [started], status: 'in_progress' }),
            t({ id: 't-8', title: 'Not started', state: 'claimed', claimed_by: 'user:owner', repos: [notStarted] }),
            t({ id: 't-7', title: 'Archived one', state: 'done', repos: [started], archived_at: '2026-11-21T10:00:00Z' }),
          ] }
        : {});
  });

  it('offers Archive, never Start or Restore; New workspace stays', async () => {
    render(<TaskBoard me="user:owner" workspaceActions={['archive']} />);
    await screen.findByText('Started one');
    expect(screen.getAllByRole('button', { name: 'Archive' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New workspace' })).toBeInTheDocument();
  });

  it('without the allow-list (the desktop app) every button is there', async () => {
    render(<TaskBoard me="user:owner" />);
    await screen.findByText('Started one');
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
  });
});
