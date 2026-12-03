// C5-REMOTE W3: the phone's model pick sends `##pane model <provider>/<name>` in rysh mode, only for a listed,
// enabled entry with plain names (nothing typed reaches the command line).
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('../utils/commands', () => ({ sendCommand: (...a: unknown[]) => send(...a) }));

import { PaneModelPicker, pickable } from './PaneModelPicker';
import type { PaneSnapshot } from '../types';

const pane = { id: 'pane-1', provider_name: 'anthropic', model: 'claude-sonnet-5-5', model_ref: 'anthropic/claude-sonnet-5-5' } as PaneSnapshot;
const models = [
  { provider: 'anthropic', name: 'claude-sonnet-5-5' },
  { provider: 'anthropic', name: 'claude-opus-5-5' },
  { provider: 'openai', name: 'gpt-x', disabled: true },
  { provider: 'evil', name: 'x\n##secret show' },
  { provider: 'a b', name: 'm' },
];

describe('PaneModelPicker', () => {
  beforeEach(() => send.mockReset());

  it('lists only enabled entries with plain names, the current one selected', () => {
    render(<PaneModelPicker pane={pane} models={models} />);
    const sel = screen.getByRole('combobox', { name: 'Model for this pane' }) as HTMLSelectElement;
    expect([...sel.options].map((o) => o.value)).toEqual(['anthropic/claude-sonnet-5-5', 'anthropic/claude-opus-5-5']);
    expect(sel.value).toBe('anthropic/claude-sonnet-5-5');
  });

  it('a pick sends the desktop line in rysh mode for this pane', () => {
    render(<PaneModelPicker pane={pane} models={models} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Model for this pane' }), { target: { value: 'anthropic/claude-opus-5-5' } });
    expect(send).toHaveBeenCalledWith('submit_input', { text: '##pane model anthropic/claude-opus-5-5', mode: 'rysh', pane_id: 'pane-1' });
  });

  it('a value not in the list sends nothing', () => {
    render(<PaneModelPicker pane={{ ...pane, model: '', model_ref: undefined }} models={models} />);
    const sel = screen.getByRole('combobox', { name: 'Model for this pane' });
    fireEvent.change(sel, { target: { value: 'openai/gpt-x' } });
    fireEvent.change(sel, { target: { value: '' } });
    expect(send).not.toHaveBeenCalled();
  });

  it('matches on model_ref, not provider_name + model', () => {
    // provider_name is the provider family; the registry entry is under another provider dir.
    const p = { id: 'pane-2', provider_name: 'anthropic', model: 'claude-opus-5-5', model_ref: 'work/claude-opus-5-5' } as PaneSnapshot;
    const list = [...models, { provider: 'work', name: 'claude-opus-5-5' }];
    render(<PaneModelPicker pane={p} models={list} />);
    expect((screen.getByRole('combobox', { name: 'Model for this pane' }) as HTMLSelectElement).value).toBe('work/claude-opus-5-5');
  });

  it('no registry match (no model_ref): the API id is the current label, nothing selected from the list', () => {
    const p = { id: 'pane-3', provider_name: 'anthropic', model: 'claude-x-api-id' } as PaneSnapshot;
    render(<PaneModelPicker pane={p} models={models} />);
    const sel = screen.getByRole('combobox', { name: 'Model for this pane' }) as HTMLSelectElement;
    expect(sel.value).toBe('');
    expect(sel.options[0].textContent).toBe('claude-x-api-id');
  });

  it('mirror-tab pane (neither field) shows Default', () => {
    render(<PaneModelPicker pane={{ id: 'pane-4', provider_name: '' } as PaneSnapshot} models={models} />);
    expect((screen.getByRole('combobox', { name: 'Model for this pane' }) as HTMLSelectElement).options[0].textContent).toBe('Default');
  });

  it('hidden when the daemon sends no list (older daemon) or none is pickable', () => {
    const { container, rerender } = render(<PaneModelPicker pane={pane} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<PaneModelPicker pane={pane} models={[models[2], models[3]]} />);
    expect(container).toBeEmptyDOMElement();
    expect(pickable(undefined)).toEqual([]);
  });
});
