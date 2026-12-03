// DESK-CATCHUP G5/G6 (0.2.23): chat search (E7-SRCH ##search) and the agents tree / stop-all (SC-E3 ##agents) from
// the header. Each sends the TUI's own `##` line in rysh mode for the pane the user sees, and shows that pane's
// rysh output so the answer is visible.
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
const setInputMode = vi.hoisted(() => vi.fn());
vi.mock('../utils/commands', () => ({ sendCommand: (...a: unknown[]) => send(...a) }));
vi.mock('../store', () => ({
  useStore: { getState: () => ({ getEffectiveActivePaneID: () => 'pane-7', setInputMode }) },
}));

import { SessionTools, searchQuery } from './SessionTools';

const texts = () => send.mock.calls.map((c) => c[1].text);

describe('SessionTools', () => {
  beforeEach(() => {
    send.mockReset();
    setInputMode.mockReset();
  });

  it('searches what was said, in the focused pane, and shows its rysh output (G5)', () => {
    render(<SessionTools />);
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Search query' }), { target: { value: '  deploy failed  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(send).toHaveBeenCalledWith('submit_input', { text: '##search deploy failed', mode: 'rysh', pane_id: 'pane-7' });
    expect(setInputMode).toHaveBeenCalledWith('pane-7', 'rysh');
  });

  it('never sends a second line, whatever is pasted into the box', () => {
    render(<SessionTools />);
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Search query' }), { target: { value: 'x\n##secret show' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(texts().every((t) => !/[\r\n]/.test(t) && t.startsWith('##search '))).toBe(true);
  });

  it('shows the agents tree, and stops every agent only after a confirm (G6)', () => {
    const confirm = vi.spyOn(window, 'confirm');
    render(<SessionTools />);
    fireEvent.click(screen.getByRole('button', { name: 'Agents tree' }));
    confirm.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Stop all agents' }));
    confirm.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Stop all agents' }));
    expect(texts()).toEqual(['##agents tree', '##agents stop-all']);
    expect(confirm).toHaveBeenCalledTimes(2);
    confirm.mockRestore();
  });

  it('searchQuery keeps one plain line of up to 200 characters', () => {
    expect(searchQuery('  a  b ')).toBe('a  b');
    for (const bad of ['', '   ', 'a\nb', 'a\rb', 'a\u0000b', 'x'.repeat(201)]) expect(searchQuery(bad)).toBeNull();
  });
});
