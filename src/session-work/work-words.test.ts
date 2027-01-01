import { describe, expect, it } from 'vitest';

import type { HandedItem, ShownWork } from '../session-work-service';
import { handedByKey } from './SessionWork';
import { lastWords, nameOf, stateWords, tookWords, workCounts } from './work-words';

const day = new Date(2027, 0, 2, 12);
const at = (h: number, m: number) => new Date(2027, 0, 2, h, m).getTime();
const clock = (h: number, m: number) => new Date(2027, 0, 2, h, m).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const work = (state: ShownWork['state'], more: Partial<ShownWork> = {}): ShownWork => ({ id: 'a1', kind: 'agent', what: 'x', state, startedAt: at(2, 38), endedAt: null, why: '', ...more });

describe('the words of the work', () => {
  it('counts what runs, and the rest by how it ended', () => {
    const all = [work('running'), work('waiting'), work('finished'), work('failed'), work('stopped'), work('unknown')];
    expect(workCounts(all)).toEqual({ running: '2 running', rest: '1 finished, 1 failed, 2 stopped' });
    expect(workCounts([work('finished')])).toEqual({ running: '', rest: '1 finished' });
  });

  it('says since when, when it ended and why', () => {
    expect(stateWords(work('running'), day)).toBe(`since ${clock(2, 38)}`);
    expect(stateWords(work('waiting'), day)).toBe(`waits for work of its own · since ${clock(2, 38)}`);
    expect(stateWords(work('failed', { endedAt: at(3, 5), why: 'exit code 1' }), day)).toBe(`failed ${clock(3, 5)} · exit code 1`);
    expect(stateWords(work('finished', { endedAt: at(3, 5) }), day)).toBe(`finished ${clock(3, 5)}`);
    expect(stateWords(work('unknown'), day)).toBe(`its session closed before it ended · began ${clock(2, 38)}`);
    expect(stateWords(work('running', { startedAt: null }), day)).toBe('running');
  });

  it('says what it did last, and that a command has written nothing', () => {
    expect(lastWords(work('running', { last: { text: 'Run the tests', at: at(3, 1) } }), day)).toBe(`Run the tests · ${clock(3, 1)}`);
    expect(lastWords(work('running', { kind: 'command', last: { text: '', at: at(3, 1) } }), day)).toBe(`no output yet · ${clock(3, 1)}`);
    expect(lastWords(work('running'), day)).toBe('');
  });

  it('says how long it took once it is over', () => {
    expect(tookWords(work('finished', { endedAt: at(2, 40) }))).toBe('took 2m 0s');
    expect(tookWords(work('waiting', { endedAt: at(2, 40) }))).toBe('');
  });

  it('names a file, a folder, a pull request and a page', () => {
    expect(['/tmp/x/a b.md', '/tmp/x/out/', 'https://github.com/acme/api/pull/12', 'https://claude.ai/artifact/Ab12Cd34Ef56', 'http://localhost:5300/game/'].map(nameOf)).toEqual([
      'a b.md', 'out', 'api#12', 'claude.ai/artifact/Ab12Cd…', 'localhost:5300/game/',
    ]);
  });

  it('opens the nth with ⌥⌘ and its number, and with no other key', () => {
    const handed = ['/a', '/b'].map((target): HandedItem => ({ target, kind: 'path', about: '', at: 1, click: 'open' }));
    const key = { metaKey: true, altKey: true, ctrlKey: false, shiftKey: false, code: 'Digit2' };
    expect(handedByKey(handed, key)?.target).toBe('/b');
    expect(handedByKey(handed, { ...key, code: 'Digit3' })).toBeUndefined();
    // ⌘2 quotes the second question.
    expect(handedByKey(handed, { ...key, altKey: false })).toBeUndefined();
    expect(handedByKey(handed, { ...key, code: 'KeyB' })).toBeUndefined();
  });
});
