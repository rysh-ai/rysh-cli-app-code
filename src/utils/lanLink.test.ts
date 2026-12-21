import { describe, expect, it } from 'vitest';
import { lanSay } from './lanLink';

// Design 147 LAN-DOOR intake: the words the intake shows for a lan bridge code. The link preview is held to main's
// parser by electron/lanLinkAgree.test.ts, and the grouped fingerprint by LanDoorView.test.tsx.

describe('lanSay', () => {
  it('words the bridge codes, and an unknown one as a plain failure', () => {
    expect(lanSay('pair_refused')).toBe('the pairing code was refused (wrong, used or expired)');
    expect(lanSay('certificate_changed')).toBe(
      'the lan door shows another certificate than the one it was paired with; pair again',
    );
    expect(lanSay('not_app_window')).toBe('only the app window may use the lan door');
    expect(lanSay('something_new')).toBe('the lan door failed');
  });
});
