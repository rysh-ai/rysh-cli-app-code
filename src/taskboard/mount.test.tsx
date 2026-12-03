import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// TB mount (desktop 11-13, rule 0k): the task board is the Control dashboard's fourth tab, "Tasks" — workspace-wide
// like Channels/Pairings/Humanoids, not a pane type. Hidden until the daemon answers task_command
// (rysh-sprinter 11-14: keep the board hidden until the cli half lands).
vi.mock('./client', () => ({ sendTaskCommand: vi.fn(async () => ({ tasks: [] })) }));
vi.mock('../utils/commands', () => ({ sendCommand: vi.fn(), sendControlStatus: vi.fn() }));
import { useStore } from '../store';
import { ControlDashboard } from '../components/ControlDashboard';
import { markTaskBoardReady, resetTaskBoard } from './available';

describe('Control dashboard Tasks tab', () => {
  beforeEach(() => resetTaskBoard());

  it('has no Tasks tab while the daemon has not answered task_command', () => {
    useStore.setState({ showDashboard: true, connected: false, dashboardTab: 'tasks' } as never);
    render(<ControlDashboard />);
    expect(screen.queryByRole('button', { name: 'Tasks' })).toBeNull();
    expect(screen.queryByLabelText('New task')).toBeNull();
  });

  it('lists a Tasks tab and shows the board when it is chosen', () => {
    markTaskBoardReady();
    useStore.setState({ showDashboard: true, connected: false, dashboardTab: 'channels' } as never);
    render(<ControlDashboard />);
    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    expect(useStore.getState().dashboardTab).toBe('tasks');
    expect(screen.getByLabelText('New task')).toBeInTheDocument();
  });
});
