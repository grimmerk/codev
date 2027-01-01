import { describe, expect, it, vi } from 'vitest';

import type { LiveSession } from '../live-sessions';
import { deliverReply, ReplyDeps, ReplyTarget } from '../session-reply';
import { deliverRemoteReply, REPLY_AVAILABLE, toReplyTarget } from './reply-adapter';

const SID = '0123abcd-0000-4000-8000-000000000001';
const base = { sessionId: SID, project: '/Users/dev/git/acme-app', accountLabel: 'work', pid: 4242, tty: 'ttys012' };

const proc = (over: Partial<LiveSession> = {}): LiveSession => ({
  pid: 4242,
  sessionId: SID,
  cwd: '/Users/dev/git/acme-app',
  rssKb: 1,
  tty: 'ttys012',
  uptimeSec: 1,
  registered: true,
  entrypoint: 'cli',
  ...over,
});

/** deliverReply's dependencies, with every outside effect recorded instead of done. */
const fakeDeps = (over: Partial<ReplyDeps> = {}): ReplyDeps & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    liveProcesses: async () => [proc()],
    statusOf: async () => ({ status: 'idle', timestamp: 1_000_000 }),
    turnEvidence: async () => ({ lastAssistantStop: 'end_turn', lastConversationMs: 1_000_000_000 }),
    ttyProcs: async () => [{ pid: 4242, stat: 'S+', tpgid: 4242, pgid: 4242, comm: 'claude' }],
    terminalOf: async () => 'iterm2',
    codevPty: () => null,
    writeCodevPty: () => {
      calls.push('pty');
      return true;
    },
    // iTerm2 gets a paste script (says `pasted`), then an Enter script (says `sent`).
    osascript: async (s) => {
      const paste = s.includes('newline no');
      calls.push(paste ? 'osascript:paste' : 'osascript:enter');
      return paste ? 'pasted' : 'sent';
    },
    cmux: async () => '',
    drivenInput: async () => ({ message: 'no such terminal' }),
    hasTranscript: async () => true,
    arrival: async () => ({ kind: 'arrived', before: '' }),
    resume: async (req) => {
      calls.push(`resume:${JSON.stringify(req)}`);
      return { ok: true, via: 'resume:iterm2', message: 'Resumed.' };
    },
    sleep: async () => undefined,
    ...over,
  };
};

/** The adapter in front of the REAL deliverReply, with fake dependencies. */
const viaReal = (deps: ReplyDeps) => (t: ReplyTarget, text: string) => deliverReply(t, text, deps);

describe('toReplyTarget', () => {
  it('maps the remote target; a busy confirmation carries its state, and commands always ask', () => {
    expect(toReplyTarget(base)).toEqual({
      sessionId: SID,
      project: base.project,
      accountLabel: 'work',
      confirmBusy: undefined,
      resumeIfNotRunning: false,
      confirmCommands: true,
    });
    expect(toReplyTarget(base, { busy: 'working' })).toMatchObject({ confirmBusy: 'working', resumeIfNotRunning: false });
    expect(toReplyTarget(base, { resume: true })).toMatchObject({ confirmBusy: undefined, resumeIfNotRunning: true });
    // A bare true (the old wire shape) or a truthy number confirms nothing.
    const sloppy = { busy: true, resume: 1 } as unknown as { busy: string; resume: boolean };
    expect(toReplyTarget(base, sloppy)).toMatchObject({ confirmBusy: undefined, resumeIfNotRunning: false });
  });

  it('drops a project path that could break out of a launch command, and an empty account', () => {
    for (const bad of ['/a"b', '/a\\b', '/a$(x)', '/a`x`', '/a\nb']) {
      expect(toReplyTarget({ ...base, project: bad }).project).toBeUndefined();
    }
    expect(toReplyTarget({ ...base, project: '' }).project).toBeUndefined();
    expect(toReplyTarget({ ...base, accountLabel: '' }).accountLabel).toBeUndefined();
  });

  it('does not pass the (possibly stale) pid or tty on: deliverReply looks the process up itself', () => {
    expect(Object.keys(toReplyTarget(base)).sort()).toEqual(
      ['accountLabel', 'confirmBusy', 'confirmCommands', 'project', 'resumeIfNotRunning', 'sessionId'],
    );
  });

  it('says that the text is typed only when the page did', () => {
    expect(toReplyTarget({ ...base, typed: true }).foreign).toEqual([]);
    expect(toReplyTarget(base).foreign).toBeUndefined();
    expect(toReplyTarget({ ...base, typed: false }).foreign).toBeUndefined();
  });

  it('is available', () => {
    expect(REPLY_AVAILABLE).toBe(true);
  });
});

describe('deliverRemoteReply: the two-step flow through the real deliverReply', () => {
  it('a working session is refused with confirm-busy, and sent on the confirmed second request', async () => {
    const deps = fakeDeps({ statusOf: async () => ({ status: 'working', timestamp: 1 }) });
    const first = await deliverRemoteReply(base, 'go on', {}, viaReal(deps));
    expect(first).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'working' });
    expect(first.message).toContain('working');
    expect(deps.calls).toEqual([]); // nothing typed
    const second = await deliverRemoteReply(base, 'go on', { busy: first.confirmKey }, viaReal(deps));
    expect(second).toMatchObject({ ok: true, via: 'iterm2' });
    expect(deps.calls).toEqual(['osascript:paste', 'osascript:enter']);
  });

  it('a confirmation given for "working" does not answer a prompt that opened meanwhile', async () => {
    let status = 'working';
    const deps = fakeDeps({ statusOf: async () => ({ status: status as 'working', timestamp: 1 }) });
    const first = await deliverRemoteReply(base, 'yes', {}, viaReal(deps));
    status = 'needs-attention';
    const second = await deliverRemoteReply(base, 'yes', { busy: first.confirmKey }, viaReal(deps));
    expect(second).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'needs-attention+at-1000' });
    expect(second.message).toMatch(/changed since you confirmed/);
    expect(deps.calls).toEqual([]);
  });

  it('text that Claude Code runs as a command needs the second tap, even for an idle session', async () => {
    const deps = fakeDeps();
    const first = await deliverRemoteReply(base, '!ls', {}, viaReal(deps));
    expect(first).toMatchObject({ ok: false, via: 'confirm-busy', confirmKey: 'command' });
    expect(deps.calls).toEqual([]);
    expect(await deliverRemoteReply(base, '!ls', { busy: 'command' }, viaReal(deps))).toMatchObject({ ok: true });
  });

  it('a session at a prompt, or of unknown state, names the risk and waits for the second tap', async () => {
    const attn = await deliverRemoteReply(
      base,
      'y',
      {},
      viaReal(fakeDeps({ statusOf: async () => ({ status: 'needs-attention', timestamp: 1 }) })),
    );
    expect(attn).toMatchObject({ ok: false, via: 'confirm-busy' });
    expect(attn.message).toContain('ANSWER');
    const unknown = await deliverRemoteReply(base, 'y', {}, viaReal(fakeDeps({ statusOf: async () => undefined })));
    expect(unknown).toMatchObject({ ok: false, via: 'confirm-busy' });
  });

  it('an idle session is sent on the first request', async () => {
    const deps = fakeDeps();
    expect(await deliverRemoteReply(base, 'hi', {}, viaReal(deps))).toMatchObject({ ok: true, via: 'iterm2' });
    expect(deps.calls).toEqual(['osascript:paste', 'osascript:enter']);
  });

  it('a stopped session is refused with confirm-resume, and resumed with the text only when confirmed', async () => {
    const deps = fakeDeps({ liveProcesses: async () => [] });
    const first = await deliverRemoteReply(base, 'pick it up', {}, viaReal(deps));
    expect(first).toMatchObject({ ok: false, via: 'confirm-resume' });
    expect(deps.calls).toEqual([]);
    // Confirming "busy" is not confirming a resume.
    expect(await deliverRemoteReply(base, 'pick it up', { busy: 'working' }, viaReal(deps))).toMatchObject({
      via: 'confirm-resume',
    });
    expect(deps.calls).toEqual([]);
    const second = await deliverRemoteReply(base, 'pick it up', { resume: true }, viaReal(deps));
    expect(second).toMatchObject({ ok: true, via: 'resume:iterm2' });
    expect(deps.calls).toEqual([
      `resume:${JSON.stringify({ sessionId: SID, project: base.project, accountLabel: 'work', text: 'pick it up' })}`,
    ]);
  });

  it('a confirmed resume with an unsafe project path is refused, not launched', async () => {
    const deps = fakeDeps({ liveProcesses: async () => [] });
    const r = await deliverRemoteReply({ ...base, project: '/a"; touch ~/x; "' }, 'x', { resume: true }, viaReal(deps));
    expect(r.ok).toBe(false);
    expect(deps.calls).toEqual([]);
  });

  it('uses the dependencies main.ts installed when no deliverer is given', async () => {
    // None are installed in this test process: deliverReply says so rather than throw.
    const r = await deliverRemoteReply(base, 'x');
    expect(r).toMatchObject({ ok: false, via: 'error' });
    const spy = vi.fn(async () => ({ ok: true, via: 't', message: 'm' }));
    await deliverRemoteReply(base, 'x', { busy: 'working' }, spy);
    expect(spy).toHaveBeenCalledWith(toReplyTarget(base, { busy: 'working' }), 'x');
  });
});
