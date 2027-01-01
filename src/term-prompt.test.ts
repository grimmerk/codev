import { describe, expect, it } from 'vitest';

import { TermPty, termBusyMessage, typeAtPrompt } from './term-prompt';

const row = (pid: number, comm: string, fg: number, stat = 'S+') => ({ pid, stat, tpgid: fg, pgid: pid, comm });

describe('typeAtPrompt', () => {
  const pty = () => {
    const got: string[] = [];
    return { got, tab: { pid: 100, ptsName: '/dev/ttys009', write: (d: string) => void got.push(d) } as TermPty };
  };

  it('types while the shell has the keyboard', async () => {
    const { got, tab } = pty();
    expect(await typeAtPrompt(() => tab, 'cd /x && claude', async (tty) => (expect(tty).toBe('/dev/ttys009'), [row(100, '-zsh', 100)]))).toEqual({ ok: true });
    expect(got).toEqual(['cd /x && claude\n']);
  });

  it('types nothing, not even Ctrl-C, into a session or any other program', async () => {
    for (const comm of ['claude', '/usr/bin/vim', 'ssh']) {
      const { got, tab } = pty();
      const said = await typeAtPrompt(() => tab, 'cd /x', async () => [row(100, '-zsh', 200, 'Ss'), row(200, comm, 200)]);
      expect(said).toEqual({ ok: false, by: comm.split('/').pop() });
      expect(got).toEqual([]);
    }
  });

  it('nor when it cannot look, or the tab was restarted during the look', async () => {
    const { got, tab } = pty();
    expect(await typeAtPrompt(() => tab, 'cd /x', async () => Promise.reject(new Error('ps')))).toEqual({ ok: false, by: '' });
    let current: TermPty | null = tab;
    const next = pty();
    expect(await typeAtPrompt(() => current, 'cd /x', async () => ((current = next.tab), [row(100, '-zsh', 100)]))).toEqual({ ok: false, by: '' });
    expect(await typeAtPrompt(() => null, 'cd /x')).toEqual({ ok: false, by: '' });
    expect([...got, ...next.got]).toEqual([]);
  });

  it('says what is in the way', () => {
    expect(termBusyMessage('claude', 'nothing was started there.')).toBe('“claude” runs in CodeV’s Term tab: nothing was started there.');
  });
});
