import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { replyDrafts, sendsInFlight } from './reply-drafts';
import { isOtherField, refusedAwayNote } from './reply-sender';
import { QuickReply, useReplySender } from './reply-sender-ui';
import { fakeEvent, theElement } from './switcher/test-elements';
import { renderHook } from './test-utils/render-hook';
import { writtenText } from './written-text';

const target = (sessionId = 's') => ({ sessionId, project: '/p' });
let answer: (r: unknown) => void;
let fail: (e: unknown) => void;
const deliverReply = vi.fn(() => new Promise((res, rej) => { answer = res; fail = rej; }));

beforeEach(() => {
  deliverReply.mockClear();
  replyDrafts.set('s', 'yes');
  vi.stubGlobal('window', { electronAPI: { deliverReply } });
  vi.stubGlobal('document', {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  replyDrafts.clear('s');
});

const box = (onDelivered = vi.fn()) => renderHook((t: ReturnType<typeof target>) => useReplySender(t, onDelivered), target());

describe('a reply whose box went away while it was sent', () => {
  /** Send from one box, close it, open another for the same session. */
  const reopen = async (onDelivered = vi.fn()) => {
    const first = await box();
    let sent: Promise<unknown>;
    await first.run(() => { sent = first.current.send('yes'); });
    await first.unmount();
    const second = await box(onDelivered);
    return { first, second, sent: sent!, onDelivered };
  };

  it('is still being sent in the next box, which cannot send it again', async () => {
    const { first, second, onDelivered } = await reopen();
    expect(second.renders[0].sending).toBe(true); // not for one render an active Send
    await second.run(() => second.current.send('yes'));
    expect(deliverReply).toHaveBeenCalledTimes(1);
    await second.run(() => answer({ ok: true, via: 'x', message: 'Sent' }));
    expect(onDelivered).toHaveBeenCalledWith('yes');
    expect(second.current).toMatchObject({ sending: false, outcome: { ok: true } });
    expect(replyDrafts.get('s')).toBe('');
    expect(first.current.answeredElsewhere()).toBe(true);
    expect(sendsInFlight.size).toBe(0);
  });

  it('asks and refuses there, and can be sent again afterwards', async () => {
    const { second, onDelivered } = await reopen();
    await second.run(() => answer({ ok: false, via: 'confirm-busy', message: 'busy' }));
    expect(onDelivered).not.toHaveBeenCalled();
    expect(second.current).toMatchObject({ sending: false, pending: { via: 'confirm-busy' } });
    await second.run(() => void second.current.send('yes'));
    expect(deliverReply).toHaveBeenCalledTimes(2);
    await second.run(() => fail(new Error('gone')));
    expect(second.current.sending).toBe(false);
  });

  it('is the first box’s to report when no other one is open', async () => {
    const first = await box();
    await first.run(() => void first.current.send('yes'));
    await first.unmount();
    answer({ ok: false, via: 'error', message: 'no' });
    await Promise.resolve();
    await Promise.resolve();
    expect(first.current.answeredElsewhere()).toBe(false);
  });

  it('a box for another session is free', async () => {
    const first = await box();
    await first.run(() => void first.current.send('yes'));
    const other = await renderHook((t: ReturnType<typeof target>) => useReplySender(t, vi.fn()), target('t'));
    expect(other.current.sending).toBe(false);
    await first.run(() => answer({ ok: true, via: 'x', message: '' }));
  });
});

describe('text that came into the box at once', () => {
  const LOG = ['12:00 connect', '12:01 refused', '12:02 retry', '12:07 refused'].join('\n');
  const text = `why? ${LOG}`;
  const sent = (foreign: unknown, extra = {}) => expect.objectContaining({ foreign, ...extra });
  afterEach(() => writtenText.set('s', { text: '', foreign: [] }));

  it('is named with the reply, also when it is sent again confirmed, and forgotten once it arrived', async () => {
    const h = await box();
    writtenText.note('s', 'why? ');
    writtenText.note('s', text);
    replyDrafts.set('s', text);
    await h.run(() => void h.current.send(text));
    expect(deliverReply).toHaveBeenLastCalledWith(sent([[5, text.length]]), text);
    await h.run(() => answer({ ok: false, via: 'confirm-busy', confirmKey: 'working', message: 'Busy' }));
    await h.run(() => void h.current.confirmPending(text));
    expect(deliverReply).toHaveBeenLastCalledWith(sent([[5, text.length]], { confirmBusy: 'working' }), text);
    await h.run(() => answer({ ok: true, via: 'x', message: 'Sent' }));
    writtenText.note('s', 'thanks');
    await h.run(() => void h.current.send('thanks'));
    expect(deliverReply).toHaveBeenLastCalledWith(sent([]), 'thanks');
    await h.run(() => answer({ ok: true, via: 'x', message: 'Sent' }));
  });

  it('says nothing about a text this box did not record: another box still held it', async () => {
    const h = await box();
    writtenText.note('s', text);
    writtenText.sent('s', '');
    await h.run(() => void h.current.send(text));
    expect(deliverReply).toHaveBeenLastCalledWith(sent(undefined), text);
    await h.run(() => answer({ ok: true, via: 'x', message: 'Sent' }));
  });
});

describe('a forgotten draft that went along', () => {
  const setup = async (onNoteAway = vi.fn()) => {
    const seen: ((extra: string | null) => void)[] = [];
    const replyWentAlong = vi.fn(() => new Promise((r) => seen.push(r)));
    vi.stubGlobal('window', { electronAPI: { deliverReply, replyWentAlong } });
    const h = await renderHook((t: ReturnType<typeof target>) => useReplySender(t, vi.fn(), onNoteAway), target());
    const send = async (text: string, result: object = { ok: true, typed: true, via: 'ghostty', message: 'Sent' }) => {
      await h.run(() => void h.current.send(text));
      await h.run(() => answer(result));
    };
    return { h, seen, send, replyWentAlong, onNoteAway };
  };

  it('is said under the answer, until the next reply', async () => {
    const { h, seen, send } = await setup();
    await send('yes');
    expect(h.current.note).toBeNull();
    await h.run(() => seen[0]('wait, first'));
    expect(h.current.note).toMatch(/went along.*“wait, first”/);
    await send('and no');
    expect(h.current.note).toBeNull();
    await h.run(() => seen[1](''));
    expect(h.current.note).toBeNull();
  });

  it('is asked for only when the reply was typed into a terminal', async () => {
    const { send, replyWentAlong } = await setup();
    await send('yes', { ok: true, via: 'background-resume', message: 'Sent' });
    await send('yes', { ok: false, via: 'pasted-not-sent', message: 'No' });
    expect(replyWentAlong).not.toHaveBeenCalled();
  });

  it('goes to the host when the box is gone, or speaks of a later reply', async () => {
    // Both within one millisecond, as a fast machine sends them here.
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const { h, seen, send, onNoteAway } = await setup();
    await send('yes');
    await send('and no');
    await h.run(() => seen[0]('the first draft'));
    expect(h.current.note).toBeNull();
    expect(onNoteAway).toHaveBeenLastCalledWith(expect.stringContaining('the first draft'));
    await h.unmount();
    seen[1]('the second draft');
    await Promise.resolve();
    expect(onNoteAway).toHaveBeenLastCalledWith(expect.stringContaining('the second draft'));
    vi.restoreAllMocks();
  });
});

describe('a refusal whose reply box is closed', () => {
  const refused = { ok: false, via: 'not-found', message: 'No Ghostty tab has ttys003; nothing was sent.' };
  /** The box under a row: ↩ sends what it holds. */
  const quick = async () => {
    const notify = vi.fn();
    const h = await renderHook((p: Parameters<typeof QuickReply>[0]) => QuickReply(p), { target: { ...target(), title: 'checkout' }, onClose: vi.fn(), notify });
    const box = theElement(h.current, (e) => e.type === 'textarea');
    await h.run(() => box.props.onKeyDown({ ...fakeEvent(), key: 'Enter', nativeEvent: {} }));
    expect(deliverReply).toHaveBeenCalledTimes(1);
    return { h, notify };
  };
  const settle = async (r: unknown) => {
    answer(r);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  it('is said in a banner that stays, and the text is kept', async () => {
    const { h, notify } = await quick();
    await h.unmount();
    await settle(refused);
    expect(notify.mock.calls).toEqual([['Not sent to “checkout”: No Ghostty tab has ttys003; nothing was sent. Your text is still in its reply box.', true]]);
    expect(replyDrafts.get('s')).toBe('yes');
  });

  it('is not said twice: an open box shows it itself, also one opened meanwhile', async () => {
    const open = await quick();
    await open.h.run(() => answer(refused));
    expect(open.notify).not.toHaveBeenCalled();
    deliverReply.mockClear();
    const first = await quick();
    await first.h.unmount();
    const second = await box();
    await second.run(() => answer(refused));
    expect(second.current.outcome).toMatchObject({ ok: false });
    expect(first.notify).not.toHaveBeenCalled();
  });

  it('a reply that went out says nothing', async () => {
    const { h, notify } = await quick();
    await h.unmount();
    await settle({ ok: true, via: 'x', message: 'Sent' });
    expect(notify).not.toHaveBeenCalled();
  });

  it('one that may have arrived is not called "not sent"', () => {
    expect(refusedAwayNote('checkout', { ok: false, via: 'background-unconfirmed', message: 'Not confirmed — look before you send it again' })).toBe('Your reply to “checkout”: Not confirmed — look before you send it again. Your text is still in its reply box.');
    expect(refusedAwayNote('checkout', { ok: false, via: 'error', message: 'No answer after 30 s. The text may have arrived all the same.' })).toMatch(/^Your reply to “checkout”: No answer/);
    expect(refusedAwayNote(undefined, null)).toBe('Your reply to “the session”: The request failed. Your text is still in its reply box.');
    expect(refusedAwayNote('checkout', { ok: true, via: 'x', message: 'Sent' })).toBeNull();
  });
});

describe('the keys when the answer comes', () => {
  /** An element: what it is, and the frames it stands in. */
  const el = (tag: string, ...frames: string[]) => ({
    matches: (of: string) => of.split(', ').includes(tag),
    closest: (of: string) => (frames.includes(of) ? {} : null),
  });
  /** ↩ in the quick reply, then the keys go to `next`, then the answer: how often the box took them. */
  const taken = async (next: (box: object, page: object) => unknown) => {
    const page = el('body');
    replyDrafts.set('s', 'yes');
    const h = await renderHook((p: Parameters<typeof QuickReply>[0]) => QuickReply(p), { target: target(), onClose: vi.fn() });
    const field = theElement(h.current, (e) => e.type === 'textarea');
    const focus = vi.fn();
    const here = Object.assign(el('textarea', '[data-quick-reply]'), { focus });
    (field as unknown as { ref: { current: unknown } }).ref.current = here;
    await new Promise((r) => setTimeout(r, 0)); // it takes them once when it opens
    await h.run(() => field.props.onKeyDown({ ...fakeEvent(), key: 'Enter', nativeEvent: {} }));
    focus.mockClear();
    vi.stubGlobal('document', { body: page, activeElement: next(here, page) });
    await h.run(() => answer({ ok: true, via: 'x', message: 'Sent' }));
    return focus.mock.calls.length;
  };

  it('come to the quick reply while nobody has them, or it has them itself', async () => {
    expect(await taken((box) => box)).toBe(1);
    expect(await taken((_, page) => page)).toBe(1); // Send was clicked: a disabled button gives them up
    expect(await taken(() => el('button', '[data-quick-reply]'))).toBe(1);
  });

  it('stay where the person types by then: the search box, another reply, a list', async () => {
    expect(await taken(() => el('input'))).toBe(0);
    expect(await taken(() => el('textarea', '[role="dialog"]'))).toBe(0);
    expect(await taken(() => el('button', '[role="dialog"]'))).toBe(0);
  });

  it('Find in the conversation’s own dialog is another field; its buttons are not', () => {
    const box = el('textarea') as unknown as Element;
    expect(isOtherField(el('input') as unknown as Element, box)).toBe(true);
    expect(isOtherField(box, box)).toBe(false);
    expect(isOtherField(el('button') as unknown as Element, box)).toBe(false);
    expect(isOtherField(null, box)).toBe(false);
  });
});
