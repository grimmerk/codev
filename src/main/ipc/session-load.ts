/**
 * CPU and memory of the running sessions (src/cli/session-load.ts), read when
 * the Sessions tab asks; the warning before memory runs out
 * (src/memory-watch.ts); and pausing what a session started
 * (src/cli/session-pause-run.ts).
 */
import { execFile } from 'child_process';
import { ipcMain, Notification } from 'electron';
import settings from 'electron-settings';
import * as os from 'os';

import { getScannableAccounts } from '../../accounts';
import { createLoadReader, LoadReading, realLoadDeps } from '../../cli/session-load-read';
import { countNames, INCOMPLETE, PausedRecord, programs } from '../../cli/session-pause';
import { createPauser, realPauseDeps } from '../../cli/session-pause-run';
import { readAllRegistrations } from '../../cli/session-self';
import { parseMemoryPressure } from '../../live-sessions';
import { createMemoryWatch } from '../../memory-watch';
import type { LoadAnswer } from '../../session-load/load-view';
import { MemoryNow, memoryUsers, warningText } from '../../session-load/memory';
import type { ActionAnswer, PausedAnswer, UsersAnswer } from '../../session-load/use-memory';

const SETTING = 'memory-warning';
/** A click on the warning opens the view, which asks for the same thing again. */
const USERS_KEEP_MS = 60_000;

export interface SessionLoadIpcDeps {
  /** Opens the window on the live view with `stats` on. */
  showLoad: () => void;
  /** Tells the window when the file of the paused programs changes. */
  watchPaused: () => void;
  /** Can the window be seen? Nothing is listed for one that cannot. */
  windowSeen: () => boolean;
  /** A warning has measured who uses the memory: the window asks for it. */
  usersChanged: () => void;
  titleOf: (sessionId: string, cwd: string, accountLabel?: string) => Promise<string>;
}

const readMemory = (): Promise<MemoryNow | null> =>
  new Promise((resolve) => {
    execFile(
      'sysctl',
      ['-n', 'vm.swapusage', 'kern.memorystatus_vm_pressure_level'],
      { encoding: 'utf-8', timeout: 5000, env: { ...process.env, LC_ALL: 'C' } },
      (_err, stdout) => {
        const m = parseMemoryPressure(stdout || '');
        resolve(m && { swapUsedMb: m.swapUsedMb, level: m.level, physicalMb: os.totalmem() / 1024 / 1024 });
      },
    );
  });

const messageOf = (e: unknown): string => (e as Error).message.split('\n')[0];

/** Returns what app start and quit call. */
export const registerSessionLoadIpc = (deps: SessionLoadIpcDeps): { startMemoryWatch: () => Promise<void>; stopMemoryWatch: () => void } => {
  const loadDeps = realLoadDeps(getScannableAccounts);
  const reader = createLoadReader(loadDeps);
  const pauser = createPauser(realPauseDeps(loadDeps.ps, () => readAllRegistrations(getScannableAccounts())));
  // One at a time: the reader keeps its last listing, and a second one at the
  // same moment would only make a slow Mac slower.
  let tail: Promise<unknown> = Promise.resolve();
  const read = (opts?: { footprint: boolean }): Promise<LoadReading> => {
    const mine = tail.then(() => reader(opts));
    tail = mine.catch((): void => undefined);
    return mine;
  };

  let running: Promise<LoadAnswer> | null = null;
  const answer = async (): Promise<LoadAnswer> => {
    try {
      const [{ registrations: _own, facts: _facts, memoryIs: _memoryIs, busyMs, ...report }, memory] = await Promise.all([read(), readMemory()]);
      return { ok: true, report, busyMs, loadAverage: os.loadavg()[0], cores: os.cpus().length, memory };
    } catch (e) {
      return { ok: false, message: messageOf(e) };
    }
  };
  ipcMain.handle('session-load', () => {
    running ??= answer().finally(() => {
      running = null;
    });
    return running;
  });

  // --- who uses the memory, and pausing it ---

  let measured: { at: number; reading: Promise<LoadReading> } | null = null;
  /** `top` costs 0.8 s of CPU: one answer serves the warning and the view it opens. */
  const measure = (): Promise<LoadReading> => {
    if (!measured || Date.now() - measured.at > USERS_KEEP_MS) {
      const mine = { at: Date.now(), reading: read({ footprint: true }) };
      measured = mine;
      mine.reading.catch(() => {
        if (measured === mine) measured = null;
      });
    }
    return measured.reading;
  };
  const usersOf = (reading: LoadReading) => {
    const { table } = reading.facts.now;
    // By start too: the number of a session that ended can be another one's.
    const paused = new Set(pauser.recorded().filter((r) => table.get(r.sessionPid)?.start === r.sessionStart).map((r) => r.sessionPid));
    return memoryUsers(reading).map((u) => {
      if (u.kind !== 'session' || paused.has(u.pid as number)) return u;
      const plan = pauser.plan(reading.facts, { pid: u.pid as number });
      return { ...u, pausable: { programs: plan.processes.length, rssKb: plan.rssKb } };
    });
  };
  ipcMain.handle('memory-users', async (): Promise<UsersAnswer> => {
    try {
      const reading = await measure();
      return { ok: true, users: usersOf(reading), memoryIs: reading.memoryIs, incomplete: reading.incomplete };
    } catch (e) {
      return { ok: false, message: messageOf(e) };
    }
  });

  ipcMain.handle('pause-session', async (_event, pid: unknown, sessionId: unknown): Promise<ActionAnswer> => {
    try {
      const reading = await read({ footprint: true });
      // Both: the number of a process that ended can be another session's by now.
      const session = reading.sessions.find((s) => s.pid === pid && s.sessionId === sessionId);
      const start = session && reading.facts.now.table.get(session.pid)?.start;
      if (!session || !start) return { ok: false, message: 'that session does not run now' };
      const { stopped, stopping, queueWaits, plan } = await pauser.pause(reading.facts, { pid: session.pid, start, sessionId: session.sessionId });
      if (!plan.processes.length && reading.incomplete) return { ok: false, message: `${INCOMPLETE}. Try again in a moment` };
      return { ok: true, programs: stopped.length, names: countNames(stopped.map((p) => p.name)), stopping: stopping.length, queueWaits, incomplete: reading.incomplete };
    } catch (e) {
      return { ok: false, message: messageOf(e) };
    }
  });
  ipcMain.handle('unpause-session', async (_event, pid: unknown, start: unknown): Promise<ActionAnswer> => {
    try {
      const { continued, stillStopped } = await pauser.unpause((await pauser.paused()).filter((r) => r.sessionPid === pid && r.sessionStart === start));
      if (stillStopped) return { ok: false, message: `${programs(stillStopped)} could not be continued` };
      return { ok: true, programs: continued.length, names: countNames(continued.map((p) => p.name)) };
    } catch (e) {
      return { ok: false, message: messageOf(e) };
    }
  });
  ipcMain.handle('paused-programs', async (): Promise<PausedAnswer> => {
    deps.watchPaused();
    if (!deps.windowSeen()) return { ok: false, message: '', unseen: true };
    try {
      return { ok: true, paused: await pauser.paused() };
    } catch (e) {
      return { ok: false, message: messageOf(e) };
    }
  });

  // --- the warning ---

  const titles = async (wanted: { sessionId: string; cwd?: string; accountLabel?: string }[]): Promise<Map<string, string>> =>
    new Map(
      await Promise.all(
        wanted.map(async (w): Promise<[string, string]> => [w.sessionId, await deps.titleOf(w.sessionId, w.cwd ?? '', w.accountLabel).catch(() => '')]),
      ),
    );
  // Kept until the next one: a click on a notification that was collected goes nowhere.
  let shown: Notification | null = null;
  const watch = createMemoryWatch({
    memory: readMemory,
    warning: async (stage, m) => {
      try {
        measured = null;
        const reading = await measure();
        const users = usersOf(reading);
        deps.usersChanged();
        const names = await titles(
          users.flatMap((u) => {
            const own = u.pid === undefined ? undefined : reading.registrations.get(u.pid);
            return u.sessionId ? [{ sessionId: u.sessionId, cwd: own?.cwd, accountLabel: own?.accountLabel }] : [];
          }),
        );
        return warningText(stage, m, users, (id) => names.get(id) || id.slice(0, 8), reading.memoryIs, reading.incomplete);
      } catch (e) {
        console.error('[memory-watch] who uses it:', messageOf(e));
        return warningText(stage, m, null, (id) => id, 'resident');
      }
    },
    recorded: pauser.recorded,
    paused: pauser.paused,
    titles: (records: PausedRecord[]) => titles(records),
    notify: ({ title, body }) => {
      console.log('[memory-watch] notified');
      if (!Notification.isSupported()) return;
      shown = new Notification({ title, body, silent: true });
      shown.on('click', deps.showLoad);
      shown.show();
    },
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
  });
  const isOn = async (): Promise<boolean> => (await settings.get(SETTING)) !== false; // default: on
  ipcMain.handle('get-memory-warning-enabled', isOn);
  ipcMain.handle('set-memory-warning-enabled', async (_event, enabled: unknown) => {
    const on = enabled === true;
    await settings.set(SETTING, on);
    if (on) watch.start();
    else watch.stop();
    return on;
  });
  return {
    startMemoryWatch: async () => {
      if (await isOn()) watch.start();
    },
    stopMemoryWatch: () => watch.stop(),
  };
};
