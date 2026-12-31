/**
 * The remote page's reply flow, run as the browser would run it: PAGE_JS is
 * executed in a `vm` context with a minimal fake DOM (only what the script
 * touches) and a fake `fetch`. No jsdom: the script uses getElementById,
 * createElement, textContent, hidden, value, disabled and event listeners.
 */
import * as vm from 'vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PAGE_HTML, PAGE_JS } from './page';

const SID = '0123abcd-0000-4000-8000-000000000001';
const SID2 = '0123abcd-0000-4000-8000-000000000002';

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
  attrs: Record<string, string> = {};
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  private listeners: Record<string, ((e: unknown) => void)[]> = {};
  addEventListener(type: string, fn: (e: unknown) => void): void {
    (this.listeners[type] ??= []).push(fn);
  }
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  insertBefore(c: FakeEl, at: FakeEl | null): FakeEl {
    this.children = this.children.filter((x) => x !== c);
    const n = at ? this.children.indexOf(at) : -1;
    this.children.splice(n < 0 ? this.children.length : n, 0, c);
    return c;
  }
  removeChild(c: FakeEl): void {
    this.children = this.children.filter((x) => x !== c);
  }
  /** Every text in it, as a reader sees it. */
  get all(): string {
    return [this.textContent, ...this.children.map((c) => c.all)].filter(Boolean).join(' | ');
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
  /** Promises that hold back the answer to GET /api/session (the detail) or to the POST. */
  hold: { detail?: (path: string) => Promise<void> | undefined; post?: Promise<void> } = {},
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
  /** The name of each try, apart from what it says. */
  const attempts: unknown[] = [];
  const gets: string[] = [];
  let poll = () => {};
  const fetch = async (path: string, opts: { method?: string; body?: string }) => {
    let status = 200;
    let data: unknown = {};
    if (opts.method === 'POST') {
      const { attempt, ...body } = JSON.parse(opts.body || '{}');
      attempts.push(attempt);
      posts.push({ path, body });
      ({ status, data } = await answer(body)); // may be a promise: the Mac takes its time
      await hold.post;
    } else if (path.startsWith('/api/session?')) {
      gets.push(path);
      await hold.detail?.(path);
      data = { title: 't', project: 'p', live: true, status: 'working', items: [], key: 'k1', hasMore: false, replyAvailable: true, ...session };
      if (typeof session.httpStatus === 'number') status = session.httpStatus;
    } else {
      data = { rows: session.rows ?? [], replyAvailable: true };
    }
    return { status, json: async () => data };
  };
  const winListeners: Record<string, (() => void)[]> = {};
  const copied: string[] = [];
  /** They run only when a test says so. */
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let lastTimer = 0;
  const ctx = {
    navigator: { clipboard: { writeText: async (t: string) => void copied.push(t) } },
    document: {
      getElementById: $,
      createElement: () => new FakeEl(),
      addEventListener: (t: string, fn: () => void) => (docListeners[t] ??= []).push(fn),
      hidden: false,
    },
    window: { addEventListener: (t: string, fn: () => void) => (winListeners[t] ??= []).push(fn), innerHeight: 800 },
    location: { hash: `#s=${SID}`, reload: () => undefined },
    history: { length: 1, back: () => undefined },
    fetch,
    setTimeout: (fn: () => void, ms: number) => (timers.set(++lastTimer, { fn, ms }), lastTimer),
    clearTimeout: (t: number) => void timers.delete(t),
    setInterval: (fn: () => void) => ((poll = fn), 0),
    Date,
    Uint8Array,
    crypto,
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
    copied,
    posts,
    attempts,
    gets,
    session,
    poll: async () => {
      poll();
      await settle();
      await settle();
    },
    settle,
    /** So long nobody answered: the timers of this length run out. */
    after: async (ms: number) => {
      for (const [t, timer] of [...timers]) if (timer.ms === ms && timers.delete(t)) timer.fn();
      await settle();
    },
    /** The page comes to the front. */
    visible: async () => {
      for (const fn of docListeners.visibilitychange ?? []) fn();
      await settle();
      await settle();
    },
    /** Open another session, or the list (no id), as the browser does: by the hash. */
    go: (id?: string) => {
      ctx.location.hash = id ? `#s=${id}` : '';
      for (const fn of winListeners.hashchange ?? []) fn();
    },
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

describe('remote page: says whether the reply is the person\'s own words', () => {
  const LOG = 'a log\nof\nfour\nlines';

  it('typed, or with something short put in: yes', async () => {
    const p = loadPage(() => SENT);
    await p.settle();
    for (const t of ['o', 'one', 'one\ntwo', 'one\ntwo\nthree', 'one\ntwo\nthree\nfour']) p.type(t);
    await p.submit();
    expect(p.posts[0].body.typed).toBe(true);
  });

  it('with something long that came in at once: says nothing, until that reply was sent', async () => {
    const p = loadPage(() => (p.posts.length < 2 ? BUSY : SENT));
    await p.settle();
    p.type(`see ${LOG}`);
    await p.submit();
    expect(p.posts[0].body).not.toHaveProperty('typed');
    p.type('see a log');
    await p.submit();
    expect(p.posts[1].body).not.toHaveProperty('typed');
    p.type('thanks');
    await p.submit();
    expect(p.posts[2].body.typed).toBe(true);
  });

  it('keeps what is typed while a reply is on its way', async () => {
    let done: () => void;
    const p = loadPage(() => SENT, {}, { post: new Promise((r) => (done = r)) });
    await p.settle();
    p.type('one');
    await p.submit();
    p.type('two, meanwhile');
    done!();
    await p.settle();
    await p.settle();
    expect(p.$('replyText').value).toBe('two, meanwhile');
    await p.submit();
    expect(p.posts.map((x) => x.body.text)).toEqual(['one', 'two, meanwhile']);
    expect(p.$('replyText').value).toBe('');
  });

  it('also when it came in while another reply was on its way, and the person went on', async () => {
    let done: (r: typeof SENT) => void;
    const p = loadPage(() => (p.posts.length < 2 ? (new Promise((r) => (done = r)) as never) : SENT));
    await p.settle();
    p.type('hi');
    await p.submit();
    p.type(LOG);
    p.go(SID2);
    await p.settle();
    done!(SENT);
    await p.settle();
    p.go(SID);
    await p.settle();
    await p.submit();
    expect(p.posts[1].body.text).toBe(LOG);
    expect(p.posts[1].body).not.toHaveProperty('typed');
  });
});

describe('remote page: replying needs a second tap when CodeV asks for one', () => {
  it('busy: first tap shows the risk and a "Send anyway" button; only that button sends it, confirmed', async () => {
    const p = loadPage((b) => (b.confirm === 'busy' ? SENT : BUSY));
    await p.settle();
    p.type('keep going');
    await p.submit();
    expect(p.posts).toEqual([{ path: '/api/reply', body: { id: SID, text: 'keep going', typed: true } }]);
    expect(p.$('replyConfirm').hidden).toBe(false);
    expect(p.$('replyRisk').textContent).toBe(BUSY.data.message);
    expect(p.$('replyConfirmBtn').textContent).toBe('Send anyway');
    expect(p.$('replyNote').textContent).toBe('Not sent yet.');
    expect(p.$('replyText').value).toBe('keep going'); // nothing lost

    await p.confirm();
    // The confirmation names the state it was shown for.
    expect(p.posts[1]).toEqual({ path: '/api/reply', body: { id: SID, text: 'keep going', typed: true, confirm: 'busy', state: 'working' } });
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
    expect(p.posts[1].body).toEqual({ id: SID, text: 'first, edited', typed: true });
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

  it('a request that breaks may have arrived: the same words again are the same try, others are not', async () => {
    let broken = true;
    const p = loadPage(() => {
      if (broken) throw new TypeError('Load failed');
      return SENT;
    });
    await p.settle();
    p.type('do it');
    await p.submit();
    await p.settle();
    expect(p.$('replyNote').textContent).toMatch(/^Not certain.*may have arrived/);
    expect(p.$('replyText').value).toBe('do it');
    await p.submit();
    await p.settle();
    p.type('do it now');
    await p.submit();
    await p.settle();
    broken = false;
    await p.submit();
    await p.settle();
    p.type('do it now');
    await p.submit();
    const [a, b, c, d, e] = p.attempts;
    expect([a, c, d, e].every((name) => /^[0-9a-f]{32}$/.test(String(name)))).toBe(true);
    expect([b, d]).toEqual([a, c]);
    // The answer came: the same words are a new reply.
    expect(new Set([a, c, e]).size).toBe(3);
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

describe('remote page: a draft belongs to the session it was typed in', () => {
  it('is not in the box of another session, and is back when its own is opened again', async () => {
    const p = loadPage(() => SENT);
    await p.settle();
    p.type('for the first session');
    for (const via of [[SID2], [undefined, SID2]]) {
      for (const step of via) p.go(step);
      await p.settle();
      expect(p.$('replyText').value).toBe('');
      await p.submit();
      expect(p.posts).toEqual([]);
      p.go(SID);
      await p.settle();
      expect(p.$('replyText').value).toBe('for the first session');
    }
    p.go(SID2);
    await p.settle();
    p.type('for the second');
    await p.submit();
    expect(p.posts.map((x) => x.body)).toEqual([{ id: SID2, text: 'for the second', typed: true }]);
    // Sent: nothing to bring back there, and the first draft is untouched.
    p.go(SID);
    expect(p.$('replyText').value).toBe('for the first session');
    p.go(SID2);
    expect(p.$('replyText').value).toBe('');
  });

  it('a reply that arrives after leaving its session does not come back as a draft', async () => {
    let release: () => void = () => undefined;
    const p = loadPage(() => SENT, {}, { post: new Promise<void>((r) => (release = r)) });
    await p.settle();
    p.type('once only');
    await p.submit();
    p.go(SID2);
    release();
    await p.settle();
    p.go(SID);
    await p.settle();
    expect(p.$('replyText').value).toBe('');
  });

  it('a refusal that comes after leaving its session is said, there and when it is opened again', async () => {
    let done: () => void;
    const p = loadPage(() => BUSY, {}, { post: new Promise((r) => (done = r)) });
    await p.settle();
    p.type('answer for the first');
    await p.submit();
    p.go(SID2);
    await p.settle();
    p.type('for the second');
    done!();
    await p.settle();
    await p.settle();
    // Not in the box of the session on screen, nor as its confirmation.
    expect(p.$('missed').hidden).toBe(false);
    expect(p.$('missed').all).toMatch(/“t” — Not sent: The session is working/);
    expect([p.$('replyNote').textContent, p.$('replyConfirm').hidden, p.$('replyText').value]).toEqual(['', true, 'for the second']);
    p.go(SID);
    await p.settle();
    expect(p.$('missed').hidden).toBe(true);
    expect(p.$('replyNote').textContent).toMatch(/^Not sent: The session is working/);
    expect(p.$('replyText').value).toBe('answer for the first');
  });

  it('one that breaks after leaving its session is not said to be another’s', async () => {
    let fail: (e: Error) => void;
    const p = loadPage(() => SENT, {}, { post: new Promise((_, no) => (fail = no)) });
    await p.settle();
    p.type('do it');
    await p.submit();
    p.go();
    await p.settle();
    fail!(new TypeError('Load failed'));
    await p.settle();
    await p.settle();
    expect(p.$('missed').all).toMatch(/Not certain: the connection broke/);
    p.go(SID2);
    await p.settle();
    expect([p.$('replyNote').textContent, p.$('missed').hidden]).toEqual(['', false]);
  });

  it('nothing can be sent before the opened session has loaded', async () => {
    let release: () => void = () => undefined;
    const second = new Promise<void>((r) => (release = r));
    const p = loadPage(() => SENT, {}, { detail: (path) => (path.includes(SID2) ? second : undefined) });
    await p.settle();
    expect(p.$('replySend').disabled).toBe(false);
    p.go(SID2);
    await p.settle();
    expect(p.$('replySend').disabled).toBe(true);
    p.type('too early');
    await p.submit(); // Enter, which a disabled button does not stop in every browser
    expect(p.posts).toEqual([]);
    release();
    await p.settle();
    expect(p.$('replySend').disabled).toBe(false);
    await p.submit();
    expect(p.posts.map((x) => x.body)).toEqual([{ id: SID2, text: 'too early', typed: true }]);
  });
});

describe('the conversation', () => {
  const user = { id: '0:0', kind: 'user', timestamp: '', text: 'fix the build' };
  const run = (count: number) => ({ id: '9:0', kind: 'tools', count, summary: `Bash ×${count}`, calls: Array.from({ length: count }, (_, i) => `Bash step ${i + 1}`) });
  const question = (state: string, chosen: boolean) => ({
    id: '20:0',
    kind: 'question',
    state,
    questions: [{ header: 'Jam', question: 'Which jam?', multiSelect: false, other: '', options: [{ label: 'Plum', description: 'tart', chosen }, { label: 'Fig', description: '', chosen: false }] }],
  });

  it('draws every kind of item as text, and says that the turn is running', async () => {
    const p = loadPage(() => ({ status: 200, data: {} }), {
      items: [
        user,
        { id: '5:0', kind: 'progress', text: 'reading <b>the</b> log' },
        run(3),
        { id: '15:0', kind: 'user', timestamp: '', text: 'also the docs', midTurn: true },
        { id: '16:0', kind: 'command', text: '/effort max' },
        { id: '17:0', kind: 'note', label: 'Plugin notes', text: 're-read the plan' },
      ],
    });
    await p.settle();
    const texts = p.$('msgs').children.map((c) => c.all);
    expect(texts[0]).toBe('fix the build');
    expect(texts[1]).toContain('reading <b>the</b> log');
    expect(texts[2]).toContain('3 tool calls · Bash ×3');
    expect(texts[2]).toContain('Bash step 3');
    expect(texts[3]).toBe('also the docs | sent while Claude was working');
    expect(texts[4]).toContain('/effort max');
    expect(texts[5]).toContain('Plugin notes');
    expect([p.$('now').hidden, p.$('now').textContent]).toEqual([false, 'Working…']);
    // A run at the end is what it is doing now: the newest call is named.
    Object.assign(p.session, { key: 'k2', items: [user, run(3)] });
    await p.poll();
    expect(p.$('now').textContent).toBe('Working · after Bash step 3');
  });

  it('says how long the turn has run and what it does, and when a finished one was done', async () => {
    const user = { id: '1', kind: 'user', timestamp: '', text: 'go' };
    const call = { id: '2', kind: 'tools', count: 1, summary: 'Bash', calls: ['Bash yarn test'] };
    const p = loadPage(() => ({ status: 200, data: {} }), { status: 'working', turn: { startedAt: Date.now() - 80_000, tools: 14, call: { name: 'Bash', what: 'yarn test', since: Date.now() - 42_000 } }, items: [user, call] });
    await p.settle();
    expect(p.$('now').textContent).toBe('Working · 1m 20s · 14 tools · Bash 0:42 · yarn test');
    Object.assign(p.session, { key: 'k1b', turn: { startedAt: Date.now() - 80_000, tools: 14 } });
    await p.poll();
    expect(p.$('now').textContent).toBe('Working · 1m 20s · 14 tools · after Bash yarn test');
    const now = new Date();
    const hm = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const end = (id: string, at: Date) => ({ id, kind: 'turn', duration: '6 s', timestamp: at.toISOString() });
    const old = new Date(now.getTime() - 5 * 86_400_000);
    Object.assign(p.session, { key: 'k2', status: 'idle', turn: null, items: [user, end('3', old), { ...user, id: '5' }, end('4', now)] });
    await p.poll();
    const drawn = p.$('msgs').children.map((c) => c.all);
    expect(drawn[3]).toBe(`Worked for 6 s · done ${hm}`);
    expect(drawn[1]).toBe(`Worked for 6 s · done ${old.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`);
    expect(p.$('now').hidden).toBe(true);
  });

  it('an open question shows its options; an answered one shows the choice', async () => {
    const p = loadPage(() => ({ status: 200, data: {} }), { status: 'needs-attention', why: 'CodeV was not asked.', items: [question('open', false)] });
    await p.settle();
    expect(p.$('msgs').children[0].all).toContain('Claude asks');
    expect(p.$('msgs').children[0].all).toContain('1. Plum | tart');
    expect(p.$('now').textContent).toBe('Waiting for you at a prompt in the session. CodeV was not asked.');
    Object.assign(p.session, { status: 'idle', key: 'k2', items: [question('answered', true)] });
    await p.poll();
    expect(p.$('msgs').children[0].all).toContain('✓ Plum');
    expect(p.$('now').hidden).toBe(true);
  });

  it('a late poll does not take back what "Load older" brought; a 404 does not stick', async () => {
    let release: () => void = () => undefined;
    const slow = new Promise<void>((r) => (release = r));
    let holdPoll = false;
    const p = loadPage(() => ({ status: 200, data: {} }), { items: [user] }, { detail: (path) => (holdPoll && path.includes('have=') ? slow : undefined) });
    await p.settle();
    holdPoll = true;
    await p.poll();
    const older = { id: '-1:0', kind: 'user', timestamp: '', text: 'much earlier' };
    Object.assign(p.session, { key: 'k2', items: [older, user] });
    p.$('older').fire('click');
    await p.settle();
    expect(p.$('msgs').children).toHaveLength(2);
    Object.assign(p.session, { key: 'k3', items: [user] });
    release();
    await p.settle();
    expect(p.$('msgs').children.map((c) => c.textContent)).toEqual(['much earlier', 'fix the build']);

    holdPoll = false;
    p.session.httpStatus = 404;
    await p.poll();
    expect(p.$('detailNote').hidden).toBe(false);
    p.session.httpStatus = 200;
    await p.poll();
    expect(p.gets.at(-1)).not.toContain('have=');
    expect(p.$('detailNote').hidden).toBe(true);
  });

  it('a poll names the key it has; unchanged draws nothing, a longer run redraws only itself', async () => {
    const p = loadPage(() => ({ status: 200, data: {} }), { items: [user, run(2)] });
    await p.settle();
    const [first, tools] = p.$('msgs').children;
    expect(p.gets[0]).not.toContain('have=');
    Object.assign(p.session, { unchanged: true, items: undefined });
    await p.poll();
    expect(p.gets[1]).toContain('&have=k1');
    expect(p.$('msgs').children).toEqual([first, tools]);
    Object.assign(p.session, { unchanged: undefined, key: 'k2', items: [user, run(3)] });
    await p.poll();
    expect(p.$('msgs').children).toHaveLength(2);
    expect(p.$('msgs').children[0]).toBe(first);
    expect(p.$('msgs').children[1]).not.toBe(tools);
    expect(p.$('msgs').children[1].all).toContain('3 tool calls');
  });
});

describe('remote page: the list', () => {
  const row = (id: string, live: boolean | null) => ({ id, title: id, lastPrompt: '', project: 'p', account: '', live, status: null, lastActivity: 0 });

  it('says how many run, and that it is not known when the process list gave no answer', async () => {
    const p = loadPage(() => ({ status: 200, data: {} }), { rows: [row('a', true), row('b', false)] });
    p.go();
    await p.settle();
    await p.settle();
    expect(p.$('sub').textContent).toBe('1 running');
    p.session.rows = [row('a', null), row('b', null)];
    await p.poll();
    expect(p.$('sub').textContent).toBe('not known what runs');
  });
});

describe('remote page: an open question is answered there, with a second tap', () => {
  const ASK = {
    id: 'a'.repeat(32),
    nonce: 'b'.repeat(32),
    questions: [
      { header: 'Color', question: 'Which color?', multiSelect: false, hasPreviews: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: '' }] },
      { header: '', question: 'Which fruits?', multiSelect: true, hasPreviews: false, options: [{ label: 'Apple', description: '' }, { label: 'Pear', description: '' }] },
    ],
  };
  const NEXT = { ...ASK, id: 'c'.repeat(32), nonce: 'd'.repeat(32), questions: [ASK.questions[0]] };
  const KEY = 'e'.repeat(32);
  const CONFIRM = { status: 409, data: { ok: false, via: 'confirm-answer', message: 'Send this answer?\nWhich color?\n\u2192 Blue', key: KEY } };
  const DONE = { status: 200, data: { ok: true, via: 'sent', message: 'Sent.' } };
  const OVER = { status: 409, data: { ok: false, via: 'over', message: 'Nothing was sent. It was answered in the terminal.' } };

  let now = 1_800_000_000_000;
  afterEach(() => void vi.restoreAllMocks());

  const open = async (answer: (body: Record<string, unknown>) => { status: number; data: unknown }, session: Record<string, unknown> = {}) => {
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const p = loadPage(answer, { status: 'needs-attention', ask: ASK, ...session });
    await p.settle();
    now += 1000; // a card that has just come takes no tap
    const all = (e: FakeEl): FakeEl[] => [e, ...e.children.flatMap(all)];
    const within = (id: string) => (cls: string) => all(p.$(id)).filter((e) => e.className.split(' ').includes(cls));
    const find = within('ask');
    const tap = async (e: FakeEl) => {
      e.fire('click');
      await p.settle();
      await p.settle();
    };
    return {
      ...p,
      find,
      said: within('askSaid'),
      tap,
      opt: (n: number) => tap(find('opt')[n]),
      write: (n: number, text: string) => {
        find('own')[n].value = text;
        find('own')[n].fire('input');
      },
      send: () => tap(find('askSend')[0]),
      /** Later than a double tap. */
      yes: () => {
        now += 1000;
        return tap(find('askYes')[0]);
      },
      yesAtOnce: () => tap(find('askYes')[0]),
    };
  };

  it('sends the numbers of the options and the own text; the first tap only asks', async () => {
    const p = await open((body) => (body.confirm ? DONE : CONFIRM));
    expect(p.$('ask').hidden).toBe(false);
    expect(p.$('now').hidden).toBe(true);
    expect(p.$('ask').all).toContain('Which color?');
    await p.opt(0);
    await p.opt(1); // another choice takes its place
    await p.opt(3);
    p.write(1, 'and a plum');
    expect(p.find('opt').map((e) => e.attrs['aria-checked'])).toEqual(['false', 'true', 'false', 'true']);
    await p.send();
    expect(p.posts).toHaveLength(1);
    expect(p.posts[0]).toEqual({ path: '/api/answer', body: { id: SID, request: ASK.id, nonce: ASK.nonce, choices: [{ picked: [1], text: '' }, { picked: [1], text: 'and a plum' }] } });
    expect(p.find('askConfirm')[0].hidden).toBe(false);
    expect(p.find('askConfirm')[0].all).toContain('Send this answer?');
    await p.yes();
    expect(p.posts[1].body).toEqual({ ...p.posts[0].body, confirm: KEY });
    expect(p.$('ask').hidden).toBe(true);
    expect(p.$('askSaid').all).toBe('✓ Sent.');
    // Nothing is left to tap.
    await p.yes();
    await p.send();
    expect(p.posts).toHaveLength(2);
  });

  it('a double tap on Send is one first tap, never the second', async () => {
    let release: (v: unknown) => void = () => undefined;
    const p = await open((body) => (body.confirm ? DONE : (new Promise((r) => (release = r)) as never)));
    await p.opt(0);
    const send = p.find('askSend')[0];
    send.fire('click');
    send.fire('click');
    release(CONFIRM);
    await p.settle();
    await p.settle();
    expect(p.posts).toHaveLength(1);
    expect(p.posts[0].body).not.toHaveProperty('confirm');
  });

  it('the second tap of a slow double tap lands on the confirmation, and does not confirm', async () => {
    const p = await open((body) => (body.confirm ? DONE : CONFIRM));
    await p.opt(1);
    await p.send();
    now += 250;
    await p.yesAtOnce();
    expect(p.posts).toHaveLength(1);
    await p.yes();
    expect(p.posts).toHaveLength(2);
  });

  it('a poll from before the answer does not bring the question back', async () => {
    const p = await open((body) => (body.confirm ? DONE : CONFIRM));
    await p.opt(1);
    await p.send();
    await p.yes();
    Object.assign(p.session, { key: 'k-late' });
    await p.poll();
    expect(p.$('ask').hidden).toBe(true);
    Object.assign(p.session, { key: 'k-after', ask: null });
    await p.poll();
    expect(p.$('askSaid').all).toBe('✓ Sent.');
  });

  it('the answer of the Mac was lost: it does not claim that nothing was sent', async () => {
    const p = await open((body) => {
      if (body.confirm) throw new Error('network');
      return CONFIRM;
    });
    await p.opt(1);
    p.write(1, 'plums');
    await p.send();
    await p.yes();
    expect(p.find('askNote')[0].textContent).toContain('No answer from the Mac');
    Object.assign(p.session, { key: 'k2', ask: null });
    await p.poll();
    expect(p.$('askSaid').all).toContain('Your answer may have arrived');
    expect(p.$('askSaid').all).toContain('plums');
    expect(p.$('askSaid').all).toContain('in case it did not arrive');
    expect(p.$('askSaid').all).not.toContain('was not sent');
  });

  it('the answer of the Mac was lost, and Send is tapped again: it still does not claim that nothing was sent', async () => {
    let lost = true;
    const p = await open((body) => {
      if (!body.confirm) return lost ? CONFIRM : { status: 409, data: { ok: false, via: 'over', message: 'Nothing was sent. It was answered from CodeV.' } };
      lost = false;
      throw new Error('network');
    });
    await p.opt(1);
    await p.send();
    await p.yes();
    await p.send();
    expect(p.$('askSaid').all).toContain('Your answer may have arrived');
    expect(p.$('askSaid').all).not.toContain('Nothing was sent');
  });

  it('another choice, or Cancel, takes the confirmation back', async () => {
    const p = await open(() => CONFIRM);
    await p.opt(1);
    await p.send();
    await p.opt(0);
    expect([p.find('askConfirm')[0].hidden, p.find('askSend')[0].hidden]).toEqual([true, false]);
    await p.yes();
    expect(p.posts).toHaveLength(1);
    await p.send();
    expect(p.posts[1].body).not.toHaveProperty('confirm');
    await p.tap(p.find('askNo')[0]);
    await p.yes();
    expect(p.posts).toHaveLength(2);
  });

  it('answered elsewhere between the taps: says so, and the card goes', async () => {
    const p = await open((body) => (body.confirm ? OVER : CONFIRM));
    await p.opt(1);
    await p.send();
    await p.yes();
    expect(p.$('ask').hidden).toBe(true);
    expect(p.$('askSaid').all).toBe('Nothing was sent. It was answered in the terminal.');
  });

  it('a poll keeps the choices and an open confirmation; the next question starts empty and takes no tap at first', async () => {
    const p = await open(() => CONFIRM);
    await p.opt(1);
    p.write(1, 'plum');
    await p.send();
    const card = p.find('opt')[0];
    Object.assign(p.session, { key: 'k2' });
    await p.poll();
    expect(p.find('opt')[0]).toBe(card);
    expect(p.find('askConfirm')[0].hidden).toBe(false);
    Object.assign(p.session, { key: 'k3', ask: NEXT });
    await p.poll();
    expect(p.find('askConfirm')[0].hidden).toBe(true);
    expect(p.find('own').map((e) => e.value)).toEqual(['']);
    // Meant for the question before.
    await p.opt(0);
    await p.send();
    expect(p.find('opt').map((e) => e.attrs['aria-checked'])).toEqual(['false', 'false']);
    expect(p.posts).toHaveLength(1);
    now += 1000;
    await p.opt(0);
    await p.send();
    expect(p.posts[1].body).toMatchObject({ request: NEXT.id, nonce: NEXT.nonce, choices: [{ picked: [0], text: '' }] });
  });

  it('gone without a tap: the card goes and says that nothing was sent', async () => {
    const p = await open(() => CONFIRM);
    await p.opt(1);
    Object.assign(p.session, { key: 'k2', ask: null, status: 'working', turn: null });
    await p.poll();
    expect(p.$('ask').hidden).toBe(true);
    expect(p.$('askSaid').all).toContain('Nothing was sent from here');
    expect(p.posts).toHaveLength(0);
  });

  it('another session shows its own question only; back again, the choices are still there', async () => {
    const p = await open(() => CONFIRM);
    await p.opt(1);
    Object.assign(p.session, { ask: null });
    p.go(SID2);
    expect(p.$('ask').hidden).toBe(true);
    await p.settle();
    Object.assign(p.session, { ask: ASK });
    p.go(SID);
    await p.settle();
    now += 1000;
    expect(p.find('opt').map((e) => e.attrs['aria-checked'])).toEqual(['false', 'true', 'false', 'false']);
    await p.send();
    expect(p.posts[0].body.id).toBe(SID);
  });

  it('the next question takes the place of one that was begun: it says so, and gives the words back', async () => {
    const p = await open(() => CONFIRM);
    await p.opt(1);
    p.write(1, 'a plum, and');
    Object.assign(p.session, { key: 'k2', ask: NEXT });
    await p.poll();
    expect(p.$('ask').hidden).toBe(false);
    expect(p.find('q')[0].textContent).toContain('Which color?');
    expect(p.$('askSaid').hidden).toBe(false);
    expect(p.$('askSaid').all).toContain('Nothing was sent from here');
    expect(p.$('askSaid').all).toContain('a plum, and');
    await p.tap(p.said('keptCopy')[0]);
    expect(p.copied).toEqual(['a plum, and']);
    expect(p.said('keptCopy')[0].textContent).toContain('Copied');
    await p.tap(p.said('keptDone')[0]);
    expect(p.$('askSaid').hidden).toBe(true);
  });

  it('a refusal stays above the next question, which a poll brought before it', async () => {
    let answer: (v: unknown) => void = () => undefined;
    const p = await open((body) => (body.confirm ? (new Promise((r) => (answer = r)) as never) : CONFIRM));
    await p.opt(1);
    await p.send();
    now += 1000;
    p.find('askYes')[0].fire('click');
    await p.settle();
    Object.assign(p.session, { key: 'k2', ask: NEXT });
    await p.poll();
    expect(p.$('askSaid').all).toContain('Your answer is on its way');
    answer(OVER);
    await p.settle();
    await p.settle();
    expect(p.$('askSaid').all).toBe('Nothing was sent. It was answered in the terminal.');
    expect(p.$('ask').hidden).toBe(false);
    await p.poll();
    expect(p.$('askSaid').all).toContain('answered in the terminal');
  });

  it('one poll without the question does not end it: it comes back with what was chosen, and can be sent', async () => {
    const p = await open((body) => (body.confirm ? DONE : CONFIRM));
    await p.opt(1);
    p.write(1, 'plums');
    Object.assign(p.session, { key: 'k2', ask: null });
    await p.poll();
    expect([p.$('ask').hidden, p.$('askSaid').all.includes('Nothing was sent from here')]).toEqual([true, true]);
    await p.poll(); // said once, and not again after "Done with it"
    await p.tap(p.said('keptDone')[0]);
    await p.poll();
    expect(p.$('askSaid').hidden).toBe(true);
    Object.assign(p.session, { key: 'k3', ask: ASK });
    await p.poll();
    now += 1000;
    expect([p.$('ask').hidden, p.$('askSaid').hidden]).toEqual([false, true]);
    expect(p.find('own')[1].value).toBe('plums');
    await p.send();
    await p.yes();
    expect(p.posts).toHaveLength(2);
    expect(p.$('askSaid').all).toBe('✓ Sent.');
  });

  it('an older poll that arrives last changes nothing', async () => {
    let release: () => void = () => undefined;
    let hold = false;
    const slow = new Promise<void>((r) => (release = r));
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const p = loadPage(() => CONFIRM, { status: 'needs-attention', ask: null }, { detail: () => (hold ? slow : undefined) });
    await p.settle();
    hold = true;
    Object.assign(p.session, { key: 'old', title: 'old', ask: null });
    await p.poll(); // on its way, from before the question
    hold = false;
    Object.assign(p.session, { key: 'new', title: 'new', ask: ASK });
    await p.visible(); // the page came to the front: asks beside it
    expect(p.$('ask').hidden).toBe(false);
    Object.assign(p.session, { key: 'old', title: 'old', ask: null });
    release();
    await p.settle();
    await p.settle();
    expect([p.$('ask').hidden, p.$('title').textContent, p.$('askSaid').hidden]).toEqual([false, 'new', true]);
  });

  describe('the Mac does not answer', () => {
    const WAIT = 15_000;
    /** Both taps; the answer to the second comes when `reply` is called, or never. */
    const sent = async () => {
      let reply: (v: unknown) => void = () => undefined;
      const p = await open((body) => (body.confirm ? (new Promise((r) => (reply = r)) as never) : CONFIRM));
      await p.opt(1);
      p.write(1, 'plums');
      await p.send();
      now += 1000;
      p.find('askYes')[0].fire('click');
      await p.settle();
      return { p, reply: async (v: unknown) => (reply(v), await p.settle(), await p.settle()) };
    };

    it('and a poll comes without the question: on its way, then not certain; the words stay, and Send works again', async () => {
      const { p, reply } = await sent();
      Object.assign(p.session, { key: 'k2', ask: null });
      await p.poll();
      expect(p.$('ask').hidden).toBe(true);
      expect(p.$('askSaid').all).toContain('Your answer is on its way');
      expect(p.$('askSaid').all).toContain('plums');
      expect(p.$('askSaid').all).not.toContain('not sent');
      // Another session, and back: it is still on its way, and Send is off everywhere.
      p.go(SID2);
      await p.settle();
      expect(p.$('replySend').disabled).toBe(true);
      p.go(SID);
      await p.settle();
      expect(p.$('askSaid').all).toContain('Your answer is on its way');
      await p.after(WAIT);
      expect(p.$('replySend').disabled).toBe(false);
      expect(p.$('askSaid').all).toContain('Your answer may have arrived');
      expect(p.$('askSaid').all).toContain('in case it did not arrive');
      expect(p.$('askSaid').all).toContain('plums');
      expect(p.$('askSaid').all).not.toContain('Nothing was sent');
      // The Mac was only slow: its word replaces the uncertain one.
      await reply(DONE);
      expect(p.$('askSaid').all).toBe('✓ Sent.');
    });

    it('and the question is still there: the card says that it is not certain, and can be sent again', async () => {
      const { p } = await sent();
      await p.after(WAIT);
      expect(p.$('ask').hidden).toBe(false);
      expect(p.find('askNote')[0].textContent).toBe('No answer from the Mac. Your answer may have arrived: look at the session before you send again.');
      expect(p.find('own')[1].value).toBe('plums');
      // Also when the session is opened again.
      p.go(SID2);
      p.go(SID);
      await p.settle();
      expect(p.find('askNote')[0].textContent).toContain('may have arrived');
      now += 1000;
      await p.send();
      expect(p.posts).toHaveLength(3);
      expect(p.posts[2].body).not.toHaveProperty('confirm');
    });

    it('a late answer does not free the page while the next one is on its way', async () => {
      const replies: ((v: unknown) => void)[] = [];
      const p = await open(() => (p.posts.length === 1 ? CONFIRM : (new Promise((r) => replies.push(r)) as never)));
      await p.opt(1);
      await p.send();
      await p.yes(); // nobody answers
      await p.after(WAIT);
      await p.send(); // looks again, and nobody answers yet
      expect([p.posts.length, p.$('replySend').disabled]).toEqual([3, true]);
      replies[0]({ status: 500, data: { error: 'late' } });
      await p.settle();
      await p.settle();
      expect(p.$('replySend').disabled).toBe(true);
      expect(p.find('askNote')[0].textContent).toContain('Looking');
      replies[1](CONFIRM);
      await p.settle();
      await p.settle();
      expect([p.$('replySend').disabled, p.find('askConfirm')[0].hidden]).toEqual([false, false]);
    });

    it('once it is not certain it stays so: also after Cancel, and when the next first tap is lost', async () => {
      const p = await open(() => (p.posts.length === 1 || p.posts.length === 3 ? CONFIRM : (new Promise(() => undefined) as never)));
      await p.opt(1);
      await p.send();
      await p.yes();
      await p.after(WAIT);
      await p.send();
      await p.tap(p.find('askNo')[0]);
      expect(p.find('askNote')[0].textContent).toContain('may have arrived');
      await p.send();
      await p.after(WAIT);
      expect(p.find('askNote')[0].textContent).toBe('No answer from the Mac. Your answer may have arrived: look at the session before you send again.');
    });

    it('to the first tap: nothing was sent, and it says so', async () => {
      const p = await open(() => new Promise(() => undefined) as never);
      await p.opt(1);
      await p.send();
      await p.after(WAIT);
      expect(p.find('askNote')[0].textContent).toBe('No answer from the Mac. Nothing was sent.');
      expect(p.$('replySend').disabled).toBe(false);
    });

    it('an answer in time ends the wait', async () => {
      const { p, reply } = await sent();
      await reply(DONE);
      await p.after(WAIT);
      expect(p.$('askSaid').all).toBe('✓ Sent.');
    });
  });

  it('a first tap on its way while the question goes: no confirmation for a question that is gone, but a word', async () => {
    let answer: (v: unknown) => void = () => undefined;
    const p = await open(() => new Promise((r) => (answer = r)) as never);
    await p.opt(1);
    await p.send();
    Object.assign(p.session, { key: 'k2', ask: null });
    await p.poll();
    answer(CONFIRM);
    await p.settle();
    await p.settle();
    expect(p.$('ask').hidden).toBe(true);
    expect(p.$('askSaid').all).toContain('Nothing was sent from here');
  });

  it.each([['back in the session before the answer comes', true], ['away until after it came', false]])('sent, and gone: %s', async (_how, early) => {
    let answer: (v: unknown) => void = () => undefined;
    const p = await open((body) => (body.confirm ? (new Promise((r) => (answer = r)) as never) : CONFIRM));
    await p.opt(1);
    await p.send();
    now += 1000;
    p.find('askYes')[0].fire('click');
    await p.settle();
    p.go();
    await p.settle();
    if (early) {
      p.go(SID);
      await p.settle();
      expect(p.$('ask').all).toContain('Your answer is on its way');
      now += 1000;
      await p.send(); // cannot be sent a second time meanwhile
    }
    expect(p.posts).toHaveLength(2);
    answer(DONE);
    await p.settle();
    await p.settle();
    if (!early) p.go(SID); // with a poll from before the answer
    await p.settle();
    expect(p.$('ask').hidden).toBe(true);
    expect(p.$('askSaid').all).toBe('✓ Sent.');
    Object.assign(p.session, { key: 'k2', ask: null });
    await p.poll();
    expect(p.$('askSaid').all).toBe('✓ Sent.');
    // Read, and gone with the visit.
    p.go(SID2);
    await p.settle();
    expect(p.$('askSaid').hidden).toBe(true);
  });

  it('a question that ended while another session was open: back again, the words are there', async () => {
    const p = await open(() => CONFIRM);
    p.write(1, 'half a sentence');
    Object.assign(p.session, { ask: null });
    p.go(SID2);
    await p.settle();
    expect(p.$('askSaid').hidden).toBe(true);
    p.go(SID);
    await p.settle();
    expect(p.$('askSaid').all).toContain('half a sentence');
    // Not lost by another visit before they were copied.
    p.go(SID2);
    await p.settle();
    p.go(SID);
    await p.settle();
    expect(p.$('askSaid').all).toContain('half a sentence');
  });

  it('an unfinished answer keeps the card and says what is missing', async () => {
    const p = await open(() => ({ status: 409, data: { ok: false, via: 'incomplete', message: 'Not sent: every question needs an answer.' } }));
    await p.opt(1);
    await p.send();
    expect(p.$('ask').hidden).toBe(false);
    expect(p.find('askNote')[0].textContent).toContain('every question needs an answer');
  });
});
