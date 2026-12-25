import { describe, expect, it } from 'vitest';

import type { TranscriptItem } from '../cli/transcript-pages';
import type { WaitingItem } from '../waiting-view/waiting-view';
import { again, back, canGoOn, cardAt, count, follow, goTo, mark, next, position, settle, signature, startQueue, wentOn } from './decide-queue';

const item = (name: string, over: Partial<WaitingItem> = {}, live = true): WaitingItem => ({
  kind: 'question',
  session: { sessionId: name, title: name, account: 'main', projectPath: '/tmp/acme', live },
  text: `${name}?`,
  context: '',
  since: '2026-12-25T09:00:00.000Z',
  putAway: false,
  ...over,
});
const [a, b, c] = [item('a'), item('b'), item('c')];
const on = (q: ReturnType<typeof startQueue>) => cardAt(q)?.item.session.sessionId ?? null;
const later = (q: ReturnType<typeof startQueue>) => next(mark(q, q.at!, 'later'));

describe('the queue', () => {
  it('has the questions of the list, not the usage limits and what was put away', () => {
    const q = startQueue([a, item('x', { kind: 'usage-limit' }), item('y', { putAway: true }), item('p', { kind: 'prompt' })]);
    expect(q.cards.map((x) => x.item.session.sessionId)).toEqual(['a', 'p']);
    expect(position(q)).toEqual({ n: 1, of: 2 });
    expect(startQueue([]).at).toBeNull();
  });

  it('begins at a row, and comes back to those above it', () => {
    let q = startQueue([a, b, c], b);
    const seen = [on(q)];
    for (let n = 0; n < 3; n++) seen.push(on((q = next(mark(q, q.at!, 'sent')))));
    expect(seen).toEqual(['b', 'c', 'a', null]);
  });

  it('leaves for later, and goes round again', () => {
    let q = later(startQueue([a, b, c]));
    q = later(next(mark(q, q.at!, 'sent')));
    expect([on(q), count(q, 'later'), count(q, 'sent')]).toEqual([null, 2, 1]);
    q = again(q);
    expect([on(q), on(later(q)), count(q, 'later')]).toEqual(['a', 'c', 0]);
  });

  it('goes back to a card whatever became of it', () => {
    let q = next(mark(startQueue([a, b, c]), 'card-0', 'sent'));
    expect(on(back(q))).toBe('a');
    expect(on(back(back(q)))).toBe('a');
    q = mark(q, 'card-0', 'gone');
    expect(on(back(q))).toBe('b');
    expect(on(goTo(q, 'card-2'))).toBe('c');
    expect(on(back({ ...q, at: null }))).toBe('c');
  });

  it('opens a card again when its reply did not arrive', () => {
    let q = next(mark(startQueue([a, b]), 'card-0', 'sending'));
    q = next(mark(q, q.at!, 'sent'));
    expect(on(q)).toBeNull();
    q = settle(q, 'card-0', 'the tab is gone');
    expect(q.cards[0]).toMatchObject({ state: 'open', problem: 'the tab is gone' });
    expect(on(next(q))).toBe('a');
    expect(settle(q, 'card-0', null).cards[0]).toEqual({ id: 'card-0', item: a, state: 'sent' });
    // The view on screen says it itself; an old answer changes nothing.
    expect(settle(mark(q, 'card-0', 'later'), 'card-0', 'x').cards[0].state).toBe('later');
  });

  it('goes on at once only when nothing is asked', () => {
    const card = startQueue([a]).cards[0];
    expect([canGoOn(card), canGoOn({ ...card, item: item('s', {}, false) }), canGoOn({ ...card, problem: 'x' })]).toEqual([true, false, false]);
  });
});

describe('follow', () => {
  const B2 = item('b', { since: '2026-12-25T10:00:00.000Z', text: 'and now?' });

  it('keeps the card on screen, adds new ones at the end, and counts out what is over', () => {
    const q = follow(startQueue([a, b]), [c, a]);
    expect(on(q)).toBe('a');
    expect(q.cards.map((x) => [x.item.session.sessionId, x.state])).toEqual([['a', 'open'], ['b', 'gone'], ['c', 'open']]);
    expect(position(q)).toEqual({ n: 1, of: 2 });
    expect(follow(q, [a, b, c]).cards[1].state).toBe('open');
    expect(signature([a, c])).not.toBe(signature([c, a]));
  });

  it('says so on the card on screen when it is over', () => {
    const q = follow(startQueue([a, b]), [b]);
    expect([on(q), cardAt(q)!.state, position(q)]).toEqual(['a', 'gone', { n: 1, of: 2 }]);
  });

  it('puts another question of a session on its card, or on a new one when the first was answered', () => {
    const open = follow(startQueue([a, b]), [a, B2]);
    expect(open.cards).toHaveLength(2);
    expect(open.cards[1]).toMatchObject({ id: 'card-1', state: 'open', item: { text: 'and now?' } });
    // A list that was read before the reply arrived still has the old one.
    const sent = mark(startQueue([a, b]), 'card-1', 'sent');
    expect(follow(sent, [a, b]).cards.map((x) => x.state)).toEqual(['open', 'sent']);
    expect(follow(sent, [a, B2]).cards.map((x) => [x.state, x.item.text])).toEqual([['open', 'a?'], ['sent', 'b?'], ['open', 'and now?']]);
    // Asked again for something that was left for later: it is open.
    expect(follow(mark(startQueue([b]), 'card-0', 'later'), [B2]).cards[0].state).toBe('open');
    expect(follow(mark(startQueue([b]), 'card-0', 'later'), [b]).cards[0].state).toBe('later');
  });

  it('does not jump from the end to a new card, but shows the first that ever comes', () => {
    const end = next(mark(startQueue([a]), 'card-0', 'sent'));
    expect([on(follow(end, [b])), count(follow(end, [b]), 'open')]).toEqual([null, 1]);
    expect(on(follow(startQueue([]), [b]))).toBe('b');
  });
});

describe('wentOn', () => {
  const since = Date.parse('2026-12-25T09:00:00.000Z');
  const said = (offset: number, kind: string, time: string, over = {}) => ({ kind, id: `${offset}:0`, timestamp: `2026-12-25T${time}:00.000Z`, text: 'x', ...over }) as TranscriptItem;
  const before = [said(100, 'user', '08:50'), said(200, 'assistant', '09:00')];

  it('is silent while the session waits', () => {
    expect(wentOn(before, { since, end: 300 })).toBeNull();
    // Turns nobody started, before the card opened: the question is still open.
    expect(wentOn([...before, said(250, 'assistant', '09:10')], { since, end: 300 })).toBeNull();
    expect(wentOn([...before, said(300, 'turn', '09:00', { durationMs: 1 }), said(310, 'note', '09:01', { label: 'Recap' })], { since, end: 300 })).toBeNull();
  });

  it('knows an answer typed somewhere else, also from before the card opened', () => {
    expect(wentOn([...before, said(250, 'user', '09:05')], { since, end: 300 })).toMatch('since it asked');
    expect(wentOn([...before, said(300, 'user', '09:05')], { since: 0, end: 300 })).toMatch('You have written to it since this card opened');
  });

  it('knows a session that went on by itself', () => {
    for (const kind of ['assistant', 'tool', 'question', 'command']) expect(wentOn([...before, said(300, kind, '09:05')], { since, end: 300 })).toMatch('gone on');
    expect(wentOn([...before, said(300, 'note', '09:05', { label: 'From another session' })], { since, end: 300 })).toMatch('gone on');
    expect(wentOn([...before, said(300, 'assistant', '09:05')], { since, end: null })).toBeNull();
  });
});
