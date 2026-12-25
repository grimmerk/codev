import { describe, expect, it } from 'vitest';

import type { TranscriptItem } from '../cli/transcript-pages';
import type { WaitingItem } from '../waiting-view/waiting-view';
import { again, back, canGoOn, cardAt, count, follow, goTo, mark, next, position, Queue, reopen, retry, settle, signature, startQueue, twinOf, wentOn } from './decide-queue';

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
const on = (q: Queue) => cardAt(q)?.item.session.sessionId ?? null;
const later = (q: Queue) => next(mark(q, q.at!, 'later'));

/** The id of the card of a session. */
const idOf = (q: Queue, name: string) => q.cards.find((x) => x.item.session.sessionId === name)!.id;
const states = (q: Queue) => q.cards.map((x) => [x.item.session.sessionId, x.state]);

describe('the queue', () => {
  it('has the questions of the list, not the usage limits and what was put away', () => {
    const q = startQueue([a, item('x', { kind: 'usage-limit' }), item('y', { putAway: true }), item('p', { kind: 'prompt' })]);
    expect(q.cards.map((x) => x.item.session.sessionId)).toEqual(['a', 'p']);
    expect(position(q)).toEqual({ n: 1, of: 2 });
    expect(startQueue([]).at).toBeNull();
  });

  it('begins at a row, and comes back to those above it', () => {
    let q = startQueue([a, b, c], [a, b, c], b);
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
    const all = startQueue([a, b, c]);
    let q = next(mark(all, idOf(all, 'a'), 'sent'));
    expect(on(back(q))).toBe('a');
    expect(on(back(back(q)))).toBe('a');
    q = mark(q, idOf(q, 'a'), 'gone');
    expect(on(back(q))).toBe('b');
    expect(on(goTo(q, idOf(q, 'c')))).toBe('c');
    expect(on(back({ ...q, at: null }))).toBe('c');
  });

  it('opens a card again when its reply did not arrive, whatever was done with it meanwhile', () => {
    let q = startQueue([a, b]);
    const id = idOf(q, 'a');
    q = next(mark(next(mark(q, id, 'sending')), idOf(q, 'b'), 'sent'));
    expect(on(q)).toBeNull();
    for (const state of ['sending', 'later', 'away'] as const) {
      const back = settle(mark(q, id, state), id, 'the tab is gone');
      expect(back.cards[0]).toMatchObject({ state: 'open', problem: 'the tab is gone' });
      expect(on(next(back))).toBe('a');
    }
    expect(settle(settle(q, id, 'x'), id, null).cards[0]).toEqual({ id, item: a, state: 'sent' });
    // The next try is waited for, and what was said about the last one is over.
    const again = retry(settle(q, id, 'x'), id).cards[0];
    expect([again.problem, canGoOn(again)]).toEqual([undefined, false]);
    // On screen the view says it itself.
    expect(reopen(q, id).cards[0]).toEqual({ id, item: a, state: 'open' });
  });

  it('gives no card the id of one of an earlier round: its reply may still be on the way', () => {
    const [old, now] = [startQueue([a, b]), startQueue([b, a])];
    expect(settle(now, old.cards[0].id, null)).toEqual(now);
    expect(settle(now, old.cards[0].id, 'refused')).toEqual(now);
  });

  it('goes on at once only when nothing is asked', () => {
    const card = startQueue([a]).cards[0];
    expect([canGoOn(card), canGoOn({ ...card, item: item('s', {}, false) }), canGoOn({ ...card, cameBack: true })]).toEqual([true, false, false]);
  });

  it('knows the session of another account with the same id, until the first of them is done', () => {
    const other = { ...a, session: { ...a.session, account: 'side' } };
    const q = startQueue([a, other, b]);
    expect(q.cards.map((x) => twinOf(q, x))).toEqual([null, 'main', null]);
    expect(twinOf(mark(q, q.cards[0].id, 'sending'), q.cards[1])).toBe('main');
    expect(twinOf(mark(q, q.cards[0].id, 'sent'), q.cards[1])).toBeNull();
  });
});

describe('follow', () => {
  const B2 = item('b', { since: '2026-12-25T10:00:00.000Z', text: 'and now?' });

  it('keeps the card on screen, adds new ones at the end, and counts out what is over', () => {
    const q = follow(startQueue([a, b]), [c, a]);
    expect(on(q)).toBe('a');
    expect(states(q)).toEqual([['a', 'open'], ['b', 'gone'], ['c', 'open']]);
    expect(position(q)).toEqual({ n: 1, of: 2 });
    expect(follow(q, [a, b, c]).cards[1].state).toBe('open');
    expect(signature([a, c])).not.toBe(signature([c, a]));
  });

  it('takes nothing for new that was only folded, or hidden by a search, at the start', () => {
    const q = startQueue([a], [a, b, c]);
    expect(states(follow(q, [a, b, c]))).toEqual([['a', 'open']]);
    expect(states(follow(q, [a, B2, c]))).toEqual([['a', 'open'], ['b', 'open']]);
    // And what is folded now is not over.
    expect(states(follow(startQueue([a, b]), [b, a]))).toEqual([['a', 'open'], ['b', 'open']]);
  });

  it('calls nothing over when an account did not answer', () => {
    const q = startQueue([a, b]);
    expect(states(follow(q, [b], false))).toEqual([['a', 'open'], ['b', 'open']]);
    expect(states(follow(follow(q, [b], false), [b]))).toEqual([['a', 'gone'], ['b', 'open']]);
  });

  it('says so on the card on screen when it is over', () => {
    const q = follow(startQueue([a, b]), [b]);
    expect([on(q), cardAt(q)!.state, position(q)]).toEqual(['a', 'gone', { n: 1, of: 2 }]);
  });

  it('puts another question of a session on its card, or on a new one when the first was answered', () => {
    const start = startQueue([a, b]);
    const id = idOf(start, 'b');
    const open = follow(start, [a, B2]);
    expect(open.cards).toHaveLength(2);
    expect(open.cards[1]).toMatchObject({ id, state: 'open', item: { text: 'and now?' } });
    // A list that was read before the reply arrived still has the old one.
    const sent = mark(start, id, 'sent');
    expect(states(follow(sent, [a, b]))).toEqual([['a', 'open'], ['b', 'sent']]);
    expect(follow(sent, [a, B2]).cards.map((x) => [x.state, x.item.text])).toEqual([['open', 'a?'], ['sent', 'b?'], ['open', 'and now?']]);
    // Asked again for something that was left for later: it is open.
    const [one] = [startQueue([b])];
    expect(follow(mark(one, one.at!, 'later'), [B2]).cards[0].state).toBe('open');
    expect(follow(mark(one, one.at!, 'later'), [b]).cards[0].state).toBe('later');
  });

  it('leaves one card of a session that asked again before its reply was refused', () => {
    const start = startQueue([b]);
    const q = settle(follow(mark(start, start.at!, 'sending'), [B2]), start.at!, 'refused');
    expect(q.cards.map((x) => [x.state, x.item.text, x.problem])).toEqual([['gone', 'b?', undefined], ['open', 'and now?', 'refused']]);
    expect(states(follow(q, [B2, a]))).toEqual([['b', 'gone'], ['b', 'open'], ['a', 'open']]);
  });

  it('does not jump from the end to a new card, but shows the first that ever comes', () => {
    const start = startQueue([a]);
    const end = next(mark(start, start.at!, 'sent'));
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
