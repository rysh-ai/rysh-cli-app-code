import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PaneInput } from './PaneInput';
import { useStore } from '../store';
import type { PaneSnapshot, WorkspaceSnapshot } from '../types';

// VOICE-PANE (sprint 0.2.27 row, merged 0.2.30): next to the mic, a "read back"
// button speaks the pane's last answer with the browser's own speechSynthesis
// (on the device; no provider, nothing leaves the phone).

const pane = {
  id: 'pane-1',
  title: 'claude',
  flex: 1,
  mode: 'ai',
  output: 'on screen',
  ai_output: 'First answer about the build.\n\n\x1b[1mThe tests pass.\x1b[0m\nThe branch is ready to land.\n',
  status: 'idle',
  last_command: '',
  provider_name: '',
  attention_count: 0,
} as unknown as PaneSnapshot;

const snapshot = {
  tabs: [
    {
      id: 't1',
      title: 'build',
      active_pane_id: pane.id,
      lanes: [{ id: 'l1', flex: 1, active_pane_id: pane.id, pane_groups: [{ id: 'g1', active_pane_id: pane.id, panes: [pane] }] }],
    },
  ],
  active_tab_id: 't1',
  active_pane_id: pane.id,
} as unknown as WorkspaceSnapshot;

const voiceOn = { enabled: true, provider: 'local', hotkey: '', language: '' };

afterEach(() => {
  act(() => {
    useStore.setState({ snapshot: null, voiceConfig: null, voiceState: 'idle', voiceError: null });
  });
  vi.unstubAllGlobals();
});

function stubSpeech(voices = [{ name: 'Samantha', lang: 'en-US', localService: true }]) {
  const spoken: string[] = [];
  const speak = vi.fn((u: { text: string }) => spoken.push(u.text));
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => voices });
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    }
  );
  return { spoken, speak, cancel };
}

describe('PaneInput read-back (VOICE-PANE)', () => {
  it('read back speaks the last answer', () => {
    const { spoken, cancel } = stubSpeech();
    act(() => {
      useStore.setState({ snapshot, voiceConfig: voiceOn });
    });
    render(<PaneInput paneId="pane-1" isActive inputMode={'ai' as never} pipelineActive={false} />);
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Read back the last answer' }));
    expect(cancel).toHaveBeenCalled();
    expect(spoken).toEqual(['The tests pass. The branch is ready to land.']);
  });

  // security-lead-rysh-code 15684 MED-1: an online voice would send the pane
  // text out, so with only online voices nothing is read and the footer says why.
  it('read back with only online voices speaks nothing and says why', () => {
    const { spoken } = stubSpeech([{ name: 'Online English', lang: 'en-US', localService: false }]);
    act(() => {
      useStore.setState({ snapshot, voiceConfig: voiceOn, voiceState: 'idle', voiceError: null });
    });
    render(<PaneInput paneId="pane-1" isActive inputMode={'ai' as never} pipelineActive={false} />);
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Read back the last answer' }));
    expect(spoken).toEqual([]);
    expect(useStore.getState().voiceError).toMatch(/on-device voice/);
  });

  it('shows no read-back button where the browser cannot speak', () => {
    vi.stubGlobal('speechSynthesis', undefined);
    act(() => {
      useStore.setState({ snapshot, voiceConfig: voiceOn });
    });
    render(<PaneInput paneId="pane-1" isActive inputMode={'ai' as never} pipelineActive={false} />);
    expect(screen.queryByRole('button', { name: 'Read back the last answer' })).toBeNull();
    // The mic stays: read-back is optional, voice input is not tied to it.
    expect(screen.getByTitle('Start voice input')).not.toBeNull();
  });
});
