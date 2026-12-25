import { describe, expect, it } from 'vitest';

import { addItem, addQuote, isQuoting } from '../quote-reply/quote-draft';
import { accountNote, fromSession, offered, readRecent, rememberRecent, SendToTarget } from './send-to';

const source = { sessionId: '0123abcd-0000-4000-8000-000000000001', title: 'Widget importer', accountLabel: 'main' };

describe('fromSession', () => {
  it('names the session as a person does, and leaves the cursor its place', () => {
    expect(fromSession(source, 'the old flag stays')).toBe('From the "Widget importer" session: "the old flag stays" ');
  });

  it('keeps a title from breaking the form', () => {
    expect(fromSession({ ...source, title: 'the "new"\nimporter' }, 'x')).toBe('From the "the \'new\' importer" session: "x" ');
    expect(fromSession({ ...source, title: 'long '.repeat(60) }, 'x').length).toBeLessThan(160);
    expect(fromSession({ ...source, title: ' ' }, 'x')).toBe('From session 0123abcd: "x" ');
  });

  it('is an item like a quote: in a list with them, and its lines do not count as items', () => {
    const one = addItem('', fromSession(source, '1. build\n2. test\n7. ship')).text;
    expect(isQuoting(one)).toBe(true);
    expect(isQuoting(fromSession({ ...source, title: '' }, 'x'))).toBe(true);
    const two = addQuote(`${one}is this true?`, 'the flag').text;
    expect(two).toBe('1. From the "Widget importer" session: "1. build\n2. test\n7. ship" is this true?\n2. "the flag" ');
    expect(addItem(two, fromSession(source, 'y')).text.split('\n').pop()).toBe('3. From the "Widget importer" session: "y" ');
  });
});

describe('offered', () => {
  const t = (id: string, title: string, over: Partial<SendToTarget> = {}): SendToTarget => ({
    sessionId: id, title, project: '/w/widgets', accountLabel: 'main', running: false, lastTimestamp: 0, ...over,
  });
  const all = [
    t('a', 'old one', { lastTimestamp: 1 }),
    t('b', 'newer one', { lastTimestamp: 5 }),
    t('c', 'runs', { running: true, lastTimestamp: 2 }),
    t('d', 'chosen before', { lastTimestamp: 0 }),
    t('s', 'the source', { running: true, lastTimestamp: 9 }),
    t('e', 'at work', { accountLabel: 'side', project: '/w/gadgets', lastTimestamp: 4 }),
  ];
  const ids = (query = '', recent: string[] = []) => offered(all, query, recent, 's').map((x) => x.sessionId);

  it('puts the last chosen first, then the running ones, then the newest, and never the source', () => {
    expect(ids('', ['d', 'a'])).toEqual(['d', 'a', 'c', 'b', 'e']);
    expect(ids()).toEqual(['c', 'b', 'e', 'a', 'd']);
  });

  it('finds words in title, folder and account', () => {
    expect(ids('one new')).toEqual(['b']);
    expect(ids('gadgets')).toEqual(['e']);
    expect(ids('side WORK')).toEqual(['e']);
    expect(ids('nothing')).toEqual([]);
  });

  it('offers a session once, and one with the same id in another account too', () => {
    const list = offered([t('a', 'x'), t('a', 'x'), t('a', 'x', { accountLabel: 'side' })], '', [], 's');
    expect(list.map((x) => x.accountLabel)).toEqual(['main', 'side']);
  });
});

describe('accountNote', () => {
  it('speaks only when the text crosses from one known account to another', () => {
    expect(accountNote('main', 'side')).toMatch(/“main”.*“side”/);
    expect(accountNote('main', 'main')).toBeNull();
    expect(accountNote(undefined, 'side')).toBeNull();
  });
});

describe('the sessions chosen last', () => {
  it('are kept newest first, six of them, and survive a damaged store', () => {
    const data: Record<string, string> = {};
    const storage = { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) };
    for (const id of ['1', '2', '3', '4', '5', '6', '7', '3']) rememberRecent(storage, id);
    expect(readRecent(storage)).toEqual(['3', '7', '6', '5', '4', '2']);
    data[Object.keys(data)[0]] = '{';
    expect(readRecent(storage)).toEqual([]);
  });
});
