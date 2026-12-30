/**
 * What this machine is short of now: load, swap, and the locks and pause
 * files that sessions agreed on among themselves. CodeV has no such files of
 * its own; the optional `now.json` in its store directory names them:
 *
 *   {"locks": [{"name": "heavy work", "path": "~/locks/heavy.lock"}],
 *    "holds": [{"name": "no builds",  "path": "~/locks/PAUSE"}]}
 *
 * A lock or a hold counts while its file (or folder) exists. Reads only.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { usageDir } from './usage-reading';

export interface Hold {
  name: string;
  ageSeconds: number;
  /** What the file says, one line; for a lock who has it. */
  text: string;
}

export interface Lock extends Hold {
  /** Whether the process named in it (`pid 123`) still runs; null when none is named. */
  ownerAlive: boolean | null;
}

export interface MachineState {
  /** Processes that want to run, over 1, 5 and 15 minutes. */
  load: number[];
  cores: number;
  /** Null where it cannot be read (not macOS). */
  swapUsedGB: number | null;
  /** macOS's own judgement of memory: `normal`, `warning`, `critical`. */
  memoryPressure: string | null;
  locks: Lock[];
  holds: Hold[];
}

const one = (s: string, max = 160): string => Array.from(s.replace(/\s+/g, ' ').trim()).slice(0, max).join('');

/** `vm.swapusage` and `kern.memorystatus_vm_pressure_level`, one per line. Pure. */
export const parseSysctl = (out: string): Pick<MachineState, 'swapUsedGB' | 'memoryPressure'> => {
  const m = /used = ([\d.]+)([MG])/.exec(out);
  const level = /^\s*(\d)\s*$/m.exec(out)?.[1] ?? '';
  return {
    swapUsedGB: m ? Math.round((Number(m[1]) / (m[2] === 'M' ? 1024 : 1)) * 10) / 10 : null,
    memoryPressure: ({ '1': 'normal', '2': 'warning', '4': 'critical' } as Record<string, string>)[level] ?? null,
  };
};

/** `now.json` in CodeV's store directory of this environment, wherever the usage folder was put. Pure. */
export const holdsFile = (env: Record<string, string | undefined>, home: string): string =>
  path.join(path.dirname(usageDir({ CODEV_INSTANCE: env.CODEV_INSTANCE }, home)), 'now.json');

const sysctl = (): Promise<string> =>
  new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve('');
    execFile('/usr/sbin/sysctl', ['-n', 'vm.swapusage', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf-8', timeout: 5000 }, (_e, stdout) => resolve(stdout || ''));
  });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const expand = (p: string): string => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

const firstText = (p: string): string => {
  // A lock made with `mkdir` keeps its owner in a file inside.
  for (const f of [p, path.join(p, 'owner')]) {
    try {
      return one(fs.readFileSync(f, 'utf-8').slice(0, 2000));
    } catch {
      // a folder, or no such file
    }
  }
  return '';
};

/** The locks and holds that `config` names and that exist now. A broken config is a warning. */
export const readHolds = (config: string, now: number): { locks: Lock[]; holds: Hold[]; warnings: string[] } => {
  const found = { locks: [] as Lock[], holds: [] as Hold[], warnings: [] as string[] };
  /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
  let named: any;
  try {
    named = JSON.parse(fs.readFileSync(config, 'utf-8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') found.warnings.push(`${path.basename(config)}: ${(e as Error).message}`);
    return found;
  }
  for (const kind of ['locks', 'holds'] as const) {
    for (const h of Array.isArray(named?.[kind]) ? named[kind] : []) {
      if (typeof h?.path !== 'string') continue;
      const file = expand(h.path);
      const name = typeof h.name === 'string' ? h.name : path.basename(file);
      try {
        const age = Math.max(0, Math.round((now - fs.statSync(file).mtimeMs) / 1000));
        const text = firstText(file);
        const hold = { name, ageSeconds: age, text };
        const pid = /\bpid (\d+)/.exec(text)?.[1];
        if (kind === 'locks') found.locks.push({ ...hold, ownerAlive: pid ? alive(Number(pid)) : null });
        else found.holds.push(hold);
      } catch (e) {
        // Not there: nobody holds it. Anything else is worth a word.
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') found.warnings.push(`${name}: ${(e as Error).message}`);
      }
    }
  }
  return found;
};

export const readMachine = async (config: string, now: number): Promise<{ machine: MachineState; warnings: string[] }> => {
  const { warnings, ...named } = readHolds(config, now);
  return {
    machine: { load: os.loadavg().map((n) => Math.round(n * 10) / 10), cores: os.cpus().length, ...parseSysctl(await sysctl()), ...named },
    warnings,
  };
};
