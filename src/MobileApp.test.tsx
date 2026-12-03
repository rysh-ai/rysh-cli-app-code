import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MobileApp from './MobileApp';
import { useStore } from './store';
import type { PendingApproval, WorkspaceSnapshot } from './types';

// E-12b: a gated tool blocks in the TUI until someone answers it, and the phone
// could not answer. The data plane was never the gap — useWebSocket already puts
// the approval_request in the shared store, and the server's `approval_response`
// command (internal/web/server.go) publishes to the same subject the TUI does,
// which is what releases waitForApproval in the orchestrator. What was missing
// was a surface: MobileApp mounted no approval UI at all, and the desktop's
// answers were bound to the y/Y/n/N keys a phone does not have.
//
// So these tests pin the two halves of "a phone can approve": the dialog is
// REACHABLE on the phone (whatever screen it is on), and every answer the
// desktop keyboard can give is reachable by TAP, with the same wire payload.

// The socket is not under test here: MobileApp calls useWebSocket() to open the
// content plane, and jsdom would dial a real ws://localhost. Seed the store the
// way the socket would.
vi.mock('./hooks/useWebSocket', () => ({ useWebSocket: () => undefined }));
const arch = vi.hoisted(() => ({ archivePane: vi.fn(), unarchivePane: vi.fn(), listArchived: vi.fn(async (): Promise<unknown[]> => []) }));
vi.mock('./utils/archiveApi', () => arch);
vi.mock('./components/MergeSection', () => ({ MergeSection: ({ paneId }: { paneId: string }) => <div data-testid="merge">{paneId}</div> }));

const SNAPSHOT: WorkspaceSnapshot = {
  tabs: [
    {
      id: 't1',
      title: 'build',
      active_pane_id: 'pane-1',
      lanes: [
        {
          id: 'l1',
          flex: 1,
          active_pane_id: 'pane-1',
          pane_groups: [
            {
              id: 'g1',
              active_pane_id: 'pane-1',
              panes: [
                {
                  id: 'pane-1',
                  title: 'claude',
                  flex: 1,
                  mode: 'prompt',
                  output: '',
                  status: 'waiting',
                  last_command: '',
                  provider_name: '',
                  attention_count: 1,
                },
              ],
            },
          ],
        },
      ],
    },
  ],
  active_tab_id: 't1',
  active_pane_id: 'pane-1',
};

const APPROVAL: PendingApproval = {
  pane_id: 'pane-1',
  request: {
    request_id: 'req-7',
    orchestrator_id: 'orc-1',
    tool_call_id: 'call-1',
    type: 'bash',
    description: 'Run: rm -rf build/',
    choices: [],
  },
};

/** Seed a connected phone with a tool waiting on an answer. */
function pendingOnPhone(approval: PendingApproval | null = APPROVAL) {
  const send = vi.fn();
  act(() => {
    useStore.setState({
      snapshot: SNAPSHOT,
      connected: true,
      ws: { readyState: WebSocket.OPEN, send } as unknown as WebSocket,
      pendingApproval: approval,
      mode: approval ? 'approval' : 'normal',
    });
  });
  return send;
}

/** The single approval_response params object sent through the socket. */
function approvalSent(send: ReturnType<typeof vi.fn>) {
  const msgs = send.mock.calls
    .map((c) => JSON.parse(c[0] as string))
    .filter((m) => m.type === 'command' && m.data.action === 'approval_response');
  return msgs.map((m) => m.data.params);
}

afterEach(() => {
  arch.listArchived.mockReset().mockResolvedValue([]);
  act(() => {
    useStore.setState({
      snapshot: null,
      connected: false,
      ws: null,
      pendingApproval: null,
      approvalError: null,
      mode: 'normal',
    });
  });
});

describe('MobileApp — approving a gated tool from the phone', () => {
  it('shows the waiting tool without being on the pane that raised it', () => {
    pendingOnPhone();
    render(<MobileApp />);

    // The phone opens on the tab list; an approval that can only be seen after
    // drilling into the right pane is an approval nobody answers.
    expect(screen.getByText('Run: rm -rf build/')).toBeInTheDocument();
  });

  it('shows nothing when no tool is waiting', () => {
    pendingOnPhone(null);
    render(<MobileApp />);

    expect(screen.queryByRole('button', { name: /^approve$/i })).not.toBeInTheDocument();
  });

  it('approves with a tap, releasing the tool waiting in the TUI', () => {
    const send = pendingOnPhone();
    render(<MobileApp />);

    fireEvent.click(screen.getByRole('button', { name: /^approve$/i }));

    expect(approvalSent(send)).toEqual([
      { pane_id: 'pane-1', request_id: 'req-7', decision: 'yes', reason: '' },
    ]);
    // Answered once: the dialog closes so a second tap cannot double-answer.
    expect(useStore.getState().pendingApproval).toBeNull();
    expect(useStore.getState().mode).toBe('normal');
  });

  it('rejects with a tap', () => {
    const send = pendingOnPhone();
    render(<MobileApp />);

    fireEvent.click(screen.getByRole('button', { name: /^reject$/i }));

    expect(approvalSent(send)).toEqual([
      { pane_id: 'pane-1', request_id: 'req-7', decision: 'no', reason: '' },
    ]);
  });

  it('offers approve-always by tap, the way the y/Y keys do', () => {
    const send = pendingOnPhone();
    render(<MobileApp />);

    fireEvent.click(screen.getByRole('button', { name: /always/i }));

    expect(approvalSent(send)[0]).toMatchObject({ decision: 'yes_always' });
  });

  it('rejects with a typed reason — no Enter key required', () => {
    const send = pendingOnPhone();
    render(<MobileApp />);

    fireEvent.click(screen.getByRole('button', { name: /reason/i }));
    const input = screen.getByPlaceholderText(/reason/i);
    fireEvent.change(input, { target: { value: 'that deletes the build' } });
    // A phone keyboard's return key is not guaranteed to submit, so the send
    // must be its own tap target.
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(approvalSent(send)).toEqual([
      {
        pane_id: 'pane-1',
        request_id: 'req-7',
        decision: 'no_with_explanation',
        reason: 'that deletes the build',
      },
    ]);
  });

  it('says so when the server refuses the answer', () => {
    pendingOnPhone(null);
    act(() => {
      useStore.setState({
        approvalError: 'unknown approval decision "approve"',
      });
    });
    render(<MobileApp />);

    // submitApproval closes the dialog optimistically, so a refusal that only
    // went to a console would leave the phone showing "answered" for a tool
    // that is still blocked. It has to appear on the phone itself.
    expect(screen.getByText(/unknown approval decision/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));
    expect(useStore.getState().approvalError).toBeNull();
  });

  // F-47: the index travels as choice_idx (which ask_user consumes) and the
  // label as reason. It used to be String(index) in reason, which ask_user
  // handed to the model as a bare zero-based number.
  it('sends a choice by tapping it', () => {
    const send = pendingOnPhone({
      ...APPROVAL,
      request: {
        ...APPROVAL.request,
        choices: [
          { label: 'keep going', description: '' },
          { label: 'stop here', description: '' },
        ],
      },
    });
    render(<MobileApp />);

    fireEvent.click(screen.getByText('stop here'));

    expect(approvalSent(send)).toEqual([
      {
        pane_id: 'pane-1',
        request_id: 'req-7',
        decision: 'choice_selected',
        reason: 'stop here',
        choice_idx: 1,
      },
    ]);
  });
});

// F-92: ask_user's question arrives as an approval request of type "question".
// It is not a gate, so it must not be shown or answered as one: Approve /
// Always / Reject reached the model as "(user provided empty response)", and an
// open question had no way to type an answer except "Reason…", sent and echoed
// as a rejection.
const QUESTION: PendingApproval = {
  pane_id: 'pane-1',
  request: {
    request_id: 'req-q',
    orchestrator_id: '',
    tool_call_id: 'req-q',
    type: 'question',
    description: 'Which database should I use?',
    choices: [],
  },
};

describe('MobileApp — answering a question from the phone', () => {
  it('shows a question, not an approval: no Approve / Always / Reject', () => {
    pendingOnPhone(QUESTION);
    render(<MobileApp />);

    expect(screen.getByText('Which database should I use?')).toBeInTheDocument();
    expect(screen.queryByText(/APPROVAL REQUIRED/)).toBeNull();
    expect(screen.getByText(/QUESTION/)).toBeInTheDocument();
    for (const name of [/^approve$/i, /^always$/i, /^reject$/i, /reason/i]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('sends a typed answer as yes + the text', () => {
    const send = pendingOnPhone(QUESTION);
    render(<MobileApp />);

    fireEvent.change(screen.getByPlaceholderText(/answer/i), { target: { value: 'use postgres' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    expect(approvalSent(send)).toEqual([
      { pane_id: 'pane-1', request_id: 'req-q', decision: 'yes', reason: 'use postgres' },
    ]);
    expect(useStore.getState().pendingApproval).toBeNull();
  });

  it('sends the answer on Enter in the answer field', () => {
    const send = pendingOnPhone(QUESTION);
    render(<MobileApp />);

    const input = screen.getByPlaceholderText(/answer/i);
    fireEvent.change(input, { target: { value: 'sqlite' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(approvalSent(send)).toEqual([
      { pane_id: 'pane-1', request_id: 'req-q', decision: 'yes', reason: 'sqlite' },
    ]);
  });

  it('does not send an empty answer', () => {
    const send = pendingOnPhone(QUESTION);
    render(<MobileApp />);

    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    expect(approvalSent(send)).toEqual([]);
    expect(useStore.getState().pendingApproval).not.toBeNull();
  });

  it('declines with a tap', () => {
    const send = pendingOnPhone(QUESTION);
    render(<MobileApp />);

    fireEvent.click(screen.getByRole('button', { name: /decline/i }));

    expect(approvalSent(send)).toEqual([
      { pane_id: 'pane-1', request_id: 'req-q', decision: 'no', reason: '' },
    ]);
  });

  it('still answers a multiple-choice question by tapping an option', () => {
    const send = pendingOnPhone({
      ...QUESTION,
      request: {
        ...QUESTION.request,
        choices: [
          { label: 'postgres', description: '' },
          { label: 'sqlite', description: '' },
        ],
      },
    });
    render(<MobileApp />);

    fireEvent.click(screen.getByText('sqlite'));

    expect(approvalSent(send)).toEqual([
      { pane_id: 'pane-1', request_id: 'req-q', decision: 'choice_selected', reason: 'sqlite', choice_idx: 1 },
    ]);
  });
});

// Sprint 0.2.20 (desktop review S1): the phone shows the untrusted-workspace
// banner too, on every screen (the phone web UI runs only the daemon as well).
describe('MobileApp — untrusted workspace', () => {
  it('shows the banner from the snapshot, outside the drill-down', () => {
    act(() => {
      useStore.setState({
        snapshot: { ...SNAPSHOT, workspace_untrusted: true, workspace_trust_why: 'not approved on this machine' } as WorkspaceSnapshot,
        connected: true,
      });
    });
    render(<MobileApp />);
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('Workspace not trusted');
    expect(banner.textContent).toContain('##ws trust status');
  });

  // CW-E10 (11-28): the banner was a fixed layer at the top; on a phone its text wraps to ~116 px and covered the
  // first tab row, so tab 1 could not be tapped (qa run 20, Chrome repro out/rysh-mobile-web-tapcheck). It is now
  // part of the page: a block above the screen in the same column, never a fixed layer over it.
  it('puts the banner in the page above the tabs, not as a fixed layer over the first tab', () => {
    act(() => {
      useStore.setState({ snapshot: { ...SNAPSHOT, workspace_untrusted: true } as WorkspaceSnapshot, connected: true });
    });
    render(<MobileApp />);
    const banner = screen.getByRole('status');
    const tab = screen.getByRole('button', { name: /build/ });
    expect(banner.closest('.fixed')).toBeNull();
    expect(banner.compareDocumentPosition(tab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(banner.parentElement?.contains(tab)).toBe(true);
    fireEvent.click(tab);
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
  });

  it('shows nothing when the workspace is trusted', () => {
    act(() => {
      useStore.setState({ snapshot: SNAPSHOT, connected: true });
    });
    render(<MobileApp />);
    expect(screen.queryByText(/Workspace not trusted/)).not.toBeInTheDocument();
  });
});

// C5-REMOTE (0.2.22): phone remote control through the session's own web server, with the commands the desktop
// already sends (out/web-c5-remote-gap-2026-11-22.md W1, W2). No new API.
function commandsSent(send: ReturnType<typeof vi.fn>) {
  return send.mock.calls.map((c) => JSON.parse(c[0] as string)).filter((m) => m.type === 'command').map((m) => m.data);
}

describe('MobileApp — switching workspaces from the phone (W1)', () => {
  it('lists the workspaces and switches with switch_workspace, like the desktop header', () => {
    const send = pendingOnPhone(null);
    act(() => {
      useStore.setState({ snapshot: { ...SNAPSHOT, workspaces: ['default', 'docs'], active_workspace: 0 } });
    });
    render(<MobileApp />);
    const group = screen.getByRole('group', { name: 'Workspaces' });
    expect(group).toHaveTextContent('default');
    fireEvent.click(screen.getByText('docs'));
    expect(commandsSent(send)).toContainEqual({ action: 'switch_workspace', params: { index: 1 } });
    send.mockClear();
    fireEvent.click(screen.getByText('default'));
    expect(commandsSent(send).filter((c) => c.action === 'switch_workspace')).toEqual([]);
  });

  it('shows no workspace list with one workspace', () => {
    pendingOnPhone(null);
    act(() => {
      useStore.setState({ snapshot: { ...SNAPSHOT, workspaces: ['default'], active_workspace: 0 } });
    });
    render(<MobileApp />);
    expect(screen.queryByRole('group', { name: 'Workspaces' })).toBeNull();
  });
});

describe('MobileApp — stopping a built-in AI run from the phone (W2)', () => {
  // The pane screen mounts PaneBox, which watches its size; jsdom has no ResizeObserver.
  beforeAll(() => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  const withStatus = (status: string) => {
    const pane = { ...SNAPSHOT.tabs[0].lanes[0].pane_groups[0].panes[0], status };
    const tab = { ...SNAPSHOT.tabs[0], lanes: [{ ...SNAPSHOT.tabs[0].lanes[0], pane_groups: [{ ...SNAPSHOT.tabs[0].lanes[0].pane_groups[0], panes: [pane] }] }] };
    return { ...SNAPSHOT, tabs: [tab] };
  };
  const openPane = () => {
    render(<MobileApp />);
    fireEvent.click(screen.getByText('build'));
    fireEvent.click(screen.getByText('claude'));
  };

  it('a running [agentic] pane has a Stop button that sends agentic_cancel, as Ctrl+C does on the desktop', () => {
    const send = pendingOnPhone(null);
    act(() => { useStore.setState({ snapshot: withStatus('[agentic] thinking') }); });
    openPane();
    send.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Stop the AI run' }));
    expect(commandsSent(send)).toEqual([{ action: 'agentic_cancel', params: { pane_id: 'pane-1' } }]);
  });

  it.each(['[agentic] done', '[agentic] error', 'waiting', ''])('no Stop button when the status is %j', (status) => {
    pendingOnPhone(null);
    act(() => { useStore.setState({ snapshot: withStatus(status) }); });
    openPane();
    expect(screen.queryByRole('button', { name: 'Stop the AI run' })).toBeNull();
  });
});

describe('MobileApp — the pane pull request and the C2 merge gate from the phone', () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  it('PR opens the desktop MergeSection for this pane and closes again; back closes it too', () => {
    pendingOnPhone(null);
    render(<MobileApp />);
    fireEvent.click(screen.getByText('build'));
    fireEvent.click(screen.getByText('claude'));
    expect(screen.queryByTestId('merge')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pull request' }));
    expect(screen.getByRole('region', { name: 'Pull request and merge' })).toHaveTextContent('pane-1');
    fireEvent.click(screen.getByRole('button', { name: 'Pull request' }));
    expect(screen.queryByTestId('merge')).toBeNull();
  });
});

describe('MobileApp — archiving a pane from the phone (ARCH)', () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  const openPane = () => {
    pendingOnPhone(null);
    render(<MobileApp />);
    fireEvent.click(screen.getByText('build'));
    fireEvent.click(screen.getByText('claude'));
  };
  it('Archive posts the archive for this pane and goes back to the pane list', async () => {
    arch.listArchived.mockResolvedValue([]);
    arch.archivePane.mockReset().mockResolvedValue(undefined);
    openPane();
    fireEvent.click(screen.getByRole('button', { name: 'Archive this pane' }));
    expect(arch.archivePane).toHaveBeenCalledWith('pane-1');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Archive this pane' })).toBeNull());
  });
  it('a refusal (no control mode) stays on the pane and says why', async () => {
    arch.listArchived.mockResolvedValue([]);
    arch.archivePane.mockReset().mockRejectedValue(new Error('Archiving needs control mode on this session.'));
    openPane();
    fireEvent.click(screen.getByRole('button', { name: 'Archive this pane' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('needs control mode');
    expect(screen.getByRole('button', { name: 'Archive this pane' })).toBeInTheDocument();
  });
  it('the tabs list shows archived panes with Unarchive', async () => {
    arch.listArchived.mockReset().mockResolvedValueOnce([{ id: 'p9', name: 'old chat', tab: 'build', program: 'claude', archived_at: '' }]).mockResolvedValue([]);
    arch.unarchivePane.mockReset().mockResolvedValue(undefined);
    pendingOnPhone(null);
    render(<MobileApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Unarchive old chat' }));
    expect(arch.unarchivePane).toHaveBeenCalledWith('p9');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Archived panes' })).toBeNull());
  });
});

describe('MobileApp — tasks and task workspaces from the phone (W4)', () => {
  it('opens the task board from the tabs list, with archive as the only workspace verb', () => {
    pendingOnPhone(null);
    render(<MobileApp />);
    fireEvent.click(screen.getByText('Tasks and workspaces'));
    expect(screen.getByLabelText('New workspace')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /back/i }));
    expect(screen.getByText('Tasks and workspaces')).toBeInTheDocument();
  });
});
