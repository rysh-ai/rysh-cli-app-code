// DESK-CATCHUP G1-G4 (0.2.23): the pane's agent controls send the same `##` lines the TUI types, in rysh mode for
// this pane, only from fixed choices (nothing typed reaches the line except a checked budget).
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('../utils/commands', () => ({ sendCommand: (...a: unknown[]) => send(...a) }));

import { AgentControls, budgetArg } from './AgentControls';
import type { PaneSnapshot } from '../types';

const pane = (meta: Record<string, string> = {}) => ({ id: 'pane-1', meta }) as PaneSnapshot;
const lines = () => send.mock.calls.map((c) => c[1]);
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Agent' }));

describe('AgentControls', () => {
  beforeEach(() => send.mockReset());

  it('starts a coding agent in a pane that has none (G4)', () => {
    render(<AgentControls pane={pane()} />);
    open();
    for (const kind of ['claude', 'codex', 'opencode', 'cursor']) fireEvent.click(screen.getByRole('button', { name: `Start ${kind}` }));
    expect(lines()).toEqual(['##claude', '##codex', '##opencode', '##cursor'].map((text) => ({ text, mode: 'rysh', pane_id: 'pane-1' })));
    expect(send.mock.calls.every((c) => c[0] === 'submit_input')).toBe(true);
  });

  it('sets plan, effort and fast for a claude pane, showing the current switches (G1)', () => {
    render(<AgentControls pane={pane({ 'agent.kind': 'claude', 'agent.mode.plan': '1', 'agent.effort': 'high' })} />);
    open();
    expect((screen.getByRole('checkbox', { name: 'Plan mode' }) as HTMLInputElement).checked).toBe(true);
    const effort = screen.getByRole('combobox', { name: 'Effort' }) as HTMLSelectElement;
    expect(effort.value).toBe('high');
    expect([...effort.options].map((o) => o.value)).toEqual(['', 'low', 'medium', 'high', 'xhigh', 'max']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Plan mode' }));
    fireEvent.change(effort, { target: { value: 'max' } });
    fireEvent.change(effort, { target: { value: '' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Fast mode' }));
    expect(lines().map((l) => l.text)).toEqual(['##pane mode plan off', '##pane mode effort max', '##pane mode effort off', '##pane mode fast on']);
  });

  it('offers only the switches the agent CLI documents', () => {
    render(<AgentControls pane={pane({ 'agent.kind': 'codex' })} />);
    open();
    expect(screen.queryByRole('checkbox', { name: 'Plan mode' })).toBeNull();
    expect([...(screen.getByRole('combobox', { name: 'Effort' }) as HTMLSelectElement).options].map((o) => o.value)).toEqual(['', 'low', 'medium', 'high']);
    expect(screen.getByRole('checkbox', { name: 'Fast mode' })).toBeTruthy();
  });

  it('sends a repository action to this pane (G2)', () => {
    render(<AgentControls pane={pane({ 'agent.kind': 'cursor' })} />);
    open();
    for (const a of ['review', 'create-pr', 'fix-errors', 'resolve-conflicts']) fireEvent.click(screen.getByRole('button', { name: `Action ${a}` }));
    expect(lines().map((l) => l.text)).toEqual(['##action review', '##action create-pr', '##action fix-errors', '##action resolve-conflicts']);
  });

  it('sets a checked daily budget and refuses anything else (G3)', () => {
    render(<AgentControls pane={pane({ 'agent.kind': 'claude' })} />);
    open();
    const box = screen.getByRole('textbox', { name: 'Daily budget' });
    fireEvent.change(box, { target: { value: '5; ##secret show' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set budget' }));
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: ' $5 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set budget' }));
    expect(lines().map((l) => l.text)).toEqual(['##cost budget $5']);
  });

  it('budgetArg takes tokens with k/m, dollars and 0 only', () => {
    expect(['500k', '2m', '1200', '$5', '$2.50', '0', '$0'].map(budgetArg)).toEqual(['500k', '2m', '1200', '$5', '$2.50', '0', '$0']);
    for (const bad of ['', 'x', '5k5', '$', '$1.234', '-1', '5 6', '1\n##x', 'k']) expect(budgetArg(bad)).toBeNull();
  });
});
