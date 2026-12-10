import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { foregroundVerdict, parseTtyPs, readTtyProcs } from './tty-foreground';

const hasPython = (() => {
  try {
    execFileSync('python3', ['-c', 'import pty'], { stdio: 'ignore' });
    return fs.existsSync('/bin/zsh');
  } catch {
    return false;
  }
})();

// `ps -t ttys002 -o pid=,stat=,tpgid=,pgid=,comm=` around a Ctrl-Z, measured
// 2026-12-10 (a zsh in a pty running `sleep 30`).
const RUNNING = `55408 Ss   55453 55408 zsh
55453 S+   55453 55453 sleep
`;
const SUSPENDED = `55408 Ss+  55408 55408 zsh
55453 T    55408 55453 sleep
`;

describe('parseTtyPs', () => {
  it('reads pid, state, foreground group, group and command', () => {
    expect(parseTtyPs(RUNNING)).toEqual([
      { pid: 55408, stat: 'Ss', tpgid: 55453, pgid: 55408, comm: 'zsh' },
      { pid: 55453, stat: 'S+', tpgid: 55453, pgid: 55453, comm: 'sleep' },
    ]);
    expect(parseTtyPs('  1 S 1 1 /usr/bin/login -pf me\n\ngarbage\n')).toHaveLength(1);
  });
});

describe('foregroundVerdict', () => {
  it('passes the foreground, running process only', () => {
    expect(foregroundVerdict(parseTtyPs(RUNNING), 55453)).toEqual({ ok: true });
    // The shell is not in the foreground while the job runs.
    expect(foregroundVerdict(parseTtyPs(RUNNING), 55408)).toMatchObject({ ok: false, reason: 'background' });
  });
  it('refuses a suspended job, and names what has the keyboard', () => {
    const v = foregroundVerdict(parseTtyPs(SUSPENDED), 55453);
    expect(v).toMatchObject({ ok: false, reason: 'stopped' });
    // After Ctrl-Z the shell is foreground again.
    expect(foregroundVerdict(parseTtyPs(SUSPENDED), 55408)).toEqual({ ok: true });
  });
  it('refuses a process that is gone, or an empty terminal', () => {
    expect(foregroundVerdict(parseTtyPs(SUSPENDED), 1)).toMatchObject({ ok: false, reason: 'gone' });
    expect(foregroundVerdict([], 55453)).toMatchObject({ ok: false, reason: 'gone' });
  });
  it('names the foreground program when something else has the keyboard', () => {
    const procs = parseTtyPs('10 Ss 30 10 -zsh\n20 S 30 20 claude\n30 S+ 30 30 /usr/bin/vim\n');
    expect(foregroundVerdict(procs, 20)).toMatchObject({ ok: false, reason: 'background', message: expect.stringMatching(/\(vim\)/) });
  });
});

describe('readTtyProcs', () => {
  it('refuses a name that is not a terminal', async () => {
    await expect(readTtyProcs('ttys0; ls')).rejects.toThrow(/not a terminal/);
  });
  it('an unused terminal has nobody on it', async () => {
    expect(await readTtyProcs('ttysz99')).toEqual([]);
  });
});

// The real thing: a zsh in a pseudo-terminal runs `sleep`, then Ctrl-Z.
const HELPER = `
import os, pty, sys, time, select, subprocess
pid, fd = pty.fork()
if pid == 0:
    os.execv('/bin/zsh', ['zsh', '-f', '-i'])
def drain(t):
    end = time.time() + t
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try: os.read(fd, 65536)
            except OSError: return
drain(0.8)
tty = subprocess.run(['ps', '-o', 'tty=', '-p', str(pid)], capture_output=True, text=True).stdout.strip()
os.write(fd, b'sleep 30\\n'); drain(0.8)
print('RUNNING', tty, pid, flush=True)
sys.stdin.readline()
os.write(fd, b'\\x1a'); drain(0.8)
print('SUSPENDED', flush=True)
sys.stdin.readline()
os.kill(pid, 9)
`;

// macOS only: the tty check accepts macOS terminal names (`ttys012`), and a
// Linux CI runner's pty is `pts/0`, which it rightly refuses.
describe.skipIf(!hasPython || process.platform !== 'darwin')('a job suspended with Ctrl-Z in a real pty', () => {
  it('is seen as stopped, with the shell back in the foreground', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-fg-'));
    const helper = path.join(dir, 'helper.py');
    fs.writeFileSync(helper, HELPER);
    const child = spawn('python3', ['-I', helper], { stdio: ['pipe', 'pipe', 'inherit'] });
    const lines: string[] = [];
    const waitFor = (word: string) =>
      new Promise<string>((resolve) => {
        const check = () => {
          const hit = lines.find((l) => l.startsWith(word));
          if (hit) resolve(hit);
          else setTimeout(check, 20);
        };
        check();
      });
    child.stdout.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean)));
    let sleepPid = 0;
    try {
      const [, tty, shell] = (await waitFor('RUNNING')).split(' ');
      const shellPid = Number(shell);
      const running = await readTtyProcs(tty);
      sleepPid = running.find((p) => p.comm.endsWith('sleep'))?.pid ?? 0;
      expect(sleepPid).toBeGreaterThan(0);
      expect(foregroundVerdict(running, sleepPid)).toEqual({ ok: true });
      expect(foregroundVerdict(running, shellPid)).toMatchObject({ ok: false, reason: 'background' });

      child.stdin.write('\n');
      await waitFor('SUSPENDED');
      const suspended = await readTtyProcs(`/dev/${tty}`);
      expect(foregroundVerdict(suspended, sleepPid)).toMatchObject({ ok: false, reason: 'stopped' });
      expect(foregroundVerdict(suspended, shellPid)).toEqual({ ok: true });
    } finally {
      child.stdin.end('\n');
      if (sleepPid) {
        try {
          process.kill(sleepPid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
      child.kill();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);
});
