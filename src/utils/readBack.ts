/**
 * VOICE-PANE read-back: speak a pane's last answer with the browser's own
 * speechSynthesis, with an on-device voice only (no provider, nothing is
 * uploaded), so it needs no server change and no key.
 */

/** READ_BACK_MAX caps how much of an answer is read aloud. */
export const READ_BACK_MAX = 1000;

/**
 * lastAnswer is the last paragraph of the pane's AI answer (its output when
 * there is none), as plain text: escape sequences and control characters are
 * dropped, whitespace is collapsed, and it is cut at a word to READ_BACK_MAX.
 */
export function lastAnswer(p: { output: string; ai_output?: string }): string {
  const src = p.ai_output && p.ai_output.trim() !== '' ? p.ai_output : p.output || '';
  const clean = src
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[@-_]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .trim();
  if (clean === '') return '';
  const blocks = clean.split(/\n\s*\n/);
  let text = blocks[blocks.length - 1].replace(/\s+/g, ' ').trim();
  if (text.length > READ_BACK_MAX) {
    text = text.slice(0, READ_BACK_MAX);
    const cut = text.lastIndexOf(' ');
    if (cut > 0) text = text.slice(0, cut);
    text = text.trimEnd();
  }
  return text;
}

/** canSpeak reports whether this browser has speech synthesis. */
export function canSpeak(): boolean {
  return (
    typeof globalThis.speechSynthesis !== 'undefined' &&
    globalThis.speechSynthesis !== null &&
    typeof globalThis.SpeechSynthesisUtterance !== 'undefined'
  );
}

/**
 * localVoice is an on-device voice (localService true), one for the page's
 * language first; null when the browser has none. An online voice would send
 * the pane text to a speech service (security-lead-rysh-code 15684 MED-1).
 */
export function localVoice(): SpeechSynthesisVoice | null {
  const local = (globalThis.speechSynthesis.getVoices?.() ?? []).filter((v) => v.localService);
  if (local.length === 0) return null;
  const lang = (globalThis.navigator?.language || '').split('-')[0].toLowerCase();
  return local.find((v) => lang !== '' && v.lang.toLowerCase().startsWith(lang)) ?? local[0];
}

/**
 * speak stops anything being read and reads text with an on-device voice.
 * It reports false, and reads nothing, when there is no such voice.
 */
export function speak(text: string): boolean {
  if (!canSpeak()) return false;
  globalThis.speechSynthesis.cancel();
  const voice = localVoice();
  if (!voice) return false;
  if (text === '') return true;
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  globalThis.speechSynthesis.speak(u);
  return true;
}
