import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pastedText } from './pasted-text';
import { replyDrafts, sendsInFlight } from './reply-drafts';
import { useReplySender } from './reply-sender-ui';
import { renderHook } from './test-utils/render-hook';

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

describe('text that was pasted into the box', () => {
  const LOG = ['12:00 connect', '12:01 refused', '12:02 retry', '12:07 refused'].join('\n');
  afterEach(() => pastedText.sent('s', ''));

  it('is named with the reply, also when it is sent again confirmed, and forgotten once it arrived', async () => {
    const h = await box();
    pastedText.add('s', LOG);
    await h.run(() => void h.current.send(`why?\n${LOG}`));
    expect(deliverReply).toHaveBeenLastCalledWith(expect.objectContaining({ pasted: [LOG] }), expect.anything());
    await h.run(() => answer({ ok: false, via: 'confirm-busy', confirmKey: 'working', message: 'Busy' }));
    await h.run(() => void h.current.confirmPending(`why?\n${LOG}`));
    expect(deliverReply).toHaveBeenLastCalledWith(expect.objectContaining({ pasted: [LOG], confirmBusy: 'working' }), expect.anything());
    await h.run(() => answer({ ok: true, via: 'x', message: 'Sent' }));
    await h.run(() => void h.current.send('thanks'));
    expect(deliverReply).toHaveBeenLastCalledWith(expect.objectContaining({ pasted: [] }), 'thanks');
    await h.run(() => answer({ ok: true, via: 'x', message: 'Sent' }));
  });
});
