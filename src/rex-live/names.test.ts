import { describe, expect, it } from 'vitest';

import { aboutOf, panesOfView } from './panes';
import { whyNotLive } from './use-rex-live';

const block = (n: number, creator = 'com.superlogical.terminal') => ({ block_id: `block:${n}`, creator_name: creator });
const window = (label: string, ...blocks: object[]) => ({ label, layers: [{ blocks }] });
const names = (label: string, windows: object[]) => panesOfView({ session_id: 'session:1', label, windows }).map((p) => p.name);

describe('what a pane is called', () => {
  it('by the session, and by the tab only when there are several', () => {
    expect(names('api tests', [window('Window eb963ab7', block(1))])).toEqual(['api tests']);
    expect(names('api tests', [window('logs', block(1)), window('Window eb963ab7', block(2))])).toEqual(['api tests › logs', 'api tests › tab 2']);
  });
  it('panes of one tab have numbers, and what is no terminal is left out', () => {
    expect(names('docs', [window('', block(1), block(2, 'com.superlogical.tunnel'), block(3))])).toEqual(['docs › pane 1', 'docs › pane 2']);
    expect(panesOfView(null)).toEqual([]);
  });
  it('says what runs in it', () => {
    expect(aboutOf({ foreground: { name: 'zsh', cwd: '/work/acme' } })).toBe('zsh · acme');
    expect(aboutOf(null)).toBe('');
  });
});

describe('which sessions can be shown', () => {
  it('those in Rex; of others it says where they run', () => {
    expect(whyNotLive(true, 'rex')).toBeNull();
    expect(whyNotLive(true, 'ghostty')).toBe('Only a session in Rex can be shown here, this one runs in Ghostty');
    expect(whyNotLive(true, 'unknown')).toBe('Only a session in Rex can be shown here');
    expect(whyNotLive(false, 'rex')).toBe('It does not run now');
  });
  it('one whose terminal is not known yet is left to Rex to say', () => {
    expect(whyNotLive(true, undefined)).toBeNull();
  });
});
