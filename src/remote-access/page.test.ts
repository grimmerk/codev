/**
 * The remote page's reply flow, run as the browser would run it: PAGE_JS is
 * executed in a `vm` context with a minimal fake DOM (only what the script
 * touches) and a fake `fetch`. No jsdom: the script uses getElementById,
 * createElement, textContent, hidden, value, disabled and event listeners.
 */
import * as vm from 'vm';
import { describe, expect, it } from 'vitest';

import { PAGE_HTML, PAGE_JS } from './page';

const SID = '0123abcd-0000-4000-8000-000000000001';

class FakeEl {
  hidden = false;
  disabled = false;
  value = '';
  textContent = '';
  className = '';
  title = '';
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeEl[] = [];
  private listeners: Record<string, ((e: unknown) => void)[]> = {};
  addEventListener(type: string, fn: (e: unknown) => void): void {
    (this.listeners[type] ??= []).push(fn);
  }
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  fire(type: string, e: unknown = { preventDefault: () => undefined, target: this }): void {
    for (const fn of this.listeners[type] ?? []) fn(e);
  }
}

type Post = { path: string; body: Record<string, unknown> };

/** Load the page on a session's detail view; `answer` decides each POST /api/reply response. */
const loadPage = (
  answer: (body: Record<string, unknown>) => { status: number; data: unknown },
  session: Record<string, unknown> = {},
) => {
  const els = new Map<string, FakeEl>();
  const $ = (id: string): FakeEl => {
    let e = els.get(id);
    if (!e) {
      e = new FakeEl();
      els.set(id, e);
    }
    return e;
  };
  // Every id the HTML declares exists; the confirm box starts hidden, as in the HTML.
  for (const m of PAGE_HTML.matchAll(/id="([^"]+)"([^>]*)>/g)) {
    $(m[1]).hidden = /\bhidden\b/.test(m[2]);
  }
  const docListeners: Record<string, (() => void)[]> = {};
  const posts: Post[] = [];
  const fetch = async (path: string, opts: { method?: string; body?: string }) => {
    let status = 200;
    let data: unknown = {};
    if (opts.method === 'POST') {
      const body = JSON.parse(opts.body || '{}');
      posts.push({ path, body });
      ({ status, data } = answer(body));
    } else if (path.startsWith('/api/session?')) {
      data = { title: 't', project: 'p', live: true, status: 'working', messages: [], hasMore: false, replyAvailable: true, ...session };
    } else {
      data = { rows: [], replyAvailable: true };
    }
    return { status, json: async () => data };
  };
  const ctx = {
    document: {
      getElementById: $,
      createElement: () => new FakeEl(),
      addEventListener: (t: string, fn: () => void) => (docListeners[t] ??= []).push(fn),
      hidden: false,
    },
    window: { addEventListener: () => undefined, innerHeight: 800 },
    location: { hash: `#s=${SID}`, reload: () => undefined },
    history: { length: 1, back: () => undefined },
    fetch,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    setInterval: () => 0,
    Date,
    JSON,
    Math,
    Promise,
    String,
    encodeURIComponent,
  };
  vm.runInNewContext(PAGE_JS, ctx);
  for (const fn of docListeners.DOMContentLoaded ?? []) fn();
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    $,
    posts,
    settle,
    type: (text: string) => {
      $('replyText').value = text;
      $('replyText').fire('input');
    },
    submit: async () => {
      $('replyForm').fire('submit');
      await settle();
    },
    confirm: async () => {
      $('replyConfirmBtn').fire('click');
      await settle();
    },
  };
};

const BUSY = {
  status: 409,
  data: { ok: false, via: 'confirm-busy', message: 'The session is working right now. Send anyway?', confirmKey: 'working' },
};
const RESUME = { status: 409, data: { ok: false, via: 'confirm-resume', message: 'The session is not running. Resume it with this message as its first prompt?' } };
const SENT = { status: 200, data: { ok: true, via: 'iterm2', message: 'Sent to iTerm2 (ttys012).' } };

describe('remote page: replying needs a second tap when CodeV asks for one', () => {
  it('busy: first tap shows the risk and a "Send anyway" button; only that button sends it, confirmed', async () => {
    const p = loadPage((b) => (b.confirm === 'busy' ? SENT : BUSY));
    await p.settle();
    p.type('keep going');
    await p.submit();
    expect(p.posts).toEqual([{ path: '/api/reply', body: { id: SID, text: 'keep going' } }]);
    expect(p.$('replyConfirm').hidden).toBe(false);
    expect(p.$('replyRisk').textContent).toBe(BUSY.data.message);
    expect(p.$('replyConfirmBtn').textContent).toBe('Send anyway');
    expect(p.$('replyNote').textContent).toBe('Not sent yet.');
    expect(p.$('replyText').value).toBe('keep going'); // nothing lost

    await p.confirm();
    // The confirmation names the state it was shown for.
    expect(p.posts[1]).toEqual({ path: '/api/reply', body: { id: SID, text: 'keep going', confirm: 'busy', state: 'working' } });
    expect(p.$('replyConfirm').hidden).toBe(true);
    expect(p.$('replyNote').textContent).toContain('Sent via iterm2');
    expect(p.$('replyText').value).toBe('');
  });

  it('resume: the button says what it does, and sends confirm resume', async () => {
    const p = loadPage((b) => (b.confirm === 'resume' ? { status: 200, data: { ok: true, via: 'resume:iterm2', message: 'Resumed.' } } : RESUME));
    await p.settle();
    p.type('pick it up');
    await p.submit();
    expect(p.$('replyConfirmBtn').textContent).toBe('Resume with this message');
    expect(p.$('replyRisk').textContent).toContain('not running');
    await p.confirm();
    expect(p.posts.map((x) => x.body.confirm)).toEqual([undefined, 'resume']);
  });

  it('editing the text withdraws the confirmation; the next send is a first tap again', async () => {
    const p = loadPage(() => BUSY);
    await p.settle();
    p.type('first');
    await p.submit();
    expect(p.$('replyConfirm').hidden).toBe(false);
    p.type('first, edited');
    expect(p.$('replyConfirm').hidden).toBe(true);
    await p.confirm(); // a stale click does nothing
    expect(p.posts).toHaveLength(1);
    await p.submit();
    expect(p.posts[1].body).toEqual({ id: SID, text: 'first, edited' });
  });

  it('the button re-checks the text itself: a change that fired no input event is not confirmed', async () => {
    const p = loadPage(() => BUSY);
    await p.settle();
    p.type('first');
    await p.submit();
    p.$('replyText').value = 'swapped'; // e.g. a script or autofill, no input event
    await p.confirm();
    expect(p.posts).toHaveLength(1);
    expect(p.$('replyConfirm').hidden).toBe(true);
  });

  it('Enter / Send while a confirmation shows is a first tap, never a confirmation', async () => {
    const p = loadPage(() => BUSY);
    await p.settle();
    p.type('x');
    await p.submit();
    await p.submit();
    expect(p.posts.map((x) => x.body.confirm)).toEqual([undefined, undefined]);
  });

  it('Cancel hides the confirmation and sends nothing', async () => {
    const p = loadPage(() => BUSY);
    await p.settle();
    p.type('x');
    await p.submit();
    p.$('replyCancel').fire('click');
    expect(p.$('replyConfirm').hidden).toBe(true);
    expect(p.$('replyNote').textContent).toBe('Not sent.');
    await p.confirm();
    expect(p.posts).toHaveLength(1);
  });

  it('an idle session sends on the first tap, with no confirmation shown', async () => {
    const p = loadPage(() => SENT);
    await p.settle();
    p.type('hi');
    await p.submit();
    expect(p.posts).toHaveLength(1);
    expect(p.$('replyConfirm').hidden).toBe(true);
    expect(p.$('replyText').value).toBe('');
  });

  it('a confirmed send that is refused for another reason shows that reason, without a button', async () => {
    const p = loadPage((b) =>
      b.confirm ? { status: 409, data: { ok: false, via: 'ambiguous', message: 'It is running in 2 terminals at once.' } } : BUSY,
    );
    await p.settle();
    p.type('x');
    await p.submit();
    await p.confirm();
    expect(p.$('replyConfirm').hidden).toBe(true);
    expect(p.$('replyNote').textContent).toBe('Not sent via ambiguous: It is running in 2 terminals at once.');
  });
});

describe('remote page: an expired session has no reply box (#135)', () => {
  it('the box and Send are disabled, the note says why, and nothing is posted', async () => {
    const p = loadPage(() => SENT, { live: false, status: null, expired: true });
    await p.settle();
    expect(p.$('replyText').disabled).toBe(true);
    expect(p.$('replySend').disabled).toBe(true);
    expect(p.$('replyNote').textContent).toMatch(/cannot be resumed/);
    p.type('anyone there?');
    await p.submit();
    expect(p.posts).toEqual([]);
  });

  it('a stopped session whose transcript exists keeps its reply box', async () => {
    const p = loadPage(() => RESUME, { live: false, status: null, expired: false });
    await p.settle();
    expect(p.$('replyText').disabled).toBe(false);
    p.type('go on');
    await p.submit();
    expect(p.posts).toHaveLength(1);
  });
});
