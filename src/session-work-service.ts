/**
 * The app's side of the work inside a session (cli/session-work.ts has the
 * rules): reads the transcript, what a running task did last, and whether
 * what was handed over is still there.
 *
 * It is asked every few seconds while a conversation is on screen, so it
 * goes on where it stopped (transcript-mark.ts) and a file that did not
 * change is not read at all. The first look goes back one day, a slice at a
 * time, and lets other work of the main process go between two.
 * No Electron imports.
 */
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

import { FileKind, howToOpen, isLocalPage, isResult, Named } from './cli/handed-over';
import { addWorkEvent, emptyLog, forgetBefore, handedOver, mayHoldWork, WorkEvent, workEvents, WorkItem, workItems, WorkLog } from './cli/session-work';
import { completeEnd, scanBackwardFrom, scanForwardFrom, toolSummary } from './cli/transcript-pages';
import { mayHavePieces, piecesOfRecord } from './cli/transcript-record';
import { runningRegistrations } from './session-turn-service';
import { goOnFrom, isUnchanged, markOf, ReadMark, tailAfter } from './transcript-mark';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A day is rarely more; what is further back is then said to be missing. */
const MAX_FIRST_BYTES = 96 * 1024 * 1024;
const SLICE_BYTES = 2 * 1024 * 1024;
/** More than this was added (the view was away for long): the day is read again, in slices. */
const MAX_ADDED_BYTES = 16 * 1024 * 1024;
const MAX_STEP_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 4096;

/** What a running task did last. */
export interface WorkStep {
  text: string;
  /** Its last sign of life, epoch ms. */
  at: number;
}

export interface ShownWork extends WorkItem {
  /** Only while it runs, and only when asked for. */
  last?: WorkStep;
}

export interface HandedItem extends Named {
  at: number;
  /** A click opens it; `show`: its folder, with it selected. */
  click: 'open' | 'show';
}

export interface SessionWork {
  work: ShownWork[];
  handed: HandedItem[];
  /** The day was longer than what was read. */
  partial: boolean;
}

const oneLine = (text: string, max = 160): string => {
  const points = Array.from(text.replace(/\s+/g, ' ').trim());
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : points.join('');
};

const parsed = (line: string): any => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

const TIME = Buffer.from('"timestamp":"');

/** The record's own time, 0 when it has none. Looked at cheaply first: most lines are long and recent. */
const isBefore = (line: Buffer, since: number): boolean => {
  const at = line.indexOf(TIME as unknown as Uint8Array);
  if (at < 0) return false;
  const first = Date.parse(line.toString('latin1', at + TIME.length, at + TIME.length + 24));
  if (!(first < since)) return false;
  // Something in the record can be older than the record.
  const own = Date.parse(parsed(line.toString('utf-8'))?.timestamp);
  return own < since;
};

interface Known {
  mark: ReadMark;
  log: WorkLog;
  partial: boolean;
}

/** The end of a file that starts at byte `at`, up to its last complete line. */
const readAdded = (fd: number, at: number, size: number): Buffer => {
  const more = Buffer.alloc(size - at);
  const read = fs.readSync(fd, more as unknown as Uint8Array, 0, more.length, at);
  return more.subarray(0, more.subarray(0, read).lastIndexOf(10) + 1);
};

const eventsOfLine = (line: Buffer): WorkEvent[] => (mayHoldWork(line) ? workEvents(parsed(line.toString('utf-8'))) : []);

const readDay = async (fd: number, size: number, since: number, maxBytes: number): Promise<Omit<Known, 'mark'> & { end: number; tail: Buffer }> => {
  const end = completeEnd(fd, size);
  const tail = Buffer.alloc(Math.min(MAX_OUTPUT_BYTES, end));
  fs.readSync(fd, tail as unknown as Uint8Array, 0, tail.length, end - tail.length);
  const found: WorkEvent[][] = [];
  const floor = Math.max(0, end - maxBytes);
  let at = end;
  let done = false;
  while (!done && at > floor) {
    const from = at;
    at = scanBackwardFrom(fd, from, (line, start, _length, clipped) => {
      if (!clipped) {
        if (isBefore(line, since)) return (done = true);
        const events = eventsOfLine(line);
        if (events.length) found.push(events);
      }
      return from - start >= SLICE_BYTES;
    });
    if (!done) await new Promise((next) => setImmediate(next));
  }
  const log = emptyLog();
  for (const events of found.reverse()) for (const e of events) addWorkEvent(log, e);
  return { log, partial: !done && at > 0, end, tail };
};

/** Reads what was added to a transcript since the last look, or its last day. */
const createLogReader = (maxFirstBytes: number, keep = 8) => {
  const known = new Map<string, Known>();
  const read = async (file: string, since: number): Promise<Known> => {
    const handle = await fs.promises.open(file, 'r');
    try {
      const facts = await handle.stat();
      const had = known.get(file);
      if (had && isUnchanged(had.mark, facts)) return had;
      const from = await goOnFrom(handle, facts, had?.mark);
      let now: Known;
      if (had && from.at > 0 && facts.size - from.at <= MAX_ADDED_BYTES) {
        const more = readAdded(handle.fd, from.at, facts.size);
        for (let at = 0; at < more.length; ) {
          const nl = more.indexOf(10, at);
          if (nl < 0) break;
          for (const e of eventsOfLine(more.subarray(at, nl))) addWorkEvent(had.log, e);
          at = nl + 1;
        }
        now = { ...had, mark: markOf(facts, from.at + more.length, tailAfter(from.tail, more)) };
      } else {
        const { end, tail, ...day } = await readDay(handle.fd, facts.size, since, maxFirstBytes);
        now = { ...day, mark: markOf(facts, end, tail) };
      }
      known.delete(file);
      known.set(file, now);
      if (known.size > keep) known.delete(known.keys().next().value as string);
      return now;
    } finally {
      await handle.close();
    }
  };
  // One at a time for each file: two readers of one log would add its events twice.
  const last = new Map<string, Promise<unknown>>();
  return (file: string, since: number): Promise<Known> => {
    const mine = (last.get(file) ?? Promise.resolve()).catch(() => undefined).then(() => read(file, since));
    last.set(file, mine);
    const done = () => void (last.get(file) === mine && last.delete(file));
    mine.then(done, done);
    return mine;
  };
};

/** The last thing an agent did, in its own transcript. Its records are marked as a side chain there. */
const readAgentStep = (file: string): WorkStep | null => {
  const fd = fs.openSync(file, 'r');
  try {
    const end = completeEnd(fd, fs.fstatSync(fd).size);
    let at = 0;
    let text = '';
    scanBackwardFrom(fd, end, (line, start, _length, clipped) => {
      const raw = clipped ? '' : line.toString('utf-8');
      const r = mayHavePieces(raw) ? parsed(raw) : null;
      if (r) {
        at ||= Date.parse(r.timestamp) || 0;
        for (const p of piecesOfRecord({ ...r, isSidechain: false }).reverse()) {
          if (p.type === 'tool') text = stepOfCall(p.name, p.input);
          else if (p.type === 'said' && p.role === 'assistant') text = oneLine(p.text);
          if (text) break;
        }
      }
      return !!text || end - start >= MAX_STEP_BYTES;
    });
    return at ? { text, at } : null;
  } finally {
    fs.closeSync(fd);
  }
};

const GIT = Buffer.from('"gitOperation"');

/** The pull requests an agent made, from its own transcript. */
const readPullsMade = (file: string): string[] => {
  const fd = fs.openSync(file, 'r');
  try {
    const made: string[] = [];
    scanForwardFrom(fd, 0, fs.fstatSync(fd).size, (line, _start, _length, clipped) => {
      if (clipped || !line.includes(GIT)) return;
      const pr = parsed(line.toString('utf-8'))?.toolUseResult?.gitOperation?.pr;
      if (pr?.action === 'created' && typeof pr.url === 'string') made.push(pr.url);
    });
    return made;
  } finally {
    fs.closeSync(fd);
  }
};

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const stepOfCall = (name: string, input: any): string => {
  if (name === 'Bash' && typeof input?.description === 'string' && input.description.trim()) return oneLine(input.description);
  const what = toolSummary(name, input);
  return oneLine(`${name} ${FILE_TOOLS.has(name) ? path.basename(what) : what}`);
};

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u0008\u000e-\u001f\u007f]/g;

/** The last line a command wrote. */
const readOutputStep = (file: string): WorkStep | null => {
  const fd = fs.openSync(file, 'r');
  try {
    const { size, mtimeMs } = fs.fstatSync(fd);
    const end = Buffer.alloc(Math.min(MAX_OUTPUT_BYTES, size));
    fs.readSync(fd, end as unknown as Uint8Array, 0, end.length, size - end.length);
    const lines = end.toString('utf-8').split(/[\r\n]+/).map((l) => l.replace(ANSI, '').trim());
    return { text: oneLine(lines.reverse().find((l) => l && l !== '\ufffd') ?? ''), at: mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
};

/** Reads a file again only when it changed; null when it cannot be read. */
const readOnce = <T>(read: (file: string) => T, keep = 128) => {
  const known = new Map<string, { stamp: string; value: T }>();
  return (file: string): T | null => {
    try {
      // A link or a pipe under that name is not Claude Code's.
      const st = fs.lstatSync(file);
      if (!st.isFile()) return null;
      const stamp = `${st.ino}:${st.size}:${st.mtimeMs}`;
      const had = known.get(file);
      if (had?.stamp === stamp) return had.value;
      const value = read(file);
      known.delete(file);
      known.set(file, { stamp, value });
      if (known.size > keep) known.delete(known.keys().next().value as string);
      return value;
    } catch {
      return null;
    }
  };
};

/** Where an agent of this session writes its own transcript. An id is never a path. */
const agentFile = (transcript: string, id: string): string =>
  path.join(transcript.replace(/\.jsonl$/, ''), 'subagents', `agent-${id.replace(/\W/g, '')}.jsonl`);

/** Does a program answer at this address of the Mac itself? */
const answers = (url: string): Promise<boolean> =>
  new Promise((resolve) => {
    let port = 80;
    try {
      const u = new URL(url);
      port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    } catch {
      return resolve(false);
    }
    const socket = net.connect({ host: 'localhost', port });
    const end = (is: boolean) => {
      socket.destroy();
      resolve(is);
    };
    socket.setTimeout(500, () => end(false));
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });

const isThere = (file: string): Promise<boolean> =>
  fs.promises.stat(file).then(
    () => true,
    () => false,
  );

const kindOf = async (file: string): Promise<{ real: string; kind: FileKind } | null> => {
  try {
    const real = await fs.promises.realpath(file);
    const st = await fs.promises.stat(real);
    const isDirectory = st.isDirectory();
    const [isBundle, isRepository] = isDirectory ? await Promise.all([isThere(path.join(real, 'Contents')), isThere(path.join(real, '.git'))]) : [false, false];
    return { real, kind: { isDirectory, isFile: st.isFile(), isExecutable: (st.mode & 0o111) !== 0, isBundle, repositorySince: isRepository ? st.birthtimeMs : null } };
  } catch {
    return null;
  }
};

/** What is there, and what a click on it does; null when it is not, or is no result. */
const lookAt = async (n: Named, home: string, since: number): Promise<{ target: string; click: 'open' | 'show' } | null> => {
  if (n.kind !== 'path') return !isLocalPage(n.target) || (await answers(n.target)) ? { target: n.target, click: 'open' } : null;
  const target = path.normalize(n.target.startsWith('~/') ? path.join(home, n.target.slice(2)) : n.target).replace(/(.)\/+$/, '$1');
  const found = await kindOf(target);
  if (!found || !isResult(target, found.kind, home, since)) return null;
  return { target, click: howToOpen([target, found.real], found.kind) };
};

export interface SessionWorkDeps {
  /** When the oldest process that runs this session now began; null when none does. */
  aliveSince: (sessionId: string) => Promise<number | null>;
  home: string;
  now: () => number;
  maxFirstBytes: number;
}

const realDeps: SessionWorkDeps = {
  aliveSince: async (id) => {
    const began = (await runningRegistrations(id)).map((r) => r.startedAt);
    return began.length ? Math.min(...began) : null;
  },
  home: os.homedir(),
  now: Date.now,
  maxFirstBytes: MAX_FIRST_BYTES,
};

/** Hundreds of names in one day are no list a person reads. */
const MAX_HANDED = 40;

export const createSessionWorkReader = (given: Partial<SessionWorkDeps> = {}) => {
  const deps = { ...realDeps, ...given };
  const readLog = createLogReader(deps.maxFirstBytes);
  const agentStep = readOnce(readAgentStep);
  const outputStep = readOnce(readOutputStep);
  const pullsMade = readOnce(readPullsMade);

  /** A pull request can be an agent's work: looked for only when a reply names one that the session did not make itself. */
  const addAgentsPulls = async (file: string, log: WorkLog): Promise<void> => {
    const isStrange = () => [...log.named.values()].some((n) => n.kind === 'pull' && !log.made.has(n.target));
    for (const t of log.tasks.values()) {
      if (t.kind !== 'agent' || !isStrange()) continue;
      pullsMade(agentFile(file, t.id))?.forEach((url) => log.made.add(url));
      await new Promise((next) => setImmediate(next));
    }
  };

  const handedOf = async (file: string, log: WorkLog, since: number): Promise<HandedItem[]> => {
    await addAgentsPulls(file, log);
    const named = handedOver(log).slice(0, 2 * MAX_HANDED);
    const looks = await Promise.all(named.map((n) => lookAt(n, deps.home, since)));
    const out = new Map<string, HandedItem>();
    named.forEach((n, i) => {
      const look = looks[i];
      // `~/a.png` and the same path in full are one file; the newer words stay.
      if (look && !out.has(look.target)) out.set(look.target, { ...n, ...look });
    });
    return [...out.values()].slice(0, MAX_HANDED);
  };

  return {
    /** The work and the results of the last day. `steps`: also what each running task did last. */
    read: async (sessionId: string, file: string, steps: boolean): Promise<SessionWork> => {
      const since = deps.now() - DAY_MS;
      const { log, partial } = await readLog(file, since);
      forgetBefore(log, since);
      const handed = handedOf(file, log, since);
      const work = workItems(log, sessionId, await deps.aliveSince(sessionId))
        .filter((t) => t.state !== 'unknown' || (t.startedAt ?? 0) >= since)
        .map(({ runs: _runs, owner: _owner, output, ...item }): ShownWork => {
          const isAgent = item.kind === 'agent';
          const own = agentFile(file, item.id);
          const what = item.what || (isAgent ? oneLine(String(parsed(readSmall(own.replace(/\.jsonl$/, '.meta.json')))?.description ?? '')) : '');
          const open = item.state === 'running' || item.state === 'waiting';
          if (!open || !(steps || item.state === 'waiting')) return { ...item, what };
          const last = isAgent
            ? agentStep(own)
            : output && path.basename(output) === `${item.id}.output` && outputStep(output);
          // What it waited for has come, and it went on: no notice says so.
          const state = item.state === 'waiting' && last && item.endedAt && last.at > item.endedAt + 2000 ? 'running' : item.state;
          return { ...item, what, state, endedAt: null, ...(last && steps ? { last } : {}) };
        });
      return { work, handed: await handed, partial };
    },

    /**
     * Opens one thing that this session handed over, or shows its folder.
     * Only what the list holds: a caller cannot name another file.
     */
    open: async (
      file: string,
      target: string,
      does: { open: (file: string) => Promise<string>; show: (file: string) => void; browse: (url: string) => Promise<void> },
    ): Promise<'opened' | 'shown' | 'gone'> => {
      const since = deps.now() - DAY_MS;
      const { log } = await readLog(file, since);
      const item = (await handedOf(file, log, since)).find((h) => h.target === target);
      if (!item) return 'gone';
      if (item.kind !== 'path') {
        await does.browse(item.target);
        return 'opened';
      }
      // `open` answers with what went wrong, '' when nothing did: no program for it, for one.
      if (item.click === 'open' && !(await does.open(item.target))) return 'opened';
      does.show(item.target);
      return 'shown';
    },
  };
};

const readSmall = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return '';
  }
};

export const sessionWork = createSessionWorkReader();
