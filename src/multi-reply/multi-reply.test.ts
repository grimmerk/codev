import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReplyResult } from '../session-reply';
import { renderHook } from '../test-utils/render-hook';
import {
  coldNote,
  leftAfter,
  planLine,
  planSummary,
  Receiver,
  receiverLabel,
  receiverOfRow,
  resultLine,
  resultSummary,
  sendToAll,
  tickAction,
  typesIntoABox,
} from './multi-reply';
import { useMultiReply } from './use-multi-reply';

const rec = (n: number): Receiver => ({ sessionId: `s${n}`, project: '/p', title: `t${n}`, accountLabel: 'main' });
const ok = (message = 'Sent.'): ReplyResult => ({ ok: true, via: 'iterm2', message });
const no = (via: string, more: Partial<ReplyResult> = {}): ReplyResult => ({ ok: false, via, message: via, ...more });

describe('the review', () => {
  it('ticks only what goes out without a question', () => {
    expect(planLine(rec(1), ok())).toMatchObject({ kind: 'ready', ticked: true });
    expect(planLine(rec(1), no('confirm-busy', { confirmKey: 'working' }))).toMatchObject({
      kind: 'ask', ticked: false, extra: { confirmBusy: 'working' },
    });
    // At a prompt: by the time its turn comes, the text could answer another one.
    // Not known (the status hooks are off): it may be at one.
    for (const confirmKey of ['needs-attention', 'needs-attention+command', 'needs-attention+leftover', 'unknown', 'unknown+leftover']) {
      expect(planLine(rec(1), no('confirm-busy', { confirmKey }))).toMatchObject({ kind: 'no', ticked: false });
    }
    expect(planLine(rec(1), no('confirm-resume'))).toMatchObject({ kind: 'ask', ticked: false, extra: { resumeIfNotRunning: true } });
    // An uncertain reply that did arrive: not again, or only when it is ticked.
    expect(planLine(rec(1), no('arrived-before'))).toMatchObject({ kind: 'no', ticked: false });
    expect(planLine(rec(1), { ...no('confirm-busy'), confirmKey: 'again' })).toMatchObject({ kind: 'ask', ticked: false, extra: { confirmBusy: 'again' } });
    for (const via of ['expired', 'unsupported', 'background-waiting', 'not-foreground', 'error', 'something-new']) {
      expect(planLine(rec(1), no(via))).toMatchObject({ kind: 'no', ticked: false });
    }
  });

  it('speaks of an unsent draft only where the text is typed into an input box', () => {
    const typed = (a: ReplyResult) => typesIntoABox([planLine(rec(9), no('expired')), planLine(rec(1), a)]);
    expect(typed(ok('Idle in iTerm2.'))).toBe(false); // handed to a background session
    expect(typed({ ...ok(), typed: true })).toBe(true);
    expect(typed(no('confirm-busy', { confirmKey: 'working' }))).toBe(true);
    expect(typed(no('confirm-resume'))).toBe(false); // a new tab has no draft
    expect(typed(no('confirm-busy', { confirmKey: 'needs-attention' }))).toBe(false); // it does not get the text
  });

  it('counts each group', () => {
    const lines = [planLine(rec(1), ok()), planLine(rec(2), no('confirm-busy')), planLine(rec(3), no('expired'))];
    expect(planSummary(lines)).toBe('1 of 3 sessions can take it now · 1 only if you tick them · 1 do not get it');
    expect(planSummary([lines[0]])).toBe('1 of 1 session can take it now');
  });
});

describe('who gets it', () => {
  const row = { sessionId: 'a1b2c3d4-x', project: '/w/acme', projectName: 'acme', firstUserMessage: 'hi' };

  it('is the row as the list names it, never one that cannot get a reply', () => {
    expect(receiverOfRow(row, { [row.sessionId]: 'Billing' }, {})).toEqual({ sessionId: row.sessionId, project: '/w/acme', accountLabel: undefined, title: 'Billing' });
    expect(receiverOfRow({ ...row, __listMember: { accountLabel: 'work', title: 'Old' } as any }, {}, {})).toMatchObject({ accountLabel: 'work', title: 'Old' });
    expect(receiverOfRow({ ...row, __liveOrphan: true }, {}, {})).toBeNull();
    expect(receiverOfRow(row, {}, { [row.sessionId]: true })).toBeNull();
    // A Codex thread cannot get a Claude reply.
    expect(receiverOfRow({ ...row, __codex: {} }, {}, {})).toBeNull();
    expect(receiverOfRow(null, {}, {})).toBeNull();
  });

  it('two with one title are told apart', () => {
    const [a, b, c] = [rec(1), { ...rec(2), title: 't1', project: '/w/acme' }, rec(3)];
    expect(receiverLabel(a, [a, c])).toBe('t1');
    expect(receiverLabel(b, [a, b, c])).toBe('t1 · acme · s2');
    expect(receiverLabel(a, [a, b])).not.toBe(receiverLabel(b, [a, b]));
  });

  it('⌥X serves the mode that is on', () => {
    expect(tickAction({ multiReply: true, checklist: true })).toBe('receiver');
    expect(tickAction({ multiReply: false, checklist: true })).toBe('member');
    expect(tickAction({ multiReply: false, checklist: false })).toBe('start');
  });
});

describe('sending', () => {
  it('goes one after another, only to ticked lines, with what was confirmed for each', async () => {
    const order: string[] = [];
    const lines = [
      planLine(rec(1), ok()),
      { ...planLine(rec(2), no('confirm-busy', { confirmKey: 'working' })), ticked: true },
      planLine(rec(3), no('confirm-resume')),
      // Not reachable: never sent, whatever the tick says.
      { ...planLine(rec(4), no('expired')), ticked: true },
    ];
    const results: string[] = [];
    await sendToAll(
      lines,
      async (r, extra) => {
        order.push(`start ${r.sessionId} ${JSON.stringify(extra)}`);
        await new Promise((res) => setTimeout(res, 1));
        order.push(`end ${r.sessionId}`);
        return ok();
      },
      (l) => results.push(`${l.receiver.sessionId} ${l.kind}`),
    );
    expect(order).toEqual(['start s1 undefined', 'end s1', 'start s2 {"confirmBusy":"working"}', 'end s2']);
    expect(results).toEqual(['s1 sent', 's2 sent']);
  });

  it('one that fails does not stop the others; Stop does', async () => {
    const results: string[] = [];
    let stop = false;
    await sendToAll(
      [1, 2, 3].map((n) => planLine(rec(n), ok())),
      async (r) => {
        if (r.sessionId === 's1') throw new Error('IPC');
        stop = true;
        return ok();
      },
      (l) => results.push(`${l.receiver.sessionId} ${l.kind}`),
      () => stop,
    );
    expect(results).toEqual(['s1 unsure', 's2 sent', 's3 not-sent']);
  });

  it('offers a text again only where it surely did not arrive', () => {
    const results = [
      resultLine(rec(1), ok()),
      resultLine(rec(2), no('pasted-not-sent', { maybeDelivered: true })),
      resultLine(rec(3), no('confirm-busy')),
      resultLine(rec(4), null),
      resultLine(rec(5), { ok: true, via: 'resume:ghostty', message: 'Resumed' }),
      resultLine(rec(7), no('resume:codev')),
    ];
    expect(results.map((r) => r.kind)).toEqual(['sent', 'unsure', 'not-sent', 'unsure', 'sent', 'not-sent']);
    // s6 was in the review, not ticked.
    expect(leftAfter([1, 2, 3, 4, 5, 6].map(rec), results).map((r) => r.sessionId)).toEqual(['s3', 's6']);
    expect(resultSummary(results, 6)).toBe('Sent to 2 of 6 · 2 to check yourself · 2 not sent');
  });
});

describe('useMultiReply', () => {
  beforeEach(() => void vi.stubGlobal('window', {}));
  afterEach(() => void vi.unstubAllGlobals());
  const mount = async (api: Partial<Parameters<typeof useMultiReply>[0]> = {}) => {
    const deliver = vi.fn(async () => ok());
    const h = await renderHook(() => useMultiReply({ preview: async () => ok('ready'), deliver, ...api }), {});
    const now = () => h.current;
    return { h, now, deliver };
  };

  it('sends nothing without a review of exactly this text and these sessions', async () => {
    const { h, now, deliver } = await mount();
    await h.run(() => now().start(rec(1)));
    await h.run(() => now().setText('go on'));
    await h.run(() => now().send());
    expect(deliver).not.toHaveBeenCalled();
    await h.run(() => now().review());
    expect(now().phase.name).toBe('review');
    // Another session, or another word, ends the review.
    await h.run(() => now().toggle(rec(2)));
    expect(now().phase.name).toBe('write');
    await h.run(() => now().review());
    await h.run(() => now().setText('go on now'));
    expect(now().phase.name).toBe('write');
    await h.run(() => now().send());
    expect(deliver).not.toHaveBeenCalled();
    await h.run(() => now().review());
    await h.run(() => now().send());
    expect(deliver.mock.calls.map((c: any[]) => [c[0].sessionId, c[1]])).toEqual([['s1', 'go on now'], ['s2', 'go on now']]);
    expect(now()).toMatchObject({ phase: { name: 'write' }, outcome: { total: 2 } });
    expect([now().text, now().receivers]).toEqual(['', []]);
  });

  it('a review that comes back after a change is dropped', async () => {
    let answer: (r: ReplyResult) => void = () => undefined;
    const { h, now } = await mount({ preview: () => new Promise((r) => (answer = r)) });
    await h.run(() => now().start(rec(1)));
    await h.run(() => now().setText('a'));
    await h.run(() => void now().review());
    expect(now().phase.name).toBe('checking');
    await h.run(() => now().setText('b'));
    await h.run(() => answer(ok()));
    expect(now().phase.name).toBe('write');
  });

  it('the same session id in two accounts is two receivers', async () => {
    const { h, now, deliver } = await mount();
    const [a, b] = [rec(1), { ...rec(1), accountLabel: 'work' }];
    await h.run(() => now().toggle(a));
    await h.run(() => now().toggle(b));
    expect(now().receivers).toEqual([a, b]);
    await h.run(() => now().setText('x'));
    await h.run(() => now().review());
    await h.run(() => now().tick(b));
    await h.run(() => now().send());
    expect(deliver.mock.calls.map((c: any[]) => c[0].accountLabel)).toEqual(['main']);
    // The one not ticked is still waiting for it.
    expect(now().receivers).toEqual([b]);
  });

  it('a row without its account label is the same session, not a second receiver', async () => {
    const { h, now, deliver } = await mount();
    const bare = { ...rec(1), accountLabel: undefined };
    await h.run(() => now().toggle(rec(1)));
    expect(now().has(bare)).toBe(true);
    await h.run(() => now().start(bare));
    await h.run(() => now().setText('x'));
    await h.run(() => now().review());
    await h.run(() => now().send());
    expect(deliver).toHaveBeenCalledTimes(1);
    for (const [first, second] of [[rec(1), bare], [bare, rec(1)]]) {
      await h.run(() => now().toggle(first));
      expect(now().receivers).toHaveLength(1);
      await h.run(() => now().toggle(second)); // unticks it
      expect(now().receivers).toEqual([]);
    }
    expect(leftAfter([bare], [resultLine(rec(1), ok())])).toEqual([]);
  });

  it('the text stays while anybody may not have got it, also over a second try', async () => {
    const answers: Record<string, ReplyResult[]> = {
      s1: [no('error', { maybeDelivered: true })],
      s2: [no('not-found'), ok()],
    };
    const { h, now } = await mount({ deliver: async (t) => answers[t.sessionId].shift()! });
    const go = async () => {
      await h.run(() => now().review());
      await h.run(() => now().send());
    };
    await h.run(() => now().toggle(rec(1)));
    await h.run(() => now().toggle(rec(2)));
    await h.run(() => now().setText('a'));
    await go();
    expect(now().receivers.map((x) => x.sessionId)).toEqual(['s2']);
    await go(); // reaches the second one; the first is still unclear
    expect([now().text, now().receivers]).toEqual(['a', []]);
    // Another text is another matter.
    answers.s2.push(ok());
    await h.run(() => now().setText('b'));
    await h.run(() => now().toggle(rec(2)));
    await go();
    expect(now().text).toBe('');
  });

  it('while texts go out, neither the text nor the sessions can change', async () => {
    let done: (r: ReplyResult) => void = () => undefined;
    const { h, now } = await mount({ deliver: () => new Promise((r) => (done = r)) });
    await h.run(() => now().start(rec(1)));
    await h.run(() => now().setText('a'));
    await h.run(() => now().review());
    await h.run(() => void now().send());
    await h.run(() => now().toggle(rec(2)));
    await h.run(() => now().setText('b'));
    await h.run(() => now().close());
    expect(now()).toMatchObject({ active: true, sending: true, text: 'a', phase: { name: 'sending' } });
    expect(now().receivers.map((r) => r.sessionId)).toEqual(['s1']);
    await h.run(() => done(no('confirm-busy')));
    // Not sent: text and session stay, for another try.
    expect(now()).toMatchObject({ text: 'a', phase: { name: 'write' }, outcome: { results: [{ kind: 'not-sent' }] } });
    expect(now().receivers.map((r) => r.sessionId)).toEqual(['s1']);
    // The results stay while the next text is written, until its review.
    await h.run(() => now().setText('b'));
    expect(now().outcome).not.toBeNull();
    await h.run(() => now().review());
    expect(now().outcome).toBeNull();
  });

  it('the text stays while anybody may still need it', async () => {
    const answers: Record<string, ReplyResult> = { s1: ok(), s2: no('error', { maybeDelivered: true }) };
    const { h, now } = await mount({ deliver: async (t) => answers[t.sessionId] });
    for (const n of [1, 2]) await h.run(() => now().toggle(rec(n)));
    await h.run(() => now().setText('a'));
    await h.run(() => now().review());
    await h.run(() => now().send());
    // Nobody to offer it to again, but one may not have it.
    expect(now()).toMatchObject({ text: 'a', receivers: [] });
  });

  it('says what the ticked sessions make the model read again, once it is much', () => {
    const at = (coldTokens: number | undefined, ticked = true) => ({ ...planLine({} as never, { ok: true, via: 'x', message: '', coldTokens }), ticked });
    expect(coldNote([at(512_000), at(388_000), at(undefined), at(700_000, false)])).toBe('2 of them start cold: about 900k tokens to read again, since the prompt cache is over.');
    expect(coldNote([at(1_240_000)])).toBe('1 of them starts cold: about 1.2M tokens to read again, since the prompt cache is over.');
    expect(coldNote([at(996_000)])).toContain('about 1.0M tokens');
    expect(coldNote([at(20_000), at(undefined)])).toBeNull();
  });
});
