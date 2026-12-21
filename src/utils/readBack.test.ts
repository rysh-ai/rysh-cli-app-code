import { afterEach, describe, expect, it, vi } from 'vitest';
import { lastAnswer, READ_BACK_MAX, speak } from './readBack';

describe('lastAnswer (VOICE-PANE read-back)', () => {
  it('takes the last paragraph of the AI answer, without escapes', () => {
    expect(
      lastAnswer({ output: 'shell', ai_output: 'one\n\n\x1b[32mtwo\x1b[0m\nthree\n\n\n' })
    ).toBe('two three');
  });

  it('falls back to the pane output when there is no AI answer', () => {
    expect(lastAnswer({ output: 'make: ok\n\nall 12 tests pass\n', ai_output: '  ' })).toBe('all 12 tests pass');
  });

  it('drops OSC sequences and control characters', () => {
    expect(lastAnswer({ output: '\x1b]0;title\x07done\x07 \x08now' })).toBe('done now');
  });

  it('is empty for an empty pane', () => {
    expect(lastAnswer({ output: '' })).toBe('');
  });

  it('caps what it reads aloud', () => {
    const long = 'word '.repeat(1000);
    const got = lastAnswer({ output: long });
    expect(got.length).toBeLessThanOrEqual(READ_BACK_MAX);
    expect(got.endsWith('word')).toBe(true);
  });
});

// security-lead-rysh-code 15684 MED-1: some browsers' voices are online
// (localService false: the text goes to a speech service). Read-back uses only
// an on-device voice; with none it speaks nothing.

type V = { name: string; lang: string; localService: boolean };
const online: V = { name: 'Online English', lang: 'en-US', localService: false };
const onDevice: V = { name: 'Samantha', lang: 'en-US', localService: true };

function stubVoices(voices: V[]) {
  const said: { text: string; voice: unknown }[] = [];
  const s = {
    getVoices: () => voices,
    speak: vi.fn((u: { text: string; voice: unknown }) => said.push({ text: u.text, voice: u.voice })),
    cancel: vi.fn(),
  };
  vi.stubGlobal('speechSynthesis', s);
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      text: string;
      voice: unknown = null;
      lang = '';
      constructor(text: string) {
        this.text = text;
      }
    }
  );
  return { said, s };
}

describe('speak uses an on-device voice only (MED-1)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('picks the on-device voice over an online one', () => {
    const { said } = stubVoices([online, onDevice]);
    expect(speak('hello')).toBe(true);
    expect(said).toEqual([{ text: 'hello', voice: onDevice }]);
  });

  it('speaks nothing when every voice is online', () => {
    const { s } = stubVoices([online]);
    expect(speak('hello')).toBe(false);
    expect(s.speak).not.toHaveBeenCalled();
  });

  it('speaks nothing when there is no voice at all', () => {
    const { s } = stubVoices([]);
    expect(speak('hello')).toBe(false);
    expect(s.speak).not.toHaveBeenCalled();
  });
});
