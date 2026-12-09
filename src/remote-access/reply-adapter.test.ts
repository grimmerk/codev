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
    statusOf: async () => 'idle',
    terminalOf: async () => 'iterm2',
    codevPtyTty: () => null,
    writeCodevPty: () => {
      calls.push('pty');
      return true;
    },
    osascript: async () => {
      calls.push('osascript');
      return 'sent';
    },
    cmux: async () => '',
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
  it('maps the remote target; only an explicit true confirms', () => {
    expect(toReplyTarget(base)).toEqual({
      sessionId: SID,
      project: base.project,
      accountLabel: 'work',
      confirmBusy: false,
      resumeIfNotRunning: false,
    });
    expect(toReplyTarget(base, { busy: true })).toMatchObject({ confirmBusy: true, resumeIfNotRunning: false });
    expect(toReplyTarget(base, { resume: true })).toMatchObject({ confirmBusy: false, resumeIfNotRunning: true });
    // Truthy is not true: a value smuggled through JSON does not confirm.
    const sloppy = { busy: 'yes', resume: 1 } as unknown as { busy: boolean; resume: boolean };
    expect(toReplyTarget(base, sloppy)).toMatchObject({ confirmBusy: false, resumeIfNotRunning: false });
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
      ['accountLabel', 'confirmBusy', 'project', 'resumeIfNotRunning', 'sessionId'],
    );
  });

  it('is available', () => {
    expect(REPLY_AVAILABLE).toBe(true);
  });
});

describe('deliverRemoteReply: the two-step flow through the real deliverReply', () => {
  it('a working session is refused with confirm-busy, and sent on the confirmed second request', async () => {
    const deps = fakeDeps({ statusOf: async () => 'working' });
    const first = await deliverRemoteReply(base, 'go on', {}, viaReal(deps));
    expect(first).toMatchObject({ ok: false, via: 'confirm-busy' });
    expect(first.message).toContain('working');
    expect(deps.calls).toEqual([]); // nothing typed
    const second = await deliverRemoteReply(base, 'go on', { busy: true }, viaReal(deps));
    expect(second).toMatchObject({ ok: true, via: 'iterm2' });
    expect(deps.calls).toEqual(['osascript']);
  });

  it('a session at a prompt, or of unknown state, names the risk and waits for the second tap', async () => {
    const attn = await deliverRemoteReply(base, 'y', {}, viaReal(fakeDeps({ statusOf: async () => 'needs-attention' })));
    expect(attn).toMatchObject({ ok: false, via: 'confirm-busy' });
    expect(attn.message).toContain('ANSWER');
    const unknown = await deliverRemoteReply(base, 'y', {}, viaReal(fakeDeps({ statusOf: async () => undefined })));
    expect(unknown).toMatchObject({ ok: false, via: 'confirm-busy' });
  });

  it('an idle session is sent on the first request', async () => {
    const deps = fakeDeps();
    expect(await deliverRemoteReply(base, 'hi', {}, viaReal(deps))).toMatchObject({ ok: true, via: 'iterm2' });
    expect(deps.calls).toEqual(['osascript']);
  });

  it('a stopped session is refused with confirm-resume, and resumed with the text only when confirmed', async () => {
    const deps = fakeDeps({ liveProcesses: async () => [] });
    const first = await deliverRemoteReply(base, 'pick it up', {}, viaReal(deps));
    expect(first).toMatchObject({ ok: false, via: 'confirm-resume' });
    expect(deps.calls).toEqual([]);
    // Confirming "busy" is not confirming a resume.
    expect(await deliverRemoteReply(base, 'pick it up', { busy: true }, viaReal(deps))).toMatchObject({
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
    const r = await deliverRemoteReply({ ...base, project: '/a"; rm -rf ~; "' }, 'x', { resume: true }, viaReal(deps));
    expect(r.ok).toBe(false);
    expect(deps.calls).toEqual([]);
  });

  it('uses the dependencies main.ts installed when no deliverer is given', async () => {
    // None are installed in this test process: deliverReply says so rather than throw.
    const r = await deliverRemoteReply(base, 'x');
    expect(r).toMatchObject({ ok: false, via: 'error' });
    const spy = vi.fn(async () => ({ ok: true, via: 't', message: 'm' }));
    await deliverRemoteReply(base, 'x', { busy: true }, spy);
    expect(spy).toHaveBeenCalledWith(toReplyTarget(base, { busy: true }), 'x');
  });
});
